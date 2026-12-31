import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LensStore, getLensStorageInfo, migrateLensStorage, resetLensStorage } from "../../lib/lens-store.mjs";
import { BrowserManager, detectInstalledBrowsers, testProxyConnection } from "../../lib/browser-manager.mjs";
import { GeminiDriver } from "../../lib/gemini-driver.mjs";
import { ChatBridge } from "../../lib/chat-bridge.mjs";
import { pruneTempCacheDir } from "../../lib/cache-gc.mjs";
import { checkGithubUpdate, readPluginVersion, applyPluginUpdate } from "../../lib/update-checker.mjs";
import {
  isLeftSidebarEnabled,
  setLeftSidebarEnabled,
  listOwnedPluginsNavState,
  registerSidecarRuntime,
  refreshAntigravityMcpServers,
  injectSidebarToggleWidget
} from "../../lib/sidebar-nav.mjs";
import { handleAzureThemeHttp, openLocalUrlInBrowser, openExternalUrlInBrowser } from "../../lib/azure-theme.mjs";
import { injectAzureUiKit } from "../../lib/azure-ui-kit.mjs";
import { handleAzureOnboardingHttp, injectAzureOnboarding } from "../../lib/azure-onboarding.mjs";
import { LENS_ONBOARDING_GUIDE } from "./onboarding-guide.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..", "..");
const HTML_PATH = path.join(__dirname, "index.html");
const CSS_PATH = path.join(__dirname, "styles.css");
const JS_PATH = path.join(__dirname, "app.js");
const CHAT_JS_PATH = path.join(__dirname, "chat-view.js");
const PLUGIN_ID = "azure-lens";
const GITHUB_REPO = "A16Nights/antigravity-azure-lens";

const store = new LensStore();
store.ensureInitialized();
const browser = new BrowserManager(store);
const driver = new GeminiDriver(store, browser);
const chatBridge = new ChatBridge(store, browser);

function captureScreenPng(destPath) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      reject(new Error("当前仅支持 Windows 一键截屏"));
      return;
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const safeOut = destPath.replace(/'/g, "''");
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "Add-Type -AssemblyName System.Drawing;",
      "$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;",
      "$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height);",
      "$g = [System.Drawing.Graphics]::FromImage($bmp);",
      "$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size);",
      `$bmp.Save('${safeOut}', [System.Drawing.Imaging.ImageFormat]::Png);`,
      "$g.Dispose(); $bmp.Dispose();"
    ].join(" ");
    execFile("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true, timeout: 15000 }, (err) => {
      if (err) { reject(err); return; }
      resolve(destPath);
    });
  });
}

function pickLocalFilesDialog() {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      resolve([]);
      return;
    }
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$d = New-Object System.Windows.Forms.OpenFileDialog;",
      "$d.Title = '选择要发给 Gemini 的本机文件（可多选）';",
      "$d.Multiselect = $true;",
      "$d.Filter = '所有文件 (*.*)|*.*';",
      "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.FileNames | ForEach-Object { [Console]::Out.WriteLine($_) } }"
    ].join(" ");
    execFile("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], { windowsHide: true, timeout: 120000 }, (err, stdout) => {
      if (err) { reject(err); return; }
      const files = String(stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      resolve(files);
    });
  });
}

