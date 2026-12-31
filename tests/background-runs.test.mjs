import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { LensBackgroundRunManager } from '../lib/background-runs.mjs';
import { LensStore } from '../lib/lens-store.mjs';
import { GeminiDriver } from '../lib/gemini-driver.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const ids = rows => rows.map(row => row.runId);
const pending = store => JSON.parse(fs.readFileSync(store.bgPendingPath, 'utf8'));
function seedPending(store, runId) {
  fs.writeFileSync(store.bgPendingPath, JSON.stringify([{ runId, status: 'ok', finishedAt: Date.now() }]));
}

function local(name, fn) {
  test(name, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lens-bg-'));
    try {
      const store = new LensStore(dir);
      store.ensureInitialized();
      await fn(store, t);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}

// 同时隔离 Sidecar 写入用户主目录的运行时注册信息。
function options({ dataDir }) {
  return { cwd: root, timeout: 6000, env: { ...process.env, HOME: dataDir, USERPROFILE: dataDir,
    AZURE_LENS_DATA_DIR: dataDir, ANTIGRAVITY_SIDECAR_WEB_PORT: '0', ANTIGRAVITY_SIDECAR_UI_TOKEN: 'local-test' } };
}

async function withChild(store, args, fn) {
  const child = spawn(process.execPath, args, options(store));
  const closed = new Promise(resolve => child.once('close', resolve));
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function readLine() {
    const line = await lines.next();
    assert.ok(!line.done, `${args[0]} 提前退出或超时: ${stderr}`);
    return line.value;
  }
  try {
    await fn(child, readLine, closed);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}

test('并行注册立即返回、限制并发；any 先收快单，all 收齐并按需附带步骤', async () => {
  const manager = new LensBackgroundRunManager({ maxConcurrent: 2 });
  const started = [];
  const gates = new Map();
  const runIds = ['slow', 'fast'];
  const stepsLog = [{ stage: 'done' }];
  const start = performance.now();
  for (const runId of runIds) {
    manager.register({ runId, runner: () => new Promise(resolve => {
      started.push(runId);
      gates.set(runId, () => resolve({ ok: true, answer: runId, stepsLog }));
    }) });
  }
  assert.ok(performance.now() - start < 100);
  assert.equal(manager.getActiveCount(), 2);
  assert.throws(() => manager.register({ runId: 'extra', runner() {} }), /后台并发已达上限 2.*lens_wait/);
  await Promise.resolve();
  assert.deepEqual(started, runIds); // 两单均已进入 runner，尚未放行任一单。
  const first = manager.wait(null, { runIds, mode: 'any', timeoutSec: 1, includeSteps: false });
  gates.get('fast')();
  const any = await first;
  assert.equal(any.done, true);
  assert.equal(any.timedOut, false);
  assert.ok(any.waitedMs < 500);
  assert.deepEqual(ids(any.results), ['fast']);
  assert.deepEqual(ids(any.running), ['slow']);
  assert.equal(any.failedCount, 0);
  assert.ok(!('stepsLog' in any.results[0]));
  const remaining = manager.wait(null, { runIds, mode: 'all', timeoutSec: 1, includeSteps: true });
  gates.get('slow')();
  const all = await remaining;
  assert.equal(all.done, true);
  assert.equal(all.runningCount, 0);
  assert.deepEqual(all.results.map(r => r.answer), runIds);
  for (const row of all.results) assert.deepEqual(row.stepsLog, stepsLog);
  const compact = await manager.wait(null, { runIds, mode: 'all', includeSteps: false });
  assert.ok(compact.results.every(r => !('stepsLog' in r)));
});

local('另一实例从磁盘读取实时进度和终态；零/短超时正常返回，missing 不等待', async store => {
  const writer = new LensBackgroundRunManager();
  const reader = new LensBackgroundRunManager();
  const disk = new LensStore(store.dataDir);
  const runId = 'disk';
  let finish;
  const job = writer.register({ runId, store, meta: { promptPreview: 'input' }, runner: () => new Promise(r => { finish = r; }) });
  try {
    for (const timeoutSec of [0, 0.1]) {
      const outputChars = timeoutSec ? 42 : 7;
      store.upsertActiveRun({ runId, currentStage: 'writing', outputChars });
      const state = await reader.wait(disk, { runId, timeoutSec });
      assert.equal(state.ok, true);
      assert.equal(state.done, false);
      assert.equal(state.timedOut, true);
      assert.ok(state.waitedMs < 500);
      if (timeoutSec) assert.ok(state.waitedMs >= 85);
      assert.equal(state.running[0].promptPreview, 'input');
      assert.equal(state.running[0].currentStage, 'writing');
      assert.equal(state.running[0].outputChars, outputChars);
    }
    for (const mode of ['all', 'any']) {
      const state = await reader.wait(disk, { runId: 'absent', mode, timeoutSec: 1 });
      assert.deepEqual(state.missing, ['absent']);
      assert.equal(state.done, true);
      assert.equal(state.timedOut, false);
      assert.ok(state.waitedMs < 500);
    }
  } finally {
    await Promise.resolve();
    finish({ ok: true, answer: 'persisted' });
    await job.promise;
  }
  assert.deepEqual(ids(pending(store)), [runId]);
  assert.deepEqual(ids(reader.listUncollected()), [runId]);
  const other = await reader.wait(disk, { runId: 'other' });
  assert.deepEqual(ids(other.uncollectedCompletedRuns), [runId]);
  const state = await reader.wait(disk, { runId, timeoutSec: 0 });
  assert.equal(state.results[0].answer, 'persisted');
  assert.deepEqual(pending(store), []);
  assert.deepEqual(writer.listUncollected(), []);
});

local('指定取消触发 AbortSignal；cancelAll 中止其余任务并清空待收割记录', async store => {
  const manager = new LensBackgroundRunManager();
  await manager.register({ store, runId: 'done', runner: () => ({ ok: true }) }).promise;
  const aborted = [];
  const runIds = ['one', 'two', 'three'];
  for (const runId of runIds) {
    manager.register({ store, runId, runner: ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => { aborted.push(runId); reject(signal.reason); }, { once: true });
    }) });
  }
  await Promise.resolve();
  const start = performance.now();
  const one = await manager.cancel(store, { runIds: ['one'] });
  assert.ok(performance.now() - start < 1000);
  assert.equal(one.cancelledCount, 1);
  assert.deepEqual(aborted, ['one']);
  assert.deepEqual(ids(manager.listActive()), ['two', 'three']);
  assert.deepEqual(ids(manager.listUncollected()), ['done']);
  const all = await manager.cancel(store, { cancelAll: true });
  assert.equal(all.cancelledCount, 2);
  assert.equal(all.alreadyFinishedCount, 1);
  assert.deepEqual(aborted, runIds);
  assert.equal(manager.getActiveCount(), 0);
  for (const id of runIds) assert.equal(store.getRunRecord(id).status, 'cancelled');
  assert.deepEqual(pending(store), []);
});

