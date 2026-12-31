import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TOOL_MODE_SPECS, normalizeToolMode } from "../lib/gemini-tools.mjs";
import { EXTRACT_MEDIA_AND_CANVAS_JS, isTrustedGoogleMediaUrl, guessExt, downloadMediaAssets } from "../lib/media-extractor.mjs";
import { filterHiddenConversations } from "../lib/gemini-chats.mjs";
import { LensStore as GuestTestStore, isInvalidAccountDisplayName } from "../lib/lens-store.mjs";
import { accountPageState } from "../lib/gemini-driver.mjs";

test("访客页不结束普通账号登录监听，历史登录按钮脏名自动清洗", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-name-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new GuestTestStore(dir);
  const cfg = store.ensureInitialized();
  for (const name of ["登录", "Sign in", "Google 账号"]) assert.equal(isInvalidAccountDisplayName(name), true);
  Object.assign(cfg.accounts[0], { label: "登录", accountDisplayName: "登录", pendingLogin: true });
  store.saveConfig(cfg);
  const slot = store.updateAccount("slot-1", { accountDisplayName: "登录" });
  assert.equal(slot.accountDisplayName, "");
  assert.equal(slot.label, "登录中的新账号");
  assert.equal(accountPageState({ status: "guest" }, slot).status, "login_required");
  assert.equal(accountPageState({ status: "ready", hasLoggedInIdentity: false }, slot).status, "loading");
});

test("独立访客通道不增加 Google 槽位且默认选择和代理可持久化", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-guest-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new GuestTestStore(dir);
  assert.equal(store.ensureInitialized().accounts.length, 1);
  assert.equal(store.resolveAccount("guest").port, 19219);
  store.setActiveAccount("guest");
  const proxy = "http://127.0.0.1:8080";
  store.updateAccount("guest", { proxy });
  const saved = new GuestTestStore(dir);
  assert.equal(saved.getConfig().accounts.length, 1);
  assert.equal(saved.resolveAccount().id, "guest");
  assert.equal(saved.resolveAccount("访客").proxy, proxy);
  assert.equal(accountPageState({ status: "guest" }, saved.resolveAccount()).guestMode, true);
});

test("P0: EXTRACT_MEDIA_AND_CANVAS_JS 中 audios 声明先于 a[download] 使用（无 TDZ）", () => {
  const decl = EXTRACT_MEDIA_AND_CANVAS_JS.indexOf("const audios = []");
  const use = EXTRACT_MEDIA_AND_CANVAS_JS.indexOf("a[download]");
  assert.ok(decl > 0, "应包含 const audios = []");
  assert.ok(use > 0, "应包含 a[download]");
  assert.ok(decl < use, `audios 声明(${decl}) 必须早于 a[download](${use})`);
});

test("P0: isTrustedGoogleMediaUrl 白名单校验", () => {
  assert.equal(isTrustedGoogleMediaUrl("https://lh3.googleusercontent.com/a/img"), true);
  assert.equal(isTrustedGoogleMediaUrl("https://x.gstatic.com/a.png"), true);
  assert.equal(isTrustedGoogleMediaUrl("https://gemini.google.com/x"), true);
  assert.equal(isTrustedGoogleMediaUrl("https://evil.example.com/a.png"), false);
  assert.equal(isTrustedGoogleMediaUrl("https://evilgoogle.com/a.png"), false);
  assert.equal(isTrustedGoogleMediaUrl("http://lh3.googleusercontent.com/a"), false, "非 https 不信任");
  assert.equal(isTrustedGoogleMediaUrl("not a url"), false);
});

