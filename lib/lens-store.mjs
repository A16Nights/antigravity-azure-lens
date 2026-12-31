import { readJsonSafe, writeJsonAtomic, withFileLock } from "./fs-atomic.mjs";
import { TERMINAL_STATUSES } from "./background-runs.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { resolvePluginDataDir, getStorageInfo, migratePluginDataDir, STORAGE_REGISTRY_PATH } from "./storage-path.mjs";
import { normalizeProxyInput, normalizeProxyKey, validateBrowserPath } from "./browser-manager.mjs";

const DEFAULT_BASE_PORT = 19220;
const MAX_HISTORY = 120;
const MAX_STORED_ANSWER = 48000;

export const RAW_DEFAULT_DATA_DIR = path.join(os.homedir(), ".gemini", "azure-lens");

export function getDataDir() {
  return resolvePluginDataDir("azure-lens", "AZURE_LENS_DATA_DIR", RAW_DEFAULT_DATA_DIR);
}

export function getLensStorageInfo() {
  return getStorageInfo("azure-lens", "AZURE_LENS_DATA_DIR", RAW_DEFAULT_DATA_DIR);
}

export async function migrateLensStorage({ targetDir, migrate = true, storeInstance = null, beforeCopy = null } = {}) {
  return migratePluginDataDir({
    pluginKey: "azure-lens",
    envVarName: "AZURE_LENS_DATA_DIR",
    defaultDir: RAW_DEFAULT_DATA_DIR,
    targetDir,
    migrate,
    skipPatterns: [/^Singleton(Lock|Socket|Cookie)$/i, /^LOCK$/i, /\.lock$/i],
    beforeCopy,
    afterSwitch: (newDir) => {
      if (storeInstance && typeof storeInstance.rebindDataDir === "function") {
        storeInstance.rebindDataDir(newDir);
      }
    }
  });
}