local('validateAskRequest 同步校验输入、云端权限、访客与冷却', store => {
  const driver = new GeminiDriver(store, {});
  const validate = patch => driver.validateAskRequest({ prompt: 'test', ...patch });
  assert.throws(() => validate({ prompt: '  ' }), /prompt 不能为空/);
  assert.throws(() => validate({ chatUrl: 'https://example.invalid/app/123' }), /chatUrl/);
  store.saveConfig({ ...store.getConfig(), allowCloudChatRead: false });
  assert.equal(validate({ chatTitle: 'private' }).earlyResult.code, 'CLOUD_CHAT_DISABLED');
  assert.throws(() => validate({ account: 'guest', mode: 'image' }), /访客仅支持/);
  store.markRiskCooldown('direct');
  const blocked = validate({}).earlyResult;
  assert.equal(blocked.code, 'CHALLENGE_REQUIRED');
  assert.equal(blocked.cooldownActive, true);
});

local('账号槽排队期间立即取消，不占名额也不阻塞下一单', async store => {
  const driver = new GeminiDriver(store, {});
  const controller = new AbortController();
  let release;
  const first = driver._withAccountSlot('a', 1, () => new Promise(r => { release = r; }));
  const queued = driver._withAccountSlot('a', 1, () => assert.fail('取消后不应执行'), controller.signal);
  const next = driver._withAccountSlot('a', 1, () => 'next');
  const sem = driver._semaphores.get('a');
  assert.equal(sem.queue.length, 2);
  controller.abort();
  assert.equal(sem.queue.length, 1);
  assert.equal(sem.active, 1);
  await assert.rejects(queued, { code: 'CANCELLED' });
  release();
  await first;
  assert.equal(await next, 'next');
  assert.equal(driver._semaphores.has('a'), false);
});

