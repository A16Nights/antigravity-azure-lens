import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LensStore, sanitizeAccountId } from "../lib/lens-store.mjs";
import { BrowserManager, detectInstalledBrowsers } from "../lib/browser-manager.mjs";
import { GeminiDriver } from "../lib/gemini-driver.mjs";
import { ChatBridge } from "../lib/chat-bridge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");

const ALLOWED_PLUGIN_KEYS = new Set([
  "name",
  "displayName",
  "version",
  "description",
  "logo",
  "author",
  "homepage",
  "repository",
  "suggestedPrompts",
  "keywords"
]);

test("plugin.json 严格遵守 10 字段白名单", () => {
  const raw = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "plugin.json"), "utf8"));
  assert.equal(raw.name, "azure-lens");
  for (const key of Object.keys(raw)) {
    assert.ok(ALLOWED_PLUGIN_KEYS.has(key), `非白名单顶层键: ${key}`);
  }
  assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, raw.logo)), "logo 文件应存在");
});

test("LensStore 多账号槽位隔离、切号、端口递增与历史持久化", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-test-"));
  try {
    const store = new LensStore(tmpDir);
    const cfg0 = store.ensureInitialized();
    assert.equal(cfg0.accounts.length, 1);
    assert.equal(cfg0.activeAccountId, "slot-1");

    const acc2 = store.addAccount({ label: "备用 Pro 号", note: "异号额度", proxy: "http://127.0.0.1:7890" });
    assert.notEqual(acc2.port, cfg0.accounts[0].port);
    assert.ok(fs.existsSync(store.getProfileDir(acc2.id)));

    const switched = store.setActiveAccount("备用 Pro 号");
    assert.equal(switched.id, acc2.id);
    assert.equal(store.getConfig().activeAccountId, acc2.id);

    const safe = sanitizeAccountId("../../evil/path");
    assert.ok(!safe.includes("..") && !safe.includes("/"));

    const rec = store.appendHistory({
      accountId: acc2.id,
      accountLabel: acc2.label,
      chatUrl: "https://gemini.google.com/app/abc123",
      prompt: "测试调研",
      files: ["D:\\demo\\a.md"],
      answer: "## 结论\n测试通过",
      durationMs: 2500
    });
    assert.equal(rec.files[0], "a.md");
    assert.equal(store.getHistory(10).length, 1);

    store.removeAccount(acc2.id, { deleteProfile: true });
    assert.equal(store.getConfig().accounts.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("detectInstalledBrowsers 返回有效结构", () => {
  const list = detectInstalledBrowsers();
  assert.ok(Array.isArray(list));
  for (const b of list) {
    assert.ok(b.name && b.path && fs.existsSync(b.path));
  }
});

test("mcp-server.mjs stdio JSON-RPC 握手与工具列表/调用", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-mcp-"));
  const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, "mcp-server.mjs")], {
    env: { ...process.env, AZURE_LENS_DATA_DIR: tmpDir },
    stdio: ["pipe", "pipe", "pipe"]
  });

  const replies = [];
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) replies.push(JSON.parse(line));
    }
  });

  const sendReq = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  const waitReply = async (id) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const hit = replies.find((r) => r.id === id);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`timeout waiting reply id=${id}`);
  };

  try {
    sendReq({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
    const r1 = await waitReply(1);
    assert.equal(r1.result.serverInfo.name, "azure-lens");

    sendReq({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const r2 = await waitReply(2);
    const names = r2.result.tools.map((t) => t.name);
    assert.deepEqual(names, ["lens_ask", "lens_accounts", "lens_open_login", "lens_history", "lens_stop_browser", "lens_batch_ask"]);

    sendReq({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "lens_accounts", arguments: { action: "add", label: "二号机" } } });
    const r3 = await waitReply(3);
    const payload = JSON.parse(r3.result.content[0].text);
    assert.equal(payload.ok, true);
    assert.equal(payload.added.label, "二号机");
  } finally {
    child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Sidecar HTTP 服务启动、HTML 注入、Token 鉴权与 API 读写", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-web-"));
  const testPort = 19876;
  const testToken = "test-lens-token-123";
  const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, "sidecars", "lens", "server.mjs")], {
    env: {
      ...process.env,
      AZURE_LENS_DATA_DIR: tmpDir,
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(testPort),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: testToken
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  try {
    let up = false;
    for (let i = 0; i < 30; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${testPort}/health`);
        if (r.ok) { up = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(up, true, "Sidecar 应在 4.5s 内就绪");

    const htmlRes = await fetch(`http://127.0.0.1:${testPort}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes("苍蓝星瞳"));
    assert.ok(html.includes("chatMessages"), "首页应包含原生高清对话区域");
    assert.ok(html.includes("chat-view.js"), "首页应引入 chat-view.js");
    assert.ok(html.includes("azure-theme-studio") || html.includes("neko-"), "应注入苍蓝统一 UI Kit");

    const chatJsRes = await fetch(`http://127.0.0.1:${testPort}/chat-view.js`);
    assert.equal(chatJsRes.status, 200);
    const cssRes = await fetch(`http://127.0.0.1:${testPort}/styles.css`);
    assert.equal(cssRes.status, 200);

    // 未带 Token 应 401
    const unauth = await fetch(`http://127.0.0.1:${testPort}/api/state`);
    assert.equal(unauth.status, 401);

    // 带 Token 应 200
    const stRes = await fetch(`http://127.0.0.1:${testPort}/api/state`, {
      headers: { "x-sidecar-token": testToken }
    });
    assert.equal(stRes.status, 200);
    const st = await stRes.json();
    assert.equal(st.ok, true);
    assert.equal(st.accounts.length, 1);

    const chatStateRes = await fetch(`http://127.0.0.1:${testPort}/api/chat/state`, {
      headers: { "x-sidecar-token": testToken }
    });
    assert.equal(chatStateRes.status, 200);
    const cs = await chatStateRes.json();
    assert.equal(cs.ok, true);
    assert.equal(typeof cs.online, "boolean");
    assert.ok(Array.isArray(cs.messages));
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("双标签页物理隔离：Live 与 Worker 绝不互抢标签页，单页时自动新建后台页", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-iso-"));
  try {
    const store = new LensStore(tmpDir);
    store.ensureInitialized();
    const bm = new BrowserManager(store);

    // 模拟 CDP 探测只有 1 个初始 Gemini 标签页
    const fakePages = [
      { id: "tab-1", type: "page", url: "https://gemini.google.com/app", webSocketDebuggerUrl: "ws://127.0.0.1:19220/t1" }
    ];
    bm.probeCdp = async () => ({ alive: true, browser: "Mock", wsBrowserUrl: "ws://127.0.0.1:19220/b", targets: fakePages });
    bm._createNewTab = async (_port, url) => {
      const next = { id: `tab-${fakePages.length + 1}`, type: "page", url, webSocketDebuggerUrl: `ws://127.0.0.1:19220/t${fakePages.length + 1}` };
      fakePages.push(next);
      return next;
    };

    // 1. 侧栏 Live 拿走 tab-1
    const liveTab = await bm.getOrCreateGeminiTarget(19220, "https://gemini.google.com/app", { accountId: "slot-1", role: "live" });
    assert.equal(liveTab.id, "tab-1");

    // 2. MCP Worker 请求时，不能抢 tab-1，必须自动新开 tab-2
    const workerTab = await bm.getOrCreateGeminiTarget(19220, "https://gemini.google.com/app", { accountId: "slot-1", role: "worker" });
    assert.equal(workerTab.id, "tab-2");
    assert.notEqual(workerTab.id, liveTab.id);

    // 3. 再次请求时各自稳定复用自己的专属标签页
    const liveTab2 = await bm.getOrCreateGeminiTarget(19220, "https://gemini.google.com/app", { accountId: "slot-1", role: "live" });
    const workerTab2 = await bm.getOrCreateGeminiTarget(19220, "https://gemini.google.com/app", { accountId: "slot-1", role: "worker" });
    assert.equal(liveTab2.id, "tab-1");
    assert.equal(workerTab2.id, "tab-2");

    // 4. ChatBridge 正常实例化
    const cb = new ChatBridge(store, bm);
    assert.ok(typeof cb.getState === "function" && typeof cb.streamSend === "function");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("纯净 --app 窗口开关（默认开启）、挂件避让、限流切号与多账号并行派发行为验证", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-adv-"));
  try {
    const store = new LensStore(tmpDir);
    const cfg = store.ensureInitialized();
    assert.equal(cfg.appWindowMode, true);
    assert.equal(cfg.avoidRightWidget, false);
    assert.equal(cfg.avoidRightOffsetPx, 185);
    assert.equal(cfg.enableFailoverSwitch, false);
    assert.equal(cfg.enableParallelBatch, false);
    const updatedAvoid = store.updateSettings({ avoidRightWidget: true, avoidRightOffsetPx: 210 });
    assert.equal(updatedAvoid.avoidRightWidget, true);
    assert.equal(updatedAvoid.avoidRightOffsetPx, 210);

    const acc2 = store.addAccount({ label: "备用号 2" });
    store.updateAccount("slot-1", { lastStatus: "ready" });
    store.updateAccount(acc2.id, { lastStatus: "ready" });

    const bm = new BrowserManager(store);
    const drv = new GeminiDriver(store, bm);

    // 1. 默认关闭时 batchAsk 应安全拒绝并提示
    const blocked = await drv.batchAsk([{ prompt: "test" }]);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "PARALLEL_DISABLED");

    // 2. 开启 enableFailoverSwitch 后，slot-1 触发限流应自动切到 acc2 重试成功
    store.updateSettings({ enableFailoverSwitch: true, enableParallelBatch: true, appWindowMode: true });
    assert.equal(store.getConfig().appWindowMode, true);

    drv._askSingle = async ({ account, prompt }) => {
      const target = account || "slot-1";
      if (target === "slot-1" && prompt === "failover-test") {
        return { ok: false, code: "EXECUTION_ERROR", accountId: "slot-1", message: "rate limit" };
      }
      return { ok: true, accountId: target, answer: `reply from ${target}: ${prompt}` };
    };

    const failRes = await drv.ask({ prompt: "failover-test" });
    assert.equal(failRes.ok, true);
    assert.equal(failRes.accountId, acc2.id);
    assert.equal(failRes.failoverFrom, "slot-1");

    // 3. 开启 enableParallelBatch 后并行派发 2 条任务按账号池轮询分配
    const batchRes = await drv.batchAsk([{ prompt: "p1" }, { prompt: "p2" }]);
    assert.equal(batchRes.ok, true);
    assert.equal(batchRes.total, 2);
    assert.equal(batchRes.succeeded, 2);
    assert.notEqual(batchRes.results[0].accountId, batchRes.results[1].accountId);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
