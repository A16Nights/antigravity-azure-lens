import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readWebConversationMessages } from "../lib/gemini-chats.mjs";
import { EXTRACT_MEDIA_AND_CANVAS_JS, downloadMediaAssets } from "../lib/media-extractor.mjs";

const src = "blob:https://gemini.google.com/result";
const image = { currentSrc: src, naturalWidth: 1752, naturalHeight: 2336, complete: true, getAttribute: () => "" };
const ring = { ...image, currentSrc: "https://ssl.gstatic.com/gb/images/ring/pr_32px_a.png" };
const response = {
  tagName: "MODEL-RESPONSE", querySelector: () => null,
  querySelectorAll: selector => selector === "img" ? [ring, image] : []
};
function page(nodes) {
  return {
    body: { innerText: "" }, querySelector: () => null,
    querySelectorAll: selector => selector.includes("model-response") ? nodes : selector === "img" ? [ring, image] : []
  };
}
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lens-media-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("no response does not scan welcome icons or miss a separate Canvas", () => {
  const document = page([]);
  const all = document.querySelectorAll;
  document.querySelectorAll = selector => selector.includes("immersive-panel")
    ? [{ getBoundingClientRect: () => ({ width: 100, height: 200 }), querySelector: () => null, innerText: "canvas" }]
    : all(selector);
  const result = vm.runInNewContext(EXTRACT_MEDIA_AND_CANVAS_JS, { document });
  assert.equal(result.count, 0);
  assert.equal(result.canvas.content, "canvas");
});

test("extraction and chat history select the same decoded blob without the ring", async () => {
  const context = { document: page([response]), location: { href: "about:blank" } };
  const result = vm.runInNewContext(EXTRACT_MEDIA_AND_CANVAS_JS, context);
  assert.equal(result.count, 1);
  assert.equal(result.images[0].src, src);
  const chat = await readWebConversationMessages({ evaluate: async expr => vm.runInNewContext(expr, context) });
  assert.deepEqual([...chat.messages[0].images], [src]);
});

test("revoked blob uses the exact DOM image at natural size and writes PNG bytes", async t => {
  const document = page([response]);
  const canvas = {
    getContext: () => ({ drawImage: node => assert.equal(node, image) }),
    toBlob: (done, type) => done({ size: 4, type })
  };
  document.createElement = () => canvas;
  class FileReader {
    readAsDataURL(blob) { this.result = "data:" + blob.type + ";base64,iVBORw=="; this.onload(); }
  }
  const context = { document, fetch: async () => { throw new Error("revoked"); }, FileReader };
  const result = await downloadMediaAssets({ evaluate: async expr => vm.runInNewContext(expr, context) }, {
    media: { images: [{ src }, { src: src + "-other" }] }, outputDir: folder(t)
  });
  assert.equal(result.savedFiles.length, 1);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].error, /revoked/);
  assert.deepEqual([canvas.width, canvas.height], [1752, 2336]);
  assert.equal(fs.readFileSync(result.savedFiles[0].path).toString("hex"), "89504e47");
});

test("media request scopes cookies to the destination and checks every redirect", async t => {
  const url = "https://lh3.googleusercontent.com/image";
  const requests = [];
  const cdp = { async send(_method, { urls }) { requests.push(urls); return { cookies: [] }; } };
  t.mock.method(globalThis, "fetch", async () => Response.redirect("http://example.org/insecure"));
  const result = await downloadMediaAssets(cdp, { media: { images: [{ src: url }] }, outputDir: folder(t) });
  assert.deepEqual(requests, [[url]]);
  assert.match(result.errors[0].error, /HTTPS/);
  assert.equal(result.savedFiles.length, 0);
});

test("unknown body length is capped during streaming", async t => {
  const chunk = new Uint8Array(1024 * 1024);
  let reads = 0;
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true, status: 200, headers: new Headers(),
    body: (async function* () { while (reads < 40) { reads++; yield chunk; } })()
  }));
  const result = await downloadMediaAssets({}, {
    media: { images: [{ src: "https://example.org/photo" }] }, outputDir: folder(t)
  });
  assert.equal(reads, 26);
  assert.match(result.errors[0].error, /体积上限/);
});
