// Gemini 网页端工具（+ 上传和工具菜单）激活与发现模块
export const GEMINI_TOOL_MODES = [
  "default", "image", "google_search", "video", "music", "canvas", "deep_research", "guided_learning"
];

export const TOOL_MODE_SPECS = {
  default: { label: "常规模式", isSubTool: false, pattern: null },
  image: { label: "制作图片", isSubTool: false, pattern: /制作图片|生成图片|create images?|generate images?|imagen/i },
  google_search: { label: "在 Google 上搜索", isSubTool: false, pattern: /在\s*google\s*上搜索|search\s+google|google\s+search/i },
  video: { label: "制作视频", isSubTool: true, pattern: /制作视频|生成视频|create videos?|generate videos?|veo/i },
  music: { label: "制作音乐", isSubTool: true, pattern: /制作音乐|生成音乐|create music|generate music|lyria/i },
  canvas: { label: "Canvas", isSubTool: true, pattern: /\bcanvas\b|画布/i },
  deep_research: { label: "Deep Research", isSubTool: true, pattern: /deep\s*research|深度研究/i },
  guided_learning: { label: "学习辅导", isSubTool: true, pattern: /学习辅导|引导式学习|guided\s*learning/i }
};

const ALIASES = {
  create_image: "image", draw: "image", imagen: "image", image: "image", 图片: "image", 画图: "image",
  search: "google_search", google_search: "google_search", google: "google_search", web_search: "google_search",
  veo: "video", video: "video", 视频: "video",
  lyria: "music", audio: "music", music: "music", 音乐: "music",
  canvas: "canvas", 画布: "canvas",
  deep_research: "deep_research", research: "deep_research", deepresearch: "deep_research", 深度研究: "deep_research",
  guided_learning: "guided_learning", learning: "guided_learning", guidedlearning: "guided_learning", 学习辅导: "guided_learning",
  default: "default", none: "default", "": "default"
};

export function normalizeToolMode(mode, tool) {
  const raw = String(mode || "").trim().toLowerCase();
  const customTool = String(tool || "").trim();
  let resolved = "default";
  if (raw && TOOL_MODE_SPECS[raw]) {
    resolved = raw;
  } else if (Object.prototype.hasOwnProperty.call(ALIASES, raw)) {
    resolved = ALIASES[raw] || "default";
  }
  // 传入了自定义工具名时优先按该名称在 + 菜单中匹配激活（对齐 schema 说明）
  if (customTool) return { mode: "default", customTool };
  return {
    mode: resolved,
    customTool: resolved === "default" ? customTool : ""
  };
}

export function requiresChatWorkMode(mode, tool) {
  const { mode: norm, customTool } = normalizeToolMode(mode, tool);
  return norm !== "default" || Boolean(customTool);
}

const OVERLAY_ITEM_SEL = [
  ".cdk-overlay-pane gem-menu-item",
  '.cdk-overlay-pane [role="menuitem"]',
  '.cdk-overlay-pane [role="menuitemcheckbox"]',
  '.cdk-overlay-pane [role="menuitemradio"]',
  ".cdk-overlay-pane button"
].join(", ");

const PLUS_BTN_JS = `
const plusBtn = Array.from(document.querySelectorAll('button')).find((b) => {
  const r = b.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const t = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "") + " " + (b.getAttribute("data-test-id") || "")).toLowerCase();
  return /上传和工具|upload.*tool|add files and/i.test(t);
}) || Array.from(document.querySelectorAll('button')).find((b) => {
  const r = b.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const t = ((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")).trim().toLowerCase();
  return /^(tools|工具)$/.test(t);
});`;

function buildClickVisibleItemJS(patternSource, flags = "i") {
  return `(() => {
    const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const txt = (el) => ((el.innerText || el.textContent || "") + " " + (el.getAttribute("aria-label") || "")).replace(/\\s+/g, " ").trim();
    const re = new RegExp(${JSON.stringify(patternSource)}, ${JSON.stringify(flags)});
    const items = Array.from(document.querySelectorAll(${JSON.stringify(OVERLAY_ITEM_SEL)})).filter(vis);
    const hit = items.find((el) => re.test(txt(el)) || re.test((el.innerText || "").trim()));
    if (!hit) return { ok: false, status: "not_found" };
    if (hit.getAttribute("aria-checked") === "true") {
      return { ok: true, status: "already_checked", text: (hit.innerText || "").trim() };
    }
    hit.click();
    return { ok: true, status: "clicked", text: (hit.innerText || "").trim() };
  })()`;
}

async function sendKey(cdp, key, code, keyCode) {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode }).catch(() => {});
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode }).catch(() => {});
}

async function closeOverlays(cdp) {
  await sendKey(cdp, "Escape", "Escape", 27);
  await cdp.evaluate(`(() => {
    document.querySelectorAll('.cdk-overlay-backdrop').forEach((b) => b.click());
  })()`, { awaitPromise: false, timeoutMs: 2000 }).catch(() => {});
}

