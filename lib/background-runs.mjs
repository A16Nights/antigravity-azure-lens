import { withFileLock, readJsonSafe, writeJsonAtomic } from './fs-atomic.mjs';

export const TERMINAL_STATUSES = new Set([
  'ok', 'completed', 'failed', 'error', 'aborted', 'cancelled', 'login_required',
  'challenge_required', 'consent_required', 'chat_not_found', 'cloud_chat_disabled'
]);
export const FAILED_STATUSES = new Set([...TERMINAL_STATUSES].slice(2));
export const DEFAULT_MAX_CONCURRENT_BACKGROUND = 12;
export const DEFAULT_WAIT_TIMEOUT_SEC = 30;
export const MAX_WAIT_TIMEOUT_SEC = 120;
const MAX_AGE = 30 * 60 * 1000;

export function readUncollectedRuns(pendingFile, { maxAgeMs = MAX_AGE } = {}) {
  if (!pendingFile) return [];
  const data = readJsonSafe(pendingFile);
  const rows = Array.isArray(data) ? data : data?.runs ?? data?.items;
  if (!Array.isArray(rows)) return [];
  const cutoff = Date.now() - maxAgeMs;
  const time = r => Number(r.finishedAt ?? r.completedAt ?? r.timestamp ?? r.ts);
  return rows.filter(r => r?.runId && time(r) >= cutoff)
    .sort((a, b) => time(b) - time(a)).slice(0, 32);
}

function updatePending(file, ids, publish) {
  if (!file) return publish?.();
  withFileLock(file + '.lock', () => {
    // Publish the result under the same lock so a fast watcher cannot clear it too early.
    const entry = publish?.();
    const rows = readUncollectedRuns(file).filter(r => !ids.includes(r.runId));
    if (entry) rows.unshift(entry);
    writeJsonAtomic(file, rows.slice(0, 32));
  });
}

function normalizeIds(runIds, runId) {
  const values = Array.isArray(runIds) ? runIds : String(runIds || '').split(',');
  return [...new Set([...values, runId].map(id => String(id ?? '').trim()).filter(Boolean))];
}

const resultFields = `runId batchId ok status code historyId accountId accountLabel detectedEmail mode workMode
  thinkingLevel modelDetected chatUrl isolatedTab uploadedFiles durationMs warnings sources activatedTool
  media canvas answer message error candidates failoverFrom failoverHistory`.split(/\s+/);
const progressFields = `runId batchId status accountId accountLabel mode workMode modelRequested modelDetected
  isolatedTab currentStage currentAction step totalSteps outputChars livePreview promptPreview elapsedMs`.split(/\s+/);
function pick(record, fields) {
  return Object.fromEntries(fields.filter(key => record[key] !== undefined).map(key => [key, record[key]]));
}
function result(record, includeSteps) {
  const out = pick(record, resultFields);
  out.ok ??= ['ok', 'completed'].includes(out.status);
  if (includeSteps) out.stepsLog = record.stepsLog ?? [];
  return out;
}
function progress(record) {
  return pick({ ...record, status: 'running', elapsedMs: record.startedAt
    ? Math.max(0, Date.now() - record.startedAt) : record.elapsedMs ?? 0 }, progressFields);
}
function summary(record) {
  return pick(record, ['runId', 'batchId', 'kind', 'accountId', 'accountLabel', 'status', 'finishedAt']);
}
function finished(record) {
  return TERMINAL_STATUSES.has(record?.status) || Boolean(record?.finishedAt);
}

// Clear the timer even when a job wakes the waiter before its deadline.
async function pause(ms, promises = []) {
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(resolve, ms); });
  try { await Promise.race([timeout, ...promises]); } finally { clearTimeout(timer); }
}

export class LensBackgroundRunManager {
  constructor({ maxConcurrent = DEFAULT_MAX_CONCURRENT_BACKGROUND, pendingFile } = {}) {
    this.maxConcurrent = maxConcurrent;
    this.pendingFile = pendingFile;
    this.jobs = new Map();
  }

