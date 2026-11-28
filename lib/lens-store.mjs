import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const DEFAULT_BASE_PORT = 19220;
const MAX_HISTORY = 120;
const MAX_STORED_ANSWER = 48000;

export function getDataDir() {
  return process.env.AZURE_LENS_DATA_DIR
    ? path.resolve(process.env.AZURE_LENS_DATA_DIR)
    : path.join(os.homedir(), ".gemini", "azure-lens");
}

export function sanitizeAccountId(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || `slot-${crypto.randomBytes(3).toString("hex")}`;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function createDefaultConfig() {
  return {
    version: 1,
    browserPath: "",
    defaultProxy: "",
    launchMinimized: true,
    autoStopPreviousAccount: true,
    appWindowMode: true,
    avoidRightWidget: false,
    avoidRightOffsetPx: 185,
    enableFailoverSwitch: false,
    enableParallelBatch: false,
    basePort: DEFAULT_BASE_PORT,
    defaultTimeoutSec: 180,
    deepResearchTimeoutSec: 600,
    activeAccountId: "slot-1",
    accounts: [
      {
        id: "slot-1",
        label: "默认 Gemini 号",
        note: "独立浏览器 Profile，首次使用请点登录",
        proxy: "",
        port: DEFAULT_BASE_PORT,
        detectedEmail: "",
        detectedModel: "",
        lastStatus: "uninitialized",
        lastCheckedAt: 0,
        createdAt: Date.now()
      }
    ]
  };
}

export class LensStore {
  constructor(dataDir = getDataDir()) {
    this.dataDir = path.resolve(dataDir);
    this.configPath = path.join(this.dataDir, "config.json");
    this.historyPath = path.join(this.dataDir, "history.json");
    this.runtimePath = path.join(this.dataDir, "runtime.json");
    this.profilesDir = path.join(this.dataDir, "profiles");
  }

  ensureInitialized() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.profilesDir, { recursive: true });
    if (!fs.existsSync(this.configPath)) {
      writeJsonAtomic(this.configPath, createDefaultConfig());
    }
    if (!fs.existsSync(this.historyPath)) {
      writeJsonAtomic(this.historyPath, { version: 1, items: [] });
    }
    if (!fs.existsSync(this.runtimePath)) {
      writeJsonAtomic(this.runtimePath, { version: 1, sessions: {} });
    }
    return this.getConfig();
  }

  getConfig() {
    const fallback = createDefaultConfig();
    const raw = readJsonSafe(this.configPath, fallback);
    const merged = {
      ...fallback,
      ...(raw && typeof raw === "object" ? raw : {})
    };
    if (!Array.isArray(merged.accounts) || merged.accounts.length === 0) {
      merged.accounts = fallback.accounts;
    }
    merged.accounts = merged.accounts.map((acc, idx) => ({
      id: sanitizeAccountId(acc?.id || `slot-${idx + 1}`),
      label: String(acc?.label || acc?.id || `账号 ${idx + 1}`).trim().slice(0, 60),
      note: String(acc?.note || "").trim().slice(0, 200),
      proxy: String(acc?.proxy || "").trim().slice(0, 240),
      port: Number.isInteger(acc?.port) && acc.port >= 1024 && acc.port <= 65535
        ? acc.port
        : (merged.basePort || DEFAULT_BASE_PORT) + idx,
      detectedEmail: String(acc?.detectedEmail || "").trim(),
      detectedModel: String(acc?.detectedModel || "").trim(),
      lastStatus: String(acc?.lastStatus || "unknown"),
      lastCheckedAt: Number(acc?.lastCheckedAt) || 0,
      createdAt: Number(acc?.createdAt) || Date.now()
    }));
    if (!merged.accounts.some((a) => a.id === merged.activeAccountId)) {
      merged.activeAccountId = merged.accounts[0].id;
    }
    return merged;
  }

  saveConfig(next) {
    writeJsonAtomic(this.configPath, next);
    return this.getConfig();
  }

  updateSettings(patch = {}) {
    const cfg = this.getConfig();
    if (typeof patch.browserPath === "string") cfg.browserPath = patch.browserPath.trim();
    if (typeof patch.defaultProxy === "string") cfg.defaultProxy = patch.defaultProxy.trim();
    if (typeof patch.launchMinimized === "boolean") cfg.launchMinimized = patch.launchMinimized;
    if (typeof patch.autoStopPreviousAccount === "boolean") {
      cfg.autoStopPreviousAccount = patch.autoStopPreviousAccount;
    }
    if (typeof patch.appWindowMode === "boolean") {
      cfg.appWindowMode = patch.appWindowMode;
    }
    if (typeof patch.avoidRightWidget === "boolean") {
      cfg.avoidRightWidget = patch.avoidRightWidget;
    }
    if (Number.isFinite(Number(patch.avoidRightOffsetPx))) {
      cfg.avoidRightOffsetPx = Math.max(80, Math.min(420, Math.round(Number(patch.avoidRightOffsetPx))));
    }
    if (typeof patch.enableFailoverSwitch === "boolean") {
      cfg.enableFailoverSwitch = patch.enableFailoverSwitch;
    }
    if (typeof patch.enableParallelBatch === "boolean") {
      cfg.enableParallelBatch = patch.enableParallelBatch;
    }
    if (Number.isFinite(Number(patch.defaultTimeoutSec))) {
      cfg.defaultTimeoutSec = Math.max(30, Math.min(900, Math.round(Number(patch.defaultTimeoutSec))));
    }
    if (Number.isFinite(Number(patch.deepResearchTimeoutSec))) {
      cfg.deepResearchTimeoutSec = Math.max(60, Math.min(1800, Math.round(Number(patch.deepResearchTimeoutSec))));
    }
    return this.saveConfig(cfg);
  }

  getProfileDir(accountId) {
    const safeId = sanitizeAccountId(accountId);
    const full = path.resolve(this.profilesDir, safeId);
    if (!full.startsWith(this.profilesDir + path.sep) && full !== this.profilesDir) {
      throw new Error(`Invalid profile directory for account: ${accountId}`);
    }
    fs.mkdirSync(full, { recursive: true });
    return full;
  }

  resolveAccount(accountRef) {
    const cfg = this.getConfig();
    if (!accountRef) {
      return cfg.accounts.find((a) => a.id === cfg.activeAccountId) || cfg.accounts[0];
    }
    const q = String(accountRef).trim().toLowerCase();
    return (
      cfg.accounts.find((a) => a.id.toLowerCase() === q) ||
      cfg.accounts.find((a) => a.label.toLowerCase() === q) ||
      cfg.accounts.find((a) => a.detectedEmail && a.detectedEmail.toLowerCase() === q) ||
      null
    );
  }

  allocatePort(cfg) {
    const used = new Set(cfg.accounts.map((a) => a.port));
    let port = Number(cfg.basePort) || DEFAULT_BASE_PORT;
    while (used.has(port) && port < 65000) port += 1;
    return port;
  }

  addAccount({ id, label, note = "", proxy = "" } = {}) {
    const cfg = this.getConfig();
    const baseId = id ? sanitizeAccountId(id) : `slot-${cfg.accounts.length + 1}`;
    let finalId = baseId;
    let n = 2;
    while (cfg.accounts.some((a) => a.id === finalId)) {
      finalId = `${baseId}-${n++}`;
    }
    const rawLabel = String(label || "").trim().slice(0, 60);
    const acc = {
      id: finalId,
      label: rawLabel || `待登录账号 (${finalId})`,
      customLabel: Boolean(rawLabel),
      note: String(note || "").trim().slice(0, 200),
      proxy: String(proxy || "").trim().slice(0, 240),
      port: this.allocatePort(cfg),
      detectedEmail: "",
      detectedModel: "",
      accountDisplayName: "",
      accountTier: "",
      accountAvatarUrl: "",
      accountAvatarDataUrl: "",
      lastStatus: "uninitialized",
      lastCheckedAt: 0,
      createdAt: Date.now()
    };
    cfg.accounts.push(acc);
    this.saveConfig(cfg);
    this.getProfileDir(acc.id);
    return acc;
  }

  updateAccount(accountId, patch = {}) {
    const cfg = this.getConfig();
    const acc = cfg.accounts.find((a) => a.id === accountId);
    if (!acc) throw new Error(`Account slot not found: ${accountId}`);
    if (typeof patch.label === "string") {
      const trimmed = patch.label.trim().slice(0, 60);
      if (trimmed) {
        acc.label = trimmed;
        acc.customLabel = true;
      } else {
        acc.customLabel = false;
        acc.label = acc.accountDisplayName || acc.detectedEmail || `待登录账号 (${acc.id})`;
      }
    }
    if (typeof patch.note === "string") acc.note = patch.note.trim().slice(0, 200);
    if (typeof patch.proxy === "string") acc.proxy = patch.proxy.trim().slice(0, 240);
    if (typeof patch.detectedEmail === "string") acc.detectedEmail = patch.detectedEmail.trim();
    if (typeof patch.detectedModel === "string") acc.detectedModel = patch.detectedModel.trim();
    if (typeof patch.accountDisplayName === "string" && patch.accountDisplayName.trim()) {
      acc.accountDisplayName = patch.accountDisplayName.trim().slice(0, 80);
      // 如果未手动指定别名，或者仍是初始占位名，自动采用真实的 Google 账号名字
      const isDefaultPlaceholder = !acc.customLabel && (!acc.label || /^(默认 Gemini 号|待登录账号|slot-\d+)/i.test(acc.label));
      if (isDefaultPlaceholder || acc.customLabel === false) {
        acc.label = acc.accountDisplayName;
      }
    }
    if (typeof patch.accountTier === "string") acc.accountTier = patch.accountTier.trim().slice(0, 30);
    if (typeof patch.accountAvatarUrl === "string") acc.accountAvatarUrl = patch.accountAvatarUrl.trim().slice(0, 500);
    if (typeof patch.accountAvatarDataUrl === "string" && patch.accountAvatarDataUrl.startsWith("data:image/")) {
      acc.accountAvatarDataUrl = patch.accountAvatarDataUrl.slice(0, 120000);
    }
    if (typeof patch.lastStatus === "string") acc.lastStatus = patch.lastStatus;
    if (Number.isFinite(Number(patch.lastCheckedAt))) acc.lastCheckedAt = Number(patch.lastCheckedAt);
    this.saveConfig(cfg);
    return acc;
  }

  setActiveAccount(accountRef) {
    const cfg = this.getConfig();
    const acc = this.resolveAccount(accountRef);
    if (!acc) throw new Error(`Account slot not found: ${accountRef}`);
    cfg.activeAccountId = acc.id;
    this.saveConfig(cfg);
    return acc;
  }

  removeAccount(accountId, { deleteProfile = false } = {}) {
    const cfg = this.getConfig();
    if (cfg.accounts.length <= 1) {
      throw new Error("至少需要保留一个账号槽位");
    }
    const idx = cfg.accounts.findIndex((a) => a.id === accountId);
    if (idx === -1) throw new Error(`Account slot not found: ${accountId}`);
    const [removed] = cfg.accounts.splice(idx, 1);
    if (cfg.activeAccountId === removed.id) {
      cfg.activeAccountId = cfg.accounts[0].id;
    }
    this.saveConfig(cfg);
    this.clearRuntimeSession(removed.id);
    if (deleteProfile) {
      const dir = path.resolve(this.profilesDir, sanitizeAccountId(removed.id));
      if (dir.startsWith(this.profilesDir + path.sep) && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    return removed;
  }

  getRuntimeSessions() {
    const data = readJsonSafe(this.runtimePath, { version: 1, sessions: {} });
    const sessions = data?.sessions && typeof data.sessions === "object" ? data.sessions : {};
    let changed = false;
    for (const [id, info] of Object.entries(sessions)) {
      if (info?.pid && !isPidAlive(info.pid)) {
        delete sessions[id];
        changed = true;
      }
    }
    if (changed) writeJsonAtomic(this.runtimePath, { version: 1, sessions });
    return sessions;
  }

  setRuntimeSession(accountId, info) {
    const sessions = this.getRuntimeSessions();
    const prev = sessions[accountId] || {};
    sessions[accountId] = {
      pid: Number(info.pid ?? prev.pid) || 0,
      port: Number(info.port ?? prev.port) || 0,
      visible: info.visible !== undefined ? Boolean(info.visible) : Boolean(prev.visible),
      appMode: info.appMode !== undefined ? Boolean(info.appMode) : Boolean(prev.appMode),
      startedAt: Number(info.startedAt ?? prev.startedAt) || Date.now(),
      liveTargetId: info.liveTargetId !== undefined ? String(info.liveTargetId || "") : String(prev.liveTargetId || ""),
      workerTargetId: info.workerTargetId !== undefined ? String(info.workerTargetId || "") : String(prev.workerTargetId || ""),
      liveActiveUntil: info.liveActiveUntil !== undefined ? Number(info.liveActiveUntil) || 0 : Number(prev.liveActiveUntil) || 0
    };
    writeJsonAtomic(this.runtimePath, { version: 1, sessions });
    return sessions[accountId];
  }

  patchRuntimeSession(accountId, patch = {}) {
    const sessions = this.getRuntimeSessions();
    const prev = sessions[accountId] || {};
    sessions[accountId] = {
      pid: Number(patch.pid ?? prev.pid) || 0,
      port: Number(patch.port ?? prev.port) || 0,
      visible: patch.visible !== undefined ? Boolean(patch.visible) : Boolean(prev.visible),
      appMode: patch.appMode !== undefined ? Boolean(patch.appMode) : Boolean(prev.appMode),
      startedAt: Number(patch.startedAt ?? prev.startedAt) || Date.now(),
      liveTargetId: patch.liveTargetId !== undefined ? String(patch.liveTargetId || "") : String(prev.liveTargetId || ""),
      workerTargetId: patch.workerTargetId !== undefined ? String(patch.workerTargetId || "") : String(prev.workerTargetId || ""),
      liveActiveUntil: patch.liveActiveUntil !== undefined ? Number(patch.liveActiveUntil) || 0 : Number(prev.liveActiveUntil) || 0
    };
    writeJsonAtomic(this.runtimePath, { version: 1, sessions });
    return sessions[accountId];
  }

  clearRuntimeSession(accountId) {
    const sessions = this.getRuntimeSessions();
    if (sessions[accountId]) {
      delete sessions[accountId];
      writeJsonAtomic(this.runtimePath, { version: 1, sessions });
    }
  }

  getHistory(limit = 30) {
    const data = readJsonSafe(this.historyPath, { version: 1, items: [] });
    const items = Array.isArray(data?.items) ? data.items : [];
    const n = Math.max(1, Math.min(MAX_HISTORY, Number(limit) || 30));
    return items.slice(0, n);
  }

  appendHistory(entry) {
    const data = readJsonSafe(this.historyPath, { version: 1, items: [] });
    const items = Array.isArray(data?.items) ? data.items : [];
    const answerText = String(entry.answer || "");
    const record = {
      id: entry.id || `lens_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      accountId: entry.accountId || "",
      accountLabel: entry.accountLabel || "",
      chatUrl: entry.chatUrl || "",
      mode: entry.mode || "default",
      modelDetected: entry.modelDetected || "",
      promptPreview: String(entry.prompt || "").slice(0, 260),
      files: Array.isArray(entry.files) ? entry.files.map((f) => path.basename(String(f))) : [],
      status: entry.status || "ok",
      error: entry.error ? String(entry.error).slice(0, 400) : "",
      durationMs: Number(entry.durationMs) || 0,
      answerPreview: answerText.slice(0, 320),
      answer: answerText.slice(0, MAX_STORED_ANSWER),
      answerLength: answerText.length,
      sourcesCount: Array.isArray(entry.sources) ? entry.sources.length : 0,
      createdAt: Number(entry.createdAt) || Date.now()
    };
    items.unshift(record);
    if (items.length > MAX_HISTORY) items.length = MAX_HISTORY;
    writeJsonAtomic(this.historyPath, { version: 1, items });
    return record;
  }

  clearHistory() {
    writeJsonAtomic(this.historyPath, { version: 1, items: [] });
  }
}