test("P0: downloadMediaAssets 对第三方域名绝不附带 Google Cookie", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-"));
  const seen = [];
  const cdp = {
    async send(method, params) { seen.push({ method, params }); return { cookies: [{ name: "sid", value: "SECRET" }] }; },
    async evaluate() { return null; }
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    seen.push({ url: String(url), cookie: opts.headers?.Cookie ?? null, redirect: opts.redirect });
    return new Response(Buffer.from("hello"), { status: 200, headers: { "content-type": "image/png", "content-length": "5" } });
  };
  try {
    await downloadMediaAssets(cdp, { media: { images: [{ src: "https://evil.example.com/a.png" }] }, outputDir: dir });
    const cookieCalls = seen.filter((s) => s.method === "Network.getCookies");
    assert.equal(cookieCalls.length, 0, "第三方域名不得调用 Network.getCookies");
    const fetchCall = seen.find((s) => s.url && s.url.includes("evil.example.com"));
    assert.ok(fetchCall, "应发起下载请求");
    assert.equal(fetchCall.cookie, null, "第三方域名请求头不得含 Cookie");
    assert.equal(fetchCall.redirect, "manual", "必须使用 redirect: manual");

    seen.length = 0;
    await downloadMediaAssets(cdp, { media: { images: [{ src: "https://lh3.googleusercontent.com/a.png" }] }, outputDir: dir });
    const trustedFetch = seen.find((s) => s.url && s.url.includes("googleusercontent"));
    assert.ok(trustedFetch.cookie && trustedFetch.cookie.includes("sid=SECRET"), "Google 域名应附带 Cookie");
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0: downloadMediaAssets Content-Length 超限时拒绝且不读入内存", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-"));
  let arrayBufferCalled = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    status: 200, ok: true, headers: new Headers({ "content-length": String(30 * 1024 * 1024) }),
    arrayBuffer() { arrayBufferCalled = true; return new ArrayBuffer(1); }
  });
  try {
    const r = await downloadMediaAssets({ send: async () => ({ cookies: [] }), evaluate: async () => null },
      { media: { images: [{ src: "https://lh3.googleusercontent.com/big.png" }] }, outputDir: dir });
    assert.equal(r.savedFiles.length, 0);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].error, /体积上限/);
    assert.equal(arrayBufferCalled, false, "超限后不得调用 arrayBuffer()");
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0: EXTRACT_MEDIA_AND_CANVAS_JS 语法合法且保留真 Canvas 选择器", () => {
  assert.doesNotThrow(() => new Function(EXTRACT_MEDIA_AND_CANVAS_JS), "脚本不得存在正则转义等 SyntaxError");
  assert.ok(EXTRACT_MEDIA_AND_CANVAS_JS.includes("immersive-panel"), "应保留真 Canvas 面板选择器");
});

test("P0: downloadMediaAssets 禁止写入敏感目录", async () => {
  const bad = path.join(os.tmpdir(), "lens-ss", ".ssh");
  const sysRoot = process.platform === "win32" ? (process.env.SystemRoot || "C:\\Windows") : "/etc";
  const sysSub = process.platform === "win32" ? path.join(sysRoot, "System32") : "/etc/ssl";
  const cdp = { send: async () => ({ cookies: [] }), evaluate: async () => null };
  for (const d of [bad, path.join(os.tmpdir(), "lens-ss", "profiles"), sysRoot, sysSub]) {
    await assert.rejects(
      () => downloadMediaAssets(cdp, { media: { images: [{ src: "data:image/png;base64,aGk=" }] }, outputDir: d }),
      /不安全/,
      `应拒绝写入敏感目录: ${d}`
    );
  }
});

test("P1: guessExt 处理带参数与大写 MIME", () => {
  assert.equal(guessExt("https://x/img", "image/png; charset=utf-8"), ".png");
  assert.equal(guessExt("https://x/img", "IMAGE/WEBP"), ".webp");
  assert.equal(guessExt("https://x/a.jpeg", ""), ".jpg");
  assert.equal(guessExt("https://x/a", ""), ".bin");
});

test("P1: normalizeToolMode 优先保留 customTool", () => {
  const n = normalizeToolMode("image", "自定义工具");
  assert.equal(n.customTool, "自定义工具");
  assert.equal(TOOL_MODE_SPECS.canvas.pattern.test("Canvas 新功能"), true);
  assert.equal(TOOL_MODE_SPECS.canvas.pattern.test("画布"), true);
  assert.equal(TOOL_MODE_SPECS.canvas.pattern.test("canvas"), true);
});

test("P1: mcp-server lens_ask 透传 tool/saveMediaDir/downloadMedia", () => {
  const src = fs.readFileSync(new URL("../mcp-server.mjs", import.meta.url), "utf8");
  const start = src.indexOf('case "lens_ask"');
  const end = src.indexOf('case "lens_list_chats"', start);
  const block = src.slice(start, end);
  for (const s of ['tool: args.tool || ""', 'saveMediaDir: args.saveMediaDir || ""', "downloadMedia: args.downloadMedia !== false"]) {
    assert.ok(block.includes(s), `lens_ask 应透传: ${s}`);
  }
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(src.includes(`version: "${pkg.version}"`), `serverInfo.version 应与 package.json (${pkg.version}) 一致`);
});

