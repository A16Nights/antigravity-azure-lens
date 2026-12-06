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
  const audios = [];
  scope.querySelectorAll('a[download]').forEach((a) => {
    const href = a.href || "";
    if (/\\.(mp4|webm|mov)(\\?|$)/i.test(href)) push(videos, { src: href, poster: "" });
    else if (/\\.(mp3|wav|ogg|m4a)(\\?|$)/i.test(href)) push(audios, { src: href });
  });
  scope.querySelectorAll("audio").forEach((a) => {
    if (a.src) push(audios, { src: a.src });
    a.querySelectorAll("source").forEach((s) => push(audios, { src: s.src }));
  });
  const bodyText = (document.body.innerText || "");
  const mediaLoading = /generating image|正在生成图片|正在制作图片|正在生成视频|正在制作视频|正在生成音乐|creating image|creating video|creating music/i.test(bodyText)
    || Array.from(document.querySelectorAll(".image-loading, generated-image-loader, generating-image, [data-test-id*=loading], .loading-animation, mat-progress-bar")).some((el) => {
      const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
    });
  const canvas = { title: "", content: "" };
  try {
    const panels = Array.from(document.querySelectorAll('immersive-panel, code-immersive-panel, .immersive-editor, [data-test-id*="canvas"], response-container .canvas-container'));
    const visPanel = panels.find((el) => { const r = el.getBoundingClientRect(); return r.width > 80 && r.height > 80; });
    if (visPanel) {
      const tEl = visPanel.querySelector('h1, h2, .title, [data-test-id*="title"]');
      canvas.title = (tEl?.innerText || "").trim();
      canvas.content = (visPanel.innerText || "").trim().slice(0, 50000);
    }
  } catch (e) {}
  return { images, videos, audios, canvas, mediaLoading, count: images.length + videos.length + audios.length };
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

export function guessExt(url, mime) {
  const baseMime = String(mime || "").split(";")[0].trim().toLowerCase();
  if (baseMime && MIME_EXT[baseMime]) return MIME_EXT[baseMime];
  const m = String(url).match(/\.(png|jpe?g|webp|gif|mp4|webm|mp3|wav|ogg|m4a)(\?|#|$)/i);
  return m ? "." + m[1].toLowerCase().replace("jpeg", "jpg") : ".bin";
}

// 仅当 hostname 属于 Google 自家域名时，才允许附带 Google Cookie
export function isTrustedGoogleMediaUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ""));
    if (u.protocol !== "https:") return false;
    return /(^|\.)(googleusercontent\.com|gstatic\.com|google\.com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

const SENSITIVE_DIR_PATTERNS = [
  /[\\/]\.ssh([\\/]|$)/i, /[\\/]\.aws([\\/]|$)/i, /[\\/]\.gnupg([\\/]|$)/i,
  /[\\/]profiles([\\/]|$)/i,
  /^[a-zA-Z]:[\\/]?$/i, /^[\\/]$/
];

export function assertSafeMediaDir(dir) {
  const abs = path.resolve(String(dir || ""));
  if (!dir || !String(dir).trim()) throw new Error("saveMediaDir 不能为空");
  for (const re of SENSITIVE_DIR_PATTERNS) {
    if (re.test(abs)) throw new Error(`saveMediaDir 不安全，禁止写入敏感/系统目录: ${abs}`);
  }
  const win = process.platform === "win32";
  const sysRoots = win ? [process.env.SystemRoot || "C:\\Windows", process.env.ProgramFiles || "C:\\Program Files"] : ["/etc", "/usr", "/bin", "/sbin", "/boot", "/var/log"];
  for (const root of sysRoots) {
    if (!root) continue;
    const normAbs = abs.toLowerCase();
    const normRoot = path.resolve(root).toLowerCase();
    if (normAbs === normRoot || normAbs.startsWith(normRoot + path.sep)) {
      throw new Error(`saveMediaDir 不安全，禁止写入系统目录: ${abs}`);
    }
  }
  return abs;
}

export async function downloadMediaAssets(cdp, { media, outputDir, prefix = "gemini", timeoutMs = 60000 } = {}) {
  const savedFiles = [], errors = [];
  if (!media) return { savedFiles, errors };
  const safeDir = assertSafeMediaDir(outputDir);
  fs.mkdirSync(safeDir, { recursive: true });
  outputDir = safeDir;

  const getCookiesFor = async (url) => {
    const cookies = await cdp.send("Network.getCookies", { urls: [url, "https://gemini.google.com/"] }).catch(() => ({ cookies: [] }));
    return (cookies?.cookies || []).map((c) => `${c.name}=${c.value}`).join("; ");
  };

  const groups = [["image", media.images || []], ["video", media.videos || []], ["audio", media.audios || []]];
  for (const [kind, list] of groups) {
    for (const item of list) {
      const src = item.src || "";
      if (!src) continue;
      const limit = LIMITS[kind] || LIMITS.image;
      try {
        let buf, mime = "";
        if (src.startsWith("data:")) {
          mime = (src.match(/^data:([^;,]+)/) || [])[1] || "";
          const b64 = src.split(",")[1] || "";
          buf = Buffer.from(b64, "base64");
        } else if (src.startsWith("https://")) {
          // 仅 Google 自家域名才附带 Cookie；第三方域名绝不附带
          let current = src, resp = null;
          for (let hop = 0; hop <= 3; hop++) {
            const hopTrusted = isTrustedGoogleMediaUrl(current);
            const hopHeaders = { "User-Agent": "Mozilla/5.0", Referer: "https://gemini.google.com/" };
            if (hopTrusted) {
              const ck = await getCookiesFor(current);
              if (ck) hopHeaders.Cookie = ck;
            }
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), timeoutMs);
            try {
              resp = await fetch(current, { headers: hopHeaders, signal: ctrl.signal, redirect: "manual" });
            } finally { clearTimeout(timer); }
            if ([301, 302, 303, 307, 308].includes(resp.status)) {
              const loc = resp.headers.get("location");
              if (!loc) throw new Error(`HTTP ${resp.status} 缺少 Location`);
              if (hop === 3) throw new Error("重定向次数超过上限(3)");
              current = new URL(loc, current).toString();
              continue;
            }
            break;
          }
          if (!resp) throw new Error("下载失败");
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const cl = Number(resp.headers.get("content-length") || 0);
          if (cl > limit) throw new Error(`文件超过体积上限 (${cl} > ${limit})`);
          mime = resp.headers.get("content-type") || "";
          buf = Buffer.from(await resp.arrayBuffer());
        } else {
          // blob: 或其他协议 → 页面内 fetch 转 DataURL（含体积预检）
          const dataUrl = await cdp.evaluate(`fetch(${JSON.stringify(src)}).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.blob(); }).then((b) => { if (b.size > ${Number(limit)}) throw new Error("文件超过体积上限"); return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(b); }); })`, { awaitPromise: true, timeoutMs }).catch(() => null);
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
