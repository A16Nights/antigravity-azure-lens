import fs from "node:fs";
import path from "node:path";
import { CdpClient } from "./cdp-client.mjs";
import { GEMINI_APP_URL, normalizeProxyKey } from "./browser-manager.mjs";
import { attachGeminiNetworkSniffer } from "./network-sniffer.mjs";
import { pruneTempCacheDir } from "./cache-gc.mjs";
import { assertSafeUploadPath, STEALTH_INIT_SCRIPT } from "./upload-guard.mjs";
import { requiresChatWorkMode, activateGeminiWebTool } from "./gemini-tools.mjs";
import { extractMediaAndCanvas, downloadMediaAssets } from "./media-extractor.mjs";
import { listWebConversations, matchConversationByTitle, readWebConversationMessages, filterHiddenConversations } from "./gemini-chats.mjs";

// 云端历史会话隐私开关：allowCloudChatRead=false 时统一拦截
function cloudChatDisabledResult(cfg) {
  if (cfg.allowCloudChatRead !== false) return null;
  return {
    ok: false, code: "CLOUD_CHAT_DISABLED",
    message: "已在设置中关闭云端历史会话读取权限（allowCloudChatRead=false）"
  };
}

export { assertSafeUploadPath };

const MAX_FILES_PER_ASK = 10;
let _lastCacheGcAt = 0;