export async function resetLensStorage({ migrate = false, storeInstance = null, beforeCopy = null } = {}) {
  return migratePluginDataDir({
    pluginKey: "azure-lens",
    envVarName: "AZURE_LENS_DATA_DIR",
    defaultDir: RAW_DEFAULT_DATA_DIR,
    targetDir: RAW_DEFAULT_DATA_DIR,
    migrate,
    skipPatterns: [/^Singleton(Lock|Socket|Cookie)$/i, /^LOCK$/i, /\.lock$/i],
    beforeCopy,
    afterSwitch: (newDir) => {
      if (storeInstance && typeof storeInstance.rebindDataDir === "function") {
        storeInstance.rebindDataDir(newDir);
      }
    }
  });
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

export const GUEST_ACCOUNT_ID = "guest";
export function isInvalidAccountDisplayName(raw) {
  return /^(登录|登入|sign\s*in|log\s*in|login|sign\s*up|注册|google\s*账号|google\s*account|账户|account)$/i.test(String(raw || "").trim());
}

function guestAccount(basePort, saved = {}) {
  return {
    id: GUEST_ACCOUNT_ID, isGuest: true, label: "未登录（免登访客）",
    note: String(saved.note ?? "免登录免费基础模型（不消耗账号额度；不支持 Neon、上传文件、画图与云端历史）").trim().slice(0, 200),
    proxy: String(saved.proxy || "").trim().slice(0, 240),
    port: Math.max(1024, (Number(basePort) || DEFAULT_BASE_PORT) - 1),
    detectedEmail: "", detectedModel: String(saved.detectedModel || "").trim(),
    accountDisplayName: "", accountTier: "", accountAvatarUrl: "", accountAvatarDataUrl: "",
    lastStatus: String(saved.lastStatus || "uninitialized"), lastCheckedAt: Number(saved.lastCheckedAt) || 0,
    createdAt: Number(saved.createdAt) || Date.now()
  };
}

export function createDefaultConfig() {
  return {
    version: 1,
    browserPath: "",
    defaultProxy: "",
    proxyBypassList: "localhost;127.0.0.1",
    lockWorkMode: false,
    defaultWorkMode: "task",
    defaultModelHint: "Neon",
    defaultThinkingLevel: "",
    maxConcurrencyPerAccount: 2,
    perTurnReinforce: true,
    launchMinimized: true,
    backgroundMode: "headless",
    stealthMode: true,
    humanJitter: true,
    batchStaggerMs: 3000,
    minRequestIntervalMs: 1500,
    riskCooldownSec: 300,
    failoverRequireDistinctProxy: true,
    autoStopPreviousAccount: true,
    appWindowMode: true,
    avoidRightWidget: false,
    avoidRightOffsetPx: 185,
    enableFailoverSwitch: false,
    enableParallelBatch: true,
    basePort: DEFAULT_BASE_PORT,
    defaultTimeoutSec: 180,
    deepResearchTimeoutSec: 600,
    allowCloudChatRead: true,
    hiddenChatKeywords: [],
    activeAccountId: "slot-1",
    guestAccount: guestAccount(DEFAULT_BASE_PORT),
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
  constructor(dataDir = null) {
    this._followDynamicDataDir = !dataDir;
    this._lastRegistryMtimeMs = -1;
    this.rebindDataDir(dataDir || getDataDir(), { init: false });
  }

  _syncDataDirIfNeeded() {
    if (!this._followDynamicDataDir) return;
    try {
      const mtime = fs.existsSync(STORAGE_REGISTRY_PATH) ? fs.statSync(STORAGE_REGISTRY_PATH).mtimeMs : 0;
      if (mtime === this._lastRegistryMtimeMs) return;
      this._lastRegistryMtimeMs = mtime;
      const latest = path.resolve(getDataDir());
      if (latest !== this.dataDir) {
        this.rebindDataDir(latest, { init: true });
      }
    } catch {}
  }

  rebindDataDir(dataDir, { init = true } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.configPath = path.join(this.dataDir, "config.json");
    this.historyPath = path.join(this.dataDir, "history.json");
    this.runtimePath = path.join(this.dataDir, "runtime.json");
    this.runsDir = path.join(this.dataDir, "runs");
    this.bgPendingPath = path.join(this.dataDir, "bg-uncollected.json");
    this.activeRunsPath = path.join(this.dataDir, "active-runs.json");
    this.riskStatePath = path.join(this.dataDir, "risk-state.json");
    this.profilesDir = path.join(this.dataDir, "profiles");
    if (init) this.ensureInitialized();
  }

  ensureInitialized() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.runsDir, { recursive: true });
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
    this._syncDataDirIfNeeded();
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
      ...acc,
      id: sanitizeAccountId(acc?.id || `slot-${idx + 1}`),
      label: String(acc?.label || acc?.id || `账号 ${idx + 1}`).trim().slice(0, 60),
      note: String(acc?.note || "").trim().slice(0, 200),
      proxy: String(acc?.proxy || "").trim().slice(0, 240),
      port: Number.isInteger(acc?.port) && acc.port >= 1024 && acc.port <= 65535
        ? acc.port
        : (merged.basePort || DEFAULT_BASE_PORT) + idx,
      detectedEmail: String(acc?.detectedEmail || "").trim(),
      detectedModel: String(acc?.detectedModel || "").trim(),
      accountDisplayName: String(acc?.accountDisplayName || "").trim(),
      accountTier: String(acc?.accountTier || "").trim(),
      accountAvatarUrl: String(acc?.accountAvatarUrl || "").trim(),
      accountAvatarDataUrl: String(acc?.accountAvatarDataUrl || ""),
      customLabel: Boolean(acc?.customLabel),
      pendingLogin: acc?.pendingLogin === true,
      usageQuota: acc?.usageQuota && typeof acc.usageQuota === "object" ? acc.usageQuota : null,
      taskConsentStatus: ["accepted", "required", "unknown"].includes(acc?.taskConsentStatus) ? acc.taskConsentStatus : "unknown",
      taskConsentAt: Number(acc?.taskConsentAt) || 0,
      lastStatus: String(acc?.lastStatus || "unknown"),
      lastCheckedAt: Number(acc?.lastCheckedAt) || 0,
      createdAt: Number(acc?.createdAt) || Date.now()
    }));
    merged.accounts = merged.accounts.filter(a => a.id.toLowerCase() !== GUEST_ACCOUNT_ID);
    if (!merged.accounts.length) merged.accounts = fallback.accounts;
    for (const acc of merged.accounts) {
      delete acc.isGuest;
      if (isInvalidAccountDisplayName(acc.accountDisplayName)) acc.accountDisplayName = "";
      if (!acc.customLabel && isInvalidAccountDisplayName(acc.label)) {
        acc.label = acc.accountDisplayName || acc.detectedEmail || (acc.pendingLogin ? "登录中的新账号" : `待登录账号 (${acc.id})`);
      }
    }
    merged.guestAccount = guestAccount(merged.basePort, merged.guestAccount || {});
    while (merged.accounts.some(a => a.port === merged.guestAccount.port)) merged.guestAccount.port++;
    if (merged.activeAccountId !== GUEST_ACCOUNT_ID && !merged.accounts.some((a) => a.id === merged.activeAccountId)) {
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
    if (typeof patch.browserPath === "string") cfg.browserPath = validateBrowserPath(patch.browserPath);
    if (typeof patch.defaultProxy === "string") cfg.defaultProxy = normalizeProxyInput(patch.defaultProxy, { allowEmpty: true });
    if (typeof patch.proxyBypassList === "string") cfg.proxyBypassList = patch.proxyBypassList.trim().slice(0, 400);
    if (patch.backgroundMode === "headed-minimized" || patch.backgroundMode === "headless") {
      cfg.backgroundMode = patch.backgroundMode;
    }
    if (typeof patch.stealthMode === "boolean") cfg.stealthMode = patch.stealthMode;
    if (typeof patch.humanJitter === "boolean") cfg.humanJitter = patch.humanJitter;
    if (Number.isFinite(Number(patch.batchStaggerMs))) {
      cfg.batchStaggerMs = Math.max(0, Math.min(15000, Math.round(Number(patch.batchStaggerMs))));
    }
    if (Number.isFinite(Number(patch.minRequestIntervalMs))) {
      cfg.minRequestIntervalMs = Math.max(0, Math.min(10000, Math.round(Number(patch.minRequestIntervalMs))));
    }
    if (Number.isFinite(Number(patch.riskCooldownSec))) {
      cfg.riskCooldownSec = Math.max(30, Math.min(3600, Math.round(Number(patch.riskCooldownSec))));
    }
    if (typeof patch.failoverRequireDistinctProxy === "boolean") {
      cfg.failoverRequireDistinctProxy = patch.failoverRequireDistinctProxy;
    }
    if (typeof patch.lockWorkMode === "boolean") {
      cfg.lockWorkMode = patch.lockWorkMode;
    }
    if (patch.defaultWorkMode === "task" || patch.defaultWorkMode === "chat") {
      cfg.defaultWorkMode = patch.defaultWorkMode;
    }
    if (typeof patch.defaultModelHint === "string") {
      cfg.defaultModelHint = patch.defaultModelHint.trim().slice(0, 60);
    }
    if (typeof patch.defaultThinkingLevel === "string") {
      const lv = patch.defaultThinkingLevel.trim();
      cfg.defaultThinkingLevel = ["", "低", "中", "高", "low", "medium", "high"].includes(lv.toLowerCase()) ? lv : "";
    }
    if (Number.isFinite(Number(patch.maxConcurrencyPerAccount))) {
      cfg.maxConcurrencyPerAccount = Math.max(1, Math.min(6, Math.round(Number(patch.maxConcurrencyPerAccount))));
    }
    if (typeof patch.perTurnReinforce === "boolean") {
      cfg.perTurnReinforce = patch.perTurnReinforce;
    }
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
    if (typeof patch.allowCloudChatRead === "boolean") {
      cfg.allowCloudChatRead = patch.allowCloudChatRead;
    }
    if (Array.isArray(patch.hiddenChatKeywords)) {
      cfg.hiddenChatKeywords = patch.hiddenChatKeywords
        .map((k) => String(k ?? "").trim())
        .filter(Boolean)
        .slice(0, 50);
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
    if ((!accountRef && cfg.activeAccountId === GUEST_ACCOUNT_ID) ||
        [GUEST_ACCOUNT_ID, "未登录", "访客", "未登录（免登访客）"].includes(String(accountRef || "").trim().toLowerCase())) return cfg.guestAccount;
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
    const used = new Set([...cfg.accounts, cfg.guestAccount].map((a) => a.port));
    let port = Number(cfg.basePort) || DEFAULT_BASE_PORT;
    while (used.has(port) && port < 65000) port += 1;
    return port;
  }

  addAccount({ id, label, note = "", proxy = "", pendingLogin = false } = {}) {
    const cfg = this.getConfig();
    const baseId = id ? sanitizeAccountId(id) : `slot-${cfg.accounts.length + 1}`;
    let finalId = baseId;
    let n = 2;
    while (finalId.toLowerCase() === GUEST_ACCOUNT_ID || cfg.accounts.some((a) => a.id === finalId)) {
      finalId = `${baseId}-${n++}`;
    }
    const rawLabel = String(label || "").trim().slice(0, 60);
    const acc = {
      id: finalId,
      label: rawLabel || (pendingLogin ? "登录中的新账号" : `待登录账号 (${finalId})`),
      pendingLogin: Boolean(pendingLogin),
      customLabel: Boolean(rawLabel),
      note: String(note || "").trim().slice(0, 200),
      proxy: normalizeProxyInput(proxy, { allowEmpty: true }),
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
    if (accountId === GUEST_ACCOUNT_ID) {
      const guest = cfg.guestAccount;
      if (typeof patch.proxy === "string") guest.proxy = normalizeProxyInput(patch.proxy, { allowEmpty: true });
      for (const key of ["detectedModel", "lastStatus", "note"]) {
        if (typeof patch[key] === "string") guest[key] = patch[key].trim();
      }
      if (Number.isFinite(Number(patch.lastCheckedAt))) guest.lastCheckedAt = Number(patch.lastCheckedAt);
      return this.saveConfig(cfg).guestAccount;
    }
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
    if (typeof patch.proxy === "string") acc.proxy = normalizeProxyInput(patch.proxy, { allowEmpty: true });
    if (typeof patch.detectedEmail === "string") acc.detectedEmail = patch.detectedEmail.trim();
    if (typeof patch.detectedModel === "string") acc.detectedModel = patch.detectedModel.trim();
    if (typeof patch.accountDisplayName === "string" && patch.accountDisplayName.trim() && !isInvalidAccountDisplayName(patch.accountDisplayName)) {
      acc.accountDisplayName = patch.accountDisplayName.trim().slice(0, 80);
      // 如果未手动指定别名，或者仍是初始占位名，自动采用真实的 Google 账号名字
      const isDefaultPlaceholder = !acc.customLabel && (!acc.label || /^(默认 Gemini 号|待登录账号|登录中的新账号|slot-\d+)/i.test(acc.label));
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
    const wasPending = acc.pendingLogin;
    if (typeof patch.pendingLogin === "boolean") acc.pendingLogin = patch.pendingLogin;
    if (patch.lastStatus === "ready" || (typeof patch.detectedEmail === "string" && acc.detectedEmail)) {
      acc.pendingLogin = false;
    }
    if (wasPending && !acc.pendingLogin && !acc.customLabel) {
      acc.label = acc.accountDisplayName || acc.detectedEmail || `待登录账号 (${acc.id})`;
    }
    if (Number.isFinite(Number(patch.lastCheckedAt))) acc.lastCheckedAt = Number(patch.lastCheckedAt);
    if (patch.usageQuota && typeof patch.usageQuota === "object") {
      acc.usageQuota = patch.usageQuota;
    }
    if (["accepted", "required", "unknown"].includes(patch.taskConsentStatus)) {
      acc.taskConsentStatus = patch.taskConsentStatus;
      acc.taskConsentAt = Number(patch.taskConsentAt) || Date.now();
    }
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

  removeAccount(accountId, { deleteProfile = false, allowEmpty = false } = {}) {
    const cfg = this.getConfig();
    if (cfg.accounts.length <= 1 && !allowEmpty) {
      throw new Error("至少需要保留一个账号");
    }
    const idx = cfg.accounts.findIndex((a) => a.id === accountId);
    if (idx === -1) throw new Error(`Account slot not found: ${accountId}`);
    const [removed] = cfg.accounts.splice(idx, 1);
    if (cfg.accounts.length === 0) {
      cfg.accounts.push(createDefaultConfig().accounts[0]);
      cfg.activeAccountId = cfg.accounts[0].id;
    } else if (cfg.activeAccountId === removed.id) {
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
    this._syncDataDirIfNeeded();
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
      headless: info.headless !== undefined ? Boolean(info.headless) : Boolean(prev.headless),
      backgroundMode: info.backgroundMode !== undefined ? String(info.backgroundMode || "") : String(prev.backgroundMode || ""),
      proxy: info.proxy !== undefined ? String(info.proxy || "") : String(prev.proxy || ""),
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
      headless: patch.headless !== undefined ? Boolean(patch.headless) : Boolean(prev.headless),
      backgroundMode: patch.backgroundMode !== undefined ? String(patch.backgroundMode || "") : String(prev.backgroundMode || ""),
      proxy: patch.proxy !== undefined ? String(patch.proxy || "") : String(prev.proxy || ""),
      appMode: patch.appMode !== undefined ? Boolean(patch.appMode) : Boolean(prev.appMode),
      startedAt: Number(patch.startedAt ?? prev.startedAt) || Date.now(),
      liveTargetId: patch.liveTargetId !== undefined ? String(patch.liveTargetId || "") : String(prev.liveTargetId || ""),
      workerTargetId: patch.workerTargetId !== undefined ? String(patch.workerTargetId || "") : String(prev.workerTargetId || ""),
      liveActiveUntil: patch.liveActiveUntil !== undefined ? Number(patch.liveActiveUntil) || 0 : Number(prev.liveActiveUntil) || 0
    };
    writeJsonAtomic(this.runtimePath, { version: 1, sessions });
    return sessions[accountId];
  }

  _readRiskState() {
    this._syncDataDirIfNeeded();
    const raw = readJsonSafe(this.riskStatePath, { version: 1, cooldowns: {}, lastDispatchAt: {} });
    const now = Date.now();
    const cooldowns = {};
    const lastDispatchAt = {};
    let changed = false;
    for (const [k, rec] of Object.entries(raw?.cooldowns || {})) {
      if (!rec || typeof rec !== "object" || now >= Number(rec.until || 0)) {
        changed = true;
        continue;
      }
      cooldowns[k] = rec;
    }
    for (const [k, ts] of Object.entries(raw?.lastDispatchAt || {})) {
      const n = Number(ts) || 0;
      if (!n || now - n > 3600_000) {
        changed = true;
        continue;
      }
      lastDispatchAt[k] = n;
    }
    if (changed && fs.existsSync(this.riskStatePath)) {
      writeJsonAtomic(this.riskStatePath, { version: 1, cooldowns, lastDispatchAt });
    }
    return { version: 1, cooldowns, lastDispatchAt };
  }

  getRiskCooldown(proxyKey = "direct") {
    const key = normalizeProxyKey(proxyKey);
    const state = this._readRiskState();
    const rec = state.cooldowns[key];
    if (!rec) return null;
    const rem = Math.ceil((Number(rec.until) - Date.now()) / 1000);
    if (rem <= 0) return null;
    return { ...rec, proxyKey: key, remainingSec: rem };
  }

  listRiskCooldowns() {
    const state = this._readRiskState();
    const now = Date.now();
    return Object.entries(state.cooldowns)
      .filter(([, rec]) => Number(rec.until) > now)
      .map(([proxyKey, rec]) => ({
        proxyKey,
        ...rec,
        remainingSec: Math.max(1, Math.ceil((Number(rec.until) - now) / 1000))
      }));
  }

  markRiskCooldown(proxyKey, { reason = "", accountId = "", accountLabel = "", url = "", cooldownSec = 300 } = {}) {
    const key = normalizeProxyKey(proxyKey);
    const sec = Math.max(30, Math.min(3600, Number(cooldownSec) || 300));
    const state = this._readRiskState();
    const rec = {
      until: Date.now() + sec * 1000,
      cooldownSec: sec,
      reason: String(reason || "Google 安全风控验证"),
      accountId: String(accountId || ""),
      accountLabel: String(accountLabel || ""),
      url: String(url || ""),
      at: Date.now()
    };
    state.cooldowns[key] = rec;
    writeJsonAtomic(this.riskStatePath, state);
    return rec;
  }

  clearRiskCooldown(proxyKey = "") {
    const state = this._readRiskState();
    if (!proxyKey) {
      const count = Object.keys(state.cooldowns).length;
      if (count > 0) {
        state.cooldowns = {};
        writeJsonAtomic(this.riskStatePath, state);
      }
      return count;
    }
    const key = normalizeProxyKey(proxyKey);
    if (state.cooldowns[key]) {
      delete state.cooldowns[key];
      writeJsonAtomic(this.riskStatePath, state);
      return 1;
    }
    return 0;
  }

  getLastDispatchAt(proxyKey = "direct") {
    const key = normalizeProxyKey(proxyKey);
    const state = this._readRiskState();
    return Number(state.lastDispatchAt[key]) || 0;
  }

  setLastDispatchAt(proxyKey = "direct", ts = Date.now()) {
    const key = normalizeProxyKey(proxyKey);
    const state = this._readRiskState();
    state.lastDispatchAt[key] = Number(ts) || Date.now();
    writeJsonAtomic(this.riskStatePath, state);
  }

  clearRuntimeSession(accountId) {
    const sessions = this.getRuntimeSessions();
    if (sessions[accountId]) {
      delete sessions[accountId];
      writeJsonAtomic(this.runtimePath, { version: 1, sessions });
    }
  }

  _withActiveRuns(fn) {
    this._syncDataDirIfNeeded();
    return withFileLock(this.activeRunsPath + ".lock", () => {
      const raw = readJsonSafe(this.activeRunsPath)?.runs;
      const runs = Object.assign(Object.create(null), raw && typeof raw === "object" ? raw : {});
      const save = () => writeJsonAtomic(this.activeRunsPath, { version: 1, runs });
      return fn(runs, save);
    });
  }

  getActiveRuns() {
    return this._withActiveRuns((runs, save) => {
      const now = Date.now();
      let changed = false;
      for (const [id, r] of Object.entries(runs)) {
        if (!r || typeof r !== "object" || (r.pid && !isPidAlive(r.pid)) ||
            (r.updatedAt && now - Number(r.updatedAt) > 30 * 60 * 1000)) {
          delete runs[id];
          changed = true;
        }
      }
      if (changed) save();
      return Object.values(runs).sort((a, b) => (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0));
    });
  }

  getActiveRun(runId) {
    return this.getActiveRuns().find(r => r.runId === runId) ?? null;
  }

  upsertActiveRun(run) {
    if (!run?.runId) return null;
    return this._withActiveRuns((runs, save) => {
      const prev = runs[run.runId] || {};
      const next = {
        ...prev, ...run,
        pid: Number(run.pid ?? prev.pid ?? process.pid) || process.pid,
        startedAt: Number(run.startedAt ?? prev.startedAt) || Date.now(),
        updatedAt: Date.now()
      };
      for (const field of ["cancelRequested", "cancelReason", "cancelRequestedAt"]) {
        if (Object.hasOwn(prev, field)) next[field] = prev[field];
      }
      runs[run.runId] = next;
      save();
      return next;
    });
  }

  removeActiveRun(runId) {
    if (!runId) return;
    this._withActiveRuns((runs, save) => {
      if (runs[runId]) {
        delete runs[runId];
        save();
      }
    });
  }

  _runPath(runId, { strict = false } = {}) {
    const safeId = String(runId ?? "").trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(safeId)) {
      if (strict) throw new Error(`非法的 runId: ${safeId || "(empty)"}`);
      return null;
    }
    const target = path.resolve(this.runsDir, `${safeId}.json`);
    const root = path.resolve(this.runsDir);
    if (!target.startsWith(root + path.sep)) {
      if (strict) throw new Error(`非法的 runId 路径: ${safeId}`);
      return null;
    }
    return target;
  }

  getRunRecord(runId) {
    this._syncDataDirIfNeeded();
    const file = this._runPath(runId);
    return file ? readJsonSafe(file) : null;
  }

  saveRunRecord(runId, record) {
    this._syncDataDirIfNeeded();
    const file = this._runPath(runId, { strict: true });
    withFileLock(this.activeRunsPath + ".lock", () => {
      const prev = readJsonSafe(file);
      if (prev?.cancelRequested) {
        record = {
          ...record,
          cancelRequested: true,
          ...(prev.cancelReason && !record.cancelReason ? { cancelReason: prev.cancelReason } : {}),
          ...(prev.cancelRequestedAt && !record.cancelRequestedAt ? { cancelRequestedAt: prev.cancelRequestedAt } : {})
        };
      }
      writeJsonAtomic(file, record);
      if (record.status === "running") return;
      try {
        const files = fs.readdirSync(this.runsDir).filter(name => name.endsWith(".json"));
        if (files.length <= 100) return;
        const finished = [];
        for (const name of files) {
          const target = path.join(this.runsDir, name);
          const r = readJsonSafe(target);
          if (TERMINAL_STATUSES.has(r?.status) || r?.finishedAt) {
            finished.push({ target, time: Number(r.finishedAt) || fs.statSync(target).mtimeMs });
          }
        }
        finished.sort((a, b) => b.time - a.time);
        for (const old of finished.slice(100)) fs.unlinkSync(old.target);
      } catch { /* retention is best effort */ }
    });
  }

  requestCancelActiveRun(runId, { reason = "" } = {}) {
    const file = this._runPath(runId);
    if (!file) return { ok: true, found: false };
    const now = Date.now();
    return this._withActiveRuns((runs, save) => {
      const active = runs[runId];
      if (active) {
        Object.assign(active, { cancelRequested: true, cancelReason: reason, cancelRequestedAt: now });
        save();
      }
      const record = readJsonSafe(file);
      if (record?.status === "running") {
        writeJsonAtomic(file, { ...record, cancelRequested: true, cancelReason: reason, cancelRequestedAt: now });
      }
      return { ok: true, found: Boolean(active || record?.status === "running") };
    });
  }

  isRunCancelRequested(runId) {
    return this.getActiveRun(runId)?.cancelRequested === true || this.getRunRecord(runId)?.cancelRequested === true;
  }

  getHistory(limit = 60) {
    this._syncDataDirIfNeeded();
    const data = readJsonSafe(this.historyPath, { version: 1, items: [] });
    const items = Array.isArray(data?.items) ? data.items : [];
    const n = Math.max(1, Math.min(MAX_HISTORY, Number(limit) || 60));
    return items.slice(0, n);
  }

  appendHistory(entry) {
    this._syncDataDirIfNeeded();
    const data = readJsonSafe(this.historyPath, { version: 1, items: [] });
    const items = Array.isArray(data?.items) ? data.items : [];
    const answerText = String(entry.answer || "");
    const promptText = String(entry.prompt || "");
    const rawSources = Array.isArray(entry.sources) ? entry.sources : [];
    const sources = rawSources
      .slice(0, 30)
      .map((s) => (typeof s === "string"
        ? { title: s.slice(0, 140), url: s }
        : { title: String(s?.title || s?.url || "").slice(0, 140), url: String(s?.url || "") }))
      .filter((s) => s.url || s.title);
    const stepsLog = Array.isArray(entry.stepsLog)
      ? entry.stepsLog.slice(0, 30).map((st, idx) => ({
          step: Number(st?.step) || idx + 1,
          stage: String(st?.stage || "").slice(0, 60),
          detail: String(st?.detail || "").slice(0, 260),
          ok: st?.ok !== false,
          at: Number(st?.at) || Date.now(),
          elapsedMs: Number(st?.elapsedMs) || 0
        }))
      : [];
    const warnings = Array.isArray(entry.warnings)
      ? entry.warnings.map((w) => String(w || "").slice(0, 240)).filter(Boolean).slice(0, 12)
      : [];
    const record = {
      id: entry.id || `lens_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      source: String(entry.source || "mcp").slice(0, 24),
      batchId: entry.batchId ? String(entry.batchId).slice(0, 40) : "",
      accountId: entry.accountId || "",
      accountLabel: entry.accountLabel || "",
      detectedEmail: entry.detectedEmail ? String(entry.detectedEmail).slice(0, 120) : "",
      chatUrl: entry.chatUrl || "",
      mode: entry.mode || "default",
      workMode: entry.workMode === "chat" || entry.workMode === "task" ? entry.workMode : "",
      thinkingLevel: entry.thinkingLevel ? String(entry.thinkingLevel).slice(0, 20) : "",
      modelRequested: entry.modelRequested ? String(entry.modelRequested).slice(0, 60) : "",
      modelDetected: entry.modelDetected || "",
      isolatedTab: Boolean(entry.isolatedTab),
      prompt: promptText.slice(0, 8000),
      promptPreview: promptText.slice(0, 260),
      files: Array.isArray(entry.files) ? entry.files.map((f) => String(f).split(/[\\/]/).pop() || String(f)) : [],
      status: entry.status || "ok",
      error: entry.error ? String(entry.error).slice(0, 600) : "",
      warnings,
      stepsLog,
      failoverFrom: entry.failoverFrom ? String(entry.failoverFrom).slice(0, 60) : "",
      failoverHistory: Array.isArray(entry.failoverHistory) ? entry.failoverHistory.slice(0, 6) : [],
      startedAt: Number(entry.startedAt) || (Date.now() - (Number(entry.durationMs) || 0)),
      durationMs: Number(entry.durationMs) || 0,
      answerPreview: answerText.slice(0, 320),
      answer: answerText.slice(0, MAX_STORED_ANSWER),
      answerLength: answerText.length,
      sources,
      sourcesCount: sources.length,
      createdAt: Number(entry.createdAt) || Date.now()
    };
    items.unshift(record);
    if (items.length > MAX_HISTORY) items.length = MAX_HISTORY;
    writeJsonAtomic(this.historyPath, { version: 1, items });
    return record;
  }

  patchHistoryItem(id, patch = {}) {
    if (!id) return null;
    const data = readJsonSafe(this.historyPath, { version: 1, items: [] });
    const items = Array.isArray(data?.items) ? data.items : [];
    const idx = items.findIndex((x) => x && x.id === id);
    if (idx < 0) return null;
    items[idx] = { ...items[idx], ...patch };
    writeJsonAtomic(this.historyPath, { version: 1, items });
    return items[idx];
  }

  deleteHistoryItem(id) {
    if (!id) return false;
    const data = readJsonSafe(this.historyPath, { version: 1, items: [] });
    const items = Array.isArray(data?.items) ? data.items : [];
    const next = items.filter((x) => x && x.id !== id);
    if (next.length === items.length) return false;
    writeJsonAtomic(this.historyPath, { version: 1, items: next });
    return true;
  }

  clearHistory() {
    writeJsonAtomic(this.historyPath, { version: 1, items: [] });
  }
}
