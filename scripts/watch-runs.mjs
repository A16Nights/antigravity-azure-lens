#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { LensStore, getDataDir } from '../lib/lens-store.mjs';
import { LensBackgroundRunManager } from '../lib/background-runs.mjs';

function main() {
  const { values } = parseArgs({ options: {
    'run-ids': { type: 'string' }, mode: { type: 'string', default: 'all' },
    timeout: { type: 'string', default: '600' }, 'data-dir': { type: 'string' },
    'no-clear-pending': { type: 'boolean' }, 'include-steps': { type: 'boolean' }
  } });
  const ids = [...new Set((values['run-ids'] || '').split(',').map(s => s.trim()).filter(Boolean))];
  const mode = values.mode;
  const seconds = Number(values.timeout);
  if (!ids.length || !['all', 'any'].includes(mode) || !Number.isFinite(seconds) || seconds < 0) {
    throw new Error('用法: node scripts/watch-runs.mjs --run-ids <id1,id2> [--mode all|any] [--timeout 600] [--data-dir <dir>] [--no-clear-pending] [--include-steps]');
  }
  const store = new LensStore(values['data-dir'] || getDataDir());
  fs.mkdirSync(store.runsDir, { recursive: true });
  const manager = new LensBackgroundRunManager({ pendingFile: store.bgPendingPath });
  const start = Date.now();
  const watchers = [];
  let timer, debounceTimer, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(debounceTimer);
    for (const watcher of watchers) {
      try { watcher.close(); } catch {}
    }
  }
  function scheduleCheck() {
    if (closed || debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      check();
    }, 50);
  }
  function check() {
    if (closed) return;
    clearTimeout(timer);
    try {
      const state = manager.snapshot(store, ids, mode, values['include-steps']);
      const left = start + seconds * 1000 - Date.now();
      if (!state.done && left > 0) {
        timer = setTimeout(check, Math.min(300, left));
        return;
      }
      close();
      console.log(JSON.stringify(manager.collect(state, start, !values['no-clear-pending'])));
    } catch (err) {
      close();
      fail(err);
    }
  }
  for (const dir of [store.runsDir, store.dataDir]) {
    try {
      const watcher = fs.watch(dir, (_, name) => {
        if (!name || (dir === store.runsDir ? name.endsWith('.json') : name === 'active-runs.json')) scheduleCheck();
      });
      watcher.on('error', () => { try { watcher.close(); } catch {} });
      watchers.push(watcher);
    } catch { /* Polling remains available on unsupported filesystems. */ }
  }
  check();
}

function fail(err) {
  console.error(JSON.stringify({ ok: false, error: err.message }));
  process.exitCode = 1;
}
try { main(); } catch (err) { fail(err); }
