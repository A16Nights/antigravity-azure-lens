import fs from "node:fs";
import path from "node:path";

const BLOCKED_UPLOAD_PATTERNS = [
  /(?:^|[\\/])\.ssh(?:[\\/]|$)/i,
  /(?:^|[\\/])\.aws(?:[\\/]|$)/i,
  /(?:^|[\\/])\.gnupg(?:[\\/]|$)/i,
  /(?:^|[\\/])\.env(?:\.[^\\/]+)?$/i,
  /(?:^|[\\/])(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.pub)?$/i,
  /(?:^|[\\/])\.(?:npmrc|netrc|pypirc|git-credentials)$/i,
  /(?:^|[\\/])\.gemini[\\/](?:azure-lens[\\/]profiles|azure-orbit[\\/]providers\.json|antigravity[\\/]custom_models\.json|external-orchestrator[\\/]config\.json)/i
];

function normForPrefix(p) {
  const resolved = path.resolve(String(p || ""));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideDir(dirPath, filePath) {
  if (!dirPath || !filePath) return false;
  const base = normForPrefix(dirPath);
  const target = normForPrefix(filePath);
  if (base === target) return true;
  const rel = path.relative(base, target);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function assertSafeUploadPath(absPath, { profilesDir = "" } = {}) {
  const candidates = [String(absPath || "")];
  try {
    if (absPath && fs.existsSync(absPath)) {
      const real = fs.realpathSync(absPath);
      if (real && real !== absPath) candidates.push(real);
    }
  } catch {}

  const profileRoots = [];
  if (profilesDir) {
    profileRoots.push(path.resolve(profilesDir));
    try {
      if (fs.existsSync(profilesDir)) {
        const realProf = fs.realpathSync(profilesDir);
        if (realProf && realProf !== profileRoots[0]) profileRoots.push(realProf);
      }
    } catch {}
  }

  for (const c of candidates) {
    const norm = c.replace(/\\/g, "/");
    for (const re of BLOCKED_UPLOAD_PATTERNS) {
      if (re.test(norm)) {
        throw new Error(`出于安全防护，禁止上传敏感路径或凭据文件: ${absPath}`);
      }
    }
    for (const root of profileRoots) {
      if (isInsideDir(root, c)) {
        throw new Error(`出于安全防护，禁止上传托管浏览器 Profile 目录内文件: ${absPath}`);
      }
    }
  }
}

export const STEALTH_INIT_SCRIPT = `(() => {
  try {
    Object.defineProperty(navigator, "webdriver", {
      get: () => undefined,
      configurable: true
    });
  } catch {}
  try {
    if (!window.chrome) {
      Object.defineProperty(window, "chrome", {
        value: { runtime: {} },
        configurable: true
      });
    }
  } catch {}
})();`;
