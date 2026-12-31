import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LensStore, sanitizeAccountId } from "../lib/lens-store.mjs";
import { BrowserManager, detectInstalledBrowsers, parseProxyUrl, normalizeProxyKey, normalizeProxyInput, testProxyConnection, validateBrowserPath } from "../lib/browser-manager.mjs";
import { GeminiDriver, resolveProxyKey } from "../lib/gemini-driver.mjs";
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
    assert.deepEqual(names, ["lens_ask", "lens_batch_ask", "lens_wait", "lens_cancel", "lens_list_chats", "lens_read_chat", "lens_doctor", "lens_accounts", "lens_open_login", "lens_history", "lens_stop_browser"]);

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
    const monJsRes = await fetch(`http://127.0.0.1:${testPort}/monitor-view.js`);
    assert.equal(monJsRes.status, 200);
    const monCssRes = await fetch(`http://127.0.0.1:${testPort}/monitor.css`);
    assert.equal(monCssRes.status, 200);
    const cssRes = await fetch(`http://127.0.0.1:${testPort}/styles.css`);
    assert.equal(cssRes.status, 200);

    // 未带 Token 应 401
    const unauth = await fetch(`http://127.0.0.1:${testPort}/api/state`);
    assert.equal(unauth.status, 401);

    // 带 Token 应 200，且附带 activeRuns 与执行监控接口
    const stRes = await fetch(`http://127.0.0.1:${testPort}/api/state`, {
      headers: { "x-sidecar-token": testToken }
    });
    assert.equal(stRes.status, 200);
    const st = await stRes.json();
    assert.equal(st.ok, true);
    assert.equal(st.accounts.length, 1);
    assert.ok(Array.isArray(st.activeRuns));

    const arRes = await fetch(`http://127.0.0.1:${testPort}/api/active-runs`, {
      headers: { "x-sidecar-token": testToken }
    });
    assert.equal(arRes.status, 200);
    const ar = await arRes.json();
    assert.equal(ar.ok, true);
    assert.ok(Array.isArray(ar.activeRuns));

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