const PORT = parseInt(
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.PORT || "18812",
  10
);
const TOKEN = (
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
  process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
  process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
  ""
).trim();

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function isAllowedLocalOrigin(req) {
  const origin = String(req.headers?.origin || "").trim();
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(String(req.method || "GET").toUpperCase());
  if (!origin) return true;
  if (origin === "null") {
    // 防止恶意网页通过 <iframe sandbox> 发出 Origin: null 的本地 CSRF POST
    return !isWrite;
  }
  try {
    const u = new URL(origin);
    if (u.protocol === "plugin:" || u.protocol === "vscode-webview:") return true;
    const h = u.hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

function hasSafePostHeader(req) {
  const ct = String(req.headers?.["content-type"] || "").toLowerCase();
  if (ct.includes("application/json")) return true;
  if (
    req.headers["x-sidecar-token"] ||
    req.headers["x-codeium-sidecar-token"] ||
    req.headers["x-antigravity-token"] ||
    req.headers["x-requested-with"]
  ) {
    return true;
  }
  return false;
}

function safeTokenEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isAuthorized(req, urlObj) {
  if (!TOKEN) return true;
  const headerToken =
    req.headers["x-codeium-sidecar-token"] ||
    req.headers["x-sidecar-token"] ||
    req.headers["x-antigravity-token"] ||
    String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const queryToken = urlObj.searchParams.get("token") || "";
  return safeTokenEqual(headerToken, TOKEN) || safeTokenEqual(queryToken, TOKEN);
}

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (c) => {
      if (settled) return;
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c), "utf8");
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        req.destroy();
        const err = new Error("Body too large");
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error("Invalid JSON");
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on("error", (e) => {
      if (settled) return;
      settled = true;
      reject(e);
    });
  });
}

async function buildFullState() {
  const cfg = store.getConfig();
  const accounts = [];
  for (const acc of cfg.accounts) {
    const probe = await browser.probeCdp(acc.port);
    accounts.push({
      ...acc,
      isActive: acc.id === cfg.activeAccountId,
      browserRunning: probe.alive,
      profileDir: store.getProfileDir(acc.id)
    });
  }
  return {
    ok: true,
    version: readPluginVersion(PLUGIN_ROOT),
    dataDir: store.dataDir,
    config: cfg,
    accounts,
    guestAccount: await browser.probeCdp(cfg.guestAccount.port).then(probe => ({
      ...cfg.guestAccount, isGuest: true, isActive: cfg.activeAccountId === "guest",
      browserRunning: probe.alive, browser: probe.browser || "", profileDir: store.getProfileDir("guest")
    })),
    browsers: detectInstalledBrowsers(),
    activeRuns: store.getActiveRuns(),
    riskCooldowns: driver.listRiskCooldowns(),
    history: store.getHistory(60),
    sidebar: {
      enabled: isLeftSidebarEnabled(PLUGIN_ID),
      plugins: listOwnedPluginsNavState()
    }
  };
}

