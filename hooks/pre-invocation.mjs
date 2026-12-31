#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { LensStore, getDataDir } from "../lib/lens-store.mjs";
import { isExternalModel } from "../lib/external-model-guard.mjs";
import { checkAndRecordTurnDedup } from "../lib/turn-dedup.mjs";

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
  return checkAndRecordTurnDedup(DEDUP_FILE, input);
}

import { readUncollectedRuns } from "../lib/background-runs.mjs";

async function main() {
  const pending = readUncollectedRuns(path.join(getDataDir(), "bg-uncollected.json"));
  const messages = [];
  if (pending.length) {
    const ids = JSON.stringify(pending.map(row => row.runId));
    const labels = pending.map(row => `${row.runId}（${row.status || "completed"}）`).join("、");
    messages.push(`[苍蓝星瞳 · 待收割后台任务] 有 ${pending.length} 条后台派单已完成尚未回收：${labels}。请尽快调用 lens_wait(runIds: ${ids}) 收取结果，或调用 lens_cancel 清理不再需要的记录。`);
  }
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
      return;
    }
    const cfg = store.getConfig();
    if (cfg.perTurnReinforce === false) {
      return;
    }

    // 仅对外接自定义模型生效；Antigravity 原生模型已通过 eager 工具声明 + rules/AGENTS.md 生效，避免每轮多余噪音
    if (!isExternalModel(input)) {
      return;
    }

    const accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];
    if (!accounts.length) {
      return;
    }

    if (shouldSkipSameTurn(input)) {
      return;
    }

    const active = store.resolveAccount("") || accounts[0];
    const defaultTier = String(cfg.defaultModelHint || "Neon").trim() || "Neon";
    const maxConc = Math.max(1, Math.min(6, Number(cfg.maxConcurrencyPerAccount) || 2));

    const msg =
      `[苍蓝星瞳 · 同级副脑提醒] 本机已就绪星瞳槽位「${active.label}」（默认任务档位 ${defaultTier}，单账号支持最多 ${maxConc} 路独立标签页并行）。` +
      `凡涉及深度分析、方案决策/执行方向推荐、深度联网调研、长文档/PDF/截图跨视角审阅或重任务多视角并行攻坚，主动调用 lens_ask / lens_batch_ask 非阻塞后台派单，用 lens_wait 回收结果或 lens_cancel 取消任务；简单快查直接用 search_web，本地改代码交协奏台或主脑。`;
    messages.push(msg);
  } catch {
    // 配置不可读时仍需提醒已完成任务。
  } finally {
    const injectSteps = messages.map(systemMessage => ({ systemMessage: { systemMessage } }));
    process.stdout.write(JSON.stringify(injectSteps.length ? { injectSteps } : {}) + "\n");
  }
}

main();