local('ask 在 _askSingle 错峰等待中真中断，写入取消历史且不切号', async (store, t) => {
  store.saveConfig({ ...store.getConfig(), enableFailoverSwitch: true });
  const driver = new GeminiDriver(store, {});
  const single = t.mock.method(driver, '_askSingle');
  const slot = t.mock.method(driver, '_withAccountSlot');
  const retryCheck = t.mock.method(driver, '_looksRateLimited');
  const controller = new AbortController();
  const runId = 'delayed';
  const task = driver.ask({ prompt: 'test', runId, signal: controller.signal, initialDelayMs: 3000 });
  const active = store.getActiveRun(runId);
  const start = performance.now();
  controller.abort();
  const result = await task;
  assert.ok(active);
  assert.ok(performance.now() - start < 1000);
  assert.equal(result.code, 'CANCELLED');
  assert.equal(result.status, 'cancelled');
  assert.equal(single.mock.callCount(), 1);
  assert.equal(slot.mock.callCount(), 0);
  assert.equal(retryCheck.mock.callCount(), 0);
  assert.equal(store.getHistory()[0].status, 'cancelled');
  assert.equal(store.getActiveRun(runId), null);
});

local('MCP stdio：冷却同步拒绝，混合批次派单、查询、取消、回收与磁盘历史', async store => {
  // 前两项校验失败；合法项至少错峰 30 秒，远大于子进程生存上限。
  store.saveConfig({ ...store.getConfig(), enableParallelBatch: true, batchStaggerMs: 15000, humanJitter: false });
  store.markRiskCooldown('direct');
  await withChild(store, ['mcp-server.mjs'], async (child, readLine) => {
    let id = 0;
    async function call(name, args) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
      const response = JSON.parse(await readLine());
      assert.equal(response.id, id);
      assert.equal(response.error, undefined);
      const text = response.result.content[0].text;
      assert.ok(!response.result.isError, text);
      return JSON.parse(text);
    }
    const blocked = await call('lens_ask', { prompt: 'test' });
    assert.equal(blocked.code, 'CHALLENGE_REQUIRED');
    assert.equal(blocked.runId, undefined);
    store.clearRiskCooldown('direct');
    const batch = await call('lens_batch_ask', { tasks: [{}, { prompt: ' ' }, { prompt: 'a' }, { prompt: 'b' }] });
    assert.equal(batch.background, true);
    assert.equal(batch.failedStartCount, 2);
    for (const row of batch.tasks.slice(0, 2)) assert.match(row.error, /prompt/);
    assert.equal(batch.startedCount, 2);
    const { runIds } = batch;
    const live = await call('lens_wait', { runIds, timeoutSec: 0 });
    assert.equal(live.timedOut, true);
    assert.deepEqual(ids(live.running), runIds);
    assert.equal((await call('lens_cancel', { runIds: [runIds[0]] })).cancelledCount, 1);
    assert.equal((await call('lens_cancel', { cancelAll: true })).cancelledCount, 1);
    const done = await call('lens_wait', { runIds, timeoutSec: 1 });
    assert.equal(done.done, true);
    assert.deepEqual(done.results.map(r => r.status), ['cancelled', 'cancelled']);
    const history = await call('lens_history', { runId: runIds[0] });
    assert.equal(history.status, 'cancelled');
    assert.deepEqual(history, store.getRunRecord(runIds[0]));
  });
});

