import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matchConversationByTitle, listWebConversations, readWebConversationMessages, ensureSidebarOpen, filterHiddenConversations } from "../lib/gemini-chats.mjs";
import { LensStore } from "../lib/lens-store.mjs";
import { GeminiDriver } from "../lib/gemini-driver.mjs";

const CONVS = [
  { title: "蓝汐审查 日志", url: "https://gemini.google.com/app/a1", pinned: true },
  { title: "蓝汐审查", url: "https://gemini.google.com/app/a2", pinned: false },
  { title: "苍蓝星瞳", url: "https://gemini.google.com/app/a3", pinned: false },
  { title: "周报 草稿", url: "https://gemini.google.com/app/a4", pinned: false }
];

test("matchConversationByTitle 精确匹配优先于包含匹配", () => {
  const { match } = matchConversationByTitle(CONVS, "蓝汐审查");
  assert.equal(match.url, "https://gemini.google.com/app/a2");
});

test("matchConversationByTitle 置顶优先", () => {
  const list = [
    { title: "星瞳 备忘", url: "u2" },
    { title: "星瞳 笔记", url: "u1", pinned: true }
  ];
  const { match } = matchConversationByTitle(list, "星瞳");
  assert.equal(match.url, "u1");
});

test("matchConversationByTitle 忽略大小写/空白，支持分词匹配", () => {
  assert.equal(matchConversationByTitle([{ title: "Azure Lens", url: "u" }], "  azure lens ").match.url, "u");
  assert.equal(matchConversationByTitle([{ title: "周报 草稿 v2", url: "u" }], "草稿 周报").match.url, "u");
});

test("matchConversationByTitle 无匹配返回空与 candidates", () => {
  const { match, candidates } = matchConversationByTitle(CONVS, "不存在的会话xyz");
  assert.equal(match, null);
  assert.equal(candidates.length, 0);
  const sub = matchConversationByTitle(CONVS, "蓝汐");
  assert.ok(sub.candidates.length >= 2);
});

