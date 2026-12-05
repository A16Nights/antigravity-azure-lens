// 苍蓝星瞳 · 64 会话 LRU 回合去重器（Wave 3 · 与苍蓝魂匣统一标准）
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const MAX_CONVERSATIONS = 64;

export function checkAndRecordTurnDedup(dedupFile, input = {}) {
  try {
    const cid = String(input.conversationId || input.conversation_id || "").trim();
    const step = input.initialNumSteps ?? input.initial_num_steps;
    if (!cid || step === undefined || step === null) return false;

    const stepStr = String(step);
    let data = { conversations: {} };
    if (fs.existsSync(dedupFile)) {
      const parsed = JSON.parse(fs.readFileSync(dedupFile, "utf8"));
      if (parsed?.conversations && typeof parsed.conversations === "object") {
        data = { conversations: parsed.conversations };
      }
    }

    const prev = data.conversations[cid];
    if (prev && prev.step === stepStr) {
      return true;
    }

    data.conversations[cid] = { step: stepStr, updatedAt: Date.now() };
    const entries = Object.entries(data.conversations);
    if (entries.length > MAX_CONVERSATIONS) {
      entries.sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0));
      data.conversations = Object.fromEntries(entries.slice(0, MAX_CONVERSATIONS));
    }

    fs.mkdirSync(path.dirname(dedupFile), { recursive: true });
    const tmp = `${dedupFile}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, dedupFile);
    return false;
  } catch {
    return false;
  }
}