export function inferAutoWorkMode({ prompt = "", files = [], mode = "default", tool = "" } = {}) {
  if (requiresChatWorkMode(mode, tool)) return "chat";
  if (mode === "deep_research") return "chat";
  if (Array.isArray(files) && files.length > 0) return "task";
  const text = String(prompt || "").trim();
  if (!text) return "chat";
  if (text.length >= 260) return "task";
  const taskPattern = /(架构|设计方案|重构|规划|路线图|拆解|分步|排查|根因|调试|写代码|编写代码|实现一个|代码审查|代码分析|代码评审|review|refactor|architect|debug|implement|roadmap|step[- ]by[- ]step|深度分析|全面对比|多方案|性能调优|安全审计|```)/i;
  if (taskPattern.test(text)) return "task";
  return "chat";
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function createCancelError(reason) {
  const message = typeof reason === "string" ? reason : reason?.name !== "AbortError" && reason?.message;
  return Object.assign(new Error(message || "任务已主动中止"), { code: "CANCELLED" });
}

function sleepAbortable(ms, signal) {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(createCancelError(signal.reason));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(createCancelError(signal.reason));
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function stopGeneration(cdp) {
  let timer;
  try {
    await Promise.race([
      cdp.evaluate(`(() => {
        const stop = Array.from(document.querySelectorAll('button')).find(b =>
          !b.disabled && b.getClientRects().length && [b.getAttribute('aria-label'), b.innerText].some(t =>
            /stop generating|stop response|stop streaming|停止生成|停止回答|停止响应|^(stop|停止)$/i.test((t || '').trim())));
        stop?.click();
      })()`, { awaitPromise: false, timeoutMs: 800 }),
      new Promise(resolve => { timer = setTimeout(resolve, 800); })
    ]);
  } catch {} finally {
    clearTimeout(timer);
  }
}

function jitterSleep(baseMs, spreadMs = 0, enabled = true, signal = null) {
  const b = Math.max(0, Number(baseMs) || 0);
  const s = enabled ? Math.max(0, Number(spreadMs) || 0) : 0;
  const delay = s > 0 ? b + Math.floor(Math.random() * s) : b;
  return sleepAbortable(delay, signal);
}

export function resolveProxyKey(acc, cfg = {}) {
  return normalizeProxyKey(acc?.proxy || cfg?.defaultProxy || "");
}

function isAllowedGeminiUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "https:" && u.hostname === "gemini.google.com";
  } catch {
    return false;
  }
}

// 注入到页面执行的检测脚本：检查登录态、验证码、输入框、当前账号和模型
import { isInvalidAccountDisplayName } from "./lens-store.mjs";

export const SIGN_IN_EXPR = `
  const isInvalidName = ${isInvalidAccountDisplayName.toString()};
  const hasSignInCta = !!document.querySelector('a[href*="gemini.google.com/signin"], a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/v3/signin"]') ||
    Array.from(document.querySelectorAll('a, button')).some(el => /^(登录|Sign in|Log in)$/i.test((el.innerText || el.textContent || '').trim()) && isVisible(el));
`;
export const PAGE_STATUS_EXPR = `
  const hasSignOutLink = !!document.querySelector('a[href*="accounts.google.com/SignOutOptions"]');
  const hasLoggedInIdentity = Boolean(detectedEmail || accountDisplayName || hasSignOutLink);
  let status = "loading";
  if (hasCaptcha) status = "challenge_required";
  else if (isAuthHost) status = "login_required";
  else if (!hasLoggedInIdentity && hasSignInCta) status = editorFound ? "guest" : "login_required";
  else if (hasLoggedInIdentity || editorFound) status = "ready";
`;

export function accountPageState(page, account) {
  if (page?.status === "guest") return account?.isGuest === true
    ? { ...page, status: "ready", guestMode: true }
    : { ...page, status: "login_required", guestAvailable: true };
  if (page?.status === "ready" && !page.hasLoggedInIdentity) {
    return account?.isGuest ? { ...page, guestMode: true } : { ...page, status: "loading" };
  }
  return page;
}

const INSPECT_PAGE_EXPR = `(() => {
  const url = location.href || "";
  const title = document.title || "";
  const host = location.hostname || "";
  const bodyText = (document.body?.innerText || "").slice(0, 3000);

  const isAuthHost = /(^|\\.)accounts\\.google\\.com$|consent\\.google\\.com$/i.test(host);

  const isSorryPage = /(^|\\.)google\\.com$/i.test(host) && /^\\/sorry(\\/|$)/i.test(location.pathname || "");
  const hasCaptcha = !!(
    isSorryPage ||
    document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenge"], #captcha-form, form[action*="sorry"]') ||
    /verify it['’]s you|unusual traffic|confirm you['’]re not a robot|our systems have detected unusual traffic|人机身份验证|检测到异常流量|来自您所在计算机网络的异常流量/i.test(bodyText)
  );

  const isVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  ${SIGN_IN_EXPR}
  const editorSelectors = [
    'rich-textarea [contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    '[role="textbox"][contenteditable="true"]',
    'textarea[aria-label]'
  ];
  let editorFound = false;
  for (const sel of editorSelectors) {
    const el = document.querySelector(sel);
    if (el && (isVisible(el) || (!isAuthHost && !hasSignInCta))) {
      editorFound = true;
      break;
    }
  }

  let detectedEmail = "";
  let accountDisplayName = "";
  let accountTier = "";
  let accountAvatarUrl = "";

  const acctBtn = document.querySelector('a[aria-label*="@"], button[aria-label*="@"], img[alt*="@"]');
  if (acctBtn) {
    const raw = acctBtn.getAttribute("aria-label") || acctBtn.getAttribute("alt") || "";
    const m = raw.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/);
    if (m) detectedEmail = m[0];
    const nameMatch = raw.match(/(?:Google\\s*账号|Google\\s*Account)[：:\\s]+([^\\n\\(（]+?)\\s*[\\(（]/i) || raw.match(/^([^\\n\\(（]+?)\\s*[\\(（][A-Za-z0-9._%+-]+@/);
    if (nameMatch && nameMatch[1] && !isInvalidName(nameMatch[1])) accountDisplayName = nameMatch[1].trim();
  }
  const footerEl = document.querySelector("sidenav-mavatar-footer");
  if (footerEl) {
    const fLines = (footerEl.innerText || "").split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
    if (!accountDisplayName && fLines[0] && !isInvalidName(fLines[0])) accountDisplayName = fLines[0];
    accountTier = fLines.slice(1).find((s) => /^(Pro|Ultra|Advanced|Plus)$/i.test(s)) || "";
  }
  const av = document.querySelector("img.mavatar-image, img[src*='googleusercontent.com/a/']") || footerEl?.querySelector("img");
  if (av && av.src && !/ring\\/pr_/i.test(av.src)) accountAvatarUrl = av.src;

  let detectedModel = "";
  const modelBtns = Array.from(document.querySelectorAll(
    'button[data-test-id*="bard-mode"], .gds-mode-switch-button, bard-mode-switcher button, button[aria-label*="model" i], button[aria-label*="模型"]'
  ));
  const modelBtn = modelBtns.find((b) => {
    if (b.closest("mat-sidenav, side-navigation-content, conversations-list, .conversation-items-container")) return false;
    const raw = ((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")).trim();
    if (!raw || /更多选项|more options|删除|重命名/i.test(raw)) return false;
    return true;
  });
  if (modelBtn) {
    detectedModel = (modelBtn.innerText || modelBtn.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  }

  ${PAGE_STATUS_EXPR}

  return {
    status, isGuestPage: status === "guest", hasLoggedInIdentity,
    url,
    title,
    editorFound,
    detectedEmail,
    accountDisplayName,
    accountTier,
    accountAvatarUrl,
    detectedModel
  };
})()`;

// 注入到页面提取回复数量、生成中状态、以及高保真 Markdown 还原
const EXTRACT_RESPONSES_EXPR = `(() => {
  const containers = Array.from(document.querySelectorAll(
    'model-response, .model-response-text, message-content.model-response-text, [data-test-id="model-response"]'
  ));
  // 去重嵌套节点，只保留最外层或带独立内容的响应块
  const unique = [];
  for (const el of containers) {
    if (unique.some((u) => u.contains(el) || el.contains(u))) continue;
    unique.push(el);
  }

  const isVisible = (el) => {
    if (!el) return false;
    if (el.offsetParent === null) return false;
    try {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    } catch {
      return true;
    }
  };

  const stopBtn = Array.from(document.querySelectorAll('button')).find((b) => {
    if (!isVisible(b)) return false;
    const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
    return /(stop generating|stop response|stop streaming|停止生成|停止回答|停止响应)/.test(lbl) ||
      (/^(stop|停止)$/i.test(lbl.trim()));
  });

  const startResearchBtn = Array.from(document.querySelectorAll('button')).find((b) => {
    if (!isVisible(b)) return false;
    const t = ((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")).trim();
    return /^(start research|开始研究|确认研究计划)$/i.test(t) || /start research|开始研究/i.test(t);
  });

  const hasSpinner = Array.from(document.querySelectorAll(
    'mat-progress-bar, .response-streaming, model-response [aria-busy="true"], message-content [aria-busy="true"]'
  )).some((el) => isVisible(el));

  function toMarkdown(root) {
    if (!root) return { md: "", sources: [] };
    const sources = [];
    const seenUrls = new Set();

    function walk(node) {
      if (!node) return "";
      if (node.nodeType === 3) {
        return node.nodeValue || "";
      }
      if (node.nodeType !== 1) return "";
      const tag = node.tagName.toLowerCase();
      if (["script", "style", "svg", "button", "mat-icon", "noscript"].includes(tag)) return "";
      if (node.getAttribute("aria-hidden") === "true" && tag !== "code") return "";

      if (tag === "br") return "\\n";
      if (tag === "hr") return "\\n---\\n";

      if (tag === "pre") {
        const codeEl = node.querySelector("code") || node;
        const cls = codeEl.className || "";
        const m = cls.match(/language-([a-z0-9_+-]+)/i);
        const lang = m ? m[1] : "";
        const code = (codeEl.innerText || codeEl.textContent || "").replace(/\\n$/, "");
        return "\\n\`\`\`" + lang + "\\n" + code + "\\n\`\`\`\\n\\n";
      }

      if (tag === "code") {
        const txt = (node.textContent || "").trim();
        return txt ? "\`" + txt.replace(/\`/g, "'") + "\`" : "";
      }

      if (tag === "a") {
        const href = node.href || node.getAttribute("href") || "";
        const txt = Array.from(node.childNodes).map(walk).join("").trim();
        if (href && /^https?:\\/\\//i.test(href) && !href.includes("gemini.google.com")) {
          if (!seenUrls.has(href)) {
            seenUrls.add(href);
            sources.push({ title: txt || href, url: href });
          }
          return txt ? "[" + txt + "](" + href + ")" : href;
        }
        return txt;
      }

      if (tag === "table") {
        const rows = Array.from(node.querySelectorAll("tr"));
        if (!rows.length) return "";
        const lines = [];
        rows.forEach((tr, ri) => {
          const cells = Array.from(tr.querySelectorAll("th,td")).map((c) =>
            (c.innerText || "").replace(/\\s+/g, " ").replace(/\\|/g, "\\\\|").trim()
          );
          if (!cells.length) return;
          lines.push("| " + cells.join(" | ") + " |");
          if (ri === 0) lines.push("| " + cells.map(() => "---").join(" | ") + " |");
        });
        return "\\n" + lines.join("\\n") + "\\n\\n";
      }

      const inner = Array.from(node.childNodes).map(walk).join("");
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        return "\\n" + "#".repeat(level) + " " + inner.trim() + "\\n\\n";
      }
      if (tag === "p") {
        return inner.trim() ? inner.trim() + "\\n\\n" : "";
      }
      if (tag === "li") {
        return "- " + inner.trim().replace(/\\n+/g, "\\n  ") + "\\n";
      }
      if (tag === "ul" || tag === "ol") {
        return "\\n" + inner + "\\n";
      }
      if (tag === "strong" || tag === "b") {
        return inner.trim() ? "**" + inner.trim() + "**" : "";
      }
      if (tag === "em" || tag === "i") {
        return inner.trim() ? "*" + inner.trim() + "*" : "";
      }
      if (tag === "blockquote") {
        return "\\n" + inner.trim().split("\\n").map((l) => "> " + l).join("\\n") + "\\n\\n";
      }
      return inner;
    }

    const body = root.querySelector('.markdown, message-content, .model-response-text') || root;
    const rawMd = walk(body).replace(/\\n{3,}/g, "\\n\\n").trim();
    const fallbackText = (body.innerText || "").trim();
    return { md: rawMd || fallbackText, sources };
  }

  const last = unique.length ? unique[unique.length - 1] : null;
  const extracted = last ? toMarkdown(last) : { md: "", sources: [] };
  const hasActionBar = Boolean(
    last &&
    Array.from(last.querySelectorAll("button")).some((b) => {
      if (!isVisible(b)) return false;
      const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
      return /(copy|good response|bad response|thumb|regenerate|redo|share|export|复制|赞|踩|重新生成|分享)/.test(lbl);
    })
  );

  return {
    count: unique.length,
    generating: Boolean(stopBtn || hasSpinner),
    hasStopBtn: Boolean(stopBtn),
    hasSpinner: Boolean(hasSpinner),
    hasActionBar,
    hasStartResearchBtn: Boolean(startResearchBtn),
    text: extracted.md,
    sources: extracted.sources,
    url: location.href
  };
})()`;

export class GeminiDriver {
  constructor(store, browserManager) {
    this.store = store;
    this.browser = browserManager;
    this.locks = new Map();
    this._launchLocks = new Map();
    this._semaphores = new Map();
    this._busyTargetIds = new Set();
  }

  getRiskCooldown(proxyKey = "direct") {
    return this.store.getRiskCooldown(proxyKey);
  }

  listRiskCooldowns() {
    return this.store.listRiskCooldowns();
  }

  markRiskCooldown(proxyKey, meta = {}) {
    return this.store.markRiskCooldown(proxyKey, meta);
  }

  clearRiskCooldown(proxyKey = "") {
    return this.store.clearRiskCooldown(proxyKey);
  }

  async _applyStealth(cdp, cfg = {}) {
    if (cfg.stealthMode === false) return;
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: STEALTH_INIT_SCRIPT }).catch(() => {});
    await cdp.evaluate(STEALTH_INIT_SCRIPT, { awaitPromise: false, timeoutMs: 2500 }).catch(() => {});
  }

  async _enforceMinInterval(proxyKey, cfg = {}, signal = null) {
    if (signal?.aborted) throw createCancelError(signal.reason);
    const minMs = Math.max(0, Math.min(10000, Number(cfg.minRequestIntervalMs) || 0));
    if (minMs <= 0) return;
    const key = normalizeProxyKey(proxyKey);
    const now = Date.now();
    const prev = this.store.getLastDispatchAt(key) || 0;
    const waitMs = prev + minMs - now;
    if (waitMs > 0) {
      await jitterSleep(waitMs, Math.min(400, Math.round(minMs * 0.25)), cfg.humanJitter !== false, signal);
      if (signal?.aborted) throw createCancelError(signal.reason);
      this.store.setLastDispatchAt(key, Date.now());
    } else {
      this.store.setLastDispatchAt(key, now);
    }
  }

  async withAccountLock(accountId, fn) {
    const prev = this.locks.get(accountId) || Promise.resolve();
    let release;
    const next = new Promise((r) => { release = r; });
    const tail = prev.then(() => next);
    this.locks.set(accountId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(accountId) === tail) {
        this.locks.delete(accountId);
      }
    }
  }

  async _withLaunchLock(accountId, fn) {
    const prev = this._launchLocks.get(accountId) || Promise.resolve();
    let release;
    const next = new Promise((r) => { release = r; });
    const tail = prev.then(() => next);
    this._launchLocks.set(accountId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this._launchLocks.get(accountId) === tail) {
        this._launchLocks.delete(accountId);
      }
    }
  }

  async _withAccountSlot(accountId, maxConcurrency, fn, signal = null) {
    if (signal?.aborted) throw createCancelError(signal.reason);
    const limit = Math.max(1, Math.min(6, Number(maxConcurrency) || 2));
    let sem = this._semaphores.get(accountId);
    if (!sem) {
      sem = { active: 0, queue: [] };
      this._semaphores.set(accountId, sem);
    }
    if (sem.active >= limit) {
      await new Promise((resolve, reject) => {
        const grant = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          const index = sem.queue.indexOf(grant);
          if (index !== -1) sem.queue.splice(index, 1);
          reject(createCancelError(signal.reason));
        };
        sem.queue.push(grant);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    } else {
      sem.active += 1;
    }
    try {
      if (signal?.aborted) throw createCancelError(signal.reason);
      return await fn();
    } finally {
      // 直接移交已占用的槽位，避免唤醒与恢复执行之间被新任务抢占。
      const next = sem.queue.shift();
      if (next) next();
      else if (--sem.active === 0) this._semaphores.delete(accountId);
    }
  }

  async _acquireWorkerTarget(acc, targetUrl, { skipAutoStop = false } = {}) {
    return this._withLaunchLock(acc.id, async () => {
      await this.browser.ensureRunning(acc.id, { skipAutoStop: Boolean(skipAutoStop) });
      const sessions = this.store.getRuntimeSessions();
      const sess = sessions[acc.id] || {};
      const workerId = String(sess.workerTargetId || "");
      const externalBusyIds = new Set(
        (this.store.getActiveRuns?.() || [])
          .filter((r) => r && r.accountId === acc.id && r.targetId)
          .map((r) => String(r.targetId))
      );
      const allBusy = new Set([...this._busyTargetIds, ...externalBusyIds]);
      const hasPrimaryBusy = workerId && allBusy.has(workerId);

      // 主 worker 槽位空闲时优先复用（零额外标签页开销）；正忙时按需新开独立后台会话标签页实现单账号真并行
      if (!hasPrimaryBusy) {
        const target = await this.browser.getOrCreateGeminiTarget(acc.port, targetUrl, {
          accountId: acc.id,
          role: "worker",
          excludeTargetIds: Array.from(allBusy)
        });
        if (!allBusy.has(target.id)) {
          this._busyTargetIds.add(target.id);
          return { target, ephemeral: false };
        }
      }

      const isolated = await this.browser.createIsolatedWorkerTarget(acc.port, targetUrl);
      this._busyTargetIds.add(isolated.id);
      return { target: isolated, ephemeral: true };
    });
  }

  async inspectAccount(accountRef, { autoLaunch = false } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);

    let probe = await this.browser.probeCdp(acc.port);
    if (!probe.alive) {
      if (!autoLaunch) {
        return {
          accountId: acc.id,
          label: acc.label,
          port: acc.port,
          browserRunning: false,
          status: acc.lastStatus || "offline",
          detectedEmail: acc.detectedEmail || "",
          detectedModel: acc.detectedModel || ""
        };
      }
      const res = await this.browser.ensureRunning(acc.id);
      probe = res.probe;
    }

    // 优先检查正在活跃的 live 标签页（即用户刚刚登录的那个真实标签页），绝不误扫空白新建页或扩展欢迎页
    const target = await this.browser.getOrCreateGeminiTarget(acc.port, GEMINI_APP_URL, {
      accountId: acc.id,
      role: "live"
    });
    const cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    try {
      await cdp.send("Runtime.enable");
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
      if (!/^https:\/\/(gemini|accounts)\.google\.com/i.test(String(target.url || ""))) {
        await cdp.navigate(GEMINI_APP_URL, 20000);
        await sleep(1200);
      }
      let state = await cdp.evaluate(INSPECT_PAGE_EXPR, { awaitPromise: false, timeoutMs: 5000 });
      // 若页面仍在跳转/加载，或刚就绪但模型/头像尚未渲染完，短轮询最多 4 秒拿到完整信息
      for (let i = 0; i < 7; i++) {
        const incompleteReady = state?.status === "ready" && (!state.detectedModel || !state.accountAvatarUrl) && i < 4;
        if (state?.status !== "loading" && !incompleteReady) break;
        await sleep(600);
        state = await cdp.evaluate(INSPECT_PAGE_EXPR, { awaitPromise: false, timeoutMs: 5000 }).catch(() => state);
      }
      // 零 CORS、零额外网络请求：直接用 CDP 精准裁剪页面已渲染好的真实头像节点（2x 高清 PNG）
      let avatarDataUrl = acc.accountAvatarDataUrl || "";
      state = accountPageState(state, acc);
      const signedIn = !acc.isGuest && state.status === "ready" && state.hasLoggedInIdentity;
      if (signedIn && (!avatarDataUrl || (state.accountAvatarUrl && acc.accountAvatarUrl !== state.accountAvatarUrl))) {
        const rect = await cdp.evaluate(`(() => {
          const imgs = Array.from(document.querySelectorAll("img.mavatar-image, img[src*='googleusercontent.com/a/'], a[aria-label*='Google 账号'] img, a[aria-label*='Google Account'] img, a[href*='SignOutOptions'] img"));
          const hit = imgs.find((im) => {
            if (!im.complete || (im.naturalWidth || 0) < 16) return false;
            if (/ring\\/pr_/i.test(im.src || "")) return false;
            const r = im.getBoundingClientRect();
            return r.width >= 16 && r.height >= 16 && r.x >= 0 && r.y >= 0;
          });
          if (!hit) return null;
          const r = hit.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => null);
        if (rect && rect.width >= 16 && rect.height >= 16) {
          const shot = await cdp.send("Page.captureScreenshot", {
            format: "png",
            clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 2 }
          }, 5000).catch(() => null);
          if (shot?.data) avatarDataUrl = `data:image/png;base64,${shot.data}`;
        }
      }

      if (state.status === "ready") {
        this.clearRiskCooldown(resolveProxyKey(acc, this.store.getConfig()));
      }
      const updated = this.store.updateAccount(acc.id, {
        ...(signedIn ? {
          detectedEmail: state.detectedEmail || acc.detectedEmail,
          accountDisplayName: state.accountDisplayName || acc.accountDisplayName || "",
          accountTier: state.accountTier || acc.accountTier || "",
          accountAvatarUrl: state.accountAvatarUrl || acc.accountAvatarUrl || "",
          accountAvatarDataUrl: avatarDataUrl
        } : {}),
        detectedModel: state.detectedModel || acc.detectedModel,
        lastStatus: state.status || "unknown",
        lastCheckedAt: Date.now()
      });
      return {
        accountId: updated.id,
        label: updated.label,
        port: updated.port,
        browserRunning: true,
        ...state,
        accountAvatarDataUrl: avatarDataUrl
      };
    } finally {
      cdp.close();
    }
  }

  async _waitUntilReady(cdp, timeoutMs = 25000, acc = null, checkAborted = () => {}, signal = null) {
    const deadline = Date.now() + timeoutMs;
    let last = { status: "loading" };
    while (Date.now() < deadline) {
      checkAborted();
      last = accountPageState(await cdp.evaluate(INSPECT_PAGE_EXPR), acc);
      checkAborted();
      if (last.status === "ready" || last.status === "login_required" || last.status === "challenge_required") {
        return last;
      }
      await sleepAbortable(700, signal);
    }
    return last;
  }

  async _uploadFiles(cdp, files, checkAborted = () => {}, signal = null) {
    if (!files || files.length === 0) return { uploaded: 0, warnings: [] };
    const warnings = [];

    await cdp.send("DOM.enable");
    await cdp.send("Page.enable");

    // 策略 1：优先检测页面上已经挂载的 input[type="file"]
    const doc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const q = await cdp.send("DOM.querySelector", {
      nodeId: doc.root.nodeId,
      selector: 'input[type="file"]'
    }).catch(() => ({ nodeId: 0 }));

    if (q?.nodeId) {
      checkAborted();
      await cdp.send("DOM.setFileInputFiles", {
        nodeId: q.nodeId,
        files
      });
      await sleepAbortable(1800, signal);
      return { uploaded: files.length, method: "direct-input", warnings };
    }

    // 策略 2：开启 FileChooser 拦截，点击页面「+ / 上传文件」按钮，静默喂入路径（不弹系统框）
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
    try {
      const chooserPromise = cdp.waitForEvent("Page.fileChooserOpened", 12000);
      const clicked = await cdp.evaluate(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const addBtn = Array.from(document.querySelectorAll('button')).find((b) => {
          if (b.offsetParent === null) return false;
          const t = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
          return /upload|add file|上传|添加文件|打开上传菜单|open upload/.test(t);
        });
        if (!addBtn) return { clicked: false, reason: "upload_button_not_found" };
        addBtn.click();
        await sleep(500);
        const menuItem = Array.from(document.querySelectorAll('[role="menuitem"], button')).find((b) => {
          if (b.offsetParent === null) return false;
          const t = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
          return /upload file|上传文件|从设备上传|upload from/.test(t);
        });
        if (menuItem) menuItem.click();
        return { clicked: true, menuClicked: Boolean(menuItem) };
      })()`);

      if (!clicked?.clicked) {
        throw new Error("未在 Gemini 页面找到上传文件按钮（网页结构可能已更新）");
      }

      const ev = await chooserPromise;
      if (ev?.backendNodeId) {
        checkAborted();
        await cdp.send("DOM.setFileInputFiles", {
          backendNodeId: ev.backendNodeId,
          files
        });
      } else {
        throw new Error("拦截到文件选择器但缺少 backendNodeId");
      }
      // 等待附件上传与预览完成（最多 15 秒，检测到进度条消失即提前结束）
      await sleepAbortable(1400, signal);
      const upDeadline = Date.now() + 14000;
      while (Date.now() < upDeadline) {
        checkAborted();
        const uploading = await cdp.evaluate(`(() => {
          const spin = Array.from(document.querySelectorAll('mat-progress-spinner, [role="progressbar"], .upload-progress, .loading-indicator')).some((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.top > 180;
          });
          return Boolean(spin);
        })()`, { awaitPromise: false, timeoutMs: 2500 }).catch(() => false);
        if (!uploading) break;
        await sleepAbortable(600, signal);
      }
      return { uploaded: files.length, method: "file-chooser-intercept", warnings };
    } finally {
      await cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
    }
  }

  async _detectTaskConsentDialog(cdp) {
    return await cdp.evaluate(`(() => {
      const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const overlays = Array.from(document.querySelectorAll('.cdk-overlay-pane, [role="dialog"], [role="alertdialog"], mat-dialog-container')).filter(vis);
      const texts = overlays.map((el) => (el.innerText || "").trim()).filter(Boolean);
      const joined = texts.join("\\n");
      const fallbackBody = (document.body?.innerText || "").slice(-1600);
      const sample = joined || fallbackBody;
      const hitZh = /将任务交给\\s*Gemini|为你量身定制任务|代表你执行操作|监督敏感任务/.test(sample);
      const hitEn = /delegate tasks to gemini|tailored to you|take action on your behalf|supervise sensitive tasks/i.test(sample);
      if (hitZh || hitEn) {
        return { detected: true, snippet: sample.slice(0, 260) };
      }
      return { detected: false };
    })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => ({ detected: false }));
  }

  async _trySelectModeAndModel(cdp, { mode, workMode = "task", modelHint = "", thinkingLevel = "", tool = "" }) {
    const warnings = [];
    let selectedModel = "";
    let actualWorkMode = workMode === "chat" ? "chat" : "task";
    let selectedThinking = "";

    // 1. 切换「对话」/「任务」分段模式（button.gem-segmented-button-action）
    const wmRes = await cdp.evaluate(`(async () => {
      const want = ${JSON.stringify(actualWorkMode)};
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const btns = Array.from(document.querySelectorAll('button.gem-segmented-button-action, [role="tab"], [role="radio"]')).filter(vis);
      const matchRe = want === "task" ? /^(任务|tasks?)$/i : /^(对话|chat)$/i;
      const target = btns.find((b) => matchRe.test((b.innerText || b.textContent || "").trim()));
      if (!target) return { ok: false, reason: "segment_not_found" };
      const isSelected = target.getAttribute("aria-selected") === "true" || target.getAttribute("aria-pressed") === "true" || target.getAttribute("aria-checked") === "true";
      if (!isSelected) {
        target.click();
        await sleep(550);
      }
      return { ok: true, switched: !isSelected, mode: want };
    })()`).catch(() => ({ ok: false }));
    if (!wmRes?.ok && wmRes?.reason === "segment_not_found") {
      // 旧版或尚未推出对话/任务分段的账号静默兼容，不报红
      actualWorkMode = "chat";
    }

    // 2. 选择模型档位（Neon / Hydrogen / Carbon / 自动）
    if (modelHint) {
      const hintLow = String(modelHint).trim().toLowerCase();
      const aliases = [hintLow];
      if (hintLow.includes("neon")) aliases.push("4 neon", "更深入的分析", "deep analysis");
      if (hintLow.includes("hydrogen")) aliases.push("4 hydrogen", "日常帮助", "everyday");
      if (hintLow.includes("carbon")) aliases.push("4 carbon", "代码和复杂工作", "coding");
      if (hintLow === "auto" || hintLow === "自动") aliases.push("自动", "auto");
      const res = await cdp.evaluate(`(async () => {
        const hints = ${JSON.stringify(Array.from(new Set(aliases)))};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const vis = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const findBtn = () => Array.from(document.querySelectorAll(
          'button[data-test-id="bard-mode-menu-button"], button[data-test-id*="bard-mode"], bard-mode-switcher button, .gds-mode-switch-button, button[aria-label*="model" i], button[aria-label*="模型"]'
        )).find(vis) || document.querySelector('button[data-test-id="bard-mode-menu-button"]');
        const btn = findBtn();
        if (!btn) return { ok: false, reason: "switcher_not_found" };
        const current = (btn.innerText || btn.textContent || "").replace(/\\s+/g, " ").trim();
        const curLow = current.toLowerCase();
        if (hints.some((h) => curLow.includes(h))) {
          return { ok: true, already: true, current };
        }
        document.querySelectorAll('.cdk-overlay-backdrop').forEach((b) => b.click());
        await sleep(120);
        btn.click();
        await sleep(500);
        const candidates = Array.from(document.querySelectorAll(
          '.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane [role="option"], [role="menuitem"], [role="menuitemradio"], [role="option"]'
        )).filter(vis);
        const isLocked = (el) => {
          if (el.disabled || el.getAttribute("aria-disabled") === "true") return true;
          const lockIcon = Array.from(el.querySelectorAll('mat-icon, [fonticon], [data-mat-icon-name]')).find((ic) => {
            const n = (ic.getAttribute("fonticon") || ic.getAttribute("data-mat-icon-name") || ic.textContent || "").toLowerCase();
            return n.includes("lock") && vis(ic);
          });
          return Boolean(lockIcon || /\\block\\b/i.test(el.innerHTML));
        };
        const opt = candidates.find((el) => {
          const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase();
          if (!text || /升级|upgrade|思考等级|thinking level/.test(text)) return false;
          return hints.some((h) => text.includes(h));
        });
        if (opt) {
          if (isLocked(opt)) {
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            document.querySelectorAll('.cdk-overlay-backdrop').forEach((b) => b.click());
            return { ok: false, reason: "option_locked", current };
          }
          opt.click();
          await sleep(450);
          const afterBtn = findBtn();
          const after = afterBtn ? (afterBtn.innerText || afterBtn.textContent || "").replace(/\\s+/g, " ").trim() : "";
          return { ok: true, picked: (opt.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 60), current: after };
        }
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        document.querySelectorAll('.cdk-overlay-backdrop').forEach((b) => b.click());
        return { ok: false, reason: "option_not_found", current };
      })()`).catch(() => ({ ok: false }));
      if (res?.ok) {
        selectedModel = String(res.current || res.picked || "").trim();
      } else {
        if (res?.current) selectedModel = String(res.current).trim();
        const isCarbon = /carbon/i.test(String(modelHint));
        const reasonTip = res?.reason === "option_locked"
          ? (isCarbon ? "（Carbon 仅 Ultra 订阅解锁，Pro 及以下锁定）" : "（当前账号未解锁该档位）")
          : "";
        warnings.push(`未能自动切换到模型「${modelHint}」${reasonTip}，已沿用当前页面模型${selectedModel ? `（${selectedModel}）` : ""}`);
      }
    }

    // 3. 「对话」模式下可选思考等级（低 / 中 / 高）；「任务」模式无思考等级选项
    const cleanThink = String(thinkingLevel || "").trim();
    if (actualWorkMode === "chat" && cleanThink) {
      const thinkAliases = [cleanThink.toLowerCase()];
      if (/^(low|低)$/i.test(cleanThink)) thinkAliases.push("低", "low");
      if (/^(medium|mid|中)$/i.test(cleanThink)) thinkAliases.push("中", "medium");
      if (/^(high|高)$/i.test(cleanThink)) thinkAliases.push("高", "high");
      const tRes = await cdp.evaluate(`(async () => {
        const hints = ${JSON.stringify(Array.from(new Set(thinkAliases)))};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const closeAll = () => {
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          document.querySelectorAll('.cdk-overlay-backdrop').forEach((b) => b.click());
        };
        const btn = Array.from(document.querySelectorAll(
          'button[data-test-id="bard-mode-menu-button"], button[data-test-id*="bard-mode"], bard-mode-switcher button, .gds-mode-switch-button'
        )).find(vis);
        if (!btn) return { ok: false, reason: "switcher_not_found" };
        closeAll();
        await sleep(120);
        btn.click();
        await sleep(500);
        const menuItems = Array.from(document.querySelectorAll(
          '.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"]'
        )).filter(vis);
        const tb = menuItems.find((e) => /思考等级|thinking level|reasoning/i.test(e.innerText || ""));
        if (!tb) {
          closeAll();
          return { ok: false, reason: "thinking_not_available" };
        }
        tb.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
        tb.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        tb.focus();
        tb.click();
        await sleep(500);
        const subItems = Array.from(document.querySelectorAll(
          '.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane [role="option"]'
        )).filter(vis);
        const hit = subItems.find((e) => {
          const first = ((e.innerText || "").split(/\\r?\\n/)[0] || "").trim().toLowerCase();
          return hints.some((h) => first === h || first.includes(h));
        });
        if (!hit) {
          closeAll();
          return { ok: false, reason: "thinking_option_not_found" };
        }
        const pickedLabel = ((hit.innerText || "").split(/\\r?\\n/)[0] || "").trim();
        hit.click();
        await sleep(350);
        closeAll();
        return { ok: true, level: pickedLabel };
      })()`).catch(() => ({ ok: false }));
      if (tRes?.ok) {
        selectedThinking = tRes.level || cleanThink;
      } else {
        warnings.push(`未能自动切换思考等级「${cleanThink}」，已沿用当前页面设置`);
      }
    }

    let activatedTool = "";
    if (requiresChatWorkMode(mode, tool)) {
      if (actualWorkMode === "task") {
        warnings.push("Gemini「任务」模式不支持网页工具，请使用「对话」模式，已按常规方式继续。");
      } else {
        const toolRes = await activateGeminiWebTool(cdp, { mode, tool });
        if (toolRes?.ok && toolRes?.activated) {
          activatedTool = toolRes.toolLabel || "";
        }
        if (Array.isArray(toolRes?.warnings) && toolRes.warnings.length) {
          warnings.push(...toolRes.warnings);
        }
      }
    }
    return { warnings, selectedModel, workMode: actualWorkMode, thinkingLevel: selectedThinking, activatedTool };
  }

  validateAskRequest({
    prompt,
    files = [],
    account = "",
    chatUrl = "",
    chatTitle = "",
    mode = "default",
    workMode = "",
    modelHint = "",
    thinkingLevel = "",
    timeoutSec = 0,
    tool = ""
  } = {}) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("prompt 不能为空");

    // 校验本地文件列表
    const resolvedFiles = [];
    if (Array.isArray(files) && files.length > 0) {
      if (files.length > MAX_FILES_PER_ASK) {
        throw new Error(`单次最多上传 ${MAX_FILES_PER_ASK} 个文件`);
      }
      for (const f of files) {
        const abs = path.resolve(String(f));
        assertSafeUploadPath(abs, { profilesDir: this.store.profilesDir });
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          throw new Error(`待上传的本地文件不存在或不是常规文件: ${abs}`);
        }
        resolvedFiles.push(abs);
      }
    }

    if (chatUrl && !isAllowedGeminiUrl(chatUrl)) {
      throw new Error("chatUrl 必须是合法的 https://gemini.google.com/... 链接");
    }

    const cfg = this.store.getConfig();
    // chatTitle 需要读取云端历史会话；若用户禁用了云端会话读取，快速失败，不启动浏览器
    if (chatTitle && cfg.allowCloudChatRead === false) {
      return { earlyResult: cloudChatDisabledResult(cfg) };
    }
    const acc = this.store.resolveAccount(account);
    if (!acc) throw new Error(`未找到账号槽位: ${account}`);

    if (acc.isGuest && (resolvedFiles.length || chatUrl || chatTitle || tool || mode !== "default")) {
      throw new Error("访客仅支持基础文字问答与简单联网查询");
    }
    let effTimeoutSec = Number(timeoutSec) > 0
      ? Number(timeoutSec)
      : (mode === "deep_research" ? cfg.deepResearchTimeoutSec : cfg.defaultTimeoutSec);
    if (!(Number(timeoutSec) > 0)) {
      if (mode === "deep_research") effTimeoutSec = Math.max(Number(effTimeoutSec) || 0, Number(cfg.deepResearchTimeoutSec) || 600);
      else if (mode === "video" || mode === "music") effTimeoutSec = Math.max(Number(effTimeoutSec) || 0, 360);
      else if (mode === "image") effTimeoutSec = Math.max(Number(effTimeoutSec) || 0, 240);
    }

    let effWorkMode = cfg.lockWorkMode === true
      ? (cfg.defaultWorkMode === "chat" ? "chat" : "task")
      : (workMode === "chat" || workMode === "task"
          ? workMode
          : inferAutoWorkMode({ prompt: cleanPrompt, files: resolvedFiles, mode, tool }));
    // 网页工具（画图/视频/音乐/Canvas 等）只能在 chat 模式下使用；若锁定为 task 则强制切回 chat
    let workModeWarnings = [];
    if (requiresChatWorkMode(mode, tool) && effWorkMode !== "chat") {
      effWorkMode = "chat";
      workModeWarnings.push("lockWorkMode 锁定的任务模式与当前网页工具（画图/视频/Canvas 等）不兼容，已自动切换为 chat 模式");
    }
    if (acc.isGuest) {
      effWorkMode = "chat";
      modelHint = "default";
    }
    const rawHint = modelHint === undefined || modelHint === null ? "" : String(modelHint).trim();
    const effModelHint = /^(default|none)$/i.test(rawHint)
      ? ""
      : (rawHint || String(cfg.defaultModelHint ?? "Neon").trim());
    const effThinkingLevel = effWorkMode === "chat"
      ? String(thinkingLevel || cfg.defaultThinkingLevel || "").trim()
      : "";
    const maxConcurrency = Math.max(1, Math.min(6, Number(cfg.maxConcurrencyPerAccount) || 2));
    const proxyKey = resolveProxyKey(acc, cfg);
    const activeCooldown = this.getRiskCooldown(proxyKey);
    if (activeCooldown) {
      const msg = `当前出口（${proxyKey === "direct" ? "系统直连/默认节点" : proxyKey}）正处于 Google 风控熔断冷却期（剩余 ${activeCooldown.remainingSec} 秒），已自动拦截本次请求防止连坐。请打开可视化窗口完成安全验证或切换独立代理，也可在「代理与风控」页手动解除冷却。`;
      return { earlyResult: {
        ok: false,
        code: "CHALLENGE_REQUIRED",
        cooldownActive: true,
        remainingSec: activeCooldown.remainingSec,
        proxyKey,
        accountId: acc.id,
        accountLabel: acc.label,
        message: msg
      } };
    }

    return {
      cleanPrompt, resolvedFiles, cfg, acc, effTimeoutSec, effWorkMode, workModeWarnings,
      effModelHint, effThinkingLevel, maxConcurrency, proxyKey
    };
  }

  async _askSingle(params = {}) {
    const validated = this.validateAskRequest(params);
    const {
      chatUrl = "", chatTitle = "", mode = "default", skipAutoStop = false,
      source = "mcp", batchId = "", tool = "", saveMediaDir = "", downloadMedia = true,
      runId: externalRunId = "", signal: externalSignal = null, initialDelayMs = 0
    } = params;
    const startedAt = Date.now();
    const runId = externalRunId || `run_${startedAt}_${Math.random().toString(16).slice(2, 6)}`;
    if (validated.earlyResult) return { ...validated.earlyResult, runId };
    const {
      cleanPrompt, resolvedFiles, cfg, acc, effTimeoutSec, effWorkMode, workModeWarnings,
      effModelHint, effThinkingLevel, maxConcurrency, proxyKey
    } = validated;

    // 将跨进程取消同步到本地信号，长错峰和排队期间也能及时退出。
    const controller = new AbortController();
    const signal = controller.signal;
    const onAbort = () => controller.abort(externalSignal.reason);
    const pollCancel = () => {
      if (!signal.aborted && this.store.isRunCancelRequested?.(runId)) controller.abort();
    };
    const checkAborted = () => {
      pollCancel();
      if (signal.aborted) throw createCancelError(signal.reason);
    };
    let cancelTimer;
    const totalSteps = resolvedFiles.length > 0 ? 7 : 6;
    const stepsLog = [];
    const warnings = [];
    if (workModeWarnings.length) warnings.push(...workModeWarnings);
    let cdp = null;
    let acquired = null;
    let lastLiveSyncAt = 0;

    const syncActive = (patch = {}) => {
      try {
        this.store.upsertActiveRun({
          runId,
          source,
          batchId,
          accountId: acc.id,
          accountLabel: acc.label,
          mode,
          workMode: patch.workMode || effWorkMode,
          thinkingLevel: patch.thinkingLevel ?? effThinkingLevel,
          modelRequested: effModelHint || "auto",
          modelDetected: patch.modelDetected || acc.detectedModel || effModelHint || "",
          targetId: acquired?.target?.id || "",
          isolatedTab: Boolean(acquired?.ephemeral),
          promptPreview: cleanPrompt.slice(0, 200),
          filesCount: resolvedFiles.length,
          step: stepsLog.length,
          totalSteps,
          startedAt,
          stepsLog: stepsLog.slice(-10),
          ...patch
        });
      } catch {}
    };

    const pushStep = (stage, detail, { ok = true, currentAction = "", modelDetected = "" } = {}) => {
      const now = Date.now();
      stepsLog.push({
        step: stepsLog.length + 1,
        stage,
        detail: String(detail || ""),
        ok,
        at: now,
        elapsedMs: now - startedAt
      });
      syncActive({
        currentStage: stage,
        currentAction: currentAction || detail,
        ...(modelDetected ? { modelDetected } : {})
      });
    };

    let sniffer = null;
    if (Date.now() - _lastCacheGcAt > 3600_000) {
      _lastCacheGcAt = Date.now();
      try {
        pruneTempCacheDir(path.join(this.store.dataDir, "paste-cache"));
      } catch {}
    }

    try {
      if (externalSignal?.aborted) onAbort();
      else externalSignal?.addEventListener("abort", onAbort, { once: true });
      checkAborted();
      if (this.store.isRunCancelRequested) {
        cancelTimer = setInterval(() => {
          try { pollCancel(); } catch {} // 读取失败时由下一次同步检查处理
        }, 500);
      }
      syncActive({ currentStage: "排队与启动", currentAction: "等待分配会话标签页..." });
      if (initialDelayMs > 0) await sleepAbortable(initialDelayMs, signal);
      checkAborted();
      const result = await this._withAccountSlot(acc.id, maxConcurrency, async () => {
        checkAborted();
        await this._enforceMinInterval(proxyKey, cfg, signal);
        checkAborted();
        const midCooldown = this.getRiskCooldown(proxyKey);
        if (midCooldown) {
          const msg = `当前出口（${proxyKey === "direct" ? "系统直连/默认节点" : proxyKey}）刚刚触发 Google 风控熔断（剩余 ${midCooldown.remainingSec} 秒），已自动中止排队任务防止连坐。`;
          pushStep("风控熔断拦截", msg, { ok: false });
          return {
            ok: false,
            code: "CHALLENGE_REQUIRED",
            cooldownActive: true,
            remainingSec: midCooldown.remainingSec,
            proxyKey,
            accountId: acc.id,
            accountLabel: acc.label,
            message: msg
          };
        }

        const targetUrl = chatUrl || GEMINI_APP_URL;
        acquired = await this._acquireWorkerTarget(acc, targetUrl, { skipAutoStop: Boolean(skipAutoStop) });
        checkAborted();
        const { target, ephemeral } = acquired;
        pushStep(
          "分配标签页",
          ephemeral ? `已新开并行临时页（${target.id.slice(0, 8)}）` : `已复用常规后台页（${target.id.slice(0, 8)}）`
        );
        cdp = new CdpClient(target.webSocketDebuggerUrl);
        await cdp.connect();
        checkAborted();
        await cdp.send("Runtime.enable");
        await cdp.send("Page.enable");
        await cdp.send("Network.enable").catch(() => {});
        sniffer = attachGeminiNetworkSniffer(cdp);
        await this._applyStealth(cdp, cfg);
        await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
        if (cfg.stealthMode === false) {
          await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false }).catch(() => {});
        }

        // 导航到新对话或指定续聊页（临时新建标签页已直接打开 targetUrl，避免多余二次跳转）
        checkAborted();
        const curUrl = await cdp.evaluate("location.href").catch(() => "");
        const jitterOn = cfg.humanJitter !== false;
        if (chatUrl) {
          if (curUrl !== chatUrl) {
            await cdp.navigate(chatUrl, 25000);
            await jitterSleep(1150, 650, jitterOn, signal);
          }
        } else if (!ephemeral || !/^https:\/\/gemini\.google\.com\/app/i.test(curUrl)) {
          // 复用主 worker 标签页时强制打开干净的 /app 避免串上下文
          await cdp.navigate(GEMINI_APP_URL, 25000);
          await jitterSleep(1150, 650, jitterOn, signal);
        } else {
          await jitterSleep(900, 500, jitterOn, signal);
        }

        const pageState = await this._waitUntilReady(cdp, 25000, acc, checkAborted, signal);
        checkAborted();
        this.store.updateAccount(acc.id, {
          ...(pageState.status === "ready" && pageState.hasLoggedInIdentity ? { detectedEmail: pageState.detectedEmail || acc.detectedEmail } : {}),
          detectedModel: pageState.detectedModel || acc.detectedModel,
          lastStatus: pageState.status || "unknown",
          lastCheckedAt: Date.now()
        });

        if (pageState.status === "login_required") {
          const msg = `账号槽位「${acc.label}」尚未登录 Google 账号。请调用 lens_open_login 或在苍蓝星瞳侧栏点击「打开登录窗口」完成手动登录后重试。`;
          pushStep("页面就绪检测", "检测到未登录 Google 账号", { ok: false });
          this.store.appendHistory({
            runId,
            source, batchId, accountId: acc.id, accountLabel: acc.label,
            detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
            mode, modelRequested: effModelHint, modelDetected: pageState.detectedModel || acc.detectedModel || "",
            isolatedTab: ephemeral, prompt: cleanPrompt, files: resolvedFiles,
            status: "login_required", error: msg, warnings, stepsLog,
            startedAt, durationMs: Date.now() - startedAt
          });
          return { ok: false, code: "LOGIN_REQUIRED", accountId: acc.id, accountLabel: acc.label, message: msg };
        }
        if (pageState.status === "challenge_required") {
          const coolSec = Number(cfg.riskCooldownSec) || 300;
          this.markRiskCooldown(proxyKey, {
            reason: pageState.url || "Google 安全验证",
            accountId: acc.id,
            accountLabel: acc.label,
            url: pageState.url || "",
            cooldownSec: coolSec
          });
          const msg = `账号槽位「${acc.label}」触发了 Google 安全验证（已自动进入 ${coolSec} 秒风控冷却防连坐），请打开可视化窗口手动完成验证或切换独立代理后重试。`;
          pushStep("页面就绪检测", `触发 Google 安全验证（${pageState.url || ""}），已熔断冷却 ${coolSec}s`, { ok: false });
          this.store.appendHistory({
            runId,
            source, batchId, accountId: acc.id, accountLabel: acc.label,
            detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
            mode, modelRequested: effModelHint, modelDetected: pageState.detectedModel || acc.detectedModel || "",
            isolatedTab: ephemeral, prompt: cleanPrompt, files: resolvedFiles,
            status: "challenge_required", error: msg, warnings, stepsLog,
            startedAt, durationMs: Date.now() - startedAt
          });
          return { ok: false, code: "CHALLENGE_REQUIRED", proxyKey, cooldownSec: coolSec, accountId: acc.id, accountLabel: acc.label, message: msg };
        }
        if (pageState.status !== "ready") {
          throw new Error(`Gemini 页面未就绪（status=${pageState.status}, url=${pageState.url}）`);
        }
        pushStep(
          "页面就绪",
          `输入框已就绪${pageState.detectedModel ? ` · 当前模型 ${pageState.detectedModel}` : ""}`,
          { modelDetected: pageState.detectedModel || acc.detectedModel || "" }
        );

        // 按标题定位云端历史会话并续聊（仅在未指定 chatUrl 时生效）
        if (!chatUrl && chatTitle) {
          const cloudDisabled = cloudChatDisabledResult(cfg);
          if (cloudDisabled) {
            warnings.push(cloudDisabled.message);
            return { ...cloudDisabled, accountId: acc.id, accountLabel: acc.label, chatTitle, warnings, stepsLog, status: "error" };
          }
          checkAborted();
          const list = await listWebConversations(cdp, { query: "", limit: 100, scrollAll: true });
          const { match, candidates } = matchConversationByTitle(
            filterHiddenConversations(list.conversations, cfg.hiddenChatKeywords), chatTitle
          );
          if (!match) {
            const msg = `未在当前账号云端历史会话中找到匹配「${chatTitle}」的会话`;
            pushStep("定位历史会话", msg, { ok: false });
            this.store.appendHistory({
              runId,
              source, batchId, accountId: acc.id, accountLabel: acc.label,
              detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
              mode, modelRequested: effModelHint, modelDetected: pageState.detectedModel || acc.detectedModel || "",
              isolatedTab: ephemeral, prompt: cleanPrompt, files: resolvedFiles,
              status: "error", error: msg, warnings, stepsLog,
              startedAt, durationMs: Date.now() - startedAt
            });
            return {
              ok: false, code: "CHAT_NOT_FOUND", accountId: acc.id, accountLabel: acc.label,
              chatTitle, message: msg, candidates: candidates.slice(0, 10)
            };
          }
          chatUrl = match.url;
          warnings.push(`已按标题「${chatTitle}」定位云端历史会话「${match.title}」并续聊`);
          pushStep("定位历史会话", `匹配「${match.title}」${match.pinned ? "（置顶）" : ""}`, {
            ok: true, matchedChatTitle: match.title, chatUrl: match.url
          });
          checkAborted();
          await cdp.navigate(match.url, 25000);
          await jitterSleep(1150, 650, jitterOn, signal);
          const st2 = await this._waitUntilReady(cdp, 25000, acc, checkAborted, signal);
          if (st2.status !== "ready") throw new Error(`目标历史会话页面未就绪（status=${st2.status}, url=${st2.url}）`);
        }

        // 选工作模式（对话/任务）、模型档位与思考等级
        checkAborted();
        const modeSel = acc.isGuest ? { workMode: "chat", warnings: [] } : await this._trySelectModeAndModel(cdp, {
          mode,
          workMode: effWorkMode,
          modelHint: effModelHint,
          thinkingLevel: effThinkingLevel,
          tool
        });
        checkAborted();
        const actualWorkMode = modeSel.workMode || effWorkMode;
        const actualThinking = modeSel.thinkingLevel || "";
        const activatedTool = modeSel.activatedTool || "";
        if (modeSel.warnings?.length) warnings.push(...modeSel.warnings);
        if (modeSel.selectedModel) {
          pageState.detectedModel = modeSel.selectedModel;
          this.store.updateAccount(acc.id, { detectedModel: modeSel.selectedModel });
        }
        const wmText = actualWorkMode === "task" ? "任务模式" : "对话模式";
        const thinkText = actualThinking ? ` · 思考等级 ${actualThinking}` : "";
        const drText = mode !== "default" ? ` · ${activatedTool || mode}` : "";
        pushStep(
          "档位与模式",
          `${wmText}${drText} · 目标 ${effModelHint || "默认"} → 实际 ${pageState.detectedModel || acc.detectedModel || "默认"}${thinkText}`,
          { ok: modeSel.warnings.length === 0, modelDetected: pageState.detectedModel || acc.detectedModel || "", workMode: actualWorkMode, thinkingLevel: actualThinking }
        );

        // 静默上传本地文件
        if (resolvedFiles.length > 0) {
          checkAborted();
          const up = await this._uploadFiles(cdp, resolvedFiles, checkAborted, signal);
          if (up.warnings?.length) warnings.push(...up.warnings);
          pushStep("上传附件", `已静默上传 ${resolvedFiles.length} 个文件（${resolvedFiles.map((f) => path.basename(f)).join("、")}）`, {
            ok: !(up.warnings?.length)
          });
        }

        // 记录发送前的回复数
        checkAborted();
        const before = await cdp.evaluate(EXTRACT_RESPONSES_EXPR);
        const beforeCount = Number(before?.count) || 0;
        const beforeText = String(before?.text || "");
        // 等待和落盘使用同一份已存在的媒体列表，避免把历史图片当作本轮结果。
        const beforeMediaSnap = await extractMediaAndCanvas(cdp);
        const oldSrcs = new Set([
          ...(beforeMediaSnap?.images || []), ...(beforeMediaSnap?.videos || []), ...(beforeMediaSnap?.audios || [])
        ].map(item => item.src).filter(Boolean));

        // 聚焦输入框并注入完整文本
        checkAborted();
        const focused = await cdp.evaluate(`(() => {
          const sels = [
            'rich-textarea [contenteditable="true"]',
            'div.ql-editor[contenteditable="true"]',
            '[role="textbox"][contenteditable="true"]',
            'textarea[aria-label]'
          ];
          for (const sel of sels) {
            const el = document.querySelector(sel);
            if (el && el.offsetParent !== null) {
              el.focus();
              return true;
            }
          }
          return false;
        })()`);
        if (!focused) throw new Error("未能聚焦 Gemini 聊天输入框");

        checkAborted();
        await cdp.insertText(cleanPrompt);
        await jitterSleep(380, 420, jitterOn, signal);

        // 等待发送按钮就绪（有附件上传时按钮可能短暂处于 disabled 状态，最多等 12 秒）
        let sent = false;
        const sendReadyDeadline = Date.now() + (resolvedFiles.length > 0 ? 12000 : 3000);
        while (Date.now() < sendReadyDeadline) {
          checkAborted();
          sent = await cdp.evaluate(`(() => {
            const vis = (b) => { if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const btns = Array.from(document.querySelectorAll('button')).filter(vis);
            const sendBtn = btns.find((b) => {
              if (b.disabled || b.getAttribute("aria-disabled") === "true") return false;
              const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.className || "")).toLowerCase();
              return /send message|send|发送|submit/.test(lbl) && !/stop|停止/.test(lbl);
            });
            if (sendBtn) {
              sendBtn.click();
              return true;
            }
            return false;
          })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => false);
          if (sent) break;
          await sleepAbortable(400, signal);
        }
        if (!sent) {
          checkAborted();
          await cdp.pressEnter();
        }
        pushStep("发送指令", `已发送 ${cleanPrompt.length} 字提问，等待 Gemini 思考与输出...`);

        // 检测是否触发了「将任务交给 Gemini」首次使用授权弹窗（绝不自动代点同意条款，立即提示用户手动确认）
        await sleepAbortable(1400, signal);
        checkAborted();
        const consentAfterSend = await this._detectTaskConsentDialog(cdp);
        if (consentAfterSend?.detected) {
          this.store.updateAccount(acc.id, { taskConsentStatus: "required" });
          const msg = `账号槽位「${acc.label}」首次使用「任务」模式前，Google 要求手动确认「将任务交给 Gemini」免责弹窗。请打开登录窗/原网页，切到「任务」发任意一句并亲手点一次「继续」即可永久解锁；或先改用「对话」模式。`;
          pushStep("需手动授权任务模式", msg, { ok: false });
          this.store.appendHistory({
            runId,
            source, batchId, accountId: acc.id, accountLabel: acc.label,
            detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
            mode, workMode: actualWorkMode, thinkingLevel: actualThinking,
            modelRequested: effModelHint, modelDetected: pageState.detectedModel || acc.detectedModel || "",
            isolatedTab: Boolean(acquired?.ephemeral), prompt: cleanPrompt, files: resolvedFiles,
            status: "consent_required", error: msg, warnings, stepsLog,
            startedAt, durationMs: Date.now() - startedAt
          });
          return { ok: false, code: "CONSENT_REQUIRED", accountId: acc.id, accountLabel: acc.label, message: msg };
        }

        // 轮询等待回答生成完毕
        const deadline = Date.now() + effTimeoutSec * 1000;
        let lastText = "";
        let lastTextChangedAt = Date.now();
        let stableTicks = 0;
        let actionBarStableTicks = 0;
        let finalSnap = null;
        let researchClicked = false;

        while (Date.now() < deadline) {
          checkAborted();
          await sleepAbortable(1200, signal);
          checkAborted();
          const snap = await cdp.evaluate(EXTRACT_RESPONSES_EXPR);
          checkAborted();
          const curHref = await cdp.evaluate("location.href").catch(() => "");
          if (/^https?:\/\/[^/]*accounts\.google\.com/i.test(curHref)) {
            const msg = "生成期间账号跳转到登录页，请手动重新登录后重试。";
            pushStep("登录态失效", msg, { ok: false });
            this.store.appendHistory({
              runId,
              source, batchId, accountId: acc.id, accountLabel: acc.label,
              detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
              mode, workMode: actualWorkMode, thinkingLevel: actualThinking,
              modelRequested: effModelHint, modelDetected: pageState.detectedModel || acc.detectedModel || "",
              isolatedTab: Boolean(acquired?.ephemeral), prompt: cleanPrompt, files: resolvedFiles,
              status: "login_required", error: msg, warnings, stepsLog,
              startedAt, durationMs: Date.now() - startedAt
            });
            return {
              ok: false,
              code: "LOGIN_REQUIRED",
              accountId: acc.id,
              accountLabel: acc.label,
              message: msg
            };
          }
          if (/^https?:\/\/[^/]*google\.com\/sorry(\/|$)/i.test(curHref)) {
            const coolSec = Number(cfg.riskCooldownSec) || 300;
            this.markRiskCooldown(proxyKey, {
              reason: curHref,
              accountId: acc.id,
              accountLabel: acc.label,
              url: curHref,
              cooldownSec: coolSec
            });
            const msg = `生成期间触发 Google 安全验证（/sorry），已进入 ${coolSec} 秒风控熔断冷却。`;
            pushStep("中途触发风控", msg, { ok: false });
            this.store.appendHistory({
              runId,
              source, batchId, accountId: acc.id, accountLabel: acc.label,
              detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
              mode, workMode: actualWorkMode, thinkingLevel: actualThinking,
              modelRequested: effModelHint, modelDetected: pageState.detectedModel || acc.detectedModel || "",
              isolatedTab: Boolean(acquired?.ephemeral), prompt: cleanPrompt, files: resolvedFiles,
              status: "challenge_required", error: msg, warnings, stepsLog,
              startedAt, durationMs: Date.now() - startedAt
            });
            return {
              ok: false,
              code: "CHALLENGE_REQUIRED",
              proxyKey,
              cooldownSec: coolSec,
              accountId: acc.id,
              accountLabel: acc.label,
              message: msg
            };
          }

          // Deep Research 二次确认计划按钮
          if (mode === "deep_research" && snap.hasStartResearchBtn && !researchClicked) {
            researchClicked = true;
            checkAborted();
            await cdp.evaluate(`(() => {
              const b = Array.from(document.querySelectorAll('button')).find((el) => {
                if (el.offsetParent === null) return false;
                const t = ((el.innerText || "") + " " + (el.getAttribute("aria-label") || "")).trim();
                return /start research|开始研究|确认研究计划/i.test(t);
              });
              if (b) b.click();
            })()`).catch(() => {});
            pushStep("确认研究计划", "已自动确认 Deep Research 研究计划，等待深度报告生成...");
            stableTicks = 0;
            continue;
          }

          checkAborted();
          const mediaSnap = await extractMediaAndCanvas(cdp);
          const mediaCount =
            (mediaSnap.images?.length || 0) + (mediaSnap.videos?.length || 0) + (mediaSnap.audios?.length || 0);
          const hasMedia = mediaCount > 0 || Boolean(mediaSnap.canvas?.content);
          const isMediaMode = mode === "image" || mode === "video" || mode === "music";
          // 空回复占位符或旧图消失都不能作为新媒体完成的信号。
          const hasNewMedia = [mediaSnap.images, mediaSnap.videos, mediaSnap.audios]
            .some(items => items?.some(item => item.src && !oldSrcs.has(item.src)));
          const hasNewCanvas = Boolean(mediaSnap.canvas?.content && mediaSnap.canvas.content !== beforeMediaSnap?.canvas?.content);

          const hasNewResponse =
            snap.count > beforeCount ||
            (snap.count > 0 && snap.text && snap.text !== beforeText) ||
            hasNewMedia || hasNewCanvas;

          if (!hasNewResponse && !snap.generating && Date.now() - startedAt < 25000) {
            const lateConsent = await this._detectTaskConsentDialog(cdp);
            if (lateConsent?.detected) {
              this.store.updateAccount(acc.id, { taskConsentStatus: "required" });
              const msg = `账号槽位「${acc.label}」首次使用「任务」模式前，Google 要求手动确认「将任务交给 Gemini」免责弹窗。请打开登录窗/原网页，切到「任务」发任意一句并亲手点一次「继续」即可永久解锁；或先改用「对话」模式。`;
              pushStep("需手动授权任务模式", msg, { ok: false });
              this.store.appendHistory({
                runId,
                source, batchId, accountId: acc.id, accountLabel: acc.label,
                detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
                mode, workMode: actualWorkMode, thinkingLevel: actualThinking,
                modelRequested: effModelHint, modelDetected: pageState.detectedModel || acc.detectedModel || "",
                isolatedTab: Boolean(acquired?.ephemeral), prompt: cleanPrompt, files: resolvedFiles,
                status: "consent_required", error: msg, warnings, stepsLog,
                startedAt, durationMs: Date.now() - startedAt
              });
              return { ok: false, code: "CONSENT_REQUIRED", accountId: acc.id, accountLabel: acc.label, message: msg };
            }
          }

          const hasCanvas = Boolean(mediaSnap?.canvas?.content);
          const hasOutput = Boolean(snap.text || hasMedia || hasCanvas);
          // Gemini 明确用文字回复/拒画且已停止生成 18 秒，不再死等媒体
          const mediaRefusedByText =
            isMediaMode && !snap.generating && snap.hasActionBar && !mediaSnap.mediaLoading &&
            snap.text.length >= 20 && Date.now() - lastTextChangedAt >= 18000;
          const mediaStillGenerating = isMediaMode && !mediaRefusedByText && (mediaSnap.mediaLoading || !hasNewMedia);
          if (hasNewResponse && hasOutput) {
            if (Date.now() - lastLiveSyncAt > 1800) {
              lastLiveSyncAt = Date.now();
              syncActive({
                currentStage: "生成回复中",
                currentAction: `正在接收输出（已生成 ${snap.text.length} 字${hasMedia ? " · 含媒体产物" : ""}${hasCanvas ? " · 含 Canvas" : ""}${snap.sources?.length ? ` · ${snap.sources.length} 条来源` : ""}）`,
                outputChars: snap.text.length,
                livePreview: snap.text.slice(-180)
              });
            }
            const outputSig = `${snap.text}::m${mediaSnap.images?.length || 0}-${mediaSnap.videos?.length || 0}-${mediaSnap.audios?.length || 0}::c${mediaSnap.canvas?.content?.length || 0}`;
            if (outputSig === lastText) {
              if (!snap.generating && !mediaStillGenerating) {
                stableTicks += 1;
                if (stableTicks >= 2) {
                  finalSnap = snap;
                  break;
                }
              } else {
                stableTicks = 0;
              }
              // 正向完成信号兜底：无停止按钮且最后一条回复已渲染出复制/点赞操作栏，稳定 3 轮即结束（防隐藏 spinner 假卡死）
              if (!snap.hasStopBtn && snap.hasActionBar && !mediaStillGenerating) {
                actionBarStableTicks += 1;
                if (actionBarStableTicks >= 3) {
                  finalSnap = snap;
                  break;
                }
              } else {
                actionBarStableTicks = 0;
              }
              // 文本长时静止兜底：非 Deep Research 模式下无停止按钮且正文连续 15 秒一字未变，直接回收结果
              if (
                mode !== "deep_research" &&
                !mediaStillGenerating &&
                !snap.hasStopBtn &&
                (snap.text.length >= 20 || hasMedia || hasCanvas) &&
                Date.now() - lastTextChangedAt >= 15000
              ) {
                finalSnap = snap;
                break;
              }
            } else {
              stableTicks = 0;
              actionBarStableTicks = 0;
              lastText = outputSig;
              lastTextChangedAt = Date.now();
            }
          }
        }

        checkAborted();
        // 回收最新一轮的多媒体与 Canvas 产物
        let mediaResult = null;
        let canvasResult = null;
        let finalMedia = null;
        try {
          finalMedia = await extractMediaAndCanvas(cdp);
        } catch { finalMedia = null; }
        // 续聊时剔除发送前就已存在的旧媒体，避免重复落盘历史产物
        if (finalMedia) {
          finalMedia = {
            ...finalMedia,
            images: (finalMedia.images || []).filter((i) => !oldSrcs.has(i?.src || "")),
            videos: (finalMedia.videos || []).filter((v) => !oldSrcs.has(v?.src || "")),
            audios: (finalMedia.audios || []).filter((a) => !oldSrcs.has(a?.src || ""))
          };
        }
        const mediaCountFinal =
          (finalMedia?.images?.length || 0) + (finalMedia?.videos?.length || 0) + (finalMedia?.audios?.length || 0);
        if (finalMedia) {
          mediaResult = {
            images: finalMedia.images || [],
            videos: finalMedia.videos || [],
            audios: finalMedia.audios || [],
            savedFiles: [],
            downloadErrors: []
          };
          if (finalMedia.canvas?.content) {
            canvasResult = { title: finalMedia.canvas.title || "", content: finalMedia.canvas.content };
          }
          if (downloadMedia !== false && mediaCountFinal > 0) {
            const dir = saveMediaDir || path.join(this.store.dataDir, "media", new Date().toISOString().slice(0, 10).replace(/-/g, ""));
            checkAborted();
            const dl = await downloadMediaAssets(cdp, { media: finalMedia, outputDir: dir, prefix: "gemini" });
            checkAborted();
            mediaResult.savedFiles = dl.savedFiles;
            mediaResult.downloadErrors = dl.errors;
            if (dl.savedFiles.length) {
              pushStep("媒体落盘", `已保存 ${dl.savedFiles.length} 个媒体文件到 ${dir}`);
            }
            if (dl.errors.length) {
              warnings.push(`${dl.errors.length} 个媒体文件下载失败`);
            }
          }
        }
        if (canvasResult?.content) {
          pushStep("Canvas 产物", `已提取 Canvas 面板内容（${canvasResult.content.length} 字）`);
        }

        if (!finalSnap) {
          const fallbackSnap = await cdp.evaluate(EXTRACT_RESPONSES_EXPR).catch(() => null);
          if (fallbackSnap && ((fallbackSnap.text && fallbackSnap.text !== beforeText) || mediaCountFinal > 0 || canvasResult?.content)) {
            warnings.push(`达到超时阈值 (${effTimeoutSec}s)，返回当前已生成的最新内容`);
            finalSnap = fallbackSnap;
          } else {
            throw new Error(`等待 Gemini 回复超时 (${effTimeoutSec}s)`);
          }
        }

        checkAborted();
        const durationMs = Date.now() - startedAt;
        if (actualWorkMode === "task") {
          this.store.updateAccount(acc.id, { taskConsentStatus: "accepted" });
        }
        pushStep(
          "回收结论",
          `生成完毕：共 ${finalSnap.text.length} 字${finalSnap.sources?.length ? ` · ${finalSnap.sources.length} 条引用来源` : ""}`
        );
        const networkDiagnostics = sniffer ? sniffer.getSummary() : null;
        if (networkDiagnostics?.rateLimited) {
          warnings.push("CDP 网络层检测到 Gemini 接口返回 HTTP 429（请求限流），已触发同出口短时熔断保护。");
          this.markRiskCooldown(proxyKey, {
            reason: "HTTP 429 请求限流",
            accountId: acc.id,
            accountLabel: acc.label,
            cooldownSec: Math.min(Number(cfg.riskCooldownSec) || 300, 180)
          });
        }
        if (networkDiagnostics?.authError) {
          warnings.push("CDP 网络层检测到 Gemini 接口返回 HTTP 401/403（鉴权异常，建议重新登录）。");
        }

        let finalAnswer = finalSnap.text;
        if (!finalAnswer && (mediaResult?.savedFiles?.length || canvasResult?.content)) {
          const parts = [];
          if (mediaResult?.savedFiles?.length) parts.push(`已生成并保存 ${mediaResult.savedFiles.length} 个媒体文件`);
          if (canvasResult?.content) parts.push("已生成 Canvas 内容");
          finalAnswer = `[Gemini 已返回非文本产物] ${parts.join("；")}。详见返回值中的 media / canvas 字段。`;
        }
        const record = this.store.appendHistory({
          runId,
          source,
          batchId,
          accountId: acc.id,
          accountLabel: acc.label,
          detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
          chatUrl: finalSnap.url || "",
          mode,
          workMode: actualWorkMode,
          thinkingLevel: actualThinking,
          modelRequested: effModelHint,
          modelDetected: pageState.detectedModel || acc.detectedModel,
          isolatedTab: Boolean(acquired?.ephemeral),
          prompt: cleanPrompt,
          files: resolvedFiles,
          status: "ok",
          warnings,
          stepsLog,
          startedAt,
          durationMs,
          answer: finalAnswer,
          sources: finalSnap.sources || []
        });
        return {
          ok: true,
          historyId: record.id,
          accountId: acc.id,
          accountLabel: acc.label,
          detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
          workMode: actualWorkMode,
          thinkingLevel: actualThinking,
          modelDetected: pageState.detectedModel || acc.detectedModel || "",
          chatUrl: finalSnap.url || "",
          isolatedTab: Boolean(acquired?.ephemeral),
          uploadedFiles: resolvedFiles.map((f) => path.basename(f)),
          durationMs,
          warnings,
          ...(networkDiagnostics ? { networkDiagnostics } : {}),
          sources: finalSnap.sources || [],
          ...(activatedTool ? { activatedTool } : {}),
          ...(mediaResult ? { media: mediaResult } : {}),
          ...(canvasResult ? { canvas: canvasResult } : {}),
          answer: finalAnswer
        };
      }, signal);
      return { ...result, runId };
    } catch (err) {
      const cancelled = err?.code === "CANCELLED" || signal.aborted;
      const msg = cancelled
        ? (err?.code === "CANCELLED" ? err.message || "任务已主动中止" : createCancelError(signal.reason).message)
        : err?.message || String(err);
      if (cancelled) {
        if (cdp) await stopGeneration(cdp);
        pushStep("已中止", "任务已被主动取消", { ok: false });
      } else {
        pushStep("执行失败", msg, { ok: false });
      }
      this.store.appendHistory({
        runId,
        source,
        batchId,
        accountId: acc.id,
        accountLabel: acc.label,
        detectedEmail: acc.detectedEmail || "",
        mode,
        workMode: effWorkMode,
        thinkingLevel: effThinkingLevel,
        modelRequested: effModelHint,
        modelDetected: acc.detectedModel || "",
        isolatedTab: Boolean(acquired?.ephemeral),
        prompt: cleanPrompt,
        files: resolvedFiles,
        status: cancelled ? "cancelled" : "error",
        error: msg,
        warnings,
        stepsLog,
        startedAt,
        durationMs: Date.now() - startedAt
      });
      return {
        ok: false,
        runId,
        ...(cancelled ? { code: "CANCELLED", status: "cancelled" } : { code: "EXECUTION_ERROR" }),
        accountId: acc.id,
        accountLabel: acc.label,
        message: msg
      };
    } finally {
      clearInterval(cancelTimer);
      externalSignal?.removeEventListener("abort", onAbort);
      try { sniffer?.detach(); } catch {}
      try { cdp?.close(); } catch {}
      try { this.store.removeActiveRun(runId); } catch {}
      if (acquired?.target?.id) {
        this._busyTargetIds.delete(acquired.target.id);
        if (acquired.ephemeral) {
          try { await this.browser.closeTarget(acc.port, acquired.target.id); } catch {}
        }
      }
    }
  }

  // 列出当前/指定账号在网页端的全部云端历史会话
  async listWebChats({ account = "", query = "", limit = 100, scrollAll = true } = {}) {
    const cfg = this.store.getConfig();
    const disabled = cloudChatDisabledResult(cfg);
    if (disabled) return disabled;
    const acc = this.store.resolveAccount(account);
    if (!acc) throw new Error(`未找到账号槽位: ${account}`);
    const proxyKey = resolveProxyKey(acc, cfg);
    const cooldown = this.getRiskCooldown(proxyKey);
    if (cooldown) {
      const msg = `当前出口（${proxyKey === "direct" ? "系统直连/默认节点" : proxyKey}）处于 Google 风控冷却中（剩余 ${cooldown.remainingSec} 秒），已拒绝列出云端会话。`;
      return { ok: false, code: "CHALLENGE_REQUIRED", cooldownActive: true, remainingSec: cooldown.remainingSec, proxyKey, accountId: acc.id, accountLabel: acc.label, message: msg };
    }
    await this._withLaunchLock(acc.id, () => this.browser.ensureRunning(acc.id, { url: GEMINI_APP_URL }));
    const created = await this.browser.createIsolatedWorkerTarget(acc.port, GEMINI_APP_URL).catch(() => null);
    if (!created) throw new Error("无法创建临时后台标签页");
    const cdp = new CdpClient(created.wsUrl || created.webSocketDebuggerUrl || created.url);
    try {
      await cdp.connect();
      await cdp.send("Page.enable").catch(() => {});
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
      await this._applyStealth(cdp, cfg);
      const st = await this._waitUntilReady(cdp, 25000, acc);
      if (st.status === "login_required") {
        return { ok: false, code: "LOGIN_REQUIRED", accountId: acc.id, accountLabel: acc.label, message: "账号未登录 Google" };
      }
      if (st.status === "challenge_required") {
        const coolSec = Number(cfg.riskCooldownSec) || 300;
        this.markRiskCooldown(proxyKey, { reason: st.url || "Google 安全验证", accountId: acc.id, accountLabel: acc.label, url: st.url || "", cooldownSec: coolSec });
        const msg = `账号槽位「${acc.label}」触发了 Google 安全验证（已自动进入 ${coolSec} 秒风控冷却防连坐），请稍后重试。`;
        return { ok: false, code: "CHALLENGE_REQUIRED", proxyKey, cooldownSec: coolSec, accountId: acc.id, accountLabel: acc.label, message: msg };
      }
      if (st.status !== "ready") throw new Error(`Gemini 页面未就绪（status=${st.status}）`);
      const list = await listWebConversations(cdp, { query, limit, scrollAll });
      // 先过滤敏感会话再做 limit 截断；total/matched 均基于过滤后结果，绝不泄露隐藏会话数量
      let conversations = filterHiddenConversations(list.conversations, cfg.hiddenChatKeywords);
      conversations = conversations.slice(0, Math.max(0, Number(limit) || 100));
      return {
        ok: true, accountId: acc.id, accountLabel: acc.label,
        detectedEmail: st.detectedEmail || acc.detectedEmail || "",
        total: conversations.length, matched: conversations.length, conversations
      };
    } finally {
      try { cdp.close(); } catch {}
      await this.browser.closeTarget(acc.port, created.targetId || created.target?.id || created.id).catch(() => {});
    }
  }

  // 读取网页端任意历史会话的聊天记录（支持 chatUrl 或 chatTitle 模糊定位）
  async readWebChat({ account = "", chatUrl = "", chatTitle = "", maxMessages = 30 } = {}) {
    const cfg = this.store.getConfig();
    const disabled = cloudChatDisabledResult(cfg);
    if (disabled) return disabled;
    const acc = this.store.resolveAccount(account);
    if (!acc) throw new Error(`未找到账号槽位: ${account}`);
    const proxyKey = resolveProxyKey(acc, cfg);
    const cooldown = this.getRiskCooldown(proxyKey);
    if (cooldown) {
      const msg = `当前出口（${proxyKey === "direct" ? "系统直连/默认节点" : proxyKey}）处于 Google 风控冷却中（剩余 ${cooldown.remainingSec} 秒），已拒绝读取云端会话。`;
      return { ok: false, code: "CHALLENGE_REQUIRED", cooldownActive: true, remainingSec: cooldown.remainingSec, proxyKey, accountId: acc.id, accountLabel: acc.label, message: msg };
    }
    await this._withLaunchLock(acc.id, () => this.browser.ensureRunning(acc.id, { url: GEMINI_APP_URL }));
    const created = await this.browser.createIsolatedWorkerTarget(acc.port, GEMINI_APP_URL).catch(() => null);
    if (!created) throw new Error("无法创建临时后台标签页");
    const cdp = new CdpClient(created.wsUrl || created.webSocketDebuggerUrl || created.url);
    try {
      await cdp.connect();
      await cdp.send("Page.enable").catch(() => {});
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
      await this._applyStealth(cdp, cfg);
      const st = await this._waitUntilReady(cdp, 25000, acc);
      if (st.status === "login_required") {
        return { ok: false, code: "LOGIN_REQUIRED", accountId: acc.id, accountLabel: acc.label, message: "账号未登录 Google" };
      }
      if (st.status === "challenge_required") {
        const coolSec = Number(cfg.riskCooldownSec) || 300;
        this.markRiskCooldown(proxyKey, { reason: st.url || "Google 安全验证", accountId: acc.id, accountLabel: acc.label, url: st.url || "", cooldownSec: coolSec });
        const msg = `账号槽位「${acc.label}」触发了 Google 安全验证（已自动进入 ${coolSec} 秒风控冷却防连坐），请稍后重试。`;
        return { ok: false, code: "CHALLENGE_REQUIRED", proxyKey, cooldownSec: coolSec, accountId: acc.id, accountLabel: acc.label, message: msg };
      }
      if (st.status !== "ready") throw new Error(`Gemini 页面未就绪（status=${st.status}）`);
      let targetUrl = String(chatUrl || "").trim();
      if (!targetUrl && chatTitle) {
        const list = await listWebConversations(cdp, { query: "", limit: 100, scrollAll: true });
        const { match, candidates } = matchConversationByTitle(
          filterHiddenConversations(list.conversations, cfg.hiddenChatKeywords), chatTitle
        );
        if (!match) {
          return {
            ok: false, code: "CHAT_NOT_FOUND", accountId: acc.id, accountLabel: acc.label, chatTitle,
            message: `未在当前账号云端历史会话中找到匹配「${chatTitle}」的会话`,
            candidates: candidates.slice(0, 10)
          };
        }
        targetUrl = match.url;
      }
      if (!targetUrl) throw new Error("必须提供 chatUrl 或 chatTitle 之一");
      if (!isAllowedGeminiUrl(targetUrl)) throw new Error("chatUrl 必须是合法的 https://gemini.google.com/... 链接");
      await cdp.navigate(targetUrl, 25000);
      await new Promise((r) => setTimeout(r, 1150));
      const res = await readWebConversationMessages(cdp, { maxMessages });
      // 打开后若实际标题命中隐私隐藏词，同样拒绝返回内容
      if (filterHiddenConversations([{ title: res.title }], cfg.hiddenChatKeywords).length === 0) {
        return {
          ok: false, code: "CHAT_HIDDEN", accountId: acc.id, accountLabel: acc.label,
          message: "该会话标题命中隐私隐藏关键词（hiddenChatKeywords），已拒绝读取"
        };
      }
      return { ok: true, accountId: acc.id, accountLabel: acc.label, ...res };
    } finally {
      try { cdp.close(); } catch {}
      await this.browser.closeTarget(acc.port, created.targetId || created.target?.id || created.id).catch(() => {});
    }
  }

  _looksRateLimited(res) {
    if (!res) return true;
    if (res.networkDiagnostics?.rateLimited) return true;
    if (!res.ok) {
      return ["EXECUTION_ERROR", "LOGIN_REQUIRED", "CHALLENGE_REQUIRED"].includes(res.code);
    }
    const ans = String(res.answer || "");
    return ans.length < 240 && /(达到上限|已达上限|稍后再试|rate limit|too many requests|try again later|quota exceeded)/i.test(ans);
  }

  async ask(params = {}) {
    const cfg = this.store.getConfig();
    const first = await this._askSingle(params);
    if (first.code === "CANCELLED" || params.signal?.aborted) return first;
    if (first.accountId === "guest" || !cfg.enableFailoverSwitch || params.chatUrl || params.chatTitle || !this._looksRateLimited(first)) {
      return first;
    }

    const tried = new Set([first.accountId].filter(Boolean));
    const firstAcc = cfg.accounts.find((a) => a.id === first.accountId);
    const firstProxyKey = first.proxyKey || resolveProxyKey(firstAcc, cfg);
    const isIpChallenge = first.code === "CHALLENGE_REQUIRED" && cfg.failoverRequireDistinctProxy !== false;
    const candidates = cfg.accounts.filter((a) => {
      if (tried.has(a.id) || a.lastStatus !== "ready") return false;
      if (isIpChallenge && resolveProxyKey(a, cfg) === firstProxyKey) {
        return false;
      }
      return true;
    });
    if (!candidates.length) return first;

    const failoverHistory = [{ accountId: first.accountId, reason: first.message || first.code || "rate_limited" }];
    for (const nextAcc of candidates) {
      const retry = await this._askSingle({
        ...params,
        initialDelayMs: 0,
        account: nextAcc.id,
        skipAutoStop: Boolean(params.skipAutoStop || cfg.enableParallelBatch)
      });
      if (retry.code === "CANCELLED" || params.signal?.aborted) return retry;
      if (retry.ok && !this._looksRateLimited(retry)) {
        if (retry.historyId) {
          this.store.patchHistoryItem(retry.historyId, { failoverFrom: first.accountId, failoverHistory });
        }
        return { ...retry, failoverFrom: first.accountId, failoverHistory };
      }
      failoverHistory.push({ accountId: nextAcc.id, reason: retry.message || retry.code || "rate_limited" });
    }
    return { ...first, failoverHistory };
  }

  prepareBatchTasks(tasks = [], { multiAccount = false } = {}) {
    const cfg = this.store.getConfig();
    if (cfg.enableParallelBatch === false) {
      return {
        ok: false,
        code: "PARALLEL_DISABLED",
        message: "并行多会话派发已在设置中关闭。如需启用，请在苍蓝星瞳侧栏「引擎设置」中勾选开启「允许并行多会话派发」。"
      };
    }
    if (!Array.isArray(tasks) || tasks.length === 0) {
      throw new Error("tasks 必须是非空数组");
    }
    const maxTasks = Math.min(tasks.length, 6);
    const slice = tasks.slice(0, maxTasks);
    const activeAcc = this.store.resolveAccount("") || cfg.accounts[0];
    const readyPool = cfg.accounts.filter((a) => a.lastStatus === "ready");
    const pool = readyPool.length ? readyPool : cfg.accounts;

    // 默认在当前激活账号下通过独立后台标签页真并行（无需多账号、不额外开多个 Chrome）；
    // 若任务显式指定了 account 或开启 multiAccount=true，则按指定/多账号池分发。
    const batchId = `batch_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;
    const baseStaggerMs = Math.max(0, Math.min(15000, Number(cfg.batchStaggerMs ?? 3000)));
    const jitterOn = cfg.humanJitter !== false;
    const prepared = slice.map((t, idx) => {
      const assignedAcc = t.account
        ? t.account
        : (multiAccount && pool.length > 1 ? pool[idx % pool.length]?.id : activeAcc?.id) || "";
      const jitter = idx > 0 && jitterOn && baseStaggerMs > 0
        ? Math.floor(Math.random() * Math.round(baseStaggerMs * 0.35)) : 0;
      return {
        index: idx, requestedAccount: assignedAcc, staggerMs: idx * baseStaggerMs + jitter,
        params: {
          runId: t.runId || "",
          signal: t.signal || null,
          prompt: t.prompt,
          files: Array.isArray(t.files) ? t.files : [],
          account: assignedAcc,
          chatUrl: t.chatUrl || "",
          mode: t.mode || "default",
          workMode: t.workMode || "",
          modelHint: t.modelHint || "",
          thinkingLevel: t.thinkingLevel || "",
          timeoutSec: Number(t.timeoutSec) || 0,
          skipAutoStop: true,
          source: "mcp-batch",
          batchId,
          tool: t.tool || "",
          saveMediaDir: t.saveMediaDir || "",
          downloadMedia: t.downloadMedia !== false,
          chatTitle: t.chatTitle || ""
        }
      };
    });
    return { ok: true, batchId, tasks: prepared };
  }

  async batchAsk(tasks = [], { multiAccount = false } = {}) {
    const batch = this.prepareBatchTasks(tasks, { multiAccount });
    if (!batch.ok) return batch;
    const jobs = batch.tasks.map(async ({ index, requestedAccount, staggerMs, params }) => {
      // 普通批次保留原有派发时序；可取消任务在驱动内错峰，以便记录中止历史。
      if (params.signal || params.runId) params.initialDelayMs = staggerMs;
      else if (staggerMs > 0) await sleep(staggerMs);
      const res = await this.ask(params);
      return { index, requestedAccount, ...res };
    });
    const results = await Promise.all(jobs);
    return {
      ok: results.some((r) => r.ok),
      total: results.length,
      succeeded: results.filter((r) => r.ok).length,
      results
    };
  }
}
