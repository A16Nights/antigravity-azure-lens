#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { LensStore, getDataDir } from "../lib/lens-store.mjs";
import { isExternalModel } from "../lib/external-model-guard.mjs";

const DEDUP_FILE = path.join(getDataDir(), "reinforce-dedup.json");

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data.trim()));
    process.stdin.on("error", () => resolve(""));
  });
}

function shouldSkipSameTurn(input) {
  try {
    const cid = String(input.conversationId || input.conversation_id || "").trim();
    const step = input.initialNumSteps ?? input.initial_num_steps;
    if (!cid || step === undefined || step === null) return false;
    const key = `${cid}:${step}`;
    let state = {};
    if (fs.existsSync(DEDUP_FILE)) {
      state = JSON.parse(fs.readFileSync(DEDUP_FILE, "utf8")) || {};
    }
    if (state.lastKey === key) return true;
    fs.mkdirSync(path.dirname(DEDUP_FILE), { recursive: true });
    const tmp = `${DEDUP_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ lastKey: key, updatedAt: Date.now() }), "utf8");
    fs.renameSync(tmp, DEDUP_FILE);
    return false;
  } catch {
    return false;
  }
}

async function main() {
  try {
    const raw = await readStdin();
    let input = {};
    if (raw) {
      try {
        input = JSON.parse(raw) || {};
      } catch {
        input = {};
      }
    }

    const store = new LensStore();
    if (!fs.existsSync(store.configPath)) {
      process.stdout.write("{}\n");
      return;
    }
    const cfg = store.getConfig();
    if (cfg.perTurnReinforce === false) {
      process.stdout.write("{}\n");
      return;
    }

    // 仅对外接自定义模型生效；Antigravity 原生模型已通过 eager 工具声明 + rules/AGENTS.md 生效，避免每轮多余噪音
    if (!isExternalModel(input)) {
      process.stdout.write("{}\n");
      return;
    }

    const accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];
    if (!accounts.length) {
      process.stdout.write("{}\n");
      return;
    }

    if (shouldSkipSameTurn(input)) {
      process.stdout.write("{}\n");
      return;
    }

    const active = store.resolveAccount("") || accounts[0];
    const defaultTier = String(cfg.defaultModelHint || "Neon").trim() || "Neon";
    const maxConc = Math.max(1, Math.min(6, Number(cfg.maxConcurrencyPerAccount) || 4));

    const msg =
      `[苍蓝星瞳 · 同级副脑提醒] 本机已就绪星瞳槽位「${active.label}」（默认任务档位 ${defaultTier}，单账号支持最多 ${maxConc} 路独立标签页并行）。` +
      `凡涉及深度分析、方案决策/执行方向推荐、深度联网调研、长文档/PDF/截图跨视角审阅或重任务多视角并行攻坚，主动调用 lens_ask / lens_batch_ask 并肩分析；简单快查直接用 search_web，本地改代码交协奏台或主脑。`;

    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: msg
            }
          }
        ]
      }) + "\n"
    );
  } catch {
    process.stdout.write("{}\n");
  }
}

main();