  listActive() {
    return [...this.jobs.values()].filter(j => !j.done).map(j => progress(j.record));
  }

  getActiveCount() { return this.listActive().length; }

  listUncollected({ excludeRunIds = [] } = {}) {
    const rows = this.pendingFile ? readUncollectedRuns(this.pendingFile)
      : [...this.jobs.values()].filter(j => j.done && !j.collected && !j.cancelled &&
          Date.now() - j.record.finishedAt <= MAX_AGE).map(j => summary(j.record))
        .sort((a, b) => b.finishedAt - a.finishedAt).slice(0, 32);
    return rows.filter(r => !excludeRunIds.includes(r.runId));
  }

  register({ runId, batchId = '', kind = 'ask', meta = {}, store = null, runner }) {
    if (this.getActiveCount() >= this.maxConcurrent) {
      throw new Error(`后台并发已达上限 ${this.maxConcurrent}，请先调用 lens_wait 回收结果。`);
    }
    if (!runId || typeof runner !== 'function') throw new Error('必须提供 runId 和 runner');
    if (this.jobs.has(runId)) throw new Error(`重复的 runId: ${runId}`);
    this.pendingFile ??= store?.bgPendingPath;
    const startedAt = Date.now();
    const record = { ...meta, runId, batchId, kind, startedAt, status: 'running' };
    store?.saveRunRecord(runId, record);
    const job = { runId, batchId, kind, meta, startedAt, record, controller: new AbortController(),
      done: false, collected: false, cancelled: false };
    this.jobs.set(runId, job);
    job.promise = Promise.resolve().then(() => runner({ signal: job.controller.signal, runId }))
      .catch(err => ({ ok: false, status: err?.status, code: err?.code, error: String(err?.message ?? err), message: err?.message }))
      .then(res => {
        const finishedAt = Date.now();
        const warnings = [];
        try {
          if (store?.isRunCancelRequested?.(runId)) job.cancelled = true;
        } catch (err) { warnings.push(`取消状态读取失败: ${err.message}`); }
        const status = res?.ok === true ? 'ok' : (job.cancelled || res?.code === 'CANCELLED'
          ? 'cancelled' : String(res?.status || res?.code || 'error').toLowerCase());
        job.record = { ...record, ...res, runId, batchId, kind, startedAt, finishedAt, status,
          ok: res?.ok ?? (status === 'completed'), durationMs: res?.durationMs ?? finishedAt - startedAt };
        let saved = false;
        try {
          updatePending(this.pendingFile, [runId], () => {
            store?.saveRunRecord(runId, job.record);
            saved = true;
            if (!job.collected && !job.cancelled) return summary(job.record);
          });
        } catch (err) {
          warnings.push(`后台持久化失败: ${err.message}`);
          if (!saved) {
            try { store?.saveRunRecord(runId, job.record); }
            catch (e) { warnings.push(`结果写入失败: ${e.message}`); }
          }
        }
        if (warnings.length) job.record.warnings = [...(job.record.warnings || []), ...warnings];
        job.done = true;
        const done = [...this.jobs.values()].filter(j => j.done).sort((a, b) => b.record.finishedAt - a.record.finishedAt);
        for (const old of done.slice(64)) this.jobs.delete(old.runId);
        return job.record;
      });
    return job;
  }

  snapshot(store, ids, mode, includeSteps) {
    const results = [], running = [], missing = [];
    for (const runId of ids) {
      const job = this.jobs.get(runId);
      const record = job?.record ?? store?.getRunRecord?.(runId);
      if (job?.done || finished(record)) {
        results.push(result({ ...record, runId }, includeSteps));
        continue;
      }
      const active = store?.getActiveRun?.(runId);
      if (record || active) running.push(progress({ ...record, ...active, runId }));
      else missing.push(runId);
    }
    const allSettled = running.length === 0;
    const done = mode === 'any' ? (results.length > 0 || allSettled) : allSettled;
    return { ok: true, done, timedOut: false, mode, waitedMs: 0, completedCount: results.length,
      runningCount: running.length, failedCount: results.filter(r => FAILED_STATUSES.has(r.status) || !r.ok).length,
      results, running, ...(missing.length ? { missing } : {}) };
  }

