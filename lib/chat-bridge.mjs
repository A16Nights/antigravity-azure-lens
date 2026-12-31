import fs from "node:fs";
import path from "node:path";
import { CdpClient } from "./cdp-client.mjs";
import { GEMINI_APP_URL } from "./browser-manager.mjs";
import { attachChatActions } from "./chat-actions.mjs";
import { attachChatPanels } from "./chat-panels.mjs";
import { assertSafeUploadPath, STEALTH_INIT_SCRIPT } from "./upload-guard.mjs";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isAllowedGeminiUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "https:" && u.hostname === "gemini.google.com";
  } catch {
    return false;
  }
}

// 一次性从 Live 标签页提取：登录态、模型、完整多轮消息（含思考与 Markdown）、历史对话列表、生成状态
import { SIGN_IN_EXPR, PAGE_STATUS_EXPR, accountPageState } from "./gemini-driver.mjs";
const SNAPSHOT_EXPR = `(() => {
  const url = location.href || "";
  const title = document.title || "";
  const host = location.hostname || "";
  const bodyText = (document.body?.innerText || "").slice(0, 2600);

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
  const editorEl = document.querySelector(
    'rich-textarea [contenteditable="true"], div.ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"], textarea[aria-label]'
  );
  const editorFound = isVisible(editorEl);

  ${SIGN_IN_EXPR}

  let detectedEmail = "";
  const acctBtn = document.querySelector('a[aria-label*="@"], button[aria-label*="@"], img[alt*="@"]');
  if (acctBtn) {
    const raw = acctBtn.getAttribute("aria-label") || acctBtn.getAttribute("alt") || "";
    const m = raw.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/);
    if (m) detectedEmail = m[0];
  }

  let detectedModel = "";
  const modelBtn = document.querySelector(
    'button[data-test-id="bard-mode-menu-button"], button[data-test-id*="bard-mode"], bard-mode-switcher button, .gds-mode-switch-button'
  );
  if (modelBtn) {
    detectedModel = (modelBtn.innerText || modelBtn.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 60);
  }

  function toMarkdown(root) {
    if (!root) return { md: "", sources: [], images: [] };
    const sources = [];
    const seenUrls = new Set();
    const images = [];
    const seenImgs = new Set();

    function walk(node, listDepth = 0) {
      if (!node) return "";
      if (node.nodeType === 3) return node.nodeValue || "";
      if (node.nodeType !== 1) return "";
      const tag = node.tagName.toLowerCase();
      if (tag === "source-inline-chip") {
        const btn = node.querySelector("button") || node;
        const aria = btn.getAttribute("aria-label") || "";
        const txt = (btn.innerText || "").trim();
        let name = txt;
        let ext = "";
        const m = aria.match(/“([A-Z0-9]+):\s*([^”]+)”/i) || aria.match(/"([A-Z0-9]+):\s*([^"]+)"/i);
        if (m) { ext = m[1].toUpperCase(); name = m[2].trim(); }
        if (!ext && name.includes(".")) ext = name.split(".").pop().toUpperCase().slice(0, 6);
        if (name) return " [[REF:" + name.replace(/\\]/g, "") + "::" + (ext || "FILE") + "]] ";
        return "";
      }
      if (["script", "style", "svg", "button", "mat-icon", "noscript", "model-thoughts"].includes(tag)) return "";
      if (node.getAttribute("aria-hidden") === "true" && tag !== "code") return "";

      if (tag === "img") {
        const src = node.src || "";
        if (src && /^https?:/i.test(src) && !/drive-thirdparty\\.googleusercontent\\.com/i.test(src) && !seenImgs.has(src) && (node.naturalWidth || 100) >= 60) {
          seenImgs.add(src);
          images.push({ src, alt: node.alt || "" });
        }
        return "";
      }
      if (tag === "br") return "\\n";
      if (tag === "hr") return "\\n---\\n";
      if (tag === "pre") {
        const codeEl = node.querySelector("code") || node;
        const m = (codeEl.className || "").match(/language-([a-z0-9_+-]+)/i);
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
        const txt = Array.from(node.childNodes).map((c) => walk(c, listDepth)).join("").trim();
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
            Array.from(c.childNodes).map((x) => walk(x, listDepth)).join("").replace(/\\s+/g, " ").replace(/\\|/g, "\\\\|").trim()
          );
          if (!cells.length) return;
          lines.push("| " + cells.join(" | ") + " |");
          if (ri === 0) lines.push("| " + cells.map(() => "---").join(" | ") + " |");
        });
        return "\\n" + lines.join("\\n") + "\\n\\n";
      }
      if (tag === "ul" || tag === "ol") {
        const items = Array.from(node.children).filter((c) => c.tagName && c.tagName.toLowerCase() === "li");
        const indent = "  ".repeat(listDepth);
        let idx = 1;
        const lines = items.map((li) => {
          const marker = tag === "ol" ? (idx++ + ". ") : "- ";
          const parts = [];
          const nested = [];
          for (const ch of li.childNodes) {
            const ct = ch.nodeType === 1 ? ch.tagName.toLowerCase() : "";
            if (ct === "ul" || ct === "ol") nested.push(walk(ch, listDepth + 1));
            else parts.push(walk(ch, listDepth));
          }
          const head = parts.join("").replace(/\\n+/g, " ").trim();
          const sub = nested.join("");
          return indent + marker + head + "\\n" + sub;
        });
        return (listDepth === 0 ? "\\n" : "") + lines.join("") + (listDepth === 0 ? "\\n" : "");
      }
      const inner = Array.from(node.childNodes).map((c) => walk(c, listDepth)).join("");
      if (/^h[1-6]$/.test(tag)) return "\\n" + "#".repeat(Number(tag[1])) + " " + inner.trim() + "\\n\\n";
      if (tag === "p") return inner.trim() ? inner.trim() + "\\n\\n" : "";
      if (tag === "li") return "- " + inner.trim().replace(/\\n+/g, "\\n  ") + "\\n";
      if (tag === "strong" || tag === "b") return inner.trim() ? "**" + inner.trim() + "**" : "";
      if (tag === "em" || tag === "i") return inner.trim() ? "*" + inner.trim() + "*" : "";
      if (tag === "del" || tag === "s") return inner.trim() ? "~~" + inner.trim() + "~~" : "";
      if (tag === "blockquote") return "\\n" + inner.trim().split("\\n").map((l) => "> " + l).join("\\n") + "\\n\\n";
      return inner;
    }

    const body = root.querySelector('.markdown, message-content, .model-response-text') || root;
    const rawMd = walk(body, 0).replace(/\\n{3,}/g, "\\n\\n").trim();
    const fallbackText = (body.innerText || "").trim();
    return { md: rawMd || fallbackText, sources, images };
  }

  // 按 DOM 顺序提取完整多轮消息（过滤屏幕阅读器隐藏文案，避免“你说”重复两行）
  const nodes = Array.from(document.querySelectorAll('user-query, model-response'));
  const messages = [];
  for (const el of nodes) {
    const tag = el.tagName.toLowerCase();
    if (tag === "user-query") {
      const lines = Array.from(el.querySelectorAll('.query-text-line'))
        .map((n) => (n.innerText || n.textContent || "").trim())
        .filter(Boolean);
      let text = lines.join("\\n").trim();
      if (!text) {
        const clone = (el.querySelector('.query-text, [data-test-id="user-query"]') || el).cloneNode(true);
        clone.querySelectorAll('.cdk-visually-hidden, .sr-only, button, mat-icon, user-query-file-carousel, user-query-file-preview').forEach((n) => n.remove());
        text = (clone.innerText || clone.textContent || "").replace(/^你说\\s*/, "").trim();
      }
      const attachedFiles = [];
      const seenAtt = new Set();
      Array.from(el.querySelectorAll('user-query-file-preview button, user-query-file-carousel button')).forEach((b) => {
        const aria = (b.getAttribute("aria-label") || "").trim();
        const txt = (b.innerText || "").replace(/\\s+/g, " ").trim();
        if (/灯箱|lightbox|uploaded image/i.test(aria) && !txt) return;
        const name = (aria && aria.includes(".")) ? aria : (txt || aria);
        if (!name || seenAtt.has(name)) return;
        seenAtt.add(name);
        const ext = name.includes(".") ? name.split(".").pop().toUpperCase().slice(0, 6) : "FILE";
        attachedFiles.push({ name, ext });
      });
      const userImages = Array.from(el.querySelectorAll('img'))
        .map((im) => ({ src: im.src || "", alt: im.alt || "" }))
        .filter((im) => im.src && /^(https?:|data:image\\/)/i.test(im.src) && !/drive-thirdparty\\.googleusercontent\\.com/i.test(im.src));
      if (text || userImages.length || attachedFiles.length) {
        messages.push({ role: "user", text, images: userImages, attachedFiles });
      }
    } else if (tag === "model-response") {
      const thoughtEl = el.querySelector('model-thoughts, .thoughts-content, [data-test-id="thoughts-content"]');
      const thought = thoughtEl ? (thoughtEl.innerText || "").trim() : "";
      const extracted = toMarkdown(el);
      messages.push({
        role: "model",
        text: extracted.md,
        thought,
        sources: extracted.sources,
        images: extracted.images
      });
    }
  }

  // 账号昵称、计划徽章（Pro/Ultra）、头像（同时兼容侧栏展开与折叠态）
  let accountDisplayName = "";
  let accountTier = "";
  let accountAvatarUrl = "";
  if (acctBtn) {
    const rawAcct = acctBtn.getAttribute("aria-label") || acctBtn.getAttribute("alt") || "";
    const nm = rawAcct.match(/(?:Google\\s*账号|Google\\s*Account)[：:\\s]+([^\\n\\(（]+?)\\s*[\\(（]/i) || rawAcct.match(/^([^\\n\\(（]+?)\\s*[\\(（][A-Za-z0-9._%+-]+@/);
    if (nm && nm[1] && !isInvalidName(nm[1])) accountDisplayName = nm[1].trim();
  }
  const footerEl = document.querySelector("sidenav-mavatar-footer");
  if (footerEl) {
    const fLines = (footerEl.innerText || "").split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
    if (!accountDisplayName && fLines[0] && !isInvalidName(fLines[0])) accountDisplayName = fLines[0];
    accountTier = fLines.slice(1).find((s) => /^(Pro|Ultra|Advanced|Plus)$/i.test(s)) || "";
  }
  const av = document.querySelector("img.mavatar-image, img[src*='googleusercontent.com/a/']") || footerEl?.querySelector("img");
  if (av && av.src && !/ring\\/pr_/i.test(av.src)) accountAvatarUrl = av.src;

  // 侧栏笔记本列表
  const notebooks = Array.from(document.querySelectorAll('a[href*="/notebook/"], a[href*="/notebooks/"]'))
    .filter((a) => !/create/i.test(a.getAttribute("href") || ""))
    .slice(0, 20)
    .map((a) => ({
      title: (a.innerText || a.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 60),
      url: a.href || ""
    }))
    .filter((n) => n.title && n.url);

  // 历史对话列表：优先取 data-conversation-id 拼直达链接，保留 pinned 状态
  const convNodes = Array.from(document.querySelectorAll('[data-test-id="conversation"], conversations-list a[href*="/app/"]'));
  const seenConv = new Set();
  const conversations = [];
  convNodes.forEach((el, idx) => {
    const link = el.matches("a") ? el : el.querySelector("a[href]");
    const href = link?.getAttribute("href") || "";
    const convIdAttr = String(el.getAttribute("data-conversation-id") || "").replace(/^c_/, "");
    const fullUrl = href
      ? (href.startsWith("http") ? href : "https://gemini.google.com" + (href.startsWith("/") ? href : "/" + href))
      : (convIdAttr ? "https://gemini.google.com/app/" + convIdAttr : "");
    const key = fullUrl || String(idx);
    if (seenConv.has(key)) return;
    seenConv.add(key);
    const titleEl = el.querySelector('.conversation-title, .gds-label-l, a') || el;
    const rawTxt = (titleEl.innerText || titleEl.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || "")
      .replace(/\\s+/g, " ").trim().slice(0, 80);
    const active = el.classList.contains("selected") || el.getAttribute("aria-current") === "page" || (fullUrl && url.includes(convIdAttr || href));
    const pinned = Boolean(el.querySelector('[fonticon="push_pin"], [data-mat-icon-name="push_pin"], .pin-icon'));
    if (rawTxt && conversations.length < 50) {
      conversations.push({ index: conversations.length, title: rawTxt, url: fullUrl, active: Boolean(active), pinned });
    }
  });

  const stopBtn = Array.from(document.querySelectorAll('button')).find((b) => {
    if ((b.getBoundingClientRect().width === 0 || b.getBoundingClientRect().height === 0)) return false;
    const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
    return /stop|停止生成|停止回答|停止/.test(lbl) && !/start|开始/.test(lbl);
  });
  const hasSpinner = !!document.querySelector('mat-progress-bar, .response-streaming, [aria-busy="true"]');
  const startResearchBtn = Array.from(document.querySelectorAll('button')).find((b) => {
    if ((b.getBoundingClientRect().width === 0 || b.getBoundingClientRect().height === 0)) return false;
    const t = ((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")).trim();
    return /^(start research|开始研究|确认研究计划)$/i.test(t) || /start research|开始研究/i.test(t);
  });

  // 识别官方新对话页底部的「对话 / 任务」分段切换状态
  const modeSegBtns = Array.from(document.querySelectorAll('button.gem-segmented-button-action, button')).filter((b) => {
    const r = b.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    return /^(对话|任务|Chat|Tasks?)$/i.test((b.innerText || "").trim());
  });
  const taskSegBtn = modeSegBtns.find((b) => /^(任务|Tasks?)$/i.test((b.innerText || "").trim()));
  const chatSegBtn = modeSegBtns.find((b) => /^(对话|Chat)$/i.test((b.innerText || "").trim()));
  const hasModeSwitch = Boolean(taskSegBtn && chatSegBtn);
  const isTaskMode = Boolean(
    taskSegBtn && (
      taskSegBtn.getAttribute("aria-pressed") === "true" ||
      taskSegBtn.getAttribute("aria-selected") === "true" ||
      taskSegBtn.parentElement?.classList?.contains("gem-segmented-button-selected")
    )
  );
  const chatMode = isTaskMode ? "task" : "chat";

  ${PAGE_STATUS_EXPR}
  return {
    status, isGuestPage: status === "guest", hasLoggedInIdentity,
    url,
    title,
    detectedEmail,
    detectedModel,
    chatMode,
    hasModeSwitch,
    accountDisplayName,
    accountTier,
    accountAvatarUrl,
    notebooks,
    messages,
    conversations,
    generating: Boolean(stopBtn || hasSpinner),
    hasStartResearchBtn: Boolean(startResearchBtn)
  };
})()`;

