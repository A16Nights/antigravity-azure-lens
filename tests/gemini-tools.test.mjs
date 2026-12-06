import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  GEMINI_TOOL_MODES,
  TOOL_MODE_SPECS,
  normalizeToolMode,
  requiresChatWorkMode,
  activateGeminiWebTool,
  discoverGeminiWebTools
} from "../lib/gemini-tools.mjs";
import { downloadMediaAssets } from "../lib/media-extractor.mjs";
import { inferAutoWorkMode } from "../lib/gemini-driver.mjs";

function mockCdp(evaluateImpl) {
  return {
    sent: [],
    async send(method, params) {
      this.sent.push({ method, params });
      if (method === "Network.getCookies") return { cookies: [{ name: "sid", value: "abc" }] };
      return {};
    },
    async evaluate(expr, opts) {
      if (evaluateImpl) return evaluateImpl(expr, opts);
      return null;
    }
  };
}

test("normalizeToolMode 标准化别名", () => {
  assert.equal(normalizeToolMode("create_image").mode, "image");
  assert.equal(normalizeToolMode("draw").mode, "image");
  assert.equal(normalizeToolMode("imagen").mode, "image");
  assert.equal(normalizeToolMode("search").mode, "google_search");
  assert.equal(normalizeToolMode("veo").mode, "video");
  assert.equal(normalizeToolMode("lyria").mode, "music");
  assert.equal(normalizeToolMode("audio").mode, "music");
  assert.equal(normalizeToolMode("learning").mode, "guided_learning");
  const custom = normalizeToolMode("", "我的自定义工具");
  assert.equal(custom.mode, "default");
  assert.equal(custom.customTool, "我的自定义工具");
});

test("requiresChatWorkMode 对全部非 default 工具返回 true", () => {
  for (const m of ["image", "google_search", "video", "music", "canvas", "deep_research", "guided_learning"]) {
    assert.equal(requiresChatWorkMode(m), true, m);
  }
  assert.equal(requiresChatWorkMode("default"), false);
  assert.equal(requiresChatWorkMode("default", "自定义工具"), true);
});

test("activateGeminiWebTool: default 模式直接返回未激活", async () => {
  const cdp = mockCdp();
  const res = await activateGeminiWebTool(cdp, { mode: "default" });
  assert.equal(res.ok, true);
  assert.equal(res.activated, false);
});

test("activateGeminiWebTool: 一级菜单命中并点击", async () => {
  const cdp = mockCdp(async (expr) => {
    if (expr.includes("plusBtn.click")) return true;
    if (expr.includes("aria-checked")) return { ok: true, status: "clicked", text: "制作图片" };
    return null;
  });
  const res = await activateGeminiWebTool(cdp, { mode: "image" });
  assert.equal(res.ok, true);
  assert.equal(res.activated, true);
  assert.equal(res.toolLabel, "制作图片");
  assert.equal(res.method, "primary");
});

test("activateGeminiWebTool: 已勾选不重复取消", async () => {
  const cdp = mockCdp(async (expr) => {
    if (expr.includes("plusBtn.click")) return true;
    if (expr.includes("aria-checked")) return { ok: true, status: "already_checked", text: "在 Google 上搜索" };
    return null;
  });
  const res = await activateGeminiWebTool(cdp, { mode: "google_search" });
  assert.equal(res.ok, true);
  assert.equal(res.activated, true);
  assert.equal(res.alreadyChecked, true);
});

test("activateGeminiWebTool: 二级菜单 ArrowRight 展开命中", async () => {
  let clickCount = 0;
  const cdp = mockCdp(async (expr) => {
    if (expr.includes("plusBtn.click")) return true;
    if (expr.includes("aria-checked")) {
      clickCount++;
      if (clickCount === 1) return { ok: false, status: "not_found" };
      return { ok: true, status: "clicked", text: "制作视频" };
    }
    if (expr.includes("更多工具")) return true;
    return null;
  });
  const res = await activateGeminiWebTool(cdp, { mode: "video" });
  assert.equal(res.ok, true);
  assert.equal(res.activated, true);
  assert.equal(res.method, "submenu");
  assert.ok(cdp.sent.some((s) => s.method === "Input.dispatchKeyEvent" && s.params?.key === "ArrowRight"));
});