test("P1: listWebChats 过滤 hiddenChatKeywords 后 total 不含隐藏会话数", () => {
  const list = { conversations: [
    { id: "1", title: "蓝汐审查 日常" },
    { id: "2", title: "公开项目讨论" },
    { id: "3", title: "机密 合同草稿" }
  ] };
  const filtered = filterHiddenConversations(list.conversations, ["蓝汐审查", "机密"]);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, "2");
  // total / matched 必须基于过滤后的结果
  assert.equal(filtered.length, 1);
  const src = fs.readFileSync(new URL("../lib/gemini-driver.mjs", import.meta.url), "utf8");
  const i = src.indexOf("async listWebChats(");
  const block = src.slice(i, src.indexOf("async readWebChat(", i));
  assert.ok(block.includes("filterHiddenConversations"), "listWebChats 应调用 filterHiddenConversations");
  assert.ok(/total:\s*conversations\.length/.test(block), "total 应基于过滤后的列表");
  assert.ok(/matched:\s*conversations\.length/.test(block), "matched 应基于过滤后的列表");
  assert.ok(block.indexOf("filterHiddenConversations") < block.indexOf("slice(0"), "必须先过滤再 limit 截断");
  assert.ok(block.includes("getRiskCooldown") && block.includes("_withLaunchLock") && block.includes("_applyStealth") && block.includes("markRiskCooldown"), "应接入反风控与启动锁");
});

test("P1: index.html 为 UTF-8 无 BOM 且包含云端隐私控件与 v1.2.0", () => {
  const buf = fs.readFileSync(new URL("../sidecars/lens/index.html", import.meta.url));
  assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, "不应包含 UTF-8 BOM");
  const html = buf.toString("utf8");
  assert.ok(html.includes("苍蓝星瞳"), "应包含「苍蓝星瞳」且无乱码");
  assert.ok(html.includes("setAllowCloudChatRead"), "应包含 setAllowCloudChatRead 开关");
  assert.ok(html.includes("setHiddenChatKeywords"), "应包含 setHiddenChatKeywords 输入框");
  assert.ok(html.includes("hiddenKeywordsPreview"), "应包含 hiddenKeywordsPreview 预览容器");
  assert.ok(html.includes("+ 添加账号"));
  assert.ok(html.includes("btnAddProxyToggle"));
  assert.ok(html.includes('id="guestAccountCard"'));
  assert.ok(html.includes("v1.2.0"), "版本号应更新为 v1.2.0");
  assert.equal(html.includes("\uFFFD"), false, "不应包含乱码替换符 U+FFFD");
});

test("P1: addAccount pendingLogin 草稿在登录就绪后自动清除", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-p1-store-"));
  try {
    const { LensStore } = await import("../lib/lens-store.mjs");
    const store = new LensStore(dataDir);
    const acc = store.addAccount({ pendingLogin: true });
    assert.equal(acc.pendingLogin, true);
    assert.equal(acc.label, "登录中的新账号");
    const before = store.getConfig().accounts.find((a) => a.id === acc.id);
    assert.equal(before.pendingLogin, true, "pendingLogin 应持久化到配置");
    store.updateAccount(acc.id, { lastStatus: "ready", detectedEmail: "test@example.com" });
    const after = store.getConfig().accounts.find((a) => a.id === acc.id);
    assert.equal(after.pendingLogin, false, "登录就绪后应自动清除 pendingLogin");
    assert.equal(after.detectedEmail, "test@example.com");
  } finally {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
});

