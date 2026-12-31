import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const transient = new Set(['EPERM', 'EBUSY', 'EACCES', 'EEXIST', 'ENOTEMPTY']);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const sleep = ms => Atomics.wait(sleeper, 0, 0, ms);

function retry(fn) {
  for (let i = 0; ; i++) {
    try { return fn(); } catch (err) {
      if (i >= 6 || !transient.has(err.code)) throw err;
      sleep(4 * 2 ** i);
    }
  }
}

function ensureParent(file) {
  retry(() => fs.mkdirSync(path.dirname(file), { recursive: true }));
}

export function writeTextAtomic(filePath, text) {
  ensureParent(filePath);
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  const fd = retry(() => fs.openSync(tmp, 'wx'));
  try {
    try {
      fs.writeFileSync(fd, text, 'utf8');
      retry(() => fs.fsyncSync(fd));
    } finally { fs.closeSync(fd); }
    retry(() => fs.renameSync(tmp, filePath));
  } catch (err) {
    try { retry(() => fs.unlinkSync(tmp)); } catch {}
    throw err;
  }
}

export function writeJsonAtomic(filePath, data, { space = 2 } = {}) {
  writeTextAtomic(filePath, JSON.stringify(data, null, space));
}

export function readJsonSafe(filePath, fallback = null) {
  try { return JSON.parse(retry(() => fs.readFileSync(filePath, 'utf8'))); }
  catch { return fallback; }
}

// Synchronous critical sections only. Never unlink a replacement lock on release.
export function withFileLock(lockPath, fn, { timeoutMs = 2000, staleMs = 15000 } = {}) {
  ensureParent(lockPath);
  const deadline = Date.now() + timeoutMs;
  const token = randomUUID();
  let fd;
  for (;;) {
    try { fd = fs.openSync(lockPath, 'wx'); break; }
    catch (err) {
      if (!transient.has(err.code)) throw err;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch (e) {
        if (e.code !== 'ENOENT' && !transient.has(e.code)) throw e;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`文件锁等待超时: ${lockPath}`, { cause: err });
      sleep(Math.min(left, 10 + Math.random() * 15));
    }
  }
  try {
    try { fs.writeFileSync(fd, token); } finally { fs.closeSync(fd); }
    return fn();
  } finally {
    try {
      if (retry(() => fs.readFileSync(lockPath, 'utf8')) === token) retry(() => fs.unlinkSync(lockPath));
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
}