local('PreInvocation：原生 auto 仅在待收割时注入提醒', store => {
  const invoke = () => JSON.parse(execFileSync(process.execPath, ['hooks/pre-invocation.mjs'], {
    ...options(store), input: JSON.stringify({ modelName: 'auto' }), encoding: 'utf8'
  }));
  seedPending(store, 'hook-run');
  const text = invoke().injectSteps[0].systemMessage.systemMessage;
  for (const part of ['[苍蓝星瞳 · 待收割后台任务]', 'hook-run', 'lens_wait', 'lens_cancel']) assert.ok(text.includes(part));
  fs.writeFileSync(store.bgPendingPath, '[]');
  assert.deepEqual(invoke(), {});
});

local('watch-runs：终态落盘后两秒内自动退出并收割', async store => {
  const runId = 'watch';
  const record = { runId, status: 'running', startedAt: Date.now() };
  store.saveRunRecord(runId, record);
  store.upsertActiveRun(record);
  seedPending(store, runId);
  const start = performance.now();
  await withChild(store, ['scripts/watch-runs.mjs', '--run-ids', runId, '--timeout', '10', '--data-dir', store.dataDir], async (child, readLine, closed) => {
    await sleep(250);
    assert.equal(child.exitCode, null);
    store.saveRunRecord(runId, { ...record, status: 'ok', finishedAt: Date.now() });
    const result = JSON.parse(await readLine());
    assert.equal(await closed, 0);
    assert.ok(performance.now() - start < 2000);
    assert.equal(result.done, true);
    assert.equal(result.completedCount, 1);
    assert.equal(result.results[0].status, 'ok');
    assert.deepEqual(pending(store), []);
  });
});

local('Sidecar POST /api/runs/cancel：拒绝空请求，单条与全部取消持久化', async store => {
  for (const runId of ['a', 'b']) store.upsertActiveRun({ runId, status: 'running' });
  await withChild(store, ['sidecars/lens/server.mjs'], async (_, readLine) => {
    const url = (await readLine()).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    async function cancel(body, status = 200) {
      const res = await fetch(`${url}/api/runs/cancel`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sidecar-token': 'local-test' }, body: JSON.stringify(body) });
      const data = await res.json();
      assert.equal(res.status, status, JSON.stringify(data));
      return data;
    }
    assert.equal((await cancel({}, 400)).ok, false);
    assert.equal((await cancel({ runId: 'a' })).cancelledCount, 1);
    assert.equal(store.isRunCancelRequested('a'), true);
    assert.equal(store.isRunCancelRequested('b'), false);
    assert.equal((await cancel({ cancelAll: true })).cancelledCount, 2);
    for (const id of ['a', 'b']) assert.equal(store.isRunCancelRequested(id), true);
  });
});

test("runId 强白名单拦截路径穿越且保留取消审计字段", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "azure-lens-safeid-"));
  try {
    const store = new LensStore(dir);
    store.ensureInitialized();
    assert.throws(() => store.saveRunRecord("../escape", { status: "ok" }), /非法/);
    assert.throws(() => store.saveRunRecord("a/b", { status: "ok" }), /非法/);
    assert.equal(store.getRunRecord("../config"), null);
    assert.equal(store.requestCancelActiveRun("../config").found, false);
    store.saveRunRecord("run_audit_1", { runId: "run_audit_1", status: "running" });
    store.requestCancelActiveRun("run_audit_1", { reason: "用户手动中止" });
    store.saveRunRecord("run_audit_1", { runId: "run_audit_1", status: "cancelled" });
    const rec = store.getRunRecord("run_audit_1");
    assert.equal(rec.cancelRequested, true);
    assert.equal(rec.cancelReason, "用户手动中止");
    assert.ok(Number(rec.cancelRequestedAt) > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});