// 1:1 复刻 Gemini 宽屏右侧分栏 / 窄屏全屏覆层 文件与引用预览抽屉
window.GemPreview = (() => {
  let activeItem = null;
  let apiFn = null;
  let getAccountFn = null;
  let proxyImgFn = null;
  let toastFn = null;

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function init({ api, getAccount, proxyImg, toast }) {
    apiFn = api;
    getAccountFn = getAccount;
    proxyImgFn = proxyImg;
    toastFn = toast;

    const btnClose = document.getElementById("btnPreviewClose");
    const btnMore = document.getElementById("btnPreviewMore");
    const moreMenu = document.getElementById("previewMoreMenu");

    btnClose?.addEventListener("click", close);
    btnMore?.addEventListener("click", (e) => {
      e.stopPropagation();
      moreMenu?.classList.toggle("hidden");
    });

    moreMenu?.addEventListener("click", async (e) => {
      const opt = e.target.closest("[data-pact]");
      if (!opt || !activeItem) return;
      moreMenu.classList.add("hidden");
      const act = opt.dataset.pact;
      if (act === "download" && activeItem.imageUrl) {
        const a = document.createElement("a");
        a.href = proxyImgFn ? proxyImgFn(activeItem.imageUrl) : activeItem.imageUrl;
        a.download = activeItem.name || "gemini-image.png";
        a.click();
      } else if (act === "copy" && activeItem.content) {
        navigator.clipboard?.writeText(activeItem.content).then(() => toastFn?.("已复制预览文本"));
      } else if (act === "open_web") {
        try {
          await apiFn("/api/accounts/open-login", { method: "POST", body: { id: getAccountFn() } });
          toastFn?.("已在真实浏览器窗口打开");
        } catch (err) {
          toastFn?.(err.message);
        }
      }
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".gm-preview-more-wrap")) {
        moreMenu?.classList.add("hidden");
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && activeItem) close();
    });
  }

  function renderHeader(name, ext) {
    const titleEl = document.getElementById("previewFileName");
    const icoEl = document.getElementById("previewFileIcon");
    if (titleEl) titleEl.textContent = name || "文件预览";
    if (icoEl) icoEl.innerHTML = window.GemIcons ? window.GemIcons.fileBadge(ext, 18) : "";
  }

  function showPane() {
    const ws = document.getElementById("chatWorkspace");
    const pane = document.getElementById("gemPreviewPane");
    if (pane) pane.classList.remove("hidden");
    if (ws) ws.classList.add("has-preview");
  }

  function close() {
    activeItem = null;
    const ws = document.getElementById("chatWorkspace");
    const pane = document.getElementById("gemPreviewPane");
    const menu = document.getElementById("previewMoreMenu");
    if (pane) pane.classList.add("hidden");
    if (ws) ws.classList.remove("has-preview");
    if (menu) menu.classList.add("hidden");
  }

  function openDirectImage({ name = "图片预览", ext = "JPG", src = "" }) {
    activeItem = { name, ext, imageUrl: src, content: "" };
    renderHeader(name, ext);
    showPane();
    const body = document.getElementById("previewBody");
    const foot = document.getElementById("previewNotice");
    if (foot) foot.classList.add("hidden");
    if (body) {
      const url = proxyImgFn ? proxyImgFn(src) : src;
      body.innerHTML = `<div class="gm-preview-img-stage"><img src="${esc(url)}" alt="${esc(name)}" /></div>`;
    }
  }

  async function openReference({ name = "", ext = "FILE", userIndex = -1, fallbackImageSrc = "" }) {
    const cleanExt = ext || (name.includes(".") ? name.split(".").pop().toUpperCase() : "FILE");
    activeItem = { name, ext: cleanExt, imageUrl: fallbackImageSrc, content: "" };
    renderHeader(name, cleanExt);
    showPane();

    const body = document.getElementById("previewBody");
    const foot = document.getElementById("previewNotice");
    if (foot) foot.classList.add("hidden");

    if (fallbackImageSrc && /^(JPG|JPEG|PNG|GIF|WEBP|BMP)$/i.test(cleanExt)) {
      const url = proxyImgFn ? proxyImgFn(fallbackImageSrc) : fallbackImageSrc;
      if (body) {
        body.innerHTML = `<div class="gm-preview-img-stage"><img src="${esc(url)}" alt="${esc(name)}" /></div>`;
      }
      return;
    }

    if (body) {
      body.innerHTML = `<div class="gm-preview-loading"><span class="gm-spinner"></span><span>正在加载预览...</span></div>`;
    }

    try {
      const d = await apiFn("/api/chat/preview-file", {
        method: "POST",
        body: { account: getAccountFn(), name, userIndex }
      });
      if (!activeItem || activeItem.name !== name) return;
      if (d.imageUrl) {
        activeItem.imageUrl = d.imageUrl;
        const url = proxyImgFn ? proxyImgFn(d.imageUrl) : d.imageUrl;
        if (body) body.innerHTML = `<div class="gm-preview-img-stage"><img src="${esc(url)}" alt="${esc(name)}" /></div>`;
        return;
      }
      if (d.content) {
        activeItem.content = d.content;
        if (body) body.innerHTML = `<pre class="gm-preview-text">${esc(d.content)}</pre>`;
        return;
      }
      // 还原图 3 原生「无法预览」底部深灰圆角浮卡
      if (body) body.innerHTML = `<div class="gm-preview-empty"></div>`;
      if (foot) {
        foot.textContent = "无法预览";
        foot.classList.remove("hidden");
      }
    } catch {
      if (body) body.innerHTML = `<div class="gm-preview-empty"></div>`;
      if (foot) {
        foot.textContent = "无法预览";
        foot.classList.remove("hidden");
      }
    }
  }

  return { init, openDirectImage, openReference, close };
})();
