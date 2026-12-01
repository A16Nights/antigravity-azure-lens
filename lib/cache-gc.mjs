// 苍蓝星瞳 · 临时粘贴与上传缓存自动 GC（Wave 2 P1）
import fs from "node:fs";
import path from "node:path";

export function pruneTempCacheDir(dirPath, { maxAgeMs = 24 * 3600 * 1000, maxTotalBytes = 200 * 1024 * 1024, nowMs = Date.now() } = {}) {
  if (!dirPath || !fs.existsSync(dirPath)) return { removed: 0, freedBytes: 0 };
  const entries = [];
  for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    const fp = path.join(dirPath, ent.name);
    try {
      const st = fs.statSync(fp);
      entries.push({ path: fp, mtimeMs: st.mtimeMs, size: st.size });
    } catch {}
  }
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let totalBytes = entries.reduce((acc, e) => acc + e.size, 0);
  let removed = 0;
  let freedBytes = 0;

  for (const e of entries) {
    const expired = nowMs - e.mtimeMs > maxAgeMs;
    const overBudget = totalBytes > maxTotalBytes;
    if (expired || overBudget) {
      try {
        fs.unlinkSync(e.path);
        removed += 1;
        freedBytes += e.size;
        totalBytes -= e.size;
      } catch {}
    }
  }
  return { removed, freedBytes };
}
