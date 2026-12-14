// 苍蓝星瞳 · 网页端 Gemini 云端历史会话模块（列出 / 匹配 / 读取）
const GEMINI_APP_URL = "https://gemini.google.com/app";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const VIS_CHECK_EXPR = `(() => {
  const visWithText = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 30 && r.height > 10 && String(el.innerText || "").trim().length > 0;
  };
  const direct = Array.from(document.querySelectorAll('[data-test-id="conversation"]')).filter(visWithText).length;
  const anchors = Array.from(document.querySelectorAll('conversations-list a[href*="/app/"]')).filter(visWithText).length;
  return { count: direct + anchors };
})()`;

const OPEN_SIDEBAR_EXPR = `(() => {
  const sels = [
    'button[data-test-id="side-nav-sparkle-button"]',
    'button[aria-label*="打开边栏"]', 'button[aria-label*="Open sidebar"]',
    'button[data-test-id="side-nav-menu-button"]',
    'button[aria-label*="主菜单"]', 'button[aria-label*="Main menu"]',
    'button[aria-label*="菜单"]', 'button[aria-label*="Menu"]'
  ];
  for (const sel of sels) {
    const btn = document.querySelector(sel);
    if (btn && btn.getBoundingClientRect().width > 0) { btn.click(); return true; }
  }
  return false;
})()`;

// 滚动侧栏会话列表到底部，返回滚动前的会话数量
const SCROLL_EXPR = `(() => {
  const count = () => document.querySelectorAll('[data-test-id="conversation"], conversations-list a[href*="/app/"]').length;
  const list = document.querySelector('conversations-list') || document.querySelector('[data-test-id="conversation"]')?.parentElement;
  const candidates = [];
  let node = list;
  while (node && node !== document.body) { candidates.push(node); node = node.parentElement; }
  for (const sel of ['side-navigation-content', 'mat-sidenav', 'infinite-scroller']) {
    document.querySelectorAll(sel).forEach((el) => candidates.push(el));
  }
  let target = null;
  for (const el of candidates) {
    if (!el) continue;
    const st = getComputedStyle(el);
    if (/auto|scroll/i.test(st.overflowY || "") && el.scrollHeight > el.clientHeight + 4) { target = el; break; }
  }
  const before = count();
  if (target) { target.scrollTop = target.scrollHeight; }
  else { window.scrollTo(0, document.body.scrollHeight); }
  return { count: before, scrolled: !!target };
})()`;

const EXTRACT_LIST_EXPR = `(() => {
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const out = [];
  const seen = new Set();
  const push = (item) => {
    if (!item || !item.title) return;
    const key = item.url || ("t:" + item.title.toLowerCase());
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };
  const toUrl = (raw) => {
    if (!raw) return "";
    try {
      if (/^https?:\\/\\//i.test(raw)) return raw;
      return new URL(raw, location.origin).href;
    } catch { return ""; }
  };
  const idFromUrl = (u) => {
    const m = String(u || "").match(/\\/app\\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : "";
  };
  // 1) a[href*="/app/"]
  document.querySelectorAll('conversations-list a[href*="/app/"]').forEach((a) => {
    const url = toUrl(a.getAttribute("href"));
    const cid = a.getAttribute("data-conversation-id") || idFromUrl(url);
    push({
      title: clean(a.textContent),
      url,
      id: cid ? cid.replace(/^c_/, "") : "",
      pinned: !!a.closest('[data-test-id="pinned"], .pinned, [aria-label*="置顶"], [aria-label*="Pinned"]'),
      active: a.getAttribute("aria-current") === "page" || a.classList.contains("active") || !!a.querySelector('.active')
    });
  });
  // 2) [data-test-id="conversation"]
  document.querySelectorAll('[data-test-id="conversation"]').forEach((el) => {
    const a = el.matches('a[href*="/app/"]') ? el : el.querySelector('a[href*="/app/"]');
    let url = a ? toUrl(a.getAttribute("href")) : "";
    const cid = el.getAttribute("data-conversation-id") || (a && a.getAttribute("data-conversation-id")) || "";
    if (!url && cid) url = GEM_URL_PREFIX + cid.replace(/^c_/, "");
    push({
      title: clean((el.querySelector(".conversation-title, .gds-label-l, a") || el).innerText || (el.querySelector(".conversation-title, .gds-label-l, a") || el).textContent),
      url,
      id: cid ? cid.replace(/^c_/, "") : idFromUrl(url),
      pinned: Boolean(el.querySelector('[fonticon="push_pin"], [data-mat-icon-name="push_pin"], .pin-icon')) || /pinned|置顶/i.test(el.getAttribute("data-test-id") || "") || /置顶|pinned/i.test(el.getAttribute("aria-label") || ""),
      active: el.getAttribute("aria-current") === "page" || el.classList.contains("active")
    });
  });
  return out;
})()`.replace("GEM_URL_PREFIX", JSON.stringify(GEMINI_APP_URL + "/"));

