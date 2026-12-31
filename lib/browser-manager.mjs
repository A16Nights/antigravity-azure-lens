import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { CdpClient } from "./cdp-client.mjs";

export const GEMINI_APP_URL = "https://gemini.google.com/app";

const BLOCKED_BROWSER_EXTS = new Set([
  ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe", ".js", ".mjs", ".cjs", ".jse", ".wsf", ".wsh", ".sh", ".py", ".rb", ".pl"
]);

function badRequestError(msg) {
  const err = new Error(msg);
  err.statusCode = 400;
  return err;
}

export function validateBrowserPath(rawPath) {
  const cleaned = String(rawPath || "").trim();
  if (!cleaned) return "";
  if (/[\r\n\0]/.test(cleaned)) {
    throw badRequestError("浏览器路径包含非法控制字符");
  }
  const ext = path.extname(cleaned).toLowerCase();
  if (ext && BLOCKED_BROWSER_EXTS.has(ext)) {
    throw badRequestError(`出于安全防护，禁止将脚本文件 (${ext}) 设为浏览器可执行路径`);
  }
  if (fs.existsSync(cleaned)) {
    const st = fs.statSync(cleaned);
    if (!st.isFile()) {
      throw badRequestError("浏览器路径必须指向可执行文件，不能是目录");
    }
  }
  return cleaned;
}

export function parseProxyUrl(rawProxy) {
  const raw = String(rawProxy || "").trim();
  if (!raw) return null;
  if (/[\s\r\n\0]/.test(raw)) return null;
  const normalizedInput = /^[a-z0-9+.-]+:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const u = new URL(normalizedInput);
    const proto = u.protocol.toLowerCase();
    // Chromium --proxy-server 不识别 socks5h://，且不支持内联账密认证
    if (!["http:", "https:", "socks4:", "socks5:"].includes(proto)) {
      return null;
    }
    if (u.username || u.password) {
      return null;
    }
    if (u.pathname && u.pathname !== "/") return null;
    if (u.search || u.hash) return null;
    const port = Number(u.port) || (proto === "https:" ? 443 : (proto.startsWith("socks") ? 1080 : 80));
    const rawHost = String(u.hostname || "");
    const cleanHost = rawHost.replace(/^\[(.*)\]$/, "$1");
    if (!cleanHost || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    const hostPart = cleanHost.includes(":") ? `[${cleanHost}]` : cleanHost;
    const normalized = `${proto}//${hostPart}:${port}`;
    return {
      raw,
      normalized,
      protocol: proto.replace(/:$/, ""),
      host: cleanHost,
      port
    };
  } catch {
    return null;
  }
}

export function normalizeProxyInput(rawProxy, { allowEmpty = true } = {}) {
  const raw = String(rawProxy || "").trim();
  if (!raw) {
    if (allowEmpty) return "";
    throw badRequestError("代理地址不能为空");
  }
  if (/^socks5h:\/\//i.test(raw)) {
    throw badRequestError("Chromium 不支持 socks5h:// 协议，请改用 socks5://");
  }
  if (/@/.test(raw)) {
    throw badRequestError("Chromium --proxy-server 不支持内联账号密码（user:pass@），请改用本地无鉴权代理转发");
  }
  const parsed = parseProxyUrl(raw);
  if (!parsed) {
    throw badRequestError("代理地址格式无效，请使用如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808");
  }
  return parsed.normalized;
}

export function normalizeProxyKey(rawProxy) {
  const raw = String(rawProxy || "").trim();
  if (!raw || raw.toLowerCase() === "direct") return "direct";
  const parsed = parseProxyUrl(raw);
  return parsed ? parsed.normalized.toLowerCase() : raw.toLowerCase();
}

