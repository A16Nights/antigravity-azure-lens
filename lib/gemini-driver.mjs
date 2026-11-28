import fs from "node:fs";
import path from "node:path";
import { CdpClient } from "./cdp-client.mjs";
import { GEMINI_APP_URL } from "./browser-manager.mjs";

const MAX_FILES_PER_ASK = 10;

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

// 注入到页面执行的检测脚本：检查登录态、验证码、输入框、当前账号和模型
const INSPECT_PAGE_EXPR = `(() => {
  const url = location.href || "";
  const title = document.title || "";
  const host = location.hostname || "";
  const bodyText = (document.body?.innerText || "").slice(0, 3000);

  const isAuthHost = /(^|\\.)accounts\\.google\\.com$|consent\\.google\\.com$/i.test(host);
  const hasSignInCta = !!document.querySelector('a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/v3/signin"]');
  const hasCaptcha = !!(
    document.querySelector('iframe[src*="recaptcha"], iframe[src*="challenge"], #captcha-form') ||
    /verify it['’]s you|unusual traffic|confirm you['’]re not a robot|人机身份验证/i.test(bodyText)
  );

  const isVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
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
    if (nameMatch && nameMatch[1]) accountDisplayName = nameMatch[1].trim();
  }
  const footerEl = document.querySelector("sidenav-mavatar-footer");
  if (footerEl) {
    const fLines = (footerEl.innerText || "").split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
    if (!accountDisplayName && fLines[0]) accountDisplayName = fLines[0];
    accountTier = fLines.slice(1).find((s) => /^(Pro|Ultra|Advanced|Plus)$/i.test(s)) || "";
  }
  const av = document.querySelector("img.mavatar-image, img[src*='googleusercontent.com/a/']") || footerEl?.querySelector("img");
  if (av && av.src && !/ring\\/pr_/i.test(av.src)) accountAvatarUrl = av.src;

  let detectedModel = "";
  const modelBtn = document.querySelector(
    'button[data-test-id*="bard-mode"], button[aria-label*="model" i], button[aria-label*="模型"], .gds-mode-switch-button, bard-mode-switcher button'
  );
  if (modelBtn) {
    detectedModel = (modelBtn.innerText || modelBtn.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  }

  let status = "loading";
  if (hasCaptcha) status = "challenge_required";
  else if (isAuthHost || (hasSignInCta && !editorFound)) status = "login_required";
  else if (editorFound || (host === "gemini.google.com" && (detectedEmail || accountDisplayName || detectedModel))) status = "ready";

  return {
    status,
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

  const stopBtn = Array.from(document.querySelectorAll('button')).find((b) => {
    if (b.offsetParent === null) return false;
    const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).toLowerCase();
    return /stop|停止生成|停止回答|停止/.test(lbl) && !/start|开始/.test(lbl);
  });

  const startResearchBtn = Array.from(document.querySelectorAll('button')).find((b) => {
    if (b.offsetParent === null) return false;
    const t = ((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")).trim();
    return /^(start research|开始研究|确认研究计划)$/i.test(t) || /start research|开始研究/i.test(t);
  });

  const hasSpinner = !!document.querySelector(
    'mat-progress-bar, .response-streaming, [aria-busy="true"]'
  );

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

  return {
    count: unique.length,
    generating: Boolean(stopBtn || hasSpinner),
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
  }

  async withAccountLock(accountId, fn) {
    const prev = this.locks.get(accountId) || Promise.resolve();
    let release;
    const next = new Promise((r) => { release = r; });
    this.locks.set(accountId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(accountId) === next) {
        this.locks.delete(accountId);
      }
    }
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
      if (state?.status === "ready" && (!avatarDataUrl || (state.accountAvatarUrl && acc.accountAvatarUrl !== state.accountAvatarUrl))) {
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

      const updated = this.store.updateAccount(acc.id, {
        detectedEmail: state.detectedEmail || acc.detectedEmail,
        detectedModel: state.detectedModel || acc.detectedModel,
        accountDisplayName: state.accountDisplayName || acc.accountDisplayName || "",
        accountTier: state.accountTier || acc.accountTier || "",
        accountAvatarUrl: state.accountAvatarUrl || acc.accountAvatarUrl || "",
        ...(avatarDataUrl ? { accountAvatarDataUrl: avatarDataUrl } : {}),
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

  async _waitUntilReady(cdp, timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    let last = { status: "loading" };
    while (Date.now() < deadline) {
      last = await cdp.evaluate(INSPECT_PAGE_EXPR);
      if (last.status === "ready" || last.status === "login_required" || last.status === "challenge_required") {
        return last;
      }
      await sleep(700);
    }
    return last;
  }

  async _uploadFiles(cdp, files) {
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
      await cdp.send("DOM.setFileInputFiles", {
        nodeId: q.nodeId,
        files
      });
      await sleep(1800);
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
        await cdp.send("DOM.setFileInputFiles", {
          backendNodeId: ev.backendNodeId,
          files
        });
      } else {
        throw new Error("拦截到文件选择器但缺少 backendNodeId");
      }
      await sleep(2200);
      return { uploaded: files.length, method: "file-chooser-intercept", warnings };
    } finally {
      await cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
    }
  }

  async _trySelectModeAndModel(cdp, { mode, modelHint }) {
    const warnings = [];
    if (modelHint) {
      const res = await cdp.evaluate(`(async () => {
        const hint = ${JSON.stringify(String(modelHint).toLowerCase())};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const btn = document.querySelector(
          'button[data-test-id*="bard-mode"], bard-mode-switcher button, button[aria-label*="model" i], button[aria-label*="模型"]'
        );
        if (!btn) return { ok: false, reason: "switcher_not_found" };
        const current = (btn.innerText || "").toLowerCase();
        if (current.includes(hint)) return { ok: true, already: true, current };
        btn.click();
        await sleep(450);
        const opt = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], button')).find((el) => {
          if (el.offsetParent === null) return false;
          return (el.innerText || "").toLowerCase().includes(hint);
        });
        if (opt) {
          opt.click();
          await sleep(400);
          return { ok: true, picked: (opt.innerText || "").trim().slice(0, 60) };
        }
        document.body.click();
        return { ok: false, reason: "option_not_found" };
      })()`).catch(() => ({ ok: false }));
      if (!res?.ok) {
        warnings.push(`未能自动切换到模型「${modelHint}」，已沿用当前页面默认模型`);
      }
    }

    if (mode === "deep_research") {
      const res = await cdp.evaluate(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const findDR = () => Array.from(document.querySelectorAll('button, [role="menuitem"], [role="option"]')).find((el) => {
          if (el.offsetParent === null) return false;
          const t = ((el.innerText || "") + " " + (el.getAttribute("aria-label") || "")).toLowerCase();
          return /deep research|深度研究/.test(t);
        });
        let dr = findDR();
        if (!dr) {
          const toolsBtn = Array.from(document.querySelectorAll('button')).find((b) => {
            if (b.offsetParent === null) return false;
            const t = ((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")).toLowerCase();
            return /^(tools|工具)$/.test(t.trim()) || /tools|工具/.test(t);
          });
          if (toolsBtn) {
            toolsBtn.click();
            await sleep(450);
            dr = findDR();
          }
        }
        if (dr) {
          dr.click();
          await sleep(400);
          return { ok: true };
        }
        return { ok: false };
      })()`).catch(() => ({ ok: false }));
      if (!res?.ok) {
        warnings.push("未在当前页面找到 Deep Research 入口（可能该账号未开通或页面已改版），已改用普通联网模式继续。");
      }
    }
    return warnings;
  }

  async _askSingle({
    prompt,
    files = [],
    account = "",
    chatUrl = "",
    mode = "default",
    modelHint = "",
    timeoutSec = 0,
    skipAutoStop = false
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
    const acc = this.store.resolveAccount(account);
    if (!acc) throw new Error(`未找到账号槽位: ${account}`);

    const effTimeoutSec = Number(timeoutSec) > 0
      ? Number(timeoutSec)
      : (mode === "deep_research" ? cfg.deepResearchTimeoutSec : cfg.defaultTimeoutSec);

    return this.withAccountLock(acc.id, async () => {
      const startedAt = Date.now();
      const warnings = [];
      let cdp = null;
      try {
        await this.browser.ensureRunning(acc.id, { skipAutoStop: Boolean(skipAutoStop) });
        const targetUrl = chatUrl || GEMINI_APP_URL;
        const target = await this.browser.getOrCreateGeminiTarget(acc.port, targetUrl, {
          accountId: acc.id,
          role: "worker"
        });
        cdp = new CdpClient(target.webSocketDebuggerUrl);
        await cdp.connect();
        await cdp.send("Runtime.enable");
        await cdp.send("Page.enable");

        // 导航到新对话或指定续聊页
        const curUrl = await cdp.evaluate("location.href").catch(() => "");
        if (chatUrl) {
          if (curUrl !== chatUrl) {
            await cdp.navigate(chatUrl, 25000);
            await sleep(1200);
          }
        } else {
          // 每次新任务强制打开干净的 /app 避免串上下文
          await cdp.navigate(GEMINI_APP_URL, 25000);
          await sleep(1200);
        }

        const pageState = await this._waitUntilReady(cdp, 25000);
        this.store.updateAccount(acc.id, {
          detectedEmail: pageState.detectedEmail || acc.detectedEmail,
          detectedModel: pageState.detectedModel || acc.detectedModel,
          lastStatus: pageState.status || "unknown",
          lastCheckedAt: Date.now()
        });

        if (pageState.status === "login_required") {
          const msg = `账号槽位「${acc.label}」尚未登录 Google 账号。请调用 lens_open_login 或在苍蓝星瞳侧栏点击「打开登录窗口」完成手动登录后重试。`;
          this.store.appendHistory({
            accountId: acc.id, accountLabel: acc.label, mode, prompt: cleanPrompt,
            files: resolvedFiles, status: "login_required", error: msg, durationMs: Date.now() - startedAt
          });
          return { ok: false, code: "LOGIN_REQUIRED", accountId: acc.id, accountLabel: acc.label, message: msg };
        }
        if (pageState.status === "challenge_required") {
          const msg = `账号槽位「${acc.label}」触发了 Google 安全验证，请打开可视化窗口手动完成验证后重试（插件不会自动绕过验证）。`;
          this.store.appendHistory({
            accountId: acc.id, accountLabel: acc.label, mode, prompt: cleanPrompt,
            files: resolvedFiles, status: "challenge_required", error: msg, durationMs: Date.now() - startedAt
          });
          return { ok: false, code: "CHALLENGE_REQUIRED", accountId: acc.id, accountLabel: acc.label, message: msg };
        }
        if (pageState.status !== "ready") {
          throw new Error(`Gemini 页面未就绪（status=${pageState.status}, url=${pageState.url}）`);
        }

        // 选模型 / 模式
        const modeWarns = await this._trySelectModeAndModel(cdp, { mode, modelHint });
        warnings.push(...modeWarns);

        // 静默上传本地文件
        if (resolvedFiles.length > 0) {
          const up = await this._uploadFiles(cdp, resolvedFiles);
          if (up.warnings?.length) warnings.push(...up.warnings);
        }

        // 记录发送前的回复数
        const before = await cdp.evaluate(EXTRACT_RESPONSES_EXPR);
        const beforeCount = Number(before?.count) || 0;
        const beforeText = String(before?.text || "");

        // 聚焦输入框并注入完整文本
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

        await cdp.insertText(cleanPrompt);
        await sleep(350);

        // 点击发送按钮（失败则回车）
        const sent = await cdp.evaluate(`(() => {
          const btns = Array.from(document.querySelectorAll('button'));
          const sendBtn = btns.find((b) => {
            if (b.offsetParent === null || b.disabled) return false;
            const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.className || "")).toLowerCase();
            return /send message|send|发送|submit/.test(lbl) && !/stop|停止/.test(lbl);
          });
          if (sendBtn) {
            sendBtn.click();
            return true;
          }
          return false;
        })()`);
        if (!sent) {
          await cdp.pressEnter();
        }

        // 轮询等待回答生成完毕
        const deadline = Date.now() + effTimeoutSec * 1000;
        let lastText = "";
        let stableTicks = 0;
        let finalSnap = null;
        let researchClicked = false;

        while (Date.now() < deadline) {
          await sleep(1200);
          const snap = await cdp.evaluate(EXTRACT_RESPONSES_EXPR);
          const curHost = await cdp.evaluate("location.hostname").catch(() => "");
          if (/accounts\.google\.com/i.test(curHost)) {
            return {
              ok: false,
              code: "LOGIN_REQUIRED",
              accountId: acc.id,
              accountLabel: acc.label,
              message: "生成期间账号跳转到登录页，请手动重新登录后重试。"
            };
          }

          // Deep Research 二次确认计划按钮
          if (mode === "deep_research" && snap.hasStartResearchBtn && !researchClicked) {
            researchClicked = true;
            await cdp.evaluate(`(() => {
              const b = Array.from(document.querySelectorAll('button')).find((el) => {
                if (el.offsetParent === null) return false;
                const t = ((el.innerText || "") + " " + (el.getAttribute("aria-label") || "")).trim();
                return /start research|开始研究|确认研究计划/i.test(t);
              });
              if (b) b.click();
            })()`).catch(() => {});
            stableTicks = 0;
            continue;
          }

          const hasNewResponse =
            snap.count > beforeCount ||
            (snap.count > 0 && snap.text && snap.text !== beforeText);

          if (hasNewResponse && snap.text) {
            if (!snap.generating && snap.text === lastText) {
              stableTicks += 1;
              if (stableTicks >= 2) {
                finalSnap = snap;
                break;
              }
            } else {
              stableTicks = 0;
              lastText = snap.text;
            }
          }
        }

        if (!finalSnap) {
          const fallbackSnap = await cdp.evaluate(EXTRACT_RESPONSES_EXPR).catch(() => null);
          if (fallbackSnap?.text && fallbackSnap.text !== beforeText) {
            warnings.push(`达到超时阈值 (${effTimeoutSec}s)，返回当前已生成的最新内容`);
            finalSnap = fallbackSnap;
          } else {
            throw new Error(`等待 Gemini 回复超时 (${effTimeoutSec}s)`);
          }
        }

        const durationMs = Date.now() - startedAt;
        const record = this.store.appendHistory({
          accountId: acc.id,
          accountLabel: acc.label,
          chatUrl: finalSnap.url || "",
          mode,
          modelDetected: pageState.detectedModel || acc.detectedModel,
          prompt: cleanPrompt,
          files: resolvedFiles,
          status: "ok",
          durationMs,
          answer: finalSnap.text,
          sources: finalSnap.sources || []
        });

        return {
          ok: true,
          historyId: record.id,
          accountId: acc.id,
          accountLabel: acc.label,
          detectedEmail: pageState.detectedEmail || acc.detectedEmail || "",
          modelDetected: pageState.detectedModel || acc.detectedModel || "",
          chatUrl: finalSnap.url || "",
          uploadedFiles: resolvedFiles.map((f) => path.basename(f)),
          durationMs,
          warnings,
          sources: finalSnap.sources || [],
          answer: finalSnap.text
        };
      } catch (err) {
        const msg = err?.message || String(err);
        this.store.appendHistory({
          accountId: acc.id,
          accountLabel: acc.label,
          mode,
          prompt: cleanPrompt,
          files: resolvedFiles,
          status: "error",
          error: msg,
          durationMs: Date.now() - startedAt
        });
        return {
          ok: false,
          code: "EXECUTION_ERROR",
          accountId: acc.id,
          accountLabel: acc.label,
          message: msg
        };
      } finally {
        try { cdp?.close(); } catch {}
      }
    });
  }

  _looksRateLimited(res) {
    if (!res) return true;
    if (!res.ok) {
      return ["EXECUTION_ERROR", "LOGIN_REQUIRED", "CHALLENGE_REQUIRED"].includes(res.code);
    }
    const ans = String(res.answer || "");
    return ans.length < 240 && /(达到上限|已达上限|稍后再试|rate limit|too many requests|try again later|quota exceeded)/i.test(ans);
  }

  async ask(params = {}) {
    const cfg = this.store.getConfig();
    const first = await this._askSingle(params);
    if (!cfg.enableFailoverSwitch || params.chatUrl || !this._looksRateLimited(first)) {
      return first;
    }

    const tried = new Set([first.accountId].filter(Boolean));
    const candidates = cfg.accounts.filter((a) => !tried.has(a.id) && a.lastStatus === "ready");
    if (!candidates.length) return first;

    const failoverHistory = [{ accountId: first.accountId, reason: first.message || first.code || "rate_limited" }];
    for (const nextAcc of candidates) {
      const retry = await this._askSingle({
        ...params,
        account: nextAcc.id,
        skipAutoStop: Boolean(params.skipAutoStop || cfg.enableParallelBatch)
      });
      if (retry.ok && !this._looksRateLimited(retry)) {
        return { ...retry, failoverFrom: first.accountId, failoverHistory };
      }
      failoverHistory.push({ accountId: nextAcc.id, reason: retry.message || retry.code || "rate_limited" });
    }
    return { ...first, failoverHistory };
  }

  async batchAsk(tasks = []) {
    const cfg = this.store.getConfig();
    if (!cfg.enableParallelBatch) {
      return {
        ok: false,
        code: "PARALLEL_DISABLED",
        message: "多账号并行派发默认关闭。如需启用，请在苍蓝星瞳侧栏「引擎设置」中勾选开启「允许 MCP 多账号并行派发」。"
      };
    }
    if (!Array.isArray(tasks) || tasks.length === 0) {
      throw new Error("tasks 必须是非空数组");
    }
    const maxTasks = Math.min(tasks.length, 6);
    const slice = tasks.slice(0, maxTasks);
    const readyPool = cfg.accounts.filter((a) => a.lastStatus === "ready");
    const pool = readyPool.length ? readyPool : cfg.accounts;

    const jobs = slice.map((t, idx) => {
      const assignedAcc = t.account || pool[idx % pool.length]?.id || "";
      return this.ask({
        prompt: t.prompt,
        files: Array.isArray(t.files) ? t.files : [],
        account: assignedAcc,
        chatUrl: t.chatUrl || "",
        mode: t.mode || "default",
        modelHint: t.modelHint || "",
        timeoutSec: Number(t.timeoutSec) || 0,
        skipAutoStop: true
      }).then((res) => ({ index: idx, requestedAccount: assignedAcc, ...res }));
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
