import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = process.env.USERPROFILE || os.homedir();
export const DEFAULT_CUSTOM_MODELS_PATH = path.join(
  HOME,
  ".gemini",
  "antigravity",
  "custom_models.json"
);

function stripModelsPrefix(name) {
  return name.startsWith("models/") ? name.slice("models/".length) : name;
}

function loadCustomModelIdentifiers(customModelsPath = DEFAULT_CUSTOM_MODELS_PATH) {
  const ids = new Set();
  try {
    if (!fs.existsSync(customModelsPath)) return ids;
    const raw = JSON.parse(fs.readFileSync(customModelsPath, "utf8"));
    const list = Array.isArray(raw?.models) ? raw.models : [];
    for (const m of list) {
      if (!m || typeof m !== "object") continue;
      for (const field of [m.name, m.displayName, m.externalModelName]) {
        const val = String(field || "").trim().toLowerCase();
        if (!val) continue;
        ids.add(val);
        ids.add(stripModelsPrefix(val));
      }
    }
  } catch {
    // ignore malformed or unreadable custom_models.json
  }
  return ids;
}

export function isExternalModel(input = {}, options = {}) {
  const rawName = String(
    input?.modelName ?? input?.model_name ?? input?.model ?? ""
  ).trim();
  if (!rawName) return false;

  const lower = rawName.toLowerCase();
  if (lower === "auto") return false;

  const customIds = loadCustomModelIdentifiers(options.customModelsPath);
  if (customIds.has(lower) || customIds.has(stripModelsPrefix(lower))) {
    return true;
  }

  if (/^models\/[^/]+\/.+/.test(lower)) return true;
  if (/--(low|medium|high|xhigh)$/.test(lower)) return true;

  return false;
}
