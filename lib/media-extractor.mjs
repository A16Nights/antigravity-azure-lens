// Gemini 多媒体与 Canvas 产物提取 / 下载模块
import fs from "node:fs";
import path from "node:path";

export const EXTRACT_MEDIA_AND_CANVAS_JS = `(() => {
  const respEls = Array.from(document.querySelectorAll("model-response"));
  const latest = respEls.length ? respEls[respEls.length - 1] : null;
  const scope = latest || document;
  const seen = new Set();
  const push = (arr, item) => { if (!item || seen.has(item.src)) return; seen.add(item.src); arr.push(item); };
  const images = [];
  scope.querySelectorAll("img").forEach((img) => {
    const src = img.currentSrc || img.src || "";
    if (!src) return;
    if (/lh3\\.googleusercontent\\.com\\/a\\//.test(src)) return;
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w < 120 && (img.width || 0) < 120) return;
    push(images, { src, alt: img.alt || "", width: w, height: h });
  });
  const videos = [];
  scope.querySelectorAll("video").forEach((v) => {
    if (v.src) push(videos, { src: v.src, poster: v.poster || "" });
    v.querySelectorAll("source").forEach((s) => push(videos, { src: s.src, poster: v.poster || "" }));
  });
  scope.querySelectorAll('a[download]').forEach((a) => {
    const href = a.href || "";
    if (/\\.(mp4|webm|mov)(\\?|$)/i.test(href)) push(videos, { src: href, poster: "" });
    else if (/\\.(mp3|wav|ogg|m4a)(\\?|$)/i.test(href)) push(audios, { src: href });
  });
  const audios = [];
  scope.querySelectorAll("audio").forEach((a) => {
    if (a.src) push(audios, { src: a.src });
    a.querySelectorAll("source").forEach((s) => push(audios, { src: s.src }));
  });
  const bodyText = (document.body.innerText || "");
  const mediaLoading = /generating image|正在生成图片|正在制作图片|正在生成视频|正在制作视频|正在生成音乐|creating image|creating video|creating music/i.test(bodyText)
    || Array.from(document.querySelectorAll(".image-loading, generated-image-loader, mat-progress-bar")).some((el) => el.getBoundingClientRect().width > 0);
  let canvas = { title: "", content: "" };
  const panels = Array.from(document.querySelectorAll('immersive-panel, code-immersive-panel, .immersive-editor, [data-test-id*="canvas"], response-container .canvas-container'));
  const panel = panels.find((el) => { const r = el.getBoundingClientRect(); return r.width > 100 && r.height > 100; });
  if (panel) {
    const titleEl = panel.querySelector("h1, h2, h3, [role=\\"heading\\"]");
    canvas.title = titleEl ? (titleEl.innerText || "").trim() : "";
    canvas.content = (panel.innerText || "").trim();
  }
  return { images, videos, audios, canvas, mediaLoading };
})()`;

export async function extractMediaAndCanvas(cdp) {
  return cdp.evaluate(EXTRACT_MEDIA_AND_CANVAS_JS, { awaitPromise: false, timeoutMs: 5000 })
    .catch(() => ({ images: [], videos: [], audios: [], canvas: { title: "", content: "" }, mediaLoading: false }));
}

const LIMITS = { image: 25 * 1024 * 1024, video: 100 * 1024 * 1024, audio: 100 * 1024 * 1024 };
const MIME_EXT = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "video/mp4": ".mp4", "video/webm": ".webm", "audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/ogg": ".ogg", "audio/mp4": ".m4a" };

function sanitizeName(s) {
  return String(s || "asset").replace(/[\\/:*?"<>|\0]/g, "_").replace(/\.\./g, "_").replace(/^\.+/, "").slice(0, 80) || "asset";
}
function guessExt(url, mime) {
  if (mime && MIME_EXT[mime]) return MIME_EXT[mime.split(";")[0]];
  const m = String(url).match(/\.(png|jpe?g|webp|gif|mp4|webm|mp3|wav|ogg|m4a)(\?|#|$)/i);
  return m ? "." + m[1].toLowerCase().replace("jpeg", "jpg") : ".bin";
}

export async function downloadMediaAssets(cdp, { media, outputDir, prefix = "gemini", timeoutMs = 60000 } = {}) {
  const savedFiles = [], errors = [];
  if (!media) return { savedFiles, errors };
  fs.mkdirSync(outputDir, { recursive: true });
  const groups = [["image", media.images || []], ["video", media.videos || []], ["audio", media.audios || []]];
  for (const [kind, list] of groups) {
    for (const item of list) {
      const src = item.src || "";
      if (!src) continue;
      try {
        let buf, mime = "";
        if (src.startsWith("data:")) {
          mime = (src.match(/^data:([^;,]+)/) || [])[1] || "";
          const b64 = src.split(",")[1] || "";
          buf = Buffer.from(b64, "base64");
        } else if (src.startsWith("https://")) {
          const cookies = await cdp.send("Network.getCookies", { urls: [src, "https://gemini.google.com/"] }).catch(() => ({ cookies: [] }));
          const cookieHeader = (cookies?.cookies || []).map((c) => `${c.name}=${c.value}`).join("; ");
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), timeoutMs);
          try {
            const resp = await fetch(src, { headers: { Cookie: cookieHeader, "User-Agent": "Mozilla/5.0", Referer: "https://gemini.google.com/" }, signal: ctrl.signal, redirect: "follow" });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            mime = resp.headers.get("content-type") || "";
            buf = Buffer.from(await resp.arrayBuffer());
          } finally { clearTimeout(timer); }
        } else {
          // blob: 或其他协议 → 页面内 fetch 转 DataURL
          const dataUrl = await cdp.evaluate(`fetch(${JSON.stringify(src)}).then((r) => r.blob()).then((b) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(b); }))`, { awaitPromise: true, timeoutMs }).catch(() => null);
          if (dataUrl && dataUrl.startsWith("data:")) {
            mime = (dataUrl.match(/^data:([^;,]+)/) || [])[1] || "";
            buf = Buffer.from(dataUrl.split(",")[1] || "", "base64");
          } else if (kind === "image") {
            const dataUrl2 = await cdp.evaluate(`new Promise((res) => { const img = new Image(); img.crossOrigin = "anonymous"; img.onload = () => { const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; c.getContext("2d").drawImage(img, 0, 0); try { res(c.toDataURL("image/png")); } catch (e) { res(""); } }; img.onerror = () => res(""); img.src = ${JSON.stringify(src)}; })`, { awaitPromise: true, timeoutMs }).catch(() => "");
            if (!dataUrl2) throw new Error("页面内导出失败");
            mime = "image/png";
            buf = Buffer.from(dataUrl2.split(",")[1] || "", "base64");
          } else {
            throw new Error("不支持的媒体 URL 协议");
          }
        }
        const limit = LIMITS[kind] || LIMITS.image;
        if (buf.length > limit) throw new Error(`文件超过体积上限`);
        const fileName = `${sanitizeName(prefix)}-${kind}-${savedFiles.length + 1}-${Date.now().toString(36)}${guessExt(src, mime)}`;
        const filePath = path.join(outputDir, path.basename(fileName));
        fs.writeFileSync(filePath, buf);
        savedFiles.push({ kind, path: filePath, mimeType: mime, sizeBytes: buf.length, url: src, alt: item.alt || "" });
      } catch (e) {
        errors.push({ src, error: String(e?.message || e) });
      }
    }
  }
  return { savedFiles, errors };
}