test("纯净 --app 窗口开关（默认开启）、默认 Neon 档位、单账号多标签页并行、限流切号与多账号可选轮询验证", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-adv-"));
  try {
    const store = new LensStore(tmpDir);
    const cfg = store.ensureInitialized();
    assert.equal(cfg.appWindowMode, true);
    assert.equal(cfg.defaultWorkMode, "task");
    assert.equal(cfg.defaultModelHint, "Neon");
    assert.equal(cfg.defaultThinkingLevel, "");
    assert.equal(cfg.maxConcurrencyPerAccount, 2);
    const updatedMode = store.updateSettings({ defaultWorkMode: "chat", defaultThinkingLevel: "高" });
    assert.equal(updatedMode.defaultWorkMode, "chat");
    assert.equal(updatedMode.defaultThinkingLevel, "高");
    store.updateSettings({ defaultWorkMode: "task", defaultThinkingLevel: "" });
    assert.equal(cfg.perTurnReinforce, true);
    assert.equal(cfg.avoidRightWidget, false);
    assert.equal(cfg.avoidRightOffsetPx, 185);
    assert.equal(cfg.enableFailoverSwitch, false);
    assert.equal(cfg.enableParallelBatch, true);

    const updatedAvoid = store.updateSettings({ avoidRightWidget: true, avoidRightOffsetPx: 210 });
    assert.equal(updatedAvoid.avoidRightWidget, true);
    assert.equal(updatedAvoid.avoidRightOffsetPx, 210);

    const acc2 = store.addAccount({ label: "备用号 2" });
    store.updateAccount("slot-1", { lastStatus: "ready" });
    store.updateAccount(acc2.id, { lastStatus: "ready" });

    const bm = new BrowserManager(store);
    const drv = new GeminiDriver(store, bm);

    // 1. 手动关闭 enableParallelBatch 后 batchAsk 应安全拒绝并提示
    store.updateSettings({ enableParallelBatch: false });
    const blocked = await drv.batchAsk([{ prompt: "test" }]);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "PARALLEL_DISABLED");

    // 2. 开启 enableFailoverSwitch + enableParallelBatch
    store.updateSettings({ enableFailoverSwitch: true, enableParallelBatch: true, appWindowMode: true });
    assert.equal(store.getConfig().appWindowMode, true);

    // 3. 验证单账号并发独立标签页分配：第 1 个占主 worker，第 2 个并发自动新建 ephemeral 独立页
    const fakePages = [
      { id: "live-1", type: "page", url: "https://gemini.google.com/app", webSocketDebuggerUrl: "ws://127.0.0.1:19220/l1" },
      { id: "worker-1", type: "page", url: "https://gemini.google.com/app", webSocketDebuggerUrl: "ws://127.0.0.1:19220/w1" }
    ];
    store.patchRuntimeSession("slot-1", { port: 19220, liveTargetId: "live-1", workerTargetId: "worker-1" });
    bm.ensureRunning = async () => ({ alive: true });
    bm.probeCdp = async () => ({ alive: true, targets: fakePages });
    let nextTabIdx = 2;
    bm._createNewTab = async (_port, url) => {
      const t = { id: `worker-${nextTabIdx++}`, type: "page", url, webSocketDebuggerUrl: `ws://127.0.0.1:19220/w${nextTabIdx}` };
      fakePages.push(t);
      return t;
    };
    const closedIds = [];
    bm.closeTarget = async (_port, id) => { closedIds.push(id); return true; };

    const slot1 = store.resolveAccount("slot-1");
    const acq1 = await drv._acquireWorkerTarget(slot1, "https://gemini.google.com/app");
    const acq2 = await drv._acquireWorkerTarget(slot1, "https://gemini.google.com/app");
    assert.equal(acq1.target.id, "worker-1");
    assert.equal(acq1.ephemeral, false);
    assert.equal(acq2.target.id, "worker-2");
    assert.equal(acq2.ephemeral, true);
    assert.notEqual(acq2.target.id, "live-1");
    drv._busyTargetIds.delete(acq1.target.id);
    drv._busyTargetIds.delete(acq2.target.id);
    await bm.closeTarget(19220, acq2.target.id);
    assert.deepEqual(closedIds, ["worker-2"]);

    // 4. 验证限流自动切号与单账号优先 / multiAccount 可选轮询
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

    // 默认 batchAsk 走当前激活单账号多会话并行（无需多账号）
    store.updateSettings({ batchStaggerMs: 0 });
    const singleAccBatch = await drv.batchAsk([{ prompt: "p1" }, { prompt: "p2" }]);
    assert.equal(singleAccBatch.ok, true);
    assert.equal(singleAccBatch.total, 2);
    assert.equal(singleAccBatch.succeeded, 2);
    assert.equal(singleAccBatch.results[0].accountId, "slot-1");
    assert.equal(singleAccBatch.results[1].accountId, "slot-1");

    // 显式开启 multiAccount: true 时按就绪账号池轮询
    const multiAccBatch = await drv.batchAsk([{ prompt: "p1" }, { prompt: "p2" }], { multiAccount: true });
    assert.equal(multiAccBatch.ok, true);
    assert.notEqual(multiAccBatch.results[0].accountId, multiAccBatch.results[1].accountId);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("mcp_config.json 核心工具 Eager 暴露与 PreInvocation Hook 行为验证", async () => {
  const mcpCfg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "mcp_config.json"), "utf8"));
  const tools = mcpCfg?.mcpServers?.["azure-lens"]?.tools || {};
  assert.equal(tools.lens_ask?.eager, true);
  assert.equal(tools.lens_batch_ask?.eager, true);
  assert.equal(tools.lens_wait?.eager, true);
  assert.equal(tools.lens_cancel?.eager, true);
  assert.equal(tools.lens_accounts?.eager, true);

  const hooksCfg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "hooks.json"), "utf8"));
  assert.ok(Array.isArray(hooksCfg?.["azure-lens"]?.PreInvocation));
  assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, "hooks", "pre-invocation.mjs")));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-hook-"));
  try {
    const store = new LensStore(tmpDir);
    store.ensureInitialized();
    const runHook = (payload) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, "hooks", "pre-invocation.mjs")], {
        env: { ...process.env, AZURE_LENS_DATA_DIR: tmpDir },
        stdio: ["pipe", "pipe", "pipe"]
      });
      let out = "";
      child.stdout.on("data", (d) => { out += d.toString("utf8"); });
      child.on("error", reject);
      child.on("close", () => resolve(JSON.parse(out.trim() || "{}")));
      child.stdin.end(JSON.stringify(payload));
    });

    // 原生模型不注入
    const nativeRes = await runHook({ modelName: "auto", conversationId: "c1", initialNumSteps: 1 });
    assert.deepEqual(nativeRes, {});

    // 外接模型注入 Neon + 单账号并行提醒
    const extRes = await runHook({ modelName: "models/custom/deepseek-r1", conversationId: "c1", initialNumSteps: 2 });
    const msg = extRes?.injectSteps?.[0]?.systemMessage?.systemMessage || "";
    assert.ok(msg.includes("Neon") && msg.includes("lens_ask"));

    // 同轮去重不重复注入
    const dupRes = await runHook({ modelName: "models/custom/deepseek-r1", conversationId: "c1", initialNumSteps: 2 });
    assert.deepEqual(dupRes, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("执行监控跨进程 activeRuns 生命周期与富轨迹历史记录/单条删除验证", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-mon-"));
  try {
    const store = new LensStore(tmpDir);
    store.ensureInitialized();

    store.upsertActiveRun({
      runId: "run_live_1",
      source: "mcp-batch",
      accountId: "slot-1",
      accountLabel: "主号",
      modelRequested: "Neon",
      modelDetected: "Neon",
      isolatedTab: true,
      promptPreview: "并行架构分析任务",
      step: 3,
      totalSteps: 6,
      currentStage: "生成回复中"
    });
    const active = store.getActiveRuns();
    assert.equal(active.length, 1);
    assert.equal(active[0].runId, "run_live_1");
    assert.equal(active[0].isolatedTab, true);

    store.removeActiveRun("run_live_1");
    assert.equal(store.getActiveRuns().length, 0);

    const rec = store.appendHistory({
      source: "mcp-batch",
      batchId: "batch_abc",
      accountId: "slot-1",
      accountLabel: "主号",
      modelRequested: "Neon",
      modelDetected: "Neon",
      isolatedTab: true,
      prompt: "完整深度分析指令内容",
      answer: "## 结论\n- 建议 A",
      sources: [{ title: "官方文档", url: "https://example.com/docs" }],
      warnings: ["测试警告"],
      stepsLog: [{ step: 1, stage: "分配标签页", detail: "并行临时页", ok: true, elapsedMs: 120 }],
      durationMs: 12300
    });
    assert.equal(rec.source, "mcp-batch");
    assert.equal(rec.modelRequested, "Neon");
    assert.equal(rec.isolatedTab, true);
    assert.equal(rec.stepsLog.length, 1);
    assert.equal(rec.sources.length, 1);
    assert.equal(rec.warnings.length, 1);

    assert.equal(store.deleteHistoryItem(rec.id), true);
    assert.equal(store.getHistory(10).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("反风控加固：专用代理校验、熔断冷却器、同出口防连坐切号与并发错峰验证", async () => {
  assert.equal(parseProxyUrl("http://127.0.0.1:7890")?.port, 7890);
  assert.equal(parseProxyUrl("socks5://127.0.0.1:10808")?.protocol, "socks5");
  assert.equal(parseProxyUrl("ftp://invalid"), null);
  const badTest = await testProxyConnection("not-a-valid-://proxy");
  assert.equal(badTest.ok, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-risk-"));
  try {
    const store = new LensStore(tmpDir);
    store.ensureInitialized();
    const cfg0 = store.getConfig();
    assert.equal(cfg0.backgroundMode, "headless");
    assert.equal(cfg0.stealthMode, true);
    assert.equal(cfg0.failoverRequireDistinctProxy, true);
    assert.equal(cfg0.maxConcurrencyPerAccount, 2);

    const updated = store.updateSettings({
      backgroundMode: "headed-minimized",
      batchStaggerMs: 120,
      minRequestIntervalMs: 500,
      riskCooldownSec: 180,
      proxyBypassList: "localhost;127.0.0.1;*.local",
      enableFailoverSwitch: true
    });
    assert.equal(updated.backgroundMode, "headed-minimized");
    assert.equal(updated.batchStaggerMs, 120);
    assert.equal(updated.riskCooldownSec, 180);

    const acc2 = store.addAccount({ label: "同出口备用号" });
    const acc3 = store.addAccount({ label: "独立代理备用号", proxy: "http://127.0.0.1:17899" });
    store.updateAccount("slot-1", { lastStatus: "ready" });
    store.updateAccount(acc2.id, { lastStatus: "ready" });
    store.updateAccount(acc3.id, { lastStatus: "ready" });

    assert.equal(resolveProxyKey(store.resolveAccount("slot-1"), store.getConfig()), "direct");
    assert.equal(resolveProxyKey(store.resolveAccount(acc3.id), store.getConfig()), "http://127.0.0.1:17899");

    const drv = new GeminiDriver(store, new BrowserManager(store));

    // 1. 熔断冷却器：写入、读取与清除
    drv.markRiskCooldown("direct", { reason: "/sorry/index", accountId: "slot-1", cooldownSec: 120 });
    assert.equal(drv.listRiskCooldowns().length, 1);
    assert.ok(drv.getRiskCooldown("direct").remainingSec > 0);
    assert.equal(drv.clearRiskCooldown("direct"), 1);
    assert.equal(drv.getRiskCooldown("direct"), null);

    // 2. 同出口防连坐：slot-1 触发 CHALLENGE_REQUIRED 时，跳过同为 direct 的 acc2，仅切到独立代理 acc3
    const visited = [];
    drv._askSingle = async ({ account }) => {
      const target = account || "slot-1";
      visited.push(target);
      if (target === "slot-1") {
        return { ok: false, code: "CHALLENGE_REQUIRED", proxyKey: "direct", accountId: "slot-1", message: "sorry" };
      }
      return { ok: true, accountId: target, answer: `ok from ${target}` };
    };

    const res = await drv.ask({ prompt: "risk-failover" });
    assert.equal(res.ok, true);
    assert.equal(res.accountId, acc3.id);
    assert.deepEqual(visited, ["slot-1", acc3.id]);

    // 3. 批量并发错峰验证（batchStaggerMs=120, humanJitter=false → 第 2 个任务晚于第 1 个 >= 100ms）
    store.updateSettings({ humanJitter: false, batchStaggerMs: 120 });
    const startTimes = [];
    drv._askSingle = async ({ account, prompt }) => {
      startTimes.push(Date.now());
      return { ok: true, accountId: account || "slot-1", answer: prompt };
    };
    const batchRes = await drv.batchAsk([{ prompt: "a" }, { prompt: "b" }]);
    assert.equal(batchRes.succeeded, 2);
    assert.ok(startTimes[1] - startTimes[0] >= 95, `expected stagger >= 95ms, got ${startTimes[1] - startTimes[0]}ms`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("边界单测 1/2/3/4/6：跨进程熔断互通、代理与 IPv6 校验、自定义目录敏感上传双端拦截、并发原子写与 doctor 无遗留调用", async () => {
  // 代理归一化与 IPv6 校验
  assert.equal(normalizeProxyKey(""), "direct");
  assert.equal(normalizeProxyKey("direct"), "direct");
  assert.equal(normalizeProxyKey(" DIRECT "), "direct");
  assert.equal(normalizeProxyKey("127.0.0.1:7890"), "http://127.0.0.1:7890");
  assert.equal(normalizeProxyKey("http://127.0.0.1:7890/"), "http://127.0.0.1:7890");
  assert.equal(parseProxyUrl("http://[::1]:7890")?.host, "::1");
  assert.equal(parseProxyUrl("http://[::1]:7890")?.port, 7890);
  assert.equal(parseProxyUrl("socks5h://127.0.0.1:10808"), null);
  assert.equal(parseProxyUrl("http://user:pass@127.0.0.1:7890"), null);
  assert.throws(() => normalizeProxyInput("socks5h://127.0.0.1:10808"), /socks5h/);
  assert.throws(() => normalizeProxyInput("http://u:p@127.0.0.1:7890"), /user:pass/);
  assert.throws(() => validateBrowserPath("C:\\evil\\run.bat"), /脚本文件/);

  // 确认 mcp-server.mjs 中 lens_doctor 不再调用不存在的 browser.listTargets
  const mcpSrc = fs.readFileSync(path.join(PLUGIN_ROOT, "mcp-server.mjs"), "utf8");
  assert.equal(mcpSrc.includes("listTargets"), false);
  assert.ok(mcpSrc.includes("browser.probeCdp"));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-boundary-"));
  try {
    // 1. 跨进程熔断互通（两个独立 Store + Driver 指向同一 dataDir）
    const storeA = new LensStore(tmpDir);
    storeA.ensureInitialized();
    const storeB = new LensStore(tmpDir);
    const drvA = new GeminiDriver(storeA, new BrowserManager(storeA));
    const drvB = new GeminiDriver(storeB, new BrowserManager(storeB));

    drvA.markRiskCooldown("127.0.0.1:7890", { reason: "/sorry/index", accountId: "slot-1", cooldownSec: 120 });
    const hitB = drvB.getRiskCooldown("http://127.0.0.1:7890/");
    assert.ok(hitB && hitB.remainingSec > 0);
    assert.equal(drvB.clearRiskCooldown("http://127.0.0.1:7890"), 1);
    assert.equal(drvA.getRiskCooldown("127.0.0.1:7890"), null);

    // 2. RuntimeSession 保留 headless / backgroundMode / proxy 字段
    storeA.setRuntimeSession("slot-1", { pid: process.pid, port: 19220, headless: false, backgroundMode: "headed-minimized", proxy: "http://127.0.0.1:7890" });
    const sess = storeB.getRuntimeSessions()["slot-1"];
    assert.equal(sess.headless, false);
    assert.equal(sess.backgroundMode, "headed-minimized");
    assert.equal(sess.proxy, "http://127.0.0.1:7890");

    // 3. ChatBridge._uploadFilesToLive 对 .ssh/id_rsa 与自定义迁移目录 profiles 均拦截
    const bridge = new ChatBridge(storeA, new BrowserManager(storeA));
    const fakeProfileCookie = path.join(storeA.profilesDir, "slot-1", "Cookies");
    fs.mkdirSync(path.dirname(fakeProfileCookie), { recursive: true });
    fs.writeFileSync(fakeProfileCookie, "secret-cookie", "utf8");
    await assert.rejects(
      () => bridge._uploadFilesToLive({}, [path.join(os.homedir(), ".ssh", "id_rsa")]),
      /安全防护/
    );
    await assert.rejects(
      () => bridge._uploadFilesToLive({}, [fakeProfileCookie]),
      /Profile/
    );

    // 4. 并发原子写：同毫秒内并发 20 次 upsertActiveRun + appendHistory 零 ENOENT
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => Promise.resolve().then(() => {
        storeA.upsertActiveRun({ runId: `r_${i}`, accountId: "slot-1", promptPreview: `p_${i}` });
        storeA.appendHistory({ accountId: "slot-1", prompt: `h_${i}`, answer: `a_${i}`, status: "ok" });
      }))
    );
    assert.equal(storeB.getActiveRuns().length, 20);
    assert.equal(storeB.getHistory(30).length, 20);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("边界单测 5：Sidecar 无 Token 模式下 CSRF 防护（拒绝 Origin: null 与非 JSON POST）", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-csrf-"));
  const testPort = 19879;
  const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, "sidecars", "lens", "server.mjs")], {
    env: {
      ...process.env,
      AZURE_LENS_DATA_DIR: tmpDir,
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(testPort),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: "",
      ANTIGRAVITY_SIDECAR_AUTH_TOKEN: "",
      ANTIGRAVITY_SIDECAR_WEB_TOKEN: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  try {
    const deadline = Date.now() + 6000;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${testPort}/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(ready, true);

    // 1. Origin: null 的 POST 返回 403
    const rNullOrigin = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
      method: "POST",
      headers: { "Origin": "null", "Content-Type": "application/json" },
      body: JSON.stringify({ defaultProxy: "http://127.0.0.1:7890" })
    });
    assert.equal(rNullOrigin.status, 403);

    // 2. 非 JSON Content-Type（如 text/plain simple POST）无自定义头时返回 403
    const rPlain = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ browserPath: "C:\\evil.bat" })
    });
    assert.equal(rPlain.status, 403);

    // 3. 合法本地 JSON POST 正常放行
    const rOk = await fetch(`http://127.0.0.1:${testPort}/api/risk/clear`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(rOk.status, 200);
  } finally {
    child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
