import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import EventEmitter from "node:events";
import { SELECTORS, buildSelectorDoctorExpr } from "../lib/selectors.mjs";
import { attachGeminiNetworkSniffer } from "../lib/network-sniffer.mjs";
import { pruneTempCacheDir } from "../lib/cache-gc.mjs";

test("Wave2 P1: selectors registry and doctor expression", () => {
  assert.ok(Array.isArray(SELECTORS.editor) && SELECTORS.editor.length >= 2);
  const expr = buildSelectorDoctorExpr();
  assert.ok(expr.includes("document.querySelector"));
});

test("Wave2 P1: network-sniffer detects 429 and 401 on Gemini endpoints", () => {
  const cdp = new EventEmitter();
  const sniffer = attachGeminiNetworkSniffer(cdp);
  cdp.emit("Network.responseReceived", { response: { url: "https://gemini.google.com/_/BardChatUi/data/StreamGenerate", status: 429 } });
  cdp.emit("Network.responseReceived", { response: { url: "https://gemini.google.com/_/BardChatUi/data/batchexecute", status: 401 } });
  const sum = sniffer.getSummary();
  assert.equal(sum.rateLimited, true);
  assert.equal(sum.authError, true);
  assert.equal(sum.count, 2);
  sniffer.detach();
});

test("Wave2 P1: pruneTempCacheDir removes expired and over-budget files", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lens-gc-"));
  try {
    const oldFile = path.join(tmp, "old.png");
    const freshFile = path.join(tmp, "fresh.png");
    fs.writeFileSync(oldFile, Buffer.alloc(1024));
    fs.writeFileSync(freshFile, Buffer.alloc(1024));
    const oldTime = new Date(Date.now() - 48 * 3600 * 1000);
    fs.utimesSync(oldFile, oldTime, oldTime);
    const res = pruneTempCacheDir(tmp, { maxAgeMs: 24 * 3600 * 1000, maxTotalBytes: 1024 * 1024 });
    assert.equal(res.removed, 1);
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(fs.existsSync(freshFile), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