export async function activateGeminiWebTool(cdp, { mode = "default", tool = "" } = {}) {
  const warnings = [];
  const norm = normalizeToolMode(mode, tool);
  if (norm.mode === "default" && !norm.customTool) {
    return { ok: true, activated: false, toolLabel: "", method: "none", warnings };
  }
  const spec = norm.customTool ? null : TOOL_MODE_SPECS[norm.mode];
  const pattern = norm.customTool
    ? norm.customTool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    : (spec?.pattern ? spec.pattern.source : "");
  const label = norm.customTool || spec?.label || norm.customTool;

  await closeOverlays(cdp);
  await new Promise((r) => setTimeout(r, 150));

  // 1. 打开「上传和工具 (+)」菜单
  const openedPlus = await cdp.evaluate(`(() => {
    ${PLUS_BTN_JS}
    if (!plusBtn) return false;
    plusBtn.click();
    return true;
  })()`, { awaitPromise: false, timeoutMs: 4000 }).catch(() => false);

  if (!openedPlus) {
    warnings.push(`未能在当前页面找到「上传和工具」按钮，无法开启「${label}」，已按常规模式继续`);
    return { ok: false, activated: false, toolLabel: label, method: "plus_not_found", warnings };
  }
  await new Promise((r) => setTimeout(r, 550));

  // 2. 先在一级菜单查找并点击目标工具
  const primaryRes = await cdp.evaluate(buildClickVisibleItemJS(pattern), { awaitPromise: false, timeoutMs: 4000 }).catch(() => null);
  if (primaryRes?.ok) {
    await new Promise((r) => setTimeout(r, 250));
    await closeOverlays(cdp);
    return {
      ok: true,
      activated: true,
      alreadyChecked: primaryRes.status === "already_checked",
      toolLabel: primaryRes.text || label,
      method: "primary",
      warnings
    };
  }

  // 3. 一级未命中：聚焦并展开「更多工具 / More tools」二级菜单（含 ArrowRight 键盘展开）
  const focusedMore = await cdp.evaluate(`(() => {
    const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const txt = (el) => ((el.innerText || el.textContent || "") + " " + (el.getAttribute("aria-label") || "")).replace(/\\s+/g, " ").trim();
    const more = Array.from(document.querySelectorAll('.cdk-overlay-pane gem-menu-item, .cdk-overlay-pane [role="menuitem"]'))
      .filter(vis)
      .find((el) => /更多工具|more tools/i.test(txt(el)));
    if (!more) return false;
    more.focus();
    const inner = more.querySelector('gem-menu-item-content, button, span') || more;
    inner.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
    inner.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    inner.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    inner.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    inner.click();
    return true;
  })()`, { awaitPromise: false, timeoutMs: 4000 }).catch(() => false);

  if (focusedMore) {
    await new Promise((r) => setTimeout(r, 350));
    await sendKey(cdp, "ArrowRight", "ArrowRight", 39);
    await new Promise((r) => setTimeout(r, 550));

    const subRes = await cdp.evaluate(buildClickVisibleItemJS(pattern), { awaitPromise: false, timeoutMs: 4000 }).catch(() => null);
    if (subRes?.ok) {
      await new Promise((r) => setTimeout(r, 250));
      await closeOverlays(cdp);
      return {
        ok: true,
        activated: true,
        alreadyChecked: subRes.status === "already_checked",
        toolLabel: subRes.text || label,
        method: "submenu",
        warnings
      };
    }
  }

  warnings.push(`未能在当前页面找到工具「${label}」，已按常规模式继续`);
  await closeOverlays(cdp);
  return { ok: false, activated: false, toolLabel: label, method: "fallback", warnings };
}

export async function discoverGeminiWebTools(cdp) {
  await closeOverlays(cdp);
  const openedPlus = await cdp.evaluate(`(() => {
    ${PLUS_BTN_JS}
    if (!plusBtn) return false;
    plusBtn.click();
    return true;
  })()`, { awaitPromise: false, timeoutMs: 4000 }).catch(() => false);

  if (!openedPlus) {
    return { ok: false, items: [], reason: "plus_button_not_found" };
  }
  await new Promise((r) => setTimeout(r, 550));

  const readItemsJs = `(() => {
    const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    return Array.from(document.querySelectorAll('.cdk-overlay-pane gem-menu-item, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemcheckbox"], .cdk-overlay-pane [role="menuitemradio"]'))
      .filter(vis)
      .map((el) => ({
        text: (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim(),
        role: el.getAttribute("role") || "",
        checked: el.getAttribute("aria-checked") === "true",
        disabled: el.getAttribute("aria-disabled") === "true" || el.disabled === true,
        submenu: el.getAttribute("aria-haspopup") === "menu"
      }))
      .filter((x) => x.text);
  })()`;

  const items = await cdp.evaluate(readItemsJs, { awaitPromise: false, timeoutMs: 4000 }).catch(() => []);
  const list = Array.isArray(items) ? [...items] : [];

  const focusedMore = await cdp.evaluate(`(() => {
    const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const more = Array.from(document.querySelectorAll('.cdk-overlay-pane gem-menu-item, .cdk-overlay-pane [role="menuitem"]'))
      .filter(vis)
      .find((el) => /更多工具|more tools/i.test((el.innerText || "").trim()));
    if (!more) return false;
    more.focus();
    const inner = more.querySelector('gem-menu-item-content, button, span') || more;
    inner.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
    inner.click();
    return true;
  })()`, { awaitPromise: false, timeoutMs: 4000 }).catch(() => false);

  if (focusedMore) {
    await new Promise((r) => setTimeout(r, 350));
    await sendKey(cdp, "ArrowRight", "ArrowRight", 39);
    await new Promise((r) => setTimeout(r, 550));
    const subItems = await cdp.evaluate(readItemsJs, { awaitPromise: false, timeoutMs: 4000 }).catch(() => []);
    if (Array.isArray(subItems)) {
      for (const it of subItems) {
        if (!list.some((x) => x.text === it.text)) {
          list.push({ ...it, fromSubmenu: true });
        }
      }
    }
  }

  await closeOverlays(cdp);
  return { ok: true, items: list };
}
