import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TOOL_MODE_SPECS, normalizeToolMode } from "../lib/gemini-tools.mjs";
import { EXTRACT_MEDIA_AND_CANVAS_JS, isTrustedGoogleMediaUrl, guessExt, downloadMediaAssets } from "../lib/media-extractor.mjs";
import { filterHiddenConversations } from "../lib/gemini-chats.mjs";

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
  assert.ok(src.includes('version: "1.1.0"'), "serverInfo.version 应为 1.1.0");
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
