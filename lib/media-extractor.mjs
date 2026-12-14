// Gemini 多媒体与 Canvas 产物提取 / 下载模块
import fs from "node:fs";
import path from "node:path";

export const EXTRACT_MEDIA_AND_CANVAS_JS = `(() => {
  const respEls = Array.from(document.querySelectorAll("model-response"));
  // 欢迎页、切换会话期间不采集页面图标，独立 Canvas 面板仍单独检测。
  const scope = respEls.at(-1);
  const seen = new Set();
  const push = (arr, item) => { if (!item || seen.has(item.src)) return; seen.add(item.src); arr.push(item); };
  const images = [];
  scope?.querySelectorAll("img").forEach((img) => {
    const src = img.currentSrc || img.src || "";
    if (!src || img.complete === false || img.naturalWidth === 0) return;
    if (src.includes("gstatic.com/lamda/images/gemini_sparkle") || src.includes("gstatic.com/gb/images/ring/")) return;
    if (/lh3\\.googleusercontent\\.com\\/a\\//.test(src)) return;
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w < 120 && (img.width || 0) < 120) return;
    push(images, { src, alt: img.alt || "", width: w, height: h });
  });
  const videos = [];
  scope?.querySelectorAll("video").forEach((v) => {
    if (v.src) push(videos, { src: v.src, poster: v.poster || "" });
    v.querySelectorAll("source").forEach((s) => push(videos, { src: s.src, poster: v.poster || "" }));
  });
  const audios = [];
  scope?.querySelectorAll('a[download]').forEach((a) => {
    const href = a.href || "";
    if (/\\.(mp4|webm|mov)(\\?|$)/i.test(href)) push(videos, { src: href, poster: "" });
    else if (/\\.(mp3|wav|ogg|m4a)(\\?|$)/i.test(href)) push(audios, { src: href });
  });
  scope?.querySelectorAll("audio").forEach((a) => {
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

// 此函数通过 CDP 在页面内执行，只读匹配 src 的当前回复，避免混入相邻轮次图片。
async function exportBlobInPage(src, kind, limit) {
  let blob;
  try {
    const response = await fetch(src);
    if (!response.ok) throw new Error("HTTP " + response.status);
    blob = await response.blob();
  } catch (err) {
    if (kind !== "image") throw err;
    // URL.revokeObjectURL 后，已经解码的 img 仍可绘制。无需再次加载同一失效 URL。
    const scope = Array.from(document.querySelectorAll("model-response")).at(-1);
    const img = Array.from(scope?.querySelectorAll("img") || []).find(node =>
      (node.currentSrc || node.src) === src && node.complete && node.naturalWidth && node.naturalHeight);
    if (!img) throw new Error("图片读取失败，当前回复没有对应的已解码图片：" + err.message);
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建图片导出画布");
    ctx.drawImage(img, 0, 0);
    blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  }
  if (!blob?.size) throw new Error("页面内导出的媒体为空");
  if (blob.size > limit) throw new Error("文件超过体积上限");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("读取媒体失败"));
    reader.readAsDataURL(blob);
  });
}

async function readLimitedBody(response, limit) {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel?.();
    throw new Error("文件超过体积上限");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.byteLength;
    if (size > limit) throw new Error("文件超过体积上限");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function downloadMediaAssets(cdp, { media, outputDir, prefix = "gemini", timeoutMs = 60000 } = {}) {
  const savedFiles = [], errors = [];
  if (!media) return { savedFiles, errors };
  const safeDir = assertSafeMediaDir(outputDir);
  fs.mkdirSync(safeDir, { recursive: true });
  outputDir = safeDir;

  const getCookiesFor = async (url) => {
    const cookies = await cdp.send("Network.getCookies", { urls: [url] }).catch(() => ({ cookies: [] }));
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
        if (src.startsWith("data:") || src.startsWith("blob:")) {
          const dataUrl = src.startsWith("data:") ? src : await cdp.evaluate(
            `(${exportBlobInPage.toString()})(${JSON.stringify(src)}, ${JSON.stringify(kind)}, ${limit})`,
            { awaitPromise: true, timeoutMs }
          );
          const header = /^data:([^;,]*)(?:;[^,]*)?;base64,/i.exec(dataUrl);
          if (!header) throw new Error("页面内导出失败，缺少 Base64 媒体内容");
          mime = header[1];
          if (dataUrl.length - header[0].length > Math.ceil(limit / 3) * 4) throw new Error("文件超过体积上限");
          buf = Buffer.from(dataUrl.slice(header[0].length), "base64");
        } else if (src.startsWith("https://")) {
          // 仅 Google 自家域名才附带 Cookie；第三方域名绝不附带
          let current = src;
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
              const resp = await fetch(current, { headers: hopHeaders, signal: ctrl.signal, redirect: "manual" });
              if ([301, 302, 303, 307, 308].includes(resp.status)) {
                await resp.body?.cancel?.();
                const loc = resp.headers.get("location");
                if (!loc) throw new Error(`HTTP ${resp.status} 缺少 Location`);
                if (hop === 3) throw new Error("重定向次数超过上限(3)");
                const next = new URL(loc, current);
                if (next.protocol !== "https:") throw new Error("媒体重定向仅支持 HTTPS");
                current = next.href;
                continue;
              }
              if (!resp.ok) {
                await resp.body?.cancel?.();
                throw new Error(`HTTP ${resp.status}`);
              }
              mime = resp.headers.get("content-type") || "";
              buf = await readLimitedBody(resp, limit);
              break;
            } finally { clearTimeout(timer); }
          }
        } else {
          throw new Error("不支持的媒体 URL 协议");
        }
        if (!buf?.length) throw new Error("媒体文件为空");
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