export class ChatBridge {
  constructor(store, browserManager) {
    this.store = store;
    this.browser = browserManager;
    this.locks = new Map();
  }

  async _withLiveLock(accountId, fn) {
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
      if (this.locks.get(accountId) === tail) this.locks.delete(accountId);
    }
  }

  async _withLiveCdp(accountRef, fn, { autoLaunch = true } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);

    const probe = await this.browser.probeCdp(acc.port);
    let launched = false;
    if (!probe.alive) {
      if (!autoLaunch) return { acc, offline: true };
      const r = await this.browser.ensureRunning(acc.id, { url: GEMINI_APP_URL });
      launched = Boolean(r?.launched);
    }

    const target = await this.browser.getOrCreateGeminiTarget(acc.port, GEMINI_APP_URL, {
      accountId: acc.id,
      role: "live"
    });

    this.store.patchRuntimeSession(acc.id, {
      port: acc.port,
      liveTargetId: target.id,
      liveActiveUntil: Date.now() + 60000
    });

    const cdp = new CdpClient(target.webSocketDebuggerUrl, { connectTimeoutMs: 12000 });
    await cdp.connect();
    try {
      const cfg = this.store.getConfig();
      await cdp.send("Runtime.enable");
      await cdp.send("Page.enable");
      if (cfg.stealthMode !== false) {
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: STEALTH_INIT_SCRIPT }).catch(() => {});
        await cdp.evaluate(STEALTH_INIT_SCRIPT, { awaitPromise: false, timeoutMs: 2500 }).catch(() => {});
      }
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
      if (cfg.stealthMode === false) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false }).catch(() => {});
      }
      const curUrl = await cdp.evaluate("location.href", { awaitPromise: false, timeoutMs: 4000 }).catch(() => "");
      if (!/^https:\/\/(gemini|accounts)\.google\.com/i.test(String(curUrl || ""))) {
        await cdp.navigate(GEMINI_APP_URL, 25000).catch(() => {});
        await sleep(900);
      }
      const snap = await cdp.evaluate(SNAPSHOT_EXPR, { awaitPromise: false, timeoutMs: 8000 }).catch(() => null);
      if (launched && (!snap || snap.status === "loading")) {
        for (let i = 0; i < 16; i++) {
          await sleep(500);
          const s2 = await cdp.evaluate(SNAPSHOT_EXPR, { awaitPromise: false, timeoutMs: 6000 }).catch(() => null);
          if (s2 && (s2.status === "ready" || s2.status === "guest" || s2.status === "login_required" || s2.status === "challenge_required")) {
            if (s2.status === "ready" && !s2.detectedModel && i < 10) continue;
            break;
          }
        }
      }
      return await fn(cdp, acc, target);
    } finally {
      cdp.close();
    }
  }

  async getState(accountRef, { autoLaunch = false } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);

    return this._withLiveLock(acc.id, async () => {
      const res = await this._withLiveCdp(acc.id, async (cdp, account) => {
        let snap = await cdp.evaluate(SNAPSHOT_EXPR, { awaitPromise: false, timeoutMs: 10000 });
        // 如果页面就绪但侧栏折叠导致历史列表为空，轻点展开侧栏读取一次完整历史标题
        if (!account.isGuest && snap?.hasLoggedInIdentity && snap.status === "ready" && (!snap.conversations || snap.conversations.length === 0)) {
          const clickedMenu = await cdp.evaluate(`(() => {
            const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const b = Array.from(document.querySelectorAll('button[data-test-id="side-nav-menu-button"], button[aria-label*="主菜单"], button[aria-label*="展开"], button[aria-label*="菜单"], button[aria-label*="menu" i]')).find(vis);
            if (!b) return false;
            b.click();
            return true;
          })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => false);
          if (clickedMenu) {
            await sleep(550);
            snap = await cdp.evaluate(SNAPSHOT_EXPR, { awaitPromise: false, timeoutMs: 8000 });
          }
        }
        // 零 CORS、零额外请求：优先用 CDP 精准裁剪页面已渲染的真实头像节点（2x 高清 PNG）并持久化
        let avatarDataUrl = account.accountAvatarDataUrl || "";
        const freshAvatarUrl = snap?.accountAvatarUrl || "";
        snap = accountPageState(snap, account);
        const signedIn = !account.isGuest && snap?.status === "ready" && snap.hasLoggedInIdentity;
        if (signedIn && (!avatarDataUrl || (freshAvatarUrl && account.accountAvatarUrl !== freshAvatarUrl))) {
          const captured = await this._captureAvatarViaCdp(cdp).catch(() => "");
          if (captured) avatarDataUrl = captured;
        }

        if (snap?.status === "ready" || snap?.status === "login_required" || snap?.status === "challenge_required") {
          this.store.updateAccount(account.id, {
            ...(signedIn ? {
              detectedEmail: snap.detectedEmail || account.detectedEmail,
              accountDisplayName: snap.accountDisplayName || account.accountDisplayName || "",
              accountTier: snap.accountTier || account.accountTier || "",
              accountAvatarUrl: freshAvatarUrl || account.accountAvatarUrl || "",
              accountAvatarDataUrl: avatarDataUrl
            } : {}),
            detectedModel: snap.detectedModel || account.detectedModel,
            lastStatus: snap.status,
            lastCheckedAt: Date.now()
          });
        }
        const latestAcc = this.store.resolveAccount(account.id) || account;
        return {
          ok: true,
          online: true,
          accountId: latestAcc.id,
          accountLabel: latestAcc.label,
          ...snap,
          accountDisplayName: snap?.accountDisplayName || latestAcc.accountDisplayName || "",
          accountTier: snap?.accountTier || latestAcc.accountTier || "",
          accountAvatarUrl: freshAvatarUrl || latestAcc.accountAvatarUrl || "",
          accountAvatarDataUrl: avatarDataUrl || latestAcc.accountAvatarDataUrl || ""
        };
      }, { autoLaunch });

      if (res?.offline) {
        return {
          ok: true,
          online: false,
          accountId: acc.id,
          accountLabel: acc.label,
          status: acc.lastStatus || "offline",
          detectedEmail: acc.detectedEmail || "",
          detectedModel: acc.detectedModel || "",
          accountDisplayName: acc.accountDisplayName || "",
          accountTier: acc.accountTier || "",
          accountAvatarUrl: acc.accountAvatarUrl || "",
          accountAvatarDataUrl: acc.accountAvatarDataUrl || "",
          url: "",
          messages: [],
          conversations: [],
          generating: false,
          hasStartResearchBtn: false
        };
      }
      return res;
    });
  }

  async _openModeMenu(cdp) {
    await sleep(250);
    await cdp.evaluate(`document.querySelectorAll('.cdk-overlay-backdrop').forEach(b=>b.click());`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => {});
    await sleep(150);
    const current = await cdp.evaluate(`(() => {
      const vis = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const b = Array.from(document.querySelectorAll(
        'button[data-test-id="bard-mode-menu-button"], button[data-test-id*="bard-mode"], bard-mode-switcher button, .gds-mode-switch-button'
      )).find(vis) || document.querySelector('button[data-test-id="bard-mode-menu-button"]');
      if (!b) return null;
      const t = (b.innerText || b.textContent || "").replace(/\\s+/g, " ").trim();
      b.click();
      return t;
    })()`, { awaitPromise: false, timeoutMs: 4000 });
    if (current === null) return null;
    await sleep(550);
    return current;
  }

  async _closeOverlays(cdp) {
    await cdp.evaluate(`(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      document.querySelectorAll('.cdk-overlay-backdrop').forEach((b) => b.click());
    })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => {});
  }

  async _readOverlayButtons(cdp) {
    return await cdp.evaluate(`(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      return Array.from(document.querySelectorAll(
        '.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane [role="option"]'
      ))
        .filter(vis)
        .map((e) => {
          const lines = (e.innerText || e.textContent || "").split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
          const checkIcon = Array.from(e.querySelectorAll('mat-icon, [fonticon], [data-mat-icon-name]')).find((ic) => {
            const n = (ic.getAttribute("fonticon") || ic.getAttribute("data-mat-icon-name") || ic.textContent || "").toLowerCase();
            return (n === "check" || n === "check_circle" || n === "done") && vis(ic);
          });
          const lockIcon = Array.from(e.querySelectorAll('mat-icon, [fonticon], [data-mat-icon-name]')).find((ic) => {
            const n = (ic.getAttribute("fonticon") || ic.getAttribute("data-mat-icon-name") || ic.textContent || "").toLowerCase();
            return n.includes("lock") && vis(ic);
          });
          return {
            name: lines[0] || "",
            desc: lines.slice(1).join(" · "),
            disabled: Boolean(e.disabled || e.getAttribute("aria-disabled") === "true"),
            locked: Boolean(lockIcon || /\\block\\b/i.test(e.innerHTML)),
            selected: Boolean(checkIcon || e.getAttribute("aria-checked") === "true" || e.getAttribute("aria-selected") === "true" || e.classList.contains("is-selected"))
          };
        })
        .filter((x) => x.name && !/升级|upgrade/i.test(x.name));
    })()`, { awaitPromise: false, timeoutMs: 4000 });
  }

  async listModels(accountRef) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp) => {
        const current = await this._openModeMenu(cdp);
        if (current === null) return { ok: true, current: "", models: [], thinkingLevels: [], currentThinking: "" };

        try {
          const mainItems = await this._readOverlayButtons(cdp);
          const hasThinkingMenu = mainItems.some((m) => /思考等级|thinking level|reasoning/i.test(m.name));
          const models = mainItems
            .filter((m) => !/思考等级|thinking level|reasoning/i.test(m.name))
            .map((m) => {
              const curLow = current.toLowerCase();
              const matchedCur = curLow && (m.desc.toLowerCase().includes(curLow) || m.name.toLowerCase().includes(curLow));
              return { ...m, selected: Boolean(m.selected || matchedCur) };
            });

          let thinkingLevels = [];
          let currentThinking = "";
          if (hasThinkingMenu) {
            await cdp.evaluate(`(() => {
              const els = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"]'))
                .filter((e) => (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0));
              const tb = els.find((e) => /思考等级|thinking level|reasoning/i.test(e.innerText || ""));
              if (tb) {
                tb.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
                tb.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
                tb.focus();
                tb.click();
              }
            })()`, { awaitPromise: false, timeoutMs: 3000 });
            await sleep(500);
            const afterItems = await this._readOverlayButtons(cdp);
            thinkingLevels = afterItems.filter((x) => !mainItems.some((y) => y.name === x.name));
            const curT = thinkingLevels.find((t) => t.selected);
            if (curT) currentThinking = curT.name;
          }

          return { ok: true, current, currentThinking, models, thinkingLevels };
        } finally {
          await this._closeOverlays(cdp);
        }
      })
    );
  }

  async selectModel(accountRef, modelName) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    const targetName = String(modelName || "").trim();
    if (!targetName) throw new Error("请指定模型名称");

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp, account) => {
        const current = await this._openModeMenu(cdp);
        if (current === null) return { ok: false, error: "未找到模型切换按钮" };

        try {
          const hit = await cdp.evaluate(`(() => {
            const want = ${JSON.stringify(targetName.toLowerCase())};
            const els = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"]'))
              .filter((e) => (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0));
            const el = els.find((e) => {
              const first = ((e.innerText || "").split(/\\r?\\n/)[0] || "").trim().toLowerCase();
              return first === want || first.includes(want);
            });
            if (!el) return { found: false };
            if (el.disabled || el.getAttribute("aria-disabled") === "true" || /\\block\\b/i.test(el.innerHTML)) {
              return { found: true, locked: true };
            }
            el.click();
            return { found: true, locked: false };
          })()`, { awaitPromise: false, timeoutMs: 4000 });

          if (!hit?.found) return { ok: false, error: "未匹配到该模型选项" };
          if (hit.locked) return { ok: false, error: "该模型需要更高级订阅权限，当前账号暂未解锁" };
          await sleep(400);
          const after = await cdp.evaluate(`(() => {
            const b = Array.from(document.querySelectorAll(
              'button[data-test-id="bard-mode-menu-button"], button[data-test-id*="bard-mode"], bard-mode-switcher button, .gds-mode-switch-button'
            )).find((x) => (x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().height > 0));
            return b ? (b.innerText || "").replace(/\\s+/g, " ").trim() : "";
          })()`, { awaitPromise: false, timeoutMs: 3000 });
          const selected = after || targetName;
          this.store.updateAccount(account.id, { detectedModel: selected });
          return { ok: true, selected, detectedModel: selected };
        } finally {
          await this._closeOverlays(cdp);
        }
      })
    );
  }

  async selectThinkingLevel(accountRef, levelName) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    const want = String(levelName || "").trim();
    if (!want) throw new Error("请指定思考等级（如 低 / 中 / 高）");

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp) => {
        const current = await this._openModeMenu(cdp);
        if (current === null) return { ok: false, error: "未找到模型切换按钮" };

        try {
          const openedSub = await cdp.evaluate(`(() => {
            const els = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"]'))
              .filter((e) => (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0));
            const tb = els.find((e) => /思考等级|thinking level|reasoning/i.test(e.innerText || ""));
            if (!tb) return false;
            tb.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
            tb.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
            tb.focus();
            tb.click();
            return true;
          })()`, { awaitPromise: false, timeoutMs: 3000 });
          if (!openedSub) return { ok: false, error: "当前模型不支持调整思考等级" };
          await sleep(500);

          const picked = await cdp.evaluate(`(() => {
            const want = ${JSON.stringify(want.toLowerCase())};
            const els = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane [role="option"]'))
              .filter((e) => (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0));
            const el = els.find((e) => {
              const first = ((e.innerText || "").split(/\\r?\\n/)[0] || "").trim().toLowerCase();
              return first === want || first.includes(want);
            });
            if (!el) return false;
            el.click();
            return ((el.innerText || "").split(/\\r?\\n/)[0] || "").trim();
          })()`, { awaitPromise: false, timeoutMs: 3000 });

          if (!picked) return { ok: false, error: `未找到思考等级「${want}」` };
          await sleep(300);
          return { ok: true, thinkingLevel: picked };
        } finally {
          await this._closeOverlays(cdp);
        }
      })
    );
  }

  async newChat(accountRef) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp, account) => {
        await cdp.navigate(GEMINI_APP_URL, 25000);
        await sleep(900);
        const snap = await cdp.evaluate(SNAPSHOT_EXPR, { timeoutMs: 8000 });
        return { ok: true, online: true, accountId: account.id, accountLabel: account.label, ...snap };
      })
    );
  }

  async openConversation(accountRef, { url = "", index = -1 } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp, account) => {
        if (url) {
          if (!isAllowedGeminiUrl(url)) throw new Error("仅支持打开 https://gemini.google.com 对话链接");
          await cdp.navigate(url, 25000);
        } else if (Number.isInteger(index) && index >= 0) {
          const clicked = await cdp.evaluate(`(() => {
            const items = Array.from(document.querySelectorAll('[data-test-id="conversation"]'));
            const el = items[${index}];
            if (!el) return false;
            const clickTarget = el.querySelector('a, button') || el;
            clickTarget.click();
            return true;
          })()`, { timeoutMs: 6000 });
          if (!clicked) throw new Error("未找到对应的历史对话项");
        }
        await sleep(1100);
        const snap = await cdp.evaluate(SNAPSHOT_EXPR, { timeoutMs: 10000 });
        return { ok: true, online: true, accountId: account.id, accountLabel: account.label, ...snap };
      })
    );
  }

  async stopGeneration(accountRef) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    return this._withLiveCdp(acc.id, async (cdp) => {
      const stopped = await cdp.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) => {
          if ((b.getBoundingClientRect().width === 0 || b.getBoundingClientRect().height === 0)) return false;
          const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
          return /stop|停止生成|停止回答|停止/.test(lbl) && !/start|开始/.test(lbl);
        });
        if (!btn) return false;
        btn.click();
        return true;
      })()`, { timeoutMs: 5000 });
      return { ok: true, stopped: Boolean(stopped) };
    }, { autoLaunch: false });
  }

  async confirmResearch(accountRef) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    return this._withLiveCdp(acc.id, async (cdp) => {
      const clicked = await cdp.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) => {
          if ((b.getBoundingClientRect().width === 0 || b.getBoundingClientRect().height === 0)) return false;
          const t = ((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")).trim();
          return /^(start research|开始研究|确认研究计划)$/i.test(t) || /start research|开始研究/i.test(t);
        });
        if (!btn) return false;
        btn.click();
        return true;
      })()`, { timeoutMs: 5000 });
      return { ok: true, clicked: Boolean(clicked) };
    }, { autoLaunch: false });
  }

  async _uploadFilesToLive(cdp, files) {
    if (!files || !files.length) return 0;
    const resolved = [];
    for (const f of files.slice(0, 10)) {
      const abs = path.resolve(String(f || "").trim());
      assertSafeUploadPath(abs, { profilesDir: this.store.profilesDir });
      if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new Error(`附件不存在: ${abs}`);
      }
      resolved.push(abs);
    }
    await cdp.send("DOM.enable");
    const doc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const q = await cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: 'input[type="file"]' }).catch(() => ({ nodeId: 0 }));
    if (q?.nodeId) {
      await cdp.send("DOM.setFileInputFiles", { nodeId: q.nodeId, files: resolved });
      await sleep(1400);
      return resolved.length;
    }
    await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
    try {
      const chooserPromise = cdp.waitForEvent("Page.fileChooserOpened", 10000);
      const clicked = await cdp.evaluate(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const addBtn = Array.from(document.querySelectorAll('button')).find((b) => {
          if ((b.getBoundingClientRect().width === 0 || b.getBoundingClientRect().height === 0)) return false;
          const t = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
          return /upload|add file|上传|添加文件|打开上传菜单|open upload/.test(t);
        });
        if (!addBtn) return false;
        addBtn.click();
        await sleep(450);
        const menuItem = Array.from(document.querySelectorAll('[role="menuitem"], button')).find((b) => {
          if ((b.getBoundingClientRect().width === 0 || b.getBoundingClientRect().height === 0)) return false;
          const t = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
          return /upload file|上传文件|从设备上传|upload from/.test(t);
        });
        if (menuItem) menuItem.click();
        return true;
      })()`);
      if (!clicked) throw new Error("未在 Gemini 页面找到上传按钮");
      const ev = await chooserPromise;
      if (!ev?.backendNodeId) throw new Error("拦截文件选择器失败");
      await cdp.send("DOM.setFileInputFiles", { backendNodeId: ev.backendNodeId, files: resolved });
      await sleep(1800);
      return resolved.length;
    } finally {
      await cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
    }
  }

  // 零 CORS、零额外网络请求：用 CDP 裁剪页面中已渲染好的 Google 头像（2x 高清 PNG）
  async _captureAvatarViaCdp(cdp) {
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
    if (!rect || rect.width < 16 || rect.height < 16) return "";
    const shot = await cdp.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 2 }
    }, 5000).catch(() => null);
    return shot?.data ? `data:image/png;base64,${shot.data}` : "";
  }

  // 通过浏览器内置网络栈（完整走系统/独立代理与登录 Cookie）拉取图片并转 base64，彻底避开 Node 直连代理不通问题
  async _fetchImageViaBrowser(cdp, imgUrl) {
    const raw = await cdp.evaluate(`(async () => {
      try {
        const resp = await fetch(${JSON.stringify(imgUrl)}, { credentials: "include" });
        if (!resp.ok) return null;
        const blob = await resp.blob();
        const dataUrl = await new Promise((resolve) => {
          const rd = new FileReader();
          rd.onload = () => resolve(String(rd.result || ""));
          rd.onerror = () => resolve("");
          rd.readAsDataURL(blob);
        });
        return { contentType: blob.type || "image/png", dataUrl };
      } catch {
        return null;
      }
    })()`, { awaitPromise: true, timeoutMs: 8000 }).catch(() => null);
    if (!raw?.dataUrl || !raw.dataUrl.startsWith("data:image/")) return null;
    return raw;
  }

  async fetchProxiedImage(accountRef, rawUrl) {
    let parsed;
    try {
      parsed = new URL(String(rawUrl || ""));
    } catch {
      throw new Error("无效的图片地址");
    }
    if (parsed.protocol !== "https:" || !/(^|\.)(googleusercontent\.com|gstatic\.com|google\.com)$/i.test(parsed.hostname)) {
      throw new Error("仅允许代理 Google/Gemini 域名下的图片");
    }
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef}`);

    // 优先通过托管浏览器内 fetch（自带浏览器代理与 Cookie），失败再回退 Node fetch
    return this._withLiveCdp(acc.id, async (cdp) => {
      const viaBrowser = await this._fetchImageViaBrowser(cdp, parsed.href);
      if (viaBrowser?.dataUrl) {
        const b64 = viaBrowser.dataUrl.replace(/^data:[^;]+;base64,/i, "");
        return { contentType: viaBrowser.contentType || "image/png", buf: Buffer.from(b64, "base64") };
      }
      const cookieRes = await cdp.send("Network.getCookies", { urls: [parsed.href, "https://gemini.google.com"] }, 5000).catch(() => ({ cookies: [] }));
      const cookieHdr = (cookieRes?.cookies || []).map((c) => `${c.name}=${c.value}`).join("; ");
      const res = await fetch(parsed.href, {
        redirect: "error",
        headers: {
          ...(cookieHdr ? { Cookie: cookieHdr } : {}),
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
          "Referer": "https://gemini.google.com/"
        }
      });
      if (!res.ok) throw new Error(`图片拉取失败 (HTTP ${res.status})`);
      const contentType = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!contentType.startsWith("image/")) {
        throw new Error(`拒绝代理非图片响应 (${contentType || "unknown"})`);
      }
      const cl = Number(res.headers.get("content-length") || 0);
      const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
      if (cl > MAX_IMAGE_BYTES) throw new Error("图片体积超过 15MB 限制");
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_IMAGE_BYTES) throw new Error("图片体积超过 15MB 限制");
      return { contentType, buf };
    }, { autoLaunch: true });
  }

  async _activatePlusTool(cdp, toolName) {
    const want = String(toolName || "").trim();
    if (!want || want === "default") return false;
    const SUB_TOOLS = new Set(["Canvas", "Deep Research", "学习辅导", "个性化智能服务", "Labs", "制作视频", "制作音乐", "Create video", "Create music", "Guided Learning"]);

    await this._closeOverlays(cdp);
    await sleep(120);

    // 点开左下角「上传和工具 (+)」按钮
    const opened = await cdp.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) =>
        (x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().height > 0) && /上传和工具|upload.*tool|add files and/i.test(x.getAttribute("aria-label") || "")
      );
      if (!b) return false;
      b.click();
      return true;
    })()`, { awaitPromise: false, timeoutMs: 3000 });
    if (!opened) return false;
    await sleep(450);

    // 如果是「更多工具」下的子工具，先展开更多工具（focus + hover + click，再 ArrowRight 兜底）
    if (SUB_TOOLS.has(want)) {
      const moreOpened = await cdp.evaluate(`(() => {
        const el = Array.from(document.querySelectorAll('.cdk-overlay-pane gem-menu-item, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemcheckbox"], .cdk-overlay-pane *')).find((e) =>
          (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0) && /^(更多工具|More tools)$/i.test((e.innerText || "").trim())
        );
        if (!el) return false;
        el.focus();
        el.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
        el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        (el.closest('gem-menu-item, button, [role="menuitem"], [role="menuitemcheckbox"]') || el).click();
        return true;
      })()`, { awaitPromise: false, timeoutMs: 3000 });
      if (moreOpened) {
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }).catch(() => {});
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }).catch(() => {});
      }
      await sleep(450);
    }

    const clicked = await cdp.evaluate(`(() => {
      const target = ${JSON.stringify(want.toLowerCase())};
      const items = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemcheckbox"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane gem-menu-item, .cdk-overlay-pane mat-list-item'))
        .filter((e) => (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0));
      const hit = items.find((e) => (e.innerText || "").trim().toLowerCase().includes(target));
      if (!hit) return false;
      hit.click();
      return true;
    })()`, { awaitPromise: false, timeoutMs: 3000 });
    await sleep(300);
    if (!clicked) await this._closeOverlays(cdp);
    return Boolean(clicked);
  }

  async runMessageAction(accountRef, { modelIndex = -1, action = "" } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef}`);
    const act = String(action || "").trim();

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp, account) => {
        await this._closeOverlays(cdp);
        await sleep(120);

        if (act === "like" || act === "dislike") {
          const pat = act === "like" ? "答得好|good response|like" : "答得不好|bad response|dislike";
          const ok = await cdp.evaluate(`(() => {
            const list = Array.from(document.querySelectorAll('model-response'));
            const el = ${modelIndex} >= 0 ? list[${modelIndex}] : list[list.length - 1];
            if (!el) return false;
            const re = new RegExp(${JSON.stringify(pat)}, "i");
            const btn = Array.from(el.querySelectorAll('button')).find((b) => re.test((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")));
            if (!btn) return false;
            btn.click();
            return true;
          })()`, { awaitPromise: false, timeoutMs: 4000 });
          return { ok: Boolean(ok), action: act, message: ok ? (act === "like" ? "已反馈「答得好」" : "已反馈「答得不好」") : "未找到对应反馈按钮" };
        }

        // 先点开该条回复的「显示更多选项 (⋯)」
        const openedMore = await cdp.evaluate(`(() => {
          const list = Array.from(document.querySelectorAll('model-response'));
          const el = ${modelIndex} >= 0 ? list[${modelIndex}] : list[list.length - 1];
          if (!el) return false;
          const btn = Array.from(el.querySelectorAll('button')).find((b) =>
            /显示更多选项|more options|更多选项|more/i.test(b.getAttribute("aria-label") || "")
          );
          if (!btn) return false;
          btn.click();
          return true;
        })()`, { awaitPromise: false, timeoutMs: 4000 });

        if (!openedMore) return { ok: false, error: "未找到该条回复的「更多选项」按钮" };
        await sleep(450);

        const labelMap = {
          branch: "创建新的分支对话|branch|fork",
          export_docs: "导出到 Google 文档|export to docs",
          export_gmail: "导出为 Gmail 邮件草稿|draft in gmail",
          show_thoughts: "显示思考步骤|show thinking|思考步骤|隐藏思考步骤"
        };
        const pat = labelMap[act];
        if (!pat) {
          await this._closeOverlays(cdp);
          throw new Error(`不支持的操作: ${act}`);
        }

        const clicked = await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const re = new RegExp(${JSON.stringify(pat)}, "i");
          const items = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane mat-list-item')).filter(vis);
          const hit = items.find((e) => re.test((e.innerText || e.getAttribute("aria-label") || "").trim()));
          if (!hit) return false;
          hit.click();
          return true;
        })()`, { awaitPromise: false, timeoutMs: 4000 });

        if (!clicked) {
          await this._closeOverlays(cdp);
          return { ok: false, error: "该条回复当前菜单中无此选项" };
        }

        await sleep(act === "branch" ? 1300 : 750);
        const snap = await cdp.evaluate(SNAPSHOT_EXPR, { awaitPromise: false, timeoutMs: 8000 }).catch(() => null);
        return {
          ok: true,
          action: act,
          state: snap ? { ok: true, online: true, accountId: account.id, accountLabel: account.label, ...snap } : null
        };
      })
    );
  }

  async streamRegenerate(req, res, { accountRef, modelIndex = -1 } = {}) {
    const sendEv = (event, data) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });

    let clientAborted = false;
    req.on("close", () => { clientAborted = true; });

    const acc = this.store.resolveAccount(accountRef);
    if (!acc) { sendEv("error", { error: `未找到账号槽位: ${accountRef}` }); res.end(); return; }

    try {
      await this._withLiveLock(acc.id, () =>
        this._withLiveCdp(acc.id, async (cdp, account) => {
          sendEv("status", { stage: "regenerating", text: "正在触发 Gemini 重新生成..." });
          const snapBefore = await cdp.evaluate(SNAPSHOT_EXPR, { awaitPromise: false, timeoutMs: 8000 });
          const modelsBefore = (snapBefore?.messages || []).filter((m) => m.role === "model");
          const targetIdx = modelIndex >= 0 ? modelIndex : modelsBefore.length - 1;
          const oldText = modelsBefore[targetIdx]?.text || "";

          const clicked = await cdp.evaluate(`(() => {
            const list = Array.from(document.querySelectorAll('model-response'));
            const el = ${targetIdx} >= 0 ? list[${targetIdx}] : list[list.length - 1];
            if (!el) return false;
            const btn = Array.from(el.querySelectorAll('button')).find((b) =>
              /重做|redo|regenerate|重新生成/i.test((b.getAttribute("aria-label") || "") + " " + (b.innerText || ""))
            );
            if (!btn) return false;
            btn.click();
            return true;
          })()`, { awaitPromise: false, timeoutMs: 4000 });

          if (!clicked) {
            sendEv("error", { error: "未在当前回复下找到「重做」按钮" });
            res.end();
            return;
          }

          sendEv("status", { stage: "streaming", text: "Gemini 重新思考中..." });
          const cfg = this.store.getConfig();
          const deadline = Date.now() + (cfg.defaultTimeoutSec || 180) * 1000;
          let lastEmitKey = "";
          let stableTicks = 0;
          let finalSnap = snapBefore;

          while (Date.now() < deadline && !clientAborted) {
            await sleep(320);
            this.store.patchRuntimeSession(account.id, { liveActiveUntil: Date.now() + 60000 });
            const cur = await cdp.evaluate(SNAPSHOT_EXPR, { awaitPromise: false, timeoutMs: 8000 }).catch(() => null);
            if (!cur) continue;
            finalSnap = cur;
            const models = (cur.messages || []).filter((m) => m.role === "model");
            const latest = models[targetIdx] || models[models.length - 1];
            const changed = latest && (latest.text !== oldText || cur.generating);
            const emitKey = JSON.stringify([latest?.text || "", latest?.thought || "", cur.generating]);
            if (changed && emitKey !== lastEmitKey) {
              lastEmitKey = emitKey;
              stableTicks = 0;
              sendEv("chunk", {
                modelIndex: targetIdx,
                text: latest?.text || "",
                thought: latest?.thought || "",
                sources: latest?.sources || [],
                images: latest?.images || [],
                generating: cur.generating
              });
            } else if (changed && !cur.generating && latest?.text) {
              stableTicks++;
              if (stableTicks >= 5) break;
            }
          }

          sendEv("done", {
            ok: true,
            url: finalSnap.url,
            messages: finalSnap.messages || [],
            conversations: finalSnap.conversations || [],
            detectedModel: finalSnap.detectedModel || ""
          });
          res.end();
        })
      );
    } catch (err) {
      sendEv("error", { error: err?.message || String(err) });
      res.end();
    }
  }

  async openNativeSourcePicker(accountRef, sourceName) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef}`);
    await this.browser.openLoginWindow(acc.id);
    await sleep(600);
    return this._withLiveCdp(acc.id, async (cdp) => {
      await this._closeOverlays(cdp);
      await sleep(120);
      await cdp.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('button')).find((x) =>
          (x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().height > 0) && /上传和工具|upload.*tool/i.test(x.getAttribute("aria-label") || "")
        );
        if (b) b.click();
      })()`, { awaitPromise: false, timeoutMs: 3000 });
      await sleep(450);

      const want = String(sourceName || "").trim();
      if (["Google 相册", "笔记本", "导入代码"].includes(want)) {
        await cdp.evaluate(`(() => {
          const el = Array.from(document.querySelectorAll('.cdk-overlay-pane *')).find((e) =>
            (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0) && /^更多上传选项$/.test((e.innerText || "").trim())
          );
          if (el) (el.closest('button, [role="menuitem"], mat-list-item') || el).click();
        })()`, { awaitPromise: false, timeoutMs: 3000 });
        await sleep(450);
      }

      await cdp.evaluate(`(() => {
        const target = ${JSON.stringify(want.toLowerCase())};
        const items = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane mat-list-item'))
          .filter((e) => (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0));
        const hit = items.find((e) => (e.innerText || e.getAttribute("aria-label") || "").toLowerCase().includes(target));
        if (hit) hit.click();
      })()`, { awaitPromise: false, timeoutMs: 3000 });
      return { ok: true, message: `已在原生浏览器窗口为您打开「${want}」选择器` };
    });
  }

  async streamSend(req, res, { accountRef, prompt, files = [], mode = "default", tool = "" }) {
    const sendEv = (event, data) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });

    let clientAborted = false;
    req.on("close", () => { clientAborted = true; });

    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt && (!files || !files.length)) {
      sendEv("error", { error: "请输入提问内容或选择附件" });
      res.end();
      return;
    }

    const acc = this.store.resolveAccount(accountRef);
    if (!acc) {
      sendEv("error", { error: `未找到账号槽位: ${accountRef}` });
      res.end();
      return;
    }

    try {
      await this._withLiveLock(acc.id, () =>
        this._withLiveCdp(acc.id, async (cdp, account) => {
          sendEv("status", { stage: "checking", text: "连接 Gemini 专属标签页..." });

          let snap = accountPageState(await cdp.evaluate(SNAPSHOT_EXPR, { timeoutMs: 10000 }), account);
          for (let i = 0; i < 15 && snap.status === "loading"; i++) {
            await sleep(500);
            snap = accountPageState(await cdp.evaluate(SNAPSHOT_EXPR, { timeoutMs: 8000 }), account);
          }
          if (snap.status === "login_required" || snap.status === "challenge_required") {
            sendEv("auth", { status: snap.status, accountId: account.id, guestAvailable: snap.guestAvailable });
            res.end();
            return;
          }
          if (account.isGuest && (files?.length || tool || mode === "deep_research")) {
            sendEv("error", { error: "访客仅支持基础文字问答与简单联网查询" });
            res.end();
            return;
          }
          if (snap.status !== "ready") {
            sendEv("error", { error: `Gemini 页面未就绪 (${snap.status})` });
            res.end();
            return;
          }

          const activeTool = tool || (mode === "deep_research" ? "Deep Research" : "");
          if (activeTool) {
            sendEv("status", { stage: "mode", text: `开启「${activeTool}」工具...` });
            await this._activatePlusTool(cdp, activeTool).catch(() => {});
          }

          if (files.length > 0) {
            sendEv("status", { stage: "uploading", text: `正在静默上传 ${files.length} 个本机文件...` });
            await this._uploadFilesToLive(cdp, files);
          }

          const beforeModelMsgs = (snap.messages || []).filter((m) => m.role === "model");
          const beforeCount = beforeModelMsgs.length;
          const beforeLastText = beforeModelMsgs[beforeCount - 1]?.text || "";

          sendEv("status", { stage: "sending", text: "正在发送消息..." });
          const focused = await cdp.evaluate(`(() => {
            const sels = ['rich-textarea [contenteditable="true"]', 'div.ql-editor[contenteditable="true"]', '[role="textbox"][contenteditable="true"]', 'textarea[aria-label]'];
            for (const s of sels) {
              const el = document.querySelector(s);
              if (el && (el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0)) { el.focus(); return true; }
            }
            return false;
          })()`);
          if (!focused) throw new Error("未能定位 Gemini 输入框");

          if (cleanPrompt) {
            await cdp.insertText(cleanPrompt);
            await sleep(250);
          }

          const sent = await cdp.evaluate(`(() => {
            const btn = Array.from(document.querySelectorAll('button')).find((b) => {
              if ((b.getBoundingClientRect().width === 0 || b.getBoundingClientRect().height === 0) || b.disabled) return false;
              const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.className || "")).toLowerCase();
              return /send message|send|发送|submit/.test(lbl) && !/stop|停止/.test(lbl);
            });
            if (btn) { btn.click(); return true; }
            return false;
          })()`);
          if (!sent) await cdp.pressEnter();

          sendEv("status", { stage: "streaming", text: "Gemini 思考中..." });

          const cfg = this.store.getConfig();
          const maxSec = mode === "deep_research" ? (cfg.deepResearchTimeoutSec || 600) : (cfg.defaultTimeoutSec || 180);
          const deadline = Date.now() + maxSec * 1000;
          let lastEmitKey = "";
          let stableTicks = 0;
          let finalSnap = snap;

          while (Date.now() < deadline && !clientAborted) {
            await sleep(320);
            this.store.patchRuntimeSession(account.id, { liveActiveUntil: Date.now() + 60000 });
            const cur = await cdp.evaluate(SNAPSHOT_EXPR, { timeoutMs: 8000 }).catch(() => null);
            if (!cur) continue;
            finalSnap = cur;

            const models = (cur.messages || []).filter((m) => m.role === "model");
            const hasNew = models.length > beforeCount || (models.length === beforeCount && models[models.length - 1]?.text !== beforeLastText);
            const latest = hasNew ? models[models.length - 1] : null;

            const emitKey = JSON.stringify([
              latest?.text || "",
              latest?.thought || "",
              cur.generating,
              cur.hasStartResearchBtn
            ]);

            if (emitKey !== lastEmitKey) {
              lastEmitKey = emitKey;
              stableTicks = 0;
              sendEv("chunk", {
                text: latest?.text || "",
                thought: latest?.thought || "",
                sources: latest?.sources || [],
                images: latest?.images || [],
                generating: cur.generating,
                hasStartResearchBtn: cur.hasStartResearchBtn,
                url: cur.url
              });
            } else if (hasNew && !cur.generating && (latest?.text || latest?.images?.length)) {
              stableTicks++;
              if (stableTicks >= 5) break;
            }
          }

          sendEv("done", {
            ok: true,
            url: finalSnap.url,
            messages: finalSnap.messages || [],
            conversations: finalSnap.conversations || [],
            detectedModel: finalSnap.detectedModel || ""
          });
          res.end();
        })
      );
    } catch (err) {
      sendEv("error", { error: err?.message || String(err) });
      res.end();
    }
  }

  async _readStateRaw(cdp) {
    return await cdp.evaluate(SNAPSHOT_EXPR, { awaitPromise: false, timeoutMs: 8000 });
  }
}

attachChatActions(ChatBridge);
attachChatPanels(ChatBridge);
