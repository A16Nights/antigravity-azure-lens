import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkAndRecordTurnDedup } from "../lib/turn-dedup.mjs";

test("Wave3: lens 64-session LRU dedup isolates concurrent conversations without clobbering", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lens-dedup-"));
  const df = path.join(tmp, "dedup.json");
  try {
    assert.equal(checkAndRecordTurnDedup(df, { conversationId: "A", initialNumSteps: 3 }), false);
    assert.equal(checkAndRecordTurnDedup(df, { conversationId: "B", initialNumSteps: 1 }), false);
    assert.equal(checkAndRecordTurnDedup(df, { conversationId: "A", initialNumSteps: 3 }), true);
    assert.equal(checkAndRecordTurnDedup(df, { conversationId: "B", initialNumSteps: 1 }), true);
    assert.equal(checkAndRecordTurnDedup(df, { conversationId: "A", initialNumSteps: 4 }), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