export function testProxyConnection(rawProxy, timeoutMs = 4500) {
  let normalized = "";
  try {
    normalized = normalizeProxyInput(rawProxy, { allowEmpty: false });
  } catch (err) {
    return Promise.resolve({
      ok: false,
      error: err?.message || "代理地址格式无效，请使用如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808"
    });
  }
  const parsed = parseProxyUrl(normalized);
  if (!parsed) {
    return Promise.resolve({
      ok: false,
      error: "代理地址格式无效，请使用如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808"
    });
  }
  const startedAt = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const sock = net.connect({ host: parsed.host, port: parsed.port });
    const done = (result) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      resolve(result);
    };
    const timer = setTimeout(() => {
      done({
        ok: false,
        protocol: parsed.protocol,
        host: parsed.host,
        port: parsed.port,
        latencyMs: Date.now() - startedAt,
        error: `连接 ${parsed.host}:${parsed.port} 超时（${timeoutMs}ms）`
      });
    }, Math.max(1000, Number(timeoutMs) || 4500));

    sock.once("connect", () => {
      clearTimeout(timer);
      done({
        ok: true,
        protocol: parsed.protocol,
        host: parsed.host,
        port: parsed.port,
        latencyMs: Date.now() - startedAt
      });
    });
    sock.once("error", (err) => {
      clearTimeout(timer);
      done({
        ok: false,
        protocol: parsed.protocol,
        host: parsed.host,
        port: parsed.port,
        latencyMs: Date.now() - startedAt,
        error: err?.message || `无法连接 ${parsed.host}:${parsed.port}`
      });
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function detectInstalledBrowsers() {
  let candidates = [];
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || "";
    candidates = [
      { name: "Google Chrome", path: path.join(pf, "Google", "Chrome", "Application", "chrome.exe") },
      { name: "Google Chrome (x86)", path: path.join(pf86, "Google", "Chrome", "Application", "chrome.exe") },
      { name: "Google Chrome (User)", path: path.join(local, "Google", "Chrome", "Application", "chrome.exe") },
      { name: "Microsoft Edge", path: path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe") },
      { name: "Microsoft Edge (x64)", path: path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe") },
      { name: "Brave", path: path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
      { name: "Brave (User)", path: path.join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
      { name: "Chromium", path: path.join(local, "Chromium", "Application", "chrome.exe") }
    ];
  } else if (process.platform === "darwin") {
    candidates = [
      { name: "Google Chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { name: "Microsoft Edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { name: "Brave", path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" },
      { name: "Chromium", path: "/Applications/Chromium.app/Contents/MacOS/Chromium" }
    ];
  } else {
    candidates = [
      { name: "Google Chrome", path: "/usr/bin/google-chrome" },
      { name: "Google Chrome Stable", path: "/usr/bin/google-chrome-stable" },
      { name: "Chromium", path: "/usr/bin/chromium" },
      { name: "Chromium Browser", path: "/usr/bin/chromium-browser" },
      { name: "Microsoft Edge", path: "/usr/bin/microsoft-edge" },
      { name: "Brave", path: "/usr/bin/brave-browser" }
    ];
  }

  const seen = new Set();
  const found = [];
  for (const c of candidates) {
    if (!c.path) continue;
    const norm = c.path.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (fs.existsSync(c.path)) found.push(c);
  }
  return found;
}

export function resolveBrowserExecutable(configuredPath = "") {
  if (configuredPath && fs.existsSync(configuredPath)) {
    return configuredPath;
  }
  const found = detectInstalledBrowsers();
  if (found.length > 0) return found[0].path;
  throw new Error(
    "未检测到可用的 Chromium 浏览器（Chrome / Edge / Brave）。请在苍蓝星瞳面板中手动指定浏览器可执行文件路径。"
  );
}

async function fetchJson(url, timeoutMs = 2500) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export class BrowserManager {
  constructor(store) {
    this.store = store;
  }

  async probeCdp(port) {
    try {
      const version = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1800);
      const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`, 2000);
      return {
        alive: true,
        browser: version?.Browser || "",
        wsBrowserUrl: version?.webSocketDebuggerUrl || "",
        targets: Array.isArray(targets) ? targets : []
      };
    } catch {
      return { alive: false, browser: "", wsBrowserUrl: "", targets: [] };
    }
  }

  async stopAccount(accountId) {
    const cfg = this.store.getConfig();
    const acc = this.store.resolveAccount(accountId);
    const sessions = this.store.getRuntimeSessions();
    const sess = sessions[accountId];
    const port = acc?.port || sess?.port;

    if (port) {
      const probe = await this.probeCdp(port);
      if (probe.alive && probe.wsBrowserUrl) {
        try {
          const cdp = new CdpClient(probe.wsBrowserUrl, { connectTimeoutMs: 2500 });
          await cdp.connect();
          await cdp.send("Browser.close", {}, 3000).catch(() => {});
          cdp.close();
          for (let i = 0; i < 12; i++) {
            await sleep(250);
            const p2 = await this.probeCdp(port);
            if (!p2.alive) break;
          }
        } catch {}
      }
    }

    if (sess?.pid) {
      try { process.kill(sess.pid); } catch {}
    }
    this.store.clearRuntimeSession(accountId);
    return { stopped: true, accountId };
  }

  async stopAll(exceptAccountId = null, { preserveLive = false } = {}) {
    const cfg = this.store.getConfig();
    const sessions = this.store.getRuntimeSessions();
    const now = Date.now();
    const stopped = [];
    for (const acc of [...cfg.accounts, cfg.guestAccount].filter(Boolean)) {
      if (exceptAccountId && acc.id === exceptAccountId) continue;
      const sess = sessions[acc.id];
      if (preserveLive && sess?.liveActiveUntil && Number(sess.liveActiveUntil) > now) {
        continue;
      }
      const probe = await this.probeCdp(acc.port);
      if (probe.alive || sess) {
        await this.stopAccount(acc.id);
        stopped.push(acc.id);
      }
    }
    return stopped;
  }

  async ensureRunning(accountId, { visible = null, forceRestart = false, url = GEMINI_APP_URL, appMode = null, skipAutoStop = false } = {}) {
    const cfg = this.store.getConfig();
    const acc = this.store.resolveAccount(accountId);
    if (!acc) throw new Error(`账号槽位不存在: ${accountId}`);

    if (cfg.autoStopPreviousAccount && !skipAutoStop && !cfg.enableParallelBatch) {
      await this.stopAll(acc.id, { preserveLive: true });
    }

    const existing = await this.probeCdp(acc.port);
    if (existing.alive && !forceRestart) {
      return { account: acc, probe: existing, launched: false };
    }

    if (existing.alive && forceRestart) {
      await this.stopAccount(acc.id);
    }

    const exe = resolveBrowserExecutable(validateBrowserPath(cfg.browserPath));
    const profileDir = this.store.getProfileDir(acc.id);
    const shouldShow = visible === null ? !cfg.launchMinimized : Boolean(visible);
    const useAppMode = appMode === null ? Boolean(cfg.appWindowMode) : Boolean(appMode);
    const useHeadless = !shouldShow && cfg.backgroundMode !== "headed-minimized";
    const useStealth = cfg.stealthMode !== false;
    const rawProxy = acc.proxy || cfg.defaultProxy || "";
    const proxy = rawProxy ? normalizeProxyInput(rawProxy, { allowEmpty: true }) : "";
    const bypassList = String(cfg.proxyBypassList || "").trim();

    const args = [
      `--remote-debugging-port=${acc.port}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-features=CalculateNativeWinOcclusion,msEdgeSleepingTabs",
      "--window-size=1280,860"
    ];
    if (useStealth) {
      args.push(
        "--disable-blink-features=AutomationControlled",
        "--disable-infobars",
        "--lang=zh-CN"
      );
    }
    if (!shouldShow) {
      if (useHeadless) {
        args.unshift("--headless=new");
      } else {
        // 默认使用真有头最小化窗口，保留完整桌面渲染指纹，显著降低 Google /sorry/index 风控概率
        args.push("--start-minimized");
      }
    }
    if (proxy) {
      args.push(`--proxy-server=${proxy}`);
      if (bypassList) {
        args.push(`--proxy-bypass-list=${bypassList}`);
      }
    }
    if (useAppMode && shouldShow) {
      args.push(`--app=${url}`);
    } else {
      args.push(url);
    }

    const child = spawn(exe, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: useHeadless
    });
    child.unref();

    this.store.setRuntimeSession(acc.id, {
      pid: child.pid || 0,
      port: acc.port,
      visible: shouldShow,
      headless: useHeadless,
      backgroundMode: useHeadless ? "headless" : "headed-minimized",
      proxy,
      appMode: useAppMode,
      startedAt: Date.now()
    });

    const deadline = Date.now() + 18000;
    while (Date.now() < deadline) {
      await sleep(350);
      const probe = await this.probeCdp(acc.port);
      if (probe.alive) {
        return { account: acc, probe, launched: true };
      }
    }
    throw new Error(`启动浏览器后未能在 18 秒内连上 CDP 端口 ${acc.port}，请检查浏览器路径或端口占用。`);
  }

  async openLoginWindow(accountId, { appMode = null } = {}) {
    const cfg = this.store.getConfig();
    const acc = this.store.resolveAccount(accountId);
    if (!acc) throw new Error(`账号槽位不存在: ${accountId}`);

    const useAppMode = appMode === null ? Boolean(cfg.appWindowMode) : Boolean(appMode);
    const sess = this.store.getRuntimeSessions()[acc.id];
    const probe = await this.probeCdp(acc.port);
    // 如果之前是最小化启动，或窗口形态（普通窗 vs 纯净 --app 窗）与当前期望不同，平滑重开
    const needRestart = probe.alive && sess && (!sess.visible || Boolean(sess.appMode) !== useAppMode);
    const res = await this.ensureRunning(acc.id, {
      visible: true,
      forceRestart: needRestart,
      appMode: useAppMode,
      url: GEMINI_APP_URL
    });

    try {
      const target = await this.getOrCreateGeminiTarget(acc.port, GEMINI_APP_URL, {
        accountId: acc.id,
        role: "live"
      });
      const cdp = new CdpClient(target.webSocketDebuggerUrl);
      await cdp.connect();
      await cdp.send("Page.bringToFront", {}, 4000).catch(() => {});
      cdp.close();
    } catch {}

    return {
      ok: true,
      accountId: acc.id,
      label: acc.label,
      port: acc.port,
      profileDir: this.store.getProfileDir(acc.id),
      message: `已为槽位「${acc.label}」打开独立浏览器窗口，请在窗口中完成 Google 账号登录并确认能看到 Gemini 聊天输入框。`
    };
  }

  async _createNewTab(port, targetUrl = GEMINI_APP_URL) {
    const encoded = encodeURIComponent(targetUrl);
    let created = null;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/new?${encoded}`, { method: "PUT" });
      if (r.ok) created = await r.json();
    } catch {}
    if (!created?.webSocketDebuggerUrl) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/new?${encoded}`);
        if (r.ok) created = await r.json();
      } catch {}
    }
    // 兜底：通过 Browser CDP Target.createTarget 新建后台标签页（不抢焦点）
    if (!created?.webSocketDebuggerUrl) {
      const probe = await this.probeCdp(port);
      if (probe.alive && probe.wsBrowserUrl) {
        const cdp = new CdpClient(probe.wsBrowserUrl, { connectTimeoutMs: 4000 });
        await cdp.connect();
        try {
          const res = await cdp.send("Target.createTarget", { url: targetUrl, background: true }, 5000);
          if (res?.targetId) {
            await sleep(250);
            const p2 = await this.probeCdp(port);
            created = p2.targets.find((t) => t.id === res.targetId && t.webSocketDebuggerUrl) || null;
          }
        } finally {
          cdp.close();
        }
      }
    }
    if (!created?.webSocketDebuggerUrl) {
      throw new Error("无法在托管浏览器中创建独立的 Gemini 标签页");
    }
    return created;
  }

  async createIsolatedWorkerTarget(port, targetUrl = GEMINI_APP_URL) {
    const probe = await this.probeCdp(port);
    if (!probe.alive) {
      throw new Error(`CDP 端口 ${port} 未就绪`);
    }
    return await this._createNewTab(port, targetUrl);
  }

  async closeTarget(port, targetId) {
    if (!targetId) return false;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(targetId)}`);
      if (r.ok) return true;
    } catch {}
    try {
      const probe = await this.probeCdp(port);
      if (probe.alive && probe.wsBrowserUrl) {
        const cdp = new CdpClient(probe.wsBrowserUrl, { connectTimeoutMs: 3000 });
        await cdp.connect();
        try {
          await cdp.send("Target.closeTarget", { targetId }, 4000);
          return true;
        } finally {
          cdp.close();
        }
      }
    } catch {}
    return false;
  }

  async getOrCreateGeminiTarget(port, targetUrl = GEMINI_APP_URL, { accountId = "", role = "worker", excludeTargetIds = [] } = {}) {
    const probe = await this.probeCdp(port);
    if (!probe.alive) {
      throw new Error(`CDP 端口 ${port} 未就绪`);
    }
    const excluded = new Set((Array.isArray(excludeTargetIds) ? excludeTargetIds : []).filter(Boolean));
    const pages = probe.targets.filter(
      (t) =>
        t.type === "page" &&
        t.webSocketDebuggerUrl &&
        !excluded.has(t.id) &&
        !/^(chrome-extension|edge|chrome|devtools):\/\//i.test(String(t.url || ""))
    );
    const sessions = accountId ? this.store.getRuntimeSessions() : {};
    const sess = accountId ? (sessions[accountId] || {}) : {};
    const liveId = String(sess.liveTargetId || "");
    const workerId = String(sess.workerTargetId || "");

    const isGeminiApp = (t) => /^https:\/\/gemini\.google\.com/i.test(String(t?.url || ""));
    const isGeminiOrAuth = (t) =>
      /^https:\/\/(gemini\.google\.com|accounts\.google\.com)/i.test(String(t?.url || ""));

    if (role === "live") {
      // 优先复用专属 Live 标签页（若其仍在正常网页而非扩展页）
      const existingLive = liveId && pages.find((t) => t.id === liveId && t.id !== workerId && isGeminiOrAuth(t));
      if (existingLive) return existingLive;

      // 其次优先挑已经在 gemini.google.com 的标签页
      const freePages = pages.filter((t) => t.id !== workerId);
      const picked = freePages.find(isGeminiApp) || freePages.find(isGeminiOrAuth) || freePages[0];
      if (picked) {
        if (accountId) this.store.patchRuntimeSession(accountId, { port, liveTargetId: picked.id });
        return picked;
      }

      const created = await this._createNewTab(port, targetUrl);
      if (accountId) this.store.patchRuntimeSession(accountId, { port, liveTargetId: created.id });
      return created;
    }

    // role === "worker"：严格避开侧栏正在交互的 Live 标签页，实现物理隔离零打扰
    const existingWorker = workerId && pages.find((t) => t.id === workerId && t.id !== liveId && isGeminiOrAuth(t));
    if (existingWorker) return existingWorker;

    const nonLivePages = pages.filter((t) => t.id !== liveId);
    const pickedWorker = nonLivePages.find(isGeminiApp) || nonLivePages.find(isGeminiOrAuth) || nonLivePages[0];
    if (pickedWorker) {
      if (accountId) this.store.patchRuntimeSession(accountId, { port, workerTargetId: pickedWorker.id });
      return pickedWorker;
    }

    // 现有标签页正被 Live 占用或没有任何标签页 → 静默新开第二个独立标签页给 Worker 专用
    const createdWorker = await this._createNewTab(port, targetUrl);
    if (accountId) this.store.patchRuntimeSession(accountId, { port, workerTargetId: createdWorker.id });
    return createdWorker;
  }
}