function mockCdp(script) {
  const calls = [];
  let scrolled = 0;
  return {
    calls,
    async evaluate(expr) {
      calls.push(expr);
      if (/side-nav-menu-button/.test(expr)) return script.clickMenu ? script.clickMenu() : false;
      if (/scrollHeight/.test(expr)) { scrolled++; return script.scroll ? script.scroll(scrolled) : { count: 1, scrolled: true }; }
      if (/user-query, model-response/.test(expr) && !/toMarkdown\(content\)/.test(expr)) return script.read ? script.read() : {};
      if (/toMarkdown\(content\)/.test(expr)) return script.read ? script.read() : {};
      if (/conversation/.test(expr) && /push\(/.test(expr)) return script.list ? script.list() : [];
      return { count: 0 };
    }
  };
}

test("ensureSidebarOpen 已可见时不点击菜单", async () => {
  const cdp = mockCdp({});
  cdp.evaluate = async () => ({ count: 3 });
  const r = await ensureSidebarOpen(cdp);
  assert.equal(r.opened, false);
});

test("ensureSidebarOpen 不可见时点击菜单", async () => {
  let n = 0;
  let clicked = 0;
  const cdp = { async evaluate(e) { if (/side-nav-menu-button/.test(e)) { clicked++; return true; } return { count: n++ === 0 ? 0 : 2 }; } };
  const r = await ensureSidebarOpen(cdp);
  assert.equal(clicked, 1);
  assert.equal(r.visibleCount, 2);
});

test("listWebConversations 滚动加载、去重、query 过滤", async () => {
  let round = 0;
  const cdp = {
    async evaluate(expr) {
      if (/side-nav-menu-button/.test(expr)) return false;
      if (/scrollHeight/.test(expr)) { round++; return { count: Math.min(round, 2), scrolled: true }; }
      if (/push\(/.test(expr)) {
        return [
          ...CONVS.map((c) => ({ ...c, id: c.url.slice(-2) })),
          { title: "重复项", url: "https://gemini.google.com/app/a2", id: "a2" }
        ];
      }
      return { count: 1 };
    }
  };
  const r = await listWebConversations(cdp, {});
  assert.equal(r.ok, true);
  assert.equal(r.total, 4);
  assert.equal(r.conversations[0].index, 1);
  const q = await listWebConversations(cdp, { query: "蓝汐", scrollAll: false });
  assert.equal(q.matched, 2);
  assert.equal(q.conversations[0].pinned, true);
});

test("readWebConversationMessages 提取与截断", async () => {
  const messages = Array.from({ length: 5 }, (_, i) => ({ index: i, role: i % 2 ? "model" : "user", text: "m" + i, sources: [], images: [] }));
  const cdp = { async evaluate() { return { title: "蓝汐审查 - Google Gemini", url: "https://gemini.google.com/app/x", messages, isEmpty: false }; } };
  const r = await readWebConversationMessages(cdp, { maxMessages: 3 });
  assert.equal(r.ok, true);
  assert.equal(r.totalMessages, 5);
  assert.equal(r.returnedMessages, 3);
  assert.equal(r.truncated, true);
  assert.equal(r.messages[0].text, "m2");
  assert.equal(r.messages[0].index, 3);
});

test("mcp-server 暴露 lens_list_chats / lens_read_chat，且 ask 工具含 chatTitle 参数", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../mcp-server.mjs", import.meta.url), "utf8");
  const cfg = JSON.parse(fs.readFileSync(new URL("../mcp_config.json", import.meta.url), "utf8"));
  assert.match(src, /name: "lens_list_chats"/);
  assert.match(src, /name: "lens_read_chat"/);
  assert.match(src, /driver\.listWebChats\(/);
  assert.match(src, /driver\.readWebChat\(/);
  const askBlock = src.slice(src.indexOf('name: "lens_ask"'), src.indexOf('name: "lens_batch_ask"'));
  const batchBlock = src.slice(src.indexOf('name: "lens_batch_ask"'));
  assert.match(askBlock, /chatTitle/);
  assert.match(batchBlock, /chatTitle/);
  assert.equal(cfg.mcpServers["azure-lens"].tools.lens_list_chats.eager, true);
  assert.equal(cfg.mcpServers["azure-lens"].tools.lens_read_chat.eager, true);
});

test("filterHiddenConversations 按关键词忽略大小写过滤会话", () => {
  const list = [
    { title: "公司薪酬 绝密", url: "u1" },
    { title: "Secret Project Plan", url: "u2" },
    { title: "日常笔记", url: "u3" }
  ];
  assert.deepEqual(filterHiddenConversations(list, []), list);
  assert.deepEqual(filterHiddenConversations(list, ["  "]), list);
  assert.deepEqual(filterHiddenConversations(list, null), list);
  const out = filterHiddenConversations(list, ["绝密", "secret"]);
  assert.deepEqual(out.map((c) => c.url), ["u3"]);
  assert.deepEqual(filterHiddenConversations(null, ["x"]), []);
});

test("LensStore 默认开启云端会话读取且隐私开关可持久化更新", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-priv-"));
  try {
    const store = new LensStore(tmpDir);
    const cfg = store.ensureInitialized();
    assert.equal(cfg.allowCloudChatRead, true);
    assert.deepEqual(cfg.hiddenChatKeywords, []);

    const updated = store.updateSettings({ allowCloudChatRead: false, hiddenChatKeywords: [" 薪酬 ", "", "Secret"] });
    assert.equal(updated.allowCloudChatRead, false);
    assert.deepEqual(updated.hiddenChatKeywords, ["薪酬", "Secret"]);

    // 重新加载验证持久化
    const store2 = new LensStore(tmpDir);
    const cfg2 = store2.ensureInitialized();
    assert.equal(cfg2.allowCloudChatRead, false);
    assert.deepEqual(cfg2.hiddenChatKeywords, ["薪酬", "Secret"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("GeminiDriver.listWebChats 在 allowCloudChatRead=false 时拦截返回 CLOUD_CHAT_DISABLED", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-priv2-"));
  try {
    const store = new LensStore(tmpDir);
    store.ensureInitialized();
    store.updateSettings({ allowCloudChatRead: false });
    const drv = new GeminiDriver(store, {
      // 不应被调用：若被调用则抛错使测试失败
      ensureRunning: () => { throw new Error("不应启动浏览器"); },
      createIsolatedWorkerTarget: () => { throw new Error("不应创建标签页"); }
    });
    const res = await drv.listWebChats({});
    assert.equal(res.ok, false);
    assert.equal(res.code, "CLOUD_CHAT_DISABLED");
    assert.match(res.message, /allowCloudChatRead=false/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