test("activateGeminiWebTool: 未找到时降级返回 warnings", async () => {
  const cdp = mockCdp(async (expr) => {
    if (expr.includes("plusBtn.click")) return true;
    if (expr.includes("aria-checked")) return { ok: false, status: "not_found" };
    if (expr.includes("更多工具")) return false;
    return null;
  });
  const res = await activateGeminiWebTool(cdp, { mode: "canvas" });
  assert.equal(res.ok, false);
  assert.equal(res.activated, false);
  assert.ok(res.warnings.length > 0);
});

test("discoverGeminiWebTools 返回结构", async () => {
  let readCalls = 0;
  const cdp = mockCdp(async (expr) => {
    if (expr.includes("plusBtn.click")) return true;
    if (expr.includes("aria-haspopup")) {
      readCalls++;
      if (readCalls === 1) return [{ text: "制作图片", role: "menuitemcheckbox", checked: false, disabled: false, submenu: false }];
      return [{ text: "制作视频", role: "menuitemcheckbox", checked: false, disabled: false, submenu: false }];
    }
    if (expr.includes("更多工具")) return true;
    return null;
  });
  const res = await discoverGeminiWebTools(cdp);
  assert.equal(res.ok, true);
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].text, "制作图片");
  assert.equal(res.items[1].text, "制作视频");
});

test("downloadMediaAssets: data URL 直接写盘", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-media-"));
  const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const cdp = mockCdp();
  const res = await downloadMediaAssets(cdp, {
    media: { images: [{ src: `data:image/png;base64,${png1x1}` }], videos: [], audios: [] },
    outputDir: dir
  });
  assert.equal(res.savedFiles.length, 1);
  assert.equal(res.savedFiles[0].kind, "image");
  assert.ok(fs.existsSync(res.savedFiles[0].path));
  assert.ok(res.savedFiles[0].path.endsWith(".png"));
  assert.equal(res.errors.length, 0);
});

test("downloadMediaAssets: mock fetch 带 Cookie 下载", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-media-"));
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.ok(String(url).startsWith("https://"));
    assert.ok(String(init?.headers?.Cookie || "").includes("sid=abc"));
    return new Response(Buffer.from("jpegdata"), { status: 200, headers: { "content-type": "image/jpeg" } });
  };
  try {
    const cdp = mockCdp();
    const res = await downloadMediaAssets(cdp, {
      media: { images: [{ src: "https://lh3.googleusercontent.com/test=s1280" }], videos: [], audios: [] },
      outputDir: dir
    });
    assert.equal(res.savedFiles.length, 1);
    assert.ok(res.savedFiles[0].path.endsWith(".jpg"));
    assert.equal(res.savedFiles[0].mimeType, "image/jpeg");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("downloadMediaAssets: 文件名安全清洗防路径穿越", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-media-"));
  const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const cdp = mockCdp();
  const res = await downloadMediaAssets(cdp, {
    media: { images: [{ src: `data:image/png;base64,${png1x1}` }], videos: [], audios: [] },
    outputDir: dir,
    prefix: "../../evil/..\\..\\hack"
  });
  assert.equal(res.savedFiles.length, 1);
  const base = path.basename(res.savedFiles[0].path);
  assert.ok(!base.includes("/") && !base.includes("\\") && !base.includes(".."));
  assert.equal(path.dirname(res.savedFiles[0].path), path.resolve(dir));
});

test("inferAutoWorkMode 对全部新 mode 返回 chat", () => {
  for (const m of ["image", "google_search", "video", "music", "canvas", "deep_research", "guided_learning"]) {
    assert.equal(inferAutoWorkMode({ prompt: "test", mode: m }), "chat", m);
  }
  assert.equal(inferAutoWorkMode({ prompt: "test", mode: "default", tool: "自定义工具" }), "chat");
});

test("mcp-server 工具 schema 包含新参数与全部枚举值", async () => {
  const src = fs.readFileSync(new URL("../mcp-server.mjs", import.meta.url), "utf8");
  const expectedEnum = '["default", "image", "video", "music", "canvas", "deep_research", "google_search", "guided_learning"]';
  const occurrences = src.split(expectedEnum).length - 1;
  assert.ok(occurrences >= 2, `expected enum 出现应 >= 2 次，实际 ${occurrences}`);
  for (const p of ["tool:", "saveMediaDir:", "downloadMedia:"]) {
    assert.ok(src.includes(p), `schema 应包含参数 ${p}`);
  }
  for (const m of GEMINI_TOOL_MODES) {
    assert.ok(TOOL_MODE_SPECS[m], `TOOL_MODE_SPECS 应包含 ${m}`);
  }
});