  collect(snapshot, startedAt, clearPending = true) {
    const ids = snapshot.results.map(r => r.runId);
    if (clearPending && ids.length) {
      for (const id of ids) {
        const job = this.jobs.get(id);
        if (job) job.collected = true;
      }
      updatePending(this.pendingFile, ids);
    }
    const others = this.listUncollected({ excludeRunIds: ids });
    if (others.length) snapshot.uncollectedCompletedRuns = others;
    snapshot.waitedMs = Date.now() - startedAt;
    snapshot.timedOut = !snapshot.done;
    return snapshot;
  }

  async wait(store, { runIds, runId, mode = 'all', timeoutSec = DEFAULT_WAIT_TIMEOUT_SEC, includeSteps = false } = {}) {
    this.pendingFile ??= store?.bgPendingPath;
    const ids = normalizeIds(runIds, runId);
    if (!ids.length) throw new Error('请指定 runId 或 runIds');
    mode = mode === 'any' ? 'any' : 'all';
    const start = Date.now();
    const rawTimeout = timeoutSec === undefined || timeoutSec === null || timeoutSec === '' || !Number.isFinite(Number(timeoutSec))
      ? DEFAULT_WAIT_TIMEOUT_SEC
      : Number(timeoutSec);
    const deadline = start + Math.max(0, Math.min(MAX_WAIT_TIMEOUT_SEC, rawTimeout)) * 1000;
    for (;;) {
      const state = this.snapshot(store, ids, mode, includeSteps);
      const left = deadline - Date.now();
      if (state.done || left <= 0) return this.collect(state, start);
      const promises = state.running.map(r => this.jobs.get(r.runId)?.promise).filter(Boolean);
      await pause(promises.length === ids.length - state.completedCount ? left : Math.min(left, 300), promises);
    }
  }

  async cancel(store, { runIds, runId, cancelAll = false, reason = '', waitMs = 1500 } = {}) {
    this.pendingFile ??= store?.bgPendingPath;
    const pending = this.listUncollected();
    const ids = new Set(normalizeIds(runIds, runId));
    if (cancelAll) {
      for (const row of [...this.listActive(), ...pending, ...(store?.getActiveRuns?.() ?? [])]) ids.add(row.runId);
    } else if (!ids.size) {
      throw new Error('lens_cancel 至少需要提供一个有效的 runId，或传 cancelAll: true');
    }
    const items = [], local = [], remote = [];
    for (const id of ids) {
      const job = this.jobs.get(id);
      if (job) job.collected = true;
      let status;
      if (job?.done || finished(store?.getRunRecord?.(id)) || pending.some(r => r.runId === id)) {
        status = 'already_finished';
      } else {
        const request = store?.requestCancelActiveRun?.(id, { reason });
        if (job) {
          job.cancelled = true;
          job.controller.abort(new Error('Cancelled by lens_cancel'));
          local.push(job.promise);
        } else if (request?.found) remote.push(id);
        status = job || request?.found ? 'cancelled' : 'missing';
      }
      items.push({ runId: id, status });
    }
    if (ids.size) updatePending(this.pendingFile, [...ids]);
    const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
    if (local.length && waitMs > 0) await pause(waitMs, [Promise.allSettled(local)]);
    while (Date.now() < deadline && remote.some(id => store.getActiveRun?.(id) || store.getRunRecord?.(id)?.status === 'running')) {
      await pause(Math.min(50, deadline - Date.now()));
    }
    const count = status => items.filter(item => item.status === status).length;
    return { ok: true, cancelledCount: count('cancelled'), alreadyFinishedCount: count('already_finished'),
      missingCount: count('missing'), items };
  }
}
