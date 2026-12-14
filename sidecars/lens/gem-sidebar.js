// 1:1 复刻 Gemini 双态左侧边栏（收起：56px 极简图标窄轨；展开：260px 完整导航与历史栏；全部功能优先内部弹窗打开）
window.GemSidebar = (() => {
  let apiFn = null;
  let getAccountFn = null;
  let onOpenConvFn = null;
  let onNewChatFn = null;
  let onRefreshFn = null;
  let onSwitchSuiteTabFn = null;
  let toastFn = null;
  let currentFilter = "all";
  let allConvs = [];
  let notebooks = [];
  let searchMode = false;
  let searchResults = null;
  let moreExpanded = false;
  let nbCollapsed = false;
  let allCollapsed = false;
  let isExpanded = window.innerWidth >= 920;

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function init(opts) {
    apiFn = opts.api;
    getAccountFn = opts.getAccount;
    onOpenConvFn = opts.onOpenConv;
    onNewChatFn = opts.onNewChat;
    onRefreshFn = opts.onRefresh;
    onSwitchSuiteTabFn = opts.onSwitchSuiteTab;
    toastFn = opts.toast;

    applyExpandState(isExpanded);
    bindEvents();
  }

  function applyExpandState(expanded) {
    isExpanded = Boolean(expanded);
    const ws = document.getElementById("chatWorkspace");
    const backdrop = document.getElementById("sideBackdrop");
    const isNarrow = window.innerWidth < 920;
    ws?.classList.toggle("side-expanded", isExpanded);
    ws?.classList.toggle("side-collapsed", !isExpanded);
    if (backdrop) {
      backdrop.classList.toggle("hidden", !(isExpanded && isNarrow));
    }
  }

  function setData({ conversations = [], notebooks: nbs = [], profile = {}, isNewChat = false }) {
    if (Array.isArray(conversations)) allConvs = conversations;
    if (Array.isArray(nbs)) notebooks = nbs;
    document.getElementById("btnSideNewChat")?.classList.toggle("active", Boolean(isNewChat));
    document.getElementById("btnRailNewChat")?.classList.toggle("active", Boolean(isNewChat));
    renderNotebooks();
    renderConversations();
    if (profile && (profile.name || profile.avatarUrl || profile.tier !== undefined)) {
      renderAccountFooter(profile);
    }
  }

  function renderAccountFooter(p = {}) {
    const nameEl = document.getElementById("sideAccountName");
    const tierEl = document.getElementById("sideAccountTier");
    const avFull = document.getElementById("sideAccountAvatar");
    const avRail = document.getElementById("railAccountAvatar");
    if (nameEl && p.name) nameEl.textContent = p.name;
    if (tierEl) {
      tierEl.textContent = p.tier || "";
      tierEl.classList.toggle("hidden", !p.tier);
    }
    const avHtml = (p.avatarUrl && window.__lensProxyImg)
      ? `<img src="${esc(window.__lensProxyImg(p.avatarUrl))}" alt="" />`
      : `<span class="gm-avatar-fallback">${esc((p.name || "G").trim().slice(0, 1).toUpperCase())}</span>`;
    if (avFull) avFull.innerHTML = avHtml;
    if (avRail) avRail.innerHTML = avHtml;
  }

  function renderNotebooks() {
    const list = document.getElementById("sideNotebooksList");
    if (!list) return;
    list.classList.toggle("hidden", nbCollapsed);
    const plusIco = window.GemIcons.get("add");
    const nbIco = window.GemIcons.get("notebook");
    const itemsHtml = notebooks.map((nb) => `
      <button type="button" class="gm-nav-row" data-open-conv-url="${esc(nb.url)}" title="${esc(nb.title)}">
        ${nbIco}<span class="gm-nav-txt">${esc(nb.title)}</span>
      </button>
    `).join("");
    list.innerHTML = `
      <button type="button" class="gm-nav-row" data-open-panel="notebooks_create">
        ${plusIco}<span class="gm-nav-txt">新建笔记本</span>
      </button>
      ${itemsHtml}
    `;
  }

  function renderConversations() {
    const list = document.getElementById("sideConvList");
    if (!list) return;
    list.classList.toggle("hidden", allCollapsed);
    const q = (document.getElementById("sideSearchInput")?.value || "").trim().toLowerCase();
    let src = searchResults !== null ? searchResults : allConvs;
    if (q && searchResults === null) {
      src = src.filter((c) => (c.title || "").toLowerCase().includes(q));
    }
    if (!src.length) {
      list.innerHTML = `<div class="gm-side-empty">${q ? "未找到匹配的对话" : "暂无历史对话"}</div>`;
      return;
    }
    const moreIco = window.GemIcons.get("moreVert");
    const pinIco = window.GemIcons.get("pin");
    list.innerHTML = src.map((c, idx) => `
      <div class="gm-conv-row ${c.active ? "active" : ""}" data-conv-idx="${c.index ?? idx}" data-conv-url="${esc(c.url || "")}" data-conv-title="${esc(c.title || "")}">
        <button type="button" class="gm-conv-btn" title="${esc(c.title)}">
          ${c.pinned ? `<span class="gm-pin-mark">${pinIco}</span>` : ""}
          <span class="gm-conv-title">${esc(c.title)}</span>
        </button>
        <button type="button" class="gm-conv-more" data-conv-menu-btn="${idx}" title="更多选项">${moreIco}</button>
      </div>
    `).join("");
  }

  function showConvPopover(anchorBtn, conv) {
    const pop = document.getElementById("sideConvPopover");
    if (!pop) return;
    const I = window.GemIcons;
    pop.innerHTML = `
      <button type="button" class="gm-pop-item" data-cact="share">${I.get("share")}<span>分享对话内容</span></button>
      <button type="button" class="gm-pop-item" data-cact="pin">${I.get("pin")}<span>${conv.pinned ? "取消固定" : "固定"}</span></button>
      <button type="button" class="gm-pop-item" data-cact="rename">${I.get("edit")}<span>重命名</span></button>
      <button type="button" class="gm-pop-item" data-cact="unread">${I.get("unread")}<span>标记为未读</span></button>
      <div class="gm-pop-sep"></div>
      <button type="button" class="gm-pop-item danger" data-cact="delete">${I.get("trash")}<span>删除</span></button>
    `;
    pop.dataset.url = conv.url || "";
    pop.dataset.title = conv.title || "";
    const rect = anchorBtn.getBoundingClientRect();
    pop.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 230)}px`;
    pop.style.left = `${Math.min(rect.left, window.innerWidth - 210)}px`;
    pop.classList.remove("hidden");
  }

  function openSearchInExpanded() {
    applyExpandState(true);
    searchMode = true;
    document.getElementById("sideSearchWrap")?.classList.remove("hidden");
    setTimeout(() => document.getElementById("sideSearchInput")?.focus(), 40);
  }

  function bindEvents() {
    const sidebar = document.getElementById("gemSidebar");
    const backdrop = document.getElementById("sideBackdrop");
    const searchWrap = document.getElementById("sideSearchWrap");
    const searchInput = document.getElementById("sideSearchInput");
    const filterMenu = document.getElementById("sideFilterMenu");
    const settingsMenu = document.getElementById("sideSettingsMenu");
    const convPop = document.getElementById("sideConvPopover");

    window.__toggleGemSidebar = (force) => applyExpandState(typeof force === "boolean" ? force : !isExpanded);

    // 窄轨顶部四角星：展开侧栏；展开态右上 ◫：收起为窄轨
    document.getElementById("btnRailExpand")?.addEventListener("click", () => applyExpandState(true));
    document.getElementById("btnSideCollapse")?.addEventListener("click", () => applyExpandState(false));
    backdrop?.addEventListener("click", () => applyExpandState(false));

    // 窄轨与展开态的新对话 / 搜索 / 设置 / 头像
    const triggerNewChat = () => {
      onNewChatFn?.();
      if (window.innerWidth < 920) applyExpandState(false);
    };
    document.getElementById("btnSideNewChat")?.addEventListener("click", triggerNewChat);
    document.getElementById("btnRailNewChat")?.addEventListener("click", triggerNewChat);

    document.getElementById("btnRailSearch")?.addEventListener("click", openSearchInExpanded);
    document.getElementById("btnSideSearch")?.addEventListener("click", () => {
      searchMode = !searchMode;
      searchWrap?.classList.toggle("hidden", !searchMode);
      if (searchMode) searchInput?.focus();
      else {
        if (searchInput) searchInput.value = "";
        searchResults = null;
        renderConversations();
      }
    });

    searchInput?.addEventListener("input", () => { searchResults = null; renderConversations(); });
    searchInput?.addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const q = searchInput.value.trim();
        if (!q) { searchResults = null; renderConversations(); return; }
        toastFn?.("正在搜索 Gemini 历史对话...");
        try {
          const d = await apiFn("/api/chat/search", { method: "POST", body: { account: getAccountFn(), query: q } });
          searchResults = Array.isArray(d.results) ? d.results : [];
          renderConversations();
        } catch (err) { toastFn?.(err.message); }
      } else if (e.key === "Escape") {
        searchMode = false;
        searchWrap?.classList.add("hidden");
        searchInput.value = "";
        searchResults = null;
        renderConversations();
      }
    });

    // 图 6：「更多」右侧浮出双项卡片（自定义 / 视频），带悬停防抖桥
    const moreWrap = document.getElementById("sideMoreWrap");
    const moreBtn = document.getElementById("btnSideMoreNav");
    const morePop = document.getElementById("sideMorePopover");
    let moreTimer = null;
    const showMorePop = () => {
      if (!moreBtn || !morePop) return;
      if (moreTimer) { clearTimeout(moreTimer); moreTimer = null; }
      const r = moreBtn.getBoundingClientRect();
      morePop.style.left = `${r.right + 8}px`;
      morePop.style.top = `${Math.max(12, Math.min(r.top - 4, window.innerHeight - 130))}px`;
      morePop.classList.remove("hidden");
    };
    const hideMorePopDelayed = () => {
      if (moreTimer) clearTimeout(moreTimer);
      moreTimer = setTimeout(() => { morePop?.classList.add("hidden"); moreTimer = null; }, 220);
    };
    moreWrap?.addEventListener("mouseenter", showMorePop);
    moreWrap?.addEventListener("mouseleave", hideMorePopDelayed);
    morePop?.addEventListener("mouseenter", () => { if (moreTimer) { clearTimeout(moreTimer); moreTimer = null; } });
    morePop?.addEventListener("mouseleave", hideMorePopDelayed);
    moreBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (morePop?.classList.contains("hidden")) showMorePop();
      else morePop?.classList.add("hidden");
    });

    document.getElementById("btnNbToggle")?.addEventListener("click", () => { nbCollapsed = !nbCollapsed; renderNotebooks(); });
    document.getElementById("btnAllToggle")?.addEventListener("click", () => { allCollapsed = !allCollapsed; renderConversations(); });

    // 状态过滤
    document.getElementById("btnSideFilter")?.addEventListener("click", (e) => {
      e.stopPropagation();
      filterMenu?.classList.toggle("hidden");
    });
    filterMenu?.addEventListener("click", async (e) => {
      const opt = e.target.closest("[data-filter]");
      if (!opt) return;
      currentFilter = opt.dataset.filter;
      filterMenu.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === currentFilter));
      filterMenu.classList.add("hidden");
      try {
        const d = await apiFn("/api/chat/filter", { method: "POST", body: { account: getAccountFn(), filter: currentFilter } });
        if (Array.isArray(d.conversations)) { allConvs = d.conversations; renderConversations(); }
        toastFn?.(`已筛选：${opt.textContent.trim()}`);
      } catch (err) { toastFn?.(err.message); }
    });

    // 侧栏所有按钮委托（全部优先走内部弹窗 GemModal，绝不乱弹外部浏览器！）
    sidebar?.addEventListener("click", (e) => {
      const panelBtn = e.target.closest("[data-open-panel]");
      if (panelBtn) {
        if (window.innerWidth < 920) applyExpandState(false);
        window.GemModal?.open(panelBtn.dataset.openPanel);
        return;
      }

      const nbConvBtn = e.target.closest("[data-open-conv-url]");
      if (nbConvBtn) {
        onOpenConvFn?.({ url: nbConvBtn.dataset.openConvUrl, index: -1 });
        if (window.innerWidth < 920) applyExpandState(false);
        return;
      }

      const moreBtn = e.target.closest("[data-conv-menu-btn]");
      if (moreBtn) {
        e.stopPropagation();
        const row = moreBtn.closest(".gm-conv-row");
        const conv = allConvs.find((c) => c.url === row.dataset.convUrl) || {
          url: row.dataset.convUrl,
          title: row.dataset.convTitle
        };
        showConvPopover(moreBtn, conv);
        return;
      }

      const convBtn = e.target.closest(".gm-conv-btn");
      if (convBtn) {
        const row = convBtn.closest(".gm-conv-row");
        onOpenConvFn?.({ url: row.dataset.convUrl, index: Number(row.dataset.convIdx) });
        if (window.innerWidth < 920) applyExpandState(false);
      }
    });

    // 对话管理浮层（分享/固定/重命名/未读/删除）
    convPop?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-cact]");
      if (!btn) return;
      const act = btn.dataset.cact;
      const url = convPop.dataset.url || "";
      const title = convPop.dataset.title || "";
      convPop.classList.add("hidden");

      const account = getAccountFn();
      let newTitle = "";
      if (act === "rename") {
        newTitle = await window.askPanel("输入新的对话标题：", title) || "";
        if (!newTitle.trim() || newTitle.trim() === title) return;
      } else if (act === "delete") {
        if (!await window.askPanel(`确定要从 Gemini 删除对话「${title}」吗？此操作不可撤销。`)) return;
      }

      try {
        toastFn?.("正在同步至 Gemini...");
        const d = await apiFn("/api/chat/conv-action", {
          method: "POST",
          body: { account, url, title, action: act, newTitle: newTitle.trim() }
        });
        if (d.shareUrl) {
          await navigator.clipboard?.writeText(d.shareUrl).catch(() => {});
          toastFn?.(`已复制公开分享链接：${d.shareUrl}`);
        } else {
          toastFn?.(d.message || "操作已完成");
        }
        onRefreshFn?.();
      } catch (err) { toastFn?.(err.message); }
    });

    // 设置菜单（窄轨和展开态共用同一个向上弹出的菜单）+ 独立固定层二级子菜单（悬浮/点击均稳稳展开，不被 overflow-y 裁切）
    const subMenus = [document.getElementById("sideSetSubTheme"), document.getElementById("sideSetSubHelp")].filter(Boolean);
    let setSubTimer = null;
    const hideAllSetSubs = () => {
      if (setSubTimer) { clearTimeout(setSubTimer); setSubTimer = null; }
      subMenus.forEach((m) => m.classList.add("hidden"));
      settingsMenu?.querySelectorAll("[data-set-sub-trigger]").forEach((b) => b.classList.remove("sub-active"));
    };
    const showSetSub = (triggerBtn) => {
      const subId = triggerBtn?.dataset?.setSubTrigger;
      const subEl = subId ? document.getElementById(subId) : null;
      if (!subEl) return;
      if (setSubTimer) { clearTimeout(setSubTimer); setSubTimer = null; }
      subMenus.forEach((m) => { if (m !== subEl) m.classList.add("hidden"); });
      settingsMenu?.querySelectorAll("[data-set-sub-trigger]").forEach((b) => b.classList.toggle("sub-active", b === triggerBtn));
      subEl.classList.remove("hidden");
      const r = triggerBtn.getBoundingClientRect();
      const subRect = subEl.getBoundingClientRect();
      const sw = subRect.width || 196;
      const sh = subRect.height || 120;
      const left = (r.right + 8 + sw <= window.innerWidth - 8)
        ? r.right + 8
        : Math.max(8, r.left - sw - 8);
      const top = Math.max(12, Math.min(r.top - 6, window.innerHeight - sh - 12));
      subEl.style.left = `${left}px`;
      subEl.style.top = `${top}px`;
    };
    const scheduleHideSetSubs = () => {
      if (setSubTimer) clearTimeout(setSubTimer);
      setSubTimer = setTimeout(hideAllSetSubs, 240);
    };

    settingsMenu?.querySelectorAll("[data-set-sub-trigger]").forEach((btn) => {
      btn.addEventListener("mouseenter", () => showSetSub(btn));
      btn.addEventListener("mouseleave", scheduleHideSetSubs);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const subEl = document.getElementById(btn.dataset.setSubTrigger);
        if (subEl && !subEl.classList.contains("hidden")) hideAllSetSubs();
        else showSetSub(btn);
      });
    });

    const handleSettingsAction = async (item) => {
      if (!item) return;
      settingsMenu?.classList.add("hidden");
      hideAllSetSubs();
      if (item.dataset.openPanel) {
        if (window.innerWidth < 920) applyExpandState(false);
        window.GemModal?.open(item.dataset.openPanel);
      } else if (item.dataset.openExt) {
        try {
          await apiFn("/api/chat/open-route", { method: "POST", body: { account: getAccountFn(), route: item.dataset.openExt } });
          toastFn?.("已在纯净独立窗口打开");
        } catch (err) { toastFn?.(err.message); }
      } else if (item.dataset.sact === "theme-dark") {
        if (document.documentElement.getAttribute("data-theme") !== "dark") document.getElementById("btnThemeToggle")?.click();
      } else if (item.dataset.sact === "theme-light") {
        if (document.documentElement.getAttribute("data-theme") !== "light") document.getElementById("btnThemeToggle")?.click();
      } else if (item.dataset.sact === "theme-studio") {
        document.getElementById("btn-azure-theme-studio")?.click();
      } else if (item.dataset.sact === "onboarding") {
        document.getElementById("btn-azure-onboarding")?.click();
      } else if (item.dataset.sact) {
        onSwitchSuiteTabFn?.(item.dataset.sact);
      }
    };

    subMenus.forEach((subEl) => {
      subEl.addEventListener("mouseenter", () => { if (setSubTimer) { clearTimeout(setSubTimer); setSubTimer = null; } });
      subEl.addEventListener("mouseleave", scheduleHideSetSubs);
      subEl.addEventListener("click", (e) => {
        const item = e.target.closest("[data-sact], [data-open-panel], [data-open-ext]");
        if (item) handleSettingsAction(item);
      });
    });

    const toggleSettings = (e) => {
      e.stopPropagation();
      const willOpen = settingsMenu?.classList.contains("hidden");
      settingsMenu?.classList.toggle("hidden", !willOpen);
      if (!willOpen) hideAllSetSubs();
    };
    document.getElementById("btnSideSettings")?.addEventListener("click", toggleSettings);
    document.getElementById("btnRailSettings")?.addEventListener("click", toggleSettings);

    settingsMenu?.addEventListener("click", (e) => {
      if (e.target.closest("[data-set-sub-trigger]")) return;
      const item = e.target.closest("[data-sact], [data-open-panel], [data-open-ext]");
      if (item) handleSettingsAction(item);
    });

    // 点击底部头像/账号区：弹出内部快捷切号弹窗
    const openAccQuick = () => window.GemModal?.open("accounts_quick");
    document.getElementById("btnSideAccount")?.addEventListener("click", openAccQuick);
    document.getElementById("btnRailAccount")?.addEventListener("click", openAccQuick);

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#sideFilterMenu") && !e.target.closest("#btnSideFilter")) filterMenu?.classList.add("hidden");
      if (
        !e.target.closest("#sideSettingsMenu") &&
        !e.target.closest("#sideSetSubTheme") &&
        !e.target.closest("#sideSetSubHelp") &&
        !e.target.closest("#btnSideSettings") &&
        !e.target.closest("#btnRailSettings")
      ) {
        settingsMenu?.classList.add("hidden");
        hideAllSetSubs();
      }
      if (!e.target.closest("#sideConvPopover") && !e.target.closest(".gm-conv-more")) convPop?.classList.add("hidden");
      if (!e.target.closest("#sideMoreWrap")) document.getElementById("sideMorePopover")?.classList.add("hidden");
    });
  }

  return { init, setData, applyExpandState };
})();