// DOM -> 高保真 Markdown（参考 chat-bridge.mjs SNAPSHOT_EXPR 思路）
const HTML_TO_MD_FUNC = `
function toMarkdown(node) {
  const parts = [];
  const walk = (n) => {
    if (!n) return;
    if (n.nodeType === 3) { parts.push(n.nodeValue.replace(/\\u200b/g, "")); return; }
    if (n.nodeType !== 1) return;
    const tag = (n.tagName || "").toLowerCase();
    if (/^(script|style|button|svg)$/.test(tag)) return;
    if (tag === "pre") {
      const codeEl = n.querySelector("code");
      const lang = (codeEl?.className || "").match(/language-([\\w-]+)/)?.[1] || "";
      parts.push("\\n\`\`\`" + lang + "\\n" + (n.innerText || "") + "\\n\`\`\`\\n");
      return;
    }
    if (tag === "code") { parts.push("\`" + (n.innerText || "") + "\`"); return; }
    if (tag === "a") {
      const href = n.getAttribute("href") || "";
      const t = (n.innerText || "").trim();
      parts.push(href && t ? "[" + t + "](" + href + ")" : t);
      return;
    }
    if (tag === "img") {
      const alt = n.getAttribute("alt") || "";
      if (alt && !/@/.test(alt) && !/avatar/i.test(n.className || "")) parts.push("![" + alt + "](" + (n.getAttribute("src") || "") + ")");
      return;
    }
    if (/^h[1-6]$/.test(tag)) { parts.push("\\n" + "#".repeat(Number(tag[1])) + " " + (n.innerText || "").trim() + "\\n\\n"); return; }
    if (tag === "li") { parts.push("\\n- "); (n.childNodes.forEach(walk)); return; }
    if (tag === "br") { parts.push("\\n"); return; }
    if (/^(p|div|tr|blockquote|table|ul|ol)$/.test(tag)) { (n.childNodes.forEach(walk)); parts.push("\\n"); return; }
    n.childNodes.forEach(walk);
  };
  walk(node);
  return parts.join("").replace(/\\n{3,}/g, "\\n\\n").trim();
}
`;

const READ_MESSAGES_EXPR = `(() => {
  ${HTML_TO_MD_FUNC}
  const nodes = Array.from(document.querySelectorAll('user-query, model-response'));
  const messages = [];
  nodes.forEach((n, i) => {
    const role = n.tagName.toLowerCase() === "user-query" ? "user" : "model";
    const content = n.querySelector('.query-text, .markdown, message-content, .model-response-text') || n;
    const sources = Array.from(n.querySelectorAll('a[href^="http"]')).map((a) => a.href).filter(Boolean);
    const images = Array.from(n.querySelectorAll('img')).filter((img) => {
      const alt = img.getAttribute("alt") || "";
      const cls = String(img.className || "");
      const src = img.currentSrc || img.src || "";
      return !/@/.test(alt) && !/avatar|user-image/i.test(cls) && /^(?:https?|blob):/i.test(src)
        && !src.includes("gstatic.com/lamda/images/gemini_sparkle") && !src.includes("gstatic.com/gb/images/ring/");
    }).map((img) => img.currentSrc || img.src);
    messages.push({ index: i, role, text: toMarkdown(content), sources, images });
  });
  let title = "";
  const active = document.querySelector('[data-test-id="conversation"].active, conversations-list a[aria-current="page"], conversations-list a.active');
  if (active) title = active.textContent.replace(/\\s+/g, " ").trim();
  if (!title) title = (document.title || "").replace(/\\s*-\\s*Google Gemini$/i, "").trim();
  const isEmpty = !document.querySelector('user-query, model-response') &&
    !!document.querySelector('rich-textarea [contenteditable="true"], div.ql-editor[contenteditable="true"]');
  return { title, url: location.href, messages, isEmpty };
})()`;

export async function ensureSidebarOpen(cdp) {
  const check = await cdp.evaluate(VIS_CHECK_EXPR).catch(() => ({ count: 0 }));
  if (Number(check?.count) > 0) return { opened: false, visibleCount: Number(check.count) };
  let clicked = false;
  for (let i = 0; i < 6 && !clicked; i++) {
    clicked = await cdp.evaluate(OPEN_SIDEBAR_EXPR).catch(() => false);
    if (!clicked) await sleep(400);
  }
  let again = { count: 0 };
  for (let i = 0; i < 8; i++) {
    await sleep(450);
    again = await cdp.evaluate(VIS_CHECK_EXPR).catch(() => ({ count: 0 }));
    if (Number(again?.count) > 0) break;
  }
  return { opened: true, visibleCount: Number(again?.count) || 0 };
}