let actualPort = PORT;
function getWebUrl() {
  return TOKEN
    ? `http://127.0.0.1:${actualPort}/?token=${encodeURIComponent(TOKEN)}`
    : `http://127.0.0.1:${actualPort}/`;
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || "/", `http://127.0.0.1:${actualPort}`);
    const pathname = urlObj.pathname;

    if (!isAllowedLocalOrigin(req)) {
      sendJson(res, 403, { ok: false, error: "Forbidden origin" });
      return;
    }

    if (pathname === "/health" || pathname === "/healthz") {
      sendJson(res, 200, { ok: true, plugin: PLUGIN_ID, port: actualPort });
      return;
    }

    const STATIC_FILES = {
      "/styles.css": ["styles.css", "text/css; charset=utf-8"],
      "/gemini-theme.css": ["gemini-theme.css", "text/css; charset=utf-8"],
      "/monitor.css": ["monitor.css", "text/css; charset=utf-8"],
      "/app.js": ["app.js", "application/javascript; charset=utf-8"],
      "/monitor-view.js": ["monitor-view.js", "application/javascript; charset=utf-8"],
      "/proxy-view.js": ["proxy-view.js", "application/javascript; charset=utf-8"],
      "/chat-view.js": ["chat-view.js", "application/javascript; charset=utf-8"],
      "/gem-icons.js": ["gem-icons.js", "application/javascript; charset=utf-8"],
      "/gem-md.js": ["gem-md.js", "application/javascript; charset=utf-8"],
      "/gem-preview.js": ["gem-preview.js", "application/javascript; charset=utf-8"],
      "/gem-sidebar.js": ["gem-sidebar.js", "application/javascript; charset=utf-8"],
      "/gem-modal.js": ["gem-modal.js", "application/javascript; charset=utf-8"],
      "/storage-card.js": ["storage-card.js", "application/javascript; charset=utf-8"],
      "/gemini-sparkle.svg": ["gemini-sparkle.svg", "image/svg+xml; charset=utf-8"]
    };
    if (STATIC_FILES[pathname]) {
      const [fname, mime] = STATIC_FILES[pathname];
      const fpath = path.join(__dirname, fname);
      if (!fs.existsSync(fpath)) { sendJson(res, 404, { ok: false, error: "Static file missing" }); return; }
      res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
      res.end(fs.readFileSync(fpath, "utf8"));
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      const rawHtml = fs.readFileSync(HTML_PATH, "utf8");
      const html = injectAzureOnboarding(
        injectAzureUiKit(injectSidebarToggleWidget(rawHtml, PLUGIN_ID), PLUGIN_ID),
        PLUGIN_ID,
        LENS_ONBOARDING_GUIDE
      );
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (!pathname.startsWith("/api/")) {
      sendJson(res, 404, { ok: false, error: "Not found" });
      return;
    }

    if (!isAuthorized(req, urlObj)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }

    if (await handleAzureThemeHttp(req, res)) return;
    if (await handleAzureOnboardingHttp(req, res, PLUGIN_ID, LENS_ONBOARDING_GUIDE.version)) return;

    if (req.method === "GET" && pathname === "/api/sidebar-nav") {
      sendJson(res, 200, {
        ok: true,
        pluginId: PLUGIN_ID,
        showInLeftSidebar: isLeftSidebarEnabled(PLUGIN_ID),
        plugins: listOwnedPluginsNavState()
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/storage") {
      sendJson(res, 200, { ok: true, ...getLensStorageInfo() });
      return;
    }

    if (req.method === "GET" && pathname === "/api/state") {
      sendJson(res, 200, await buildFullState());
      return;
    }

    if (req.method === "GET" && pathname === "/api/active-runs") {
      sendJson(res, 200, { ok: true, activeRuns: store.getActiveRuns() });
      return;
    }

    if (req.method === "GET" && pathname === "/api/check-update") {
      const force = urlObj.searchParams.get("force") === "1";
      const upd = await checkGithubUpdate({ pluginRoot: PLUGIN_ROOT, repo: GITHUB_REPO, force, selfUpdateSupported: true });
      sendJson(res, 200, upd);
      return;
    }
    if (req.method === "POST" && pathname === "/api/apply-update") {
      const body = await readBody(req).catch(() => ({}));
      const pluginRoot = PLUGIN_ROOT;
      const result = await applyPluginUpdate({
        pluginRoot,
        repo: GITHUB_REPO,
        force: Boolean(body?.force),
        allowDirtyGit: false,
        backupFiles: [store.configPath],
        backupBaseDir: path.join(path.dirname(store.configPath), "backups"),
      });
      const conflict = ["DIRTY_WORKTREE", "UPDATE_IN_PROGRESS"].includes(result.code);
      sendJson(res, result.ok ? 200 : conflict ? 409 : 500, result);
      return;
    }

    if (req.method === "GET" && pathname === "/api/chat/state") {
      const out = await chatBridge.getState(urlObj.searchParams.get("account") || "", {
        autoLaunch: urlObj.searchParams.get("autoLaunch") === "1"
      });
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "GET" && pathname === "/api/chat/models") {
      const out = await chatBridge.listModels(urlObj.searchParams.get("account") || "");
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "GET" && pathname === "/api/chat/panel") {
      const out = await chatBridge.fetchPanelView(
        urlObj.searchParams.get("account") || "",
        urlObj.searchParams.get("panel") || "usage",
        { forceRefresh: urlObj.searchParams.get("refresh") === "1" }
      );
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "GET" && pathname === "/api/chat/image") {
      const src = urlObj.searchParams.get("src") || "";
      const acc = urlObj.searchParams.get("account") || "";
      const { contentType, buf } = await chatBridge.fetchProxiedImage(acc, src);
      res.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=600"
      });
      res.end(buf);
      return;
    }

    if (req.method === "POST") {
      if (!hasSafePostHeader(req)) {
        sendJson(res, 403, { ok: false, error: "Forbidden: POST requires application/json or sidecar header" });
        return;
      }
      const maxBytes = (pathname === "/api/chat/save-paste-image" || pathname === "/api/chat/upload-drop") ? 24 * 1024 * 1024 : 1024 * 1024;
      const body = await readBody(req, maxBytes);

      if (pathname === "/api/runs/cancel") {
        const cancelAll = body?.cancelAll === true;
        const targets = cancelAll
          ? store.getActiveRuns().map((run) => run.runId)
          : [body?.runId, ...(Array.isArray(body?.runIds) ? body.runIds : [])];
        const ids = new Set(targets.map((id) => typeof id === "string" ? id.trim() : "")
          .filter((id) => id && !/[\\/\0]/.test(id) && !Object.hasOwn(Object.prototype, id)));
        if (!cancelAll && !ids.size) {
          return sendJson(res, 400, { ok: false, error: "请提供有效的 runId、runIds 或 cancelAll: true" });
        }
        let cancelledCount = 0;
        for (const id of ids) {
          const result = store.requestCancelActiveRun(id, { reason: String(body.reason || "用户在星瞳侧栏手动中止") });
          if (result.found) cancelledCount++;
        }
        return sendJson(res, 200, { ok: true, cancelledCount, activeRuns: store.getActiveRuns() });
      }

      if (pathname === "/api/open-web") {
        const url = getWebUrl();
        const opened = openLocalUrlInBrowser(url);
        sendJson(res, 200, { ok: opened.ok, url, error: opened.error || null });
        return;
      }

      if (pathname === "/api/open-url") {
        const rawUrl = String(body.url || "").trim();
        let parsed;
        try { parsed = new URL(rawUrl); } catch {
          sendJson(res, 400, { ok: false, error: "链接格式不正确" });
          return;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          sendJson(res, 400, { ok: false, error: "仅允许打开 http/https 链接" });
          return;
        }
        const opened = openExternalUrlInBrowser(parsed.href);
        sendJson(res, opened.ok ? 200 : 400, { ok: opened.ok, url: parsed.href, error: opened.error || null });
        return;
      }

      if (pathname === "/api/chat/send") {
        await chatBridge.streamSend(req, res, {
          accountRef: body.account || "",
          prompt: body.prompt || "",
          files: Array.isArray(body.files) ? body.files : [],
          mode: body.mode || "default",
          tool: body.tool || ""
        });
        return;
      }

      if (pathname === "/api/chat/open-source") {
        const out = await chatBridge.openNativeSourcePicker(body.account || "", body.source || "");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/msg-action") {
        const out = await chatBridge.runMessageAction(body.account || "", {
          modelIndex: Number.isInteger(body.modelIndex) ? body.modelIndex : -1,
          action: body.action || ""
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/regenerate") {
        await chatBridge.streamRegenerate(req, res, {
          accountRef: body.account || "",
          modelIndex: Number.isInteger(body.modelIndex) ? body.modelIndex : -1
        });
        return;
      }

      if (pathname === "/api/chat/capture-screen") {
        const dir = path.join(store.dataDir, "paste-cache");
        const filePath = path.join(dir, `screen_${Date.now()}_${crypto.randomBytes(2).toString("hex")}.png`);
        await captureScreenPng(filePath);
        sendJson(res, 200, { ok: true, path: filePath });
        return;
      }

      if (pathname === "/api/chat/new") {
        const out = await chatBridge.newChat(body.account || "");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/temp-chat") {
        const out = await chatBridge.startTempChat(body.account || "");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/mode") {
        const out = await chatBridge.switchChatMode(body.account || "", body.mode || "chat");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/open") {
        const out = await chatBridge.openConversation(body.account || "", {
          url: body.url || "",
          index: Number.isInteger(body.index) ? body.index : -1
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/model") {
        const out = await chatBridge.selectModel(body.account || "", body.model || "");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/thinking") {
        const out = await chatBridge.selectThinkingLevel(body.account || "", body.level || "");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/save-paste-image") {
        const b64 = String(body.base64 || "").replace(/^data:image\/[a-z0-9+.-]+;base64,/i, "");
        if (!b64) { sendJson(res, 400, { ok: false, error: "缺少图片数据" }); return; }
        const rawExt = String(body.ext || "png").toLowerCase().replace(/[^a-z0-9]/g, "");
        const ALLOWED_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp"]);
        const ext = ALLOWED_IMAGE_EXTS.has(rawExt) ? rawExt : "png";
        const dir = path.join(store.dataDir, "paste-cache");
        fs.mkdirSync(dir, { recursive: true });
        try {
          pruneTempCacheDir(dir);
          pruneTempCacheDir(path.join(os.tmpdir(), "azure-lens-uploads"));
        } catch {}
        const filePath = path.join(dir, `paste_${Date.now()}_${crypto.randomBytes(2).toString("hex")}.${ext}`);
        fs.writeFileSync(filePath, Buffer.from(b64, "base64"));
        sendJson(res, 200, { ok: true, path: filePath });
        return;
      }

      if (pathname === "/api/chat/stop") {
        const out = await chatBridge.stopGeneration(body.account || "");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/confirm-research") {
        const out = await chatBridge.confirmResearch(body.account || "");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/pick-files") {
        const files = await pickLocalFilesDialog();
        sendJson(res, 200, { ok: true, files });
        return;
      }

      if (pathname === "/api/chat/upload-drop") {
        const out = chatBridge.saveDroppedFile({ name: body.name || "file.bin", dataUrl: body.dataUrl || "" });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/conv-action") {
        const out = await chatBridge.manageConversation(body.account || "", {
          url: body.url || "",
          title: body.title || "",
          action: body.action || "",
          newTitle: body.newTitle || ""
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/filter") {
        const out = await chatBridge.filterConversations(body.account || "", body.filter || "all");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/search") {
        const out = await chatBridge.searchConversations(body.account || "", body.query || "");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/edit-message") {
        await chatBridge.streamEditUserMessage(req, res, {
          accountRef: body.account || "",
          userIndex: Number.isInteger(body.userIndex) ? body.userIndex : 0,
          newText: body.newText || ""
        });
        return;
      }

      if (pathname === "/api/chat/table-export") {
        const out = await chatBridge.exportTableToSheets(body.account || "", {
          tableIndex: Number.isInteger(body.tableIndex) ? body.tableIndex : 0
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/personalization") {
        const out = await chatBridge.togglePersonalization(body.account || "", {
          toggle: body.toggle !== false
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/preview-file") {
        const out = await chatBridge.previewAttachment(body.account || "", {
          name: body.name || "",
          userIndex: Number.isInteger(body.userIndex) ? body.userIndex : -1
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/panel-action") {
        const out = await chatBridge.runPanelAction(body.account || "", {
          panel: body.panel || "",
          action: body.action || "",
          payload: body.payload || {}
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/chat/open-route") {
        const out = await chatBridge.openRouteInBrowser(body.account || "", body.route || "/app");
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/settings") {
        if (body && typeof body.hiddenChatKeywords === "string") {
          body.hiddenChatKeywords = String(body.hiddenChatKeywords).split(/[,，\n]/);
        }
        const cfg = store.updateSettings(body);
        sendJson(res, 200, { ok: true, config: cfg });
        return;
      }

      if (pathname === "/api/accounts") {
        const acc = store.addAccount(body);
        sendJson(res, 200, { ok: true, account: acc, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/accounts/add-and-login") {
        const { label, note, proxy } = body;
        const cfg = store.getConfig();
        const only = cfg.accounts.length === 1 ? cfg.accounts[0] : null;
        const reused = Boolean(only && !only.detectedEmail && !only.accountDisplayName &&
          only.lastStatus === "uninitialized" && !only.customLabel && !only.pendingLogin &&
          !only.browserRunning && (!only.proxy || only.proxy === String(proxy || "").trim()) &&
          !(await browser.probeCdp(only.port)).alive);
        const prevSnapshot = reused ? { label: only.label, customLabel: Boolean(only.customLabel), note: only.note || "", proxy: only.proxy || "" } : null;
        const patch = {};
        if (typeof label === "string" && label.trim()) patch.label = label.trim();
        if (typeof note === "string" && note.trim()) patch.note = note.trim();
        if (typeof proxy === "string" && proxy.trim()) patch.proxy = proxy.trim();
        const acc = reused
          ? (Object.keys(patch).length ? store.updateAccount(only.id, patch) : only)
          : store.addAccount({ label, note, proxy, pendingLogin: true });
        let resLogin;
        try {
          resLogin = await browser.openLoginWindow(acc.id);
        } catch (err) {
          if (!reused) {
            await browser.stopAccount(acc.id).catch(() => {});
            store.removeAccount(acc.id, { deleteProfile: true, allowEmpty: true });
          } else if (prevSnapshot && Object.keys(patch).length) {
            store.updateAccount(acc.id, {
              label: prevSnapshot.customLabel ? prevSnapshot.label : "",
              note: prevSnapshot.note,
              proxy: prevSnapshot.proxy
            });
          }
          throw err;
        }
        sendJson(res, 200, { ...resLogin, ok: true, account: store.resolveAccount(acc.id) || acc, reused, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/accounts/update") {
        const acc = store.updateAccount(body.id, body);
        sendJson(res, 200, { ok: true, account: acc, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/accounts/activate") {
        const acc = store.setActiveAccount(body.id);
        sendJson(res, 200, { ok: true, account: acc, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/accounts/delete") {
        const canDelete = () => {
          if (!body.pendingOnly) return true;
          const acc = store.resolveAccount(body.id);
          return acc?.pendingLogin === true && !acc.detectedEmail && acc.lastStatus !== "ready" && String(acc.createdAt) === String(body.createdAt);
        };
        if (canDelete()) await browser.stopAccount(body.id).catch(() => {});
        if (!canDelete()) {
          sendJson(res, 200, { ok: true, removed: null, state: await buildFullState() });
          return;
        }
        const keepAtLeastOne = !(body.pendingOnly === true);
        const removed = store.removeAccount(body.id, { deleteProfile: Boolean(body.deleteProfile), allowEmpty: !keepAtLeastOne });
        sendJson(res, 200, { ok: true, removed, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/accounts/open-login") {
        const resLogin = await browser.openLoginWindow(body.id);
        sendJson(res, 200, { ...resLogin, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/accounts/inspect") {
        const info = await driver.inspectAccount(body.id, {
          autoLaunch: body.autoLaunch !== false
        });
        if (info?.status === "ready") {
          await chatBridge.refreshAccountUsage(body.id, { forceRefresh: true }).catch(() => {});
        }
        sendJson(res, 200, { ok: true, info, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/accounts/task-consent") {
        const status = ["accepted", "required", "unknown"].includes(body.status) ? body.status : "accepted";
        const acc = store.updateAccount(body.id, { taskConsentStatus: status });
        sendJson(res, 200, { ok: true, account: acc, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/accounts/usage") {
        if (body.id) {
          const out = await chatBridge.refreshAccountUsage(body.id, { forceRefresh: body.forceRefresh !== false });
          sendJson(res, 200, { ...out, state: await buildFullState() });
          return;
        }
        const cfg = store.getConfig();
        const results = [];
        for (const acc of cfg.accounts) {
          const probe = await browser.probeCdp(acc.port);
          if (body.onlyOnline && !probe.alive) continue;
          const out = await chatBridge.refreshAccountUsage(acc.id, { forceRefresh: Boolean(body.forceRefresh) }).catch((e) => ({
            ok: false,
            error: e?.message || String(e)
          }));
          results.push({ accountId: acc.id, ...out });
        }
        sendJson(res, 200, { ok: true, results, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/storage/migrate") {
        const result = await migrateLensStorage({
          targetDir: body.targetDir,
          migrate: body.migrate !== false,
          storeInstance: store,
          beforeCopy: async () => {
            try { await browser.stopAll(); } catch {}
            await new Promise((r) => setTimeout(r, 800));
          }
        });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/storage/reset") {
        const result = await resetLensStorage({
          migrate: Boolean(body.migrate),
          storeInstance: store,
          beforeCopy: async () => {
            try { await browser.stopAll(); } catch {}
            await new Promise((r) => setTimeout(r, 800));
          }
        });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/storage/open") {
        const dir = path.resolve(getLensStorageInfo().currentDir);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const cmd = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
        const ch = spawn(cmd, [dir], { detached: true, stdio: "ignore" });
        ch.on("error", () => {});
        ch.unref();
        sendJson(res, 200, { ok: true, path: dir });
        return;
      }

      if (pathname === "/api/accounts/stop") {
        if (body.id) {
          await browser.stopAccount(body.id);
        } else {
          await browser.stopAll();
        }
        sendJson(res, 200, { ok: true, state: await buildFullState() });
        return;
      }

      if (pathname === "/api/ask") {
        const resAsk = await driver.ask({
          prompt: body.prompt,
          files: Array.isArray(body.files) ? body.files : [],
          account: body.account || "",
          chatUrl: body.chatUrl || "",
          mode: body.mode || "default",
          workMode: body.workMode || "",
          modelHint: body.modelHint || "",
          thinkingLevel: body.thinkingLevel || "",
          timeoutSec: Number(body.timeoutSec) || 0,
          source: "bench"
        });
        sendJson(res, 200, { ...resAsk, activeRuns: store.getActiveRuns(), history: store.getHistory(60) });
        return;
      }

      if (pathname === "/api/history/delete") {
        const deleted = store.deleteHistoryItem(String(body.id || ""));
        sendJson(res, 200, { ok: true, deleted, history: store.getHistory(60) });
        return;
      }

      if (pathname === "/api/history/clear") {
        store.clearHistory();
        sendJson(res, 200, { ok: true, history: [] });
        return;
      }

      if (pathname === "/api/proxy/test") {
        const targetProxy = String(body.proxy || "").trim();
        const result = await testProxyConnection(targetProxy, Number(body.timeoutMs) || 4500);
        sendJson(res, 200, { ok: true, test: result });
        return;
      }

      if (pathname === "/api/risk/clear") {
        const cleared = driver.clearRiskCooldown(String(body.proxyKey || "").trim());
        sendJson(res, 200, { ok: true, cleared, riskCooldowns: driver.listRiskCooldowns() });
        return;
      }

      if (pathname === "/api/sidebar-nav") {
        const targetPlugin = String(body.pluginId || PLUGIN_ID).trim();
        const nextVal = typeof body.showInLeftSidebar === "boolean"
          ? body.showInLeftSidebar
          : Boolean(body.enabled);
        const saved = setLeftSidebarEnabled(targetPlugin, nextVal);
        let refreshed = false;
        try { refreshed = Boolean(await refreshAntigravityMcpServers()); } catch {}
        sendJson(res, 200, {
          ok: true,
          pluginId: targetPlugin,
          showInLeftSidebar: nextVal,
          refreshed,
          config: saved,
          plugins: listOwnedPluginsNavState()
        });
        return;
      }
    }

    sendJson(res, 404, { ok: false, error: "Route not found" });
  } catch (err) {
    sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || String(err) });
  }
});

function startServer(port) {
  server.listen(port, "127.0.0.1", () => {
    const addr = server.address();
    actualPort = typeof addr === "object" && addr ? addr.port : port;
    try {
      registerSidecarRuntime(PLUGIN_ID, {
        port: actualPort,
        url: getWebUrl()
      });
    } catch {}
    console.log(`[azure-lens] sidecar listening on http://127.0.0.1:${actualPort}`);
  });
}

server.on("error", (err) => {
  if (err?.code === "EADDRINUSE") {
    startServer(0);
    return;
  }
  console.error("[azure-lens] server error:", err);
  process.exit(1);
});

startServer(PORT);