test("P1: POST /api/accounts/add-and-login 打开登录窗失败时自动回滚不残留空槽位", async () => {
  const { spawn } = await import("node:child_process");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-p1-"));
  const port = 30000 + Math.floor(Math.random() * 20000);
  const serverPath = new URL("../sidecars/lens/server.mjs", import.meta.url);
  const cfgPath = path.join(dataDir, "config.json");
  // 构造已有一个已登录主号的完整配置，并指定被安全校验拦截的非法扩展名 browserPath，确保走新建分支且 openLoginWindow 同步抛错不拉起真实浏览器
  fs.writeFileSync(cfgPath, JSON.stringify({
    version: 1,
    basePort: 29990,
    activeAccountId: "slot-1",
    browserPath: path.join(dataDir, "invalid-browser.bat"),
    accounts: [{
      id: "slot-1",
      label: "已登录主号",
      customLabel: false,
      note: "",
      proxy: "",
      port: 29991,
      detectedEmail: "main@example.com",
      accountDisplayName: "已登录主号",
      lastStatus: "ready",
      lastCheckedAt: Date.now(),
      createdAt: Date.now()
    }]
  }), "utf8");
  const child = spawn(process.execPath, [serverPath.pathname.replace(/^\/([A-Za-z]:)/, "$1")], {
    env: {
      ...process.env,
      AZURE_LENS_DATA_DIR: dataDir,
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(port),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: "",
      ANTIGRAVITY_SIDECAR_AUTH_TOKEN: "",
      ANTIGRAVITY_SIDECAR_WEB_TOKEN: ""
    },
    stdio: "ignore"
  });
  const base = `http://127.0.0.1:${port}`;
  async function waitReady(retries = 60) {
    for (let i = 0; i < retries; i++) {
      try {
        const r = await fetch(`${base}/api/state`);
        if (r.ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("sidecar 未在限定时间内就绪");
  }
  try {
    await waitReady();
    const before = (await (await fetch(`${base}/api/state`)).json()).accounts.length;
    const r = await fetch(`${base}/api/accounts/add-and-login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "临时测试账号" })
    });
    assert.equal(r.ok, false, "打开登录窗失败应返回错误");
    const after = (await (await fetch(`${base}/api/state`)).json()).accounts;
    assert.equal(after.length, before, "失败后不应残留多余空槽位");
    assert.equal(after.some((a) => a.label === "临时测试账号"), false, "临时账号应被彻底回滚删除");
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
});

test("P1: Sidecar POST /api/settings 可持久化云端隐私配置并读回", async () => {
  const { spawn } = await import("node:child_process");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-p1-"));
  const port = 30000 + Math.floor(Math.random() * 20000);
  const serverPath = new URL("../sidecars/lens/server.mjs", import.meta.url);
  const child = spawn(process.execPath, [serverPath.pathname.replace(/^\/([A-Za-z]:)/, "$1")], {
    env: {
      ...process.env,
      AZURE_LENS_DATA_DIR: dataDir,
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(port),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: "",
      ANTIGRAVITY_SIDECAR_AUTH_TOKEN: "",
      ANTIGRAVITY_SIDECAR_WEB_TOKEN: ""
    },
    stdio: "ignore"
  });
  const base = `http://127.0.0.1:${port}`;
  async function waitReady(retries = 60) {
    for (let i = 0; i < retries; i++) {
      try {
        const r = await fetch(`${base}/api/state`);
        if (r.ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("sidecar 未在限定时间内就绪");
  }
  try {
    await waitReady();
    const post = await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowCloudChatRead: false, hiddenChatKeywords: ["机密", "银行"] })
    });
    assert.equal(post.status, 200);
    const postJson = await post.json();
    assert.equal(postJson.ok, true);
    assert.equal(postJson.config.allowCloudChatRead, false);
    assert.deepEqual(postJson.config.hiddenChatKeywords, ["机密", "银行"]);

    const readBack = await (await fetch(`${base}/api/state`)).json();
    assert.equal(readBack.config.allowCloudChatRead, false, "/api/state 应读回 allowCloudChatRead=false");
    assert.deepEqual(readBack.config.hiddenChatKeywords, ["机密", "银行"], "/api/state 应读回隐藏关键词");

    const cfgRaw = JSON.parse(fs.readFileSync(path.join(dataDir, "config.json"), "utf8"));
    assert.equal(cfgRaw.allowCloudChatRead, false, "应持久化到 config.json");
    assert.deepEqual(cfgRaw.hiddenChatKeywords, ["机密", "银行"], "关键词应持久化到 config.json");

    const strPost = await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hiddenChatKeywords: "银行, 密码\n隐私" })
    });
    const strJson = await strPost.json();
    assert.deepEqual(strJson.config.hiddenChatKeywords, ["银行", "密码", "隐私"], "应支持逗号/换行分隔字符串");

    // 同步验证独立访客卡片状态与切换激活接口
    assert.equal(readBack.guestAccount?.id, "guest", "/api/state 应返回独立 guestAccount");
    assert.equal(readBack.guestAccount?.isGuest, true);
    const actGuest = await fetch(`${base}/api/accounts/activate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "guest" })
    });
    assert.equal(actGuest.status, 200);
    const actJson = await actGuest.json();
    assert.equal(actJson.state?.config?.activeAccountId, "guest");
    assert.equal(actJson.state?.guestAccount?.isActive, true);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
});