function normalizeQuery(q) {
  return String(q || "").trim().toLowerCase();
}

function scoreMatch(title, nq) {
  const t = String(title || "").trim().toLowerCase();
  if (!nq) return 1;
  if (t === nq) return 4;
  if (t.startsWith(nq)) return 3;
  if (t.includes(nq)) return 2;
  const tokens = nq.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((tk) => t.includes(tk))) return 2;
  return 0;
}

export function matchConversationByTitle(conversations, query) {
  const list = Array.isArray(conversations) ? conversations : [];
  const nq = normalizeQuery(query);
  const candidates = [];
  for (const conv of list) {
    const s = scoreMatch(conv?.title, nq);
    if (s > 0) candidates.push({ conv, score: s, len: String(conv.title || "").length, pinned: !!conv.pinned });
  }
  candidates.sort((a, b) => b.score - a.score || Number(b.pinned) - Number(a.pinned) || a.len - b.len);
  return { match: candidates[0]?.conv || null, candidates: candidates.map((c) => c.conv) };
}

export async function listWebConversations(cdp, { query = "", limit = 100, scrollAll = true, maxScrollRounds = 12 } = {}) {
  await ensureSidebarOpen(cdp);
  let count = 0;
  let stagnant = 0;
  const maxLimit = Math.max(1, Number(limit) || 100);
  if (scrollAll !== false) {
    for (let round = 0; round < Math.max(1, Number(maxScrollRounds) || 12); round++) {
      const r = await cdp.evaluate(SCROLL_EXPR).catch(() => null);
      if (!r) break;
      if (Number(r.count) === count) stagnant++; else stagnant = 0;
      count = Number(r.count) || count;
      await sleep(650);
      if (stagnant >= 2 || count >= maxLimit) break;
    }
  }
  let items = await cdp.evaluate(EXTRACT_LIST_EXPR).catch(() => []);
  if (!Array.isArray(items)) items = [];
  const seen = new Set();
  const all = [];
  for (const it of items) {
    const key = (it.url || "").toLowerCase() || ("t:" + String(it.title || "").toLowerCase());
    if (seen.has(key)) continue;
    seen.add(key);
    all.push(it);
  }
  const nq = normalizeQuery(query);
  let result = all;
  if (nq) {
    result = all
      .map((conv) => ({ conv, s: scoreMatch(conv.title, nq), p: !!conv.pinned }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || Number(b.p) - Number(a.p))
      .map((x) => x.conv);
  }
  const conversations = result.slice(0, maxLimit).map((c, i) => ({
    index: i + 1, title: c.title, url: c.url, id: c.id, pinned: !!c.pinned, active: !!c.active
  }));
  return { ok: true, total: all.length, matched: conversations.length, conversations };
}

// 按隐私关键词过滤云端历史会话（命中任意非空关键词（忽略大小写）即隐藏）
export function filterHiddenConversations(conversations, hiddenKeywords = []) {
  const list = Array.isArray(conversations) ? conversations : [];
  const keys = (Array.isArray(hiddenKeywords) ? hiddenKeywords : [])
    .map((k) => String(k ?? "").trim().toLowerCase())
    .filter(Boolean);
  if (!keys.length) return list;
  return list.filter((conv) => {
    const title = String(conv?.title ?? "").toLowerCase();
    return !keys.some((k) => title.includes(k));
  });
}

export async function readWebConversationMessages(cdp, { maxMessages = 30 } = {}) {
  const deadline = Date.now() + 12000;
  let snap = null;
  while (Date.now() < deadline) {
    snap = await cdp.evaluate(READ_MESSAGES_EXPR).catch(() => null);
    if (snap && (snap.messages?.length || snap.isEmpty)) break;
    await sleep(500);
  }
  snap = snap || { title: "", url: "", messages: [], isEmpty: true };
  const all = Array.isArray(snap.messages) ? snap.messages : [];
  const max = Math.max(1, Number(maxMessages) || 30);
  const truncated = all.length > max;
  const messages = (truncated ? all.slice(-max) : all).map((m, i) => ({
    index: truncated ? all.length - max + i + 1 : i + 1,
    role: m.role === "user" ? "user" : "model",
    text: m.text || "", sources: m.sources || [], images: m.images || []
  }));
  return {
    ok: true, title: snap.title || "", url: snap.url || "",
    totalMessages: all.length, returnedMessages: messages.length, truncated, messages
  };
}
