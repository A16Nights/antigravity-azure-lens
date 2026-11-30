import fs from "node:fs";
import path from "node:path";

const CACHE_TTL_MS = 10 * 60 * 1000;
const ERR_CACHE_TTL_MS = 60 * 1000;
let cached = null;

function parseSemver(v) {
  const raw = String(v || "").trim().replace(/^v/i, "");
  const dashIdx = raw.indexOf("-");
  const core = dashIdx >= 0 ? raw.slice(0, dashIdx) : raw;
  const pre = dashIdx >= 0 ? raw.slice(dashIdx + 1).trim() : "";
  const parts = core.split(".").map((n) => {
    const num = Number.parseInt(n, 10);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  });
  return {
    nums: [parts[0] || 0, parts[1] || 0, parts[2] || 0],
    pre
  };
}

export function compareVersions(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

export function readPluginVersion(pluginRoot) {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(pluginRoot, "plugin.json"), "utf8"));
    return String(pj.version || "0.0.0").trim();
  } catch {
    return "0.0.0";
  }
}

async function fetchWithTimeout(url, options, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromReleasesApi(repo, currentVersion) {
  const res = await fetchWithTimeout(
    `https://api.github.com/repos/${repo}/releases?per_page=8`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `antigravity-azure-lens/${currentVersion}`
      }
    },
    6000
  );
  if (!res.ok) return null;
  const list = await res.json();
  if (!Array.isArray(list) || !list.length) return null;
  const valid = list.filter((r) => r && !r.draft && (r.tag_name || r.name));
  if (!valid.length) return null;
  valid.sort((a, b) => compareVersions(b.tag_name || b.name, a.tag_name || a.name));
  const best = valid[0];
  const tag = String(best.tag_name || best.name || currentVersion).trim();
  return {
    latestVersion: tag.replace(/^v/i, ""),
    releaseUrl: best.html_url || `https://github.com/${repo}/releases`,
    releaseName: best.name || tag,
    prerelease: Boolean(best.prerelease),
    publishedAt: best.published_at || ""
  };
}

async function fetchLatestViaRedirect(repo) {
  const res = await fetchWithTimeout(
    `https://github.com/${repo}/releases/latest`,
    {
      method: "HEAD",
      redirect: "follow",
      headers: { "User-Agent": "antigravity-azure-lens" }
    },
    5500
  );
  const finalUrl = res.url || "";
  const m = finalUrl.match(/\/releases\/tag\/([^/?#]+)/i);
  if (!m) return null;
  const tag = decodeURIComponent(m[1]).trim();
  return {
    latestVersion: tag.replace(/^v/i, ""),
    releaseUrl: finalUrl,
    releaseName: tag,
    prerelease: false,
    publishedAt: ""
  };
}

async function fetchLatestViaReleasesHtml(repo) {
  const res = await fetchWithTimeout(
    `https://github.com/${repo}/releases`,
    { headers: { "User-Agent": "antigravity-azure-lens" } },
    6000
  );
  if (!res.ok) return null;
  const html = await res.text();
  const re = new RegExp(`/${repo.replace("/", "\\/")}/releases/tag/(v?\\d+\\.\\d+\\.\\d+[^"'\\s<>]*)`, "ig");
  const tags = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    tags.push(decodeURIComponent(m[1]).trim());
  }
  if (!tags.length) return null;
  tags.sort((a, b) => compareVersions(b, a));
  const tag = tags[0];
  return {
    latestVersion: tag.replace(/^v/i, ""),
    releaseUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
    releaseName: tag,
    prerelease: false,
    publishedAt: ""
  };
}

export async function checkGithubUpdate({ pluginRoot, repo, force = false }) {
  const currentVersion = readPluginVersion(pluginRoot);
  const now = Date.now();
  if (!force && cached && cached.repo === repo) {
    const ttl = cached.data.ok ? CACHE_TTL_MS : ERR_CACHE_TTL_MS;
    if (now - cached.checkedAt < ttl) {
      return {
        ...cached.data,
        currentVersion,
        hasUpdate: cached.data.ok ? compareVersions(cached.data.latestVersion, currentVersion) > 0 : false,
        fromCache: true
      };
    }
  }

  try {
    let info = null;
    try { info = await fetchFromReleasesApi(repo, currentVersion); } catch {}
    if (!info) {
      try { info = await fetchLatestViaRedirect(repo); } catch {}
    }
    if (!info) {
      try { info = await fetchLatestViaReleasesHtml(repo); } catch {}
    }
    if (!info) {
      const failData = {
        ok: false,
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseUrl: `https://github.com/${repo}/releases`,
        error: "暂未能获取 GitHub Release 信息",
        checkedAt: now
      };
      cached = { repo, checkedAt: now, data: failData };
      return failData;
    }

    const hasUpdate = compareVersions(info.latestVersion, currentVersion) > 0;
    const data = {
      ok: true,
      currentVersion,
      latestVersion: info.latestVersion,
      hasUpdate,
      releaseUrl: info.releaseUrl,
      releaseName: info.releaseName,
      prerelease: Boolean(info.prerelease),
      publishedAt: info.publishedAt,
      message: hasUpdate
        ? `发现新版本 v${info.latestVersion}（当前 v${currentVersion}）`
        : `当前已是最新版本 v${currentVersion}`,
      checkedAt: now
    };
    cached = { repo, checkedAt: now, data };
    return data;
  } catch (err) {
    const failData = {
      ok: false,
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      releaseUrl: `https://github.com/${repo}/releases`,
      error: err?.name === "AbortError" ? "请求超时" : String(err?.message || err),
      checkedAt: now
    };
    cached = { repo, checkedAt: now, data: failData };
    return failData;
  }
}
