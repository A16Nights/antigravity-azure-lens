(() => {
  const qs = new URLSearchParams(location.search);
  const TOKEN = qs.get("token") || "";
  let state = null;
  const $ = (id) => document.getElementById(id);

  // 明暗主题切换（修复顶栏 🌙/☀️ 点击无响应）
  function applyTheme(mode) {
    const t = mode === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem("azure-lens-theme", t); } catch {}
    const btn = $("btnThemeToggle");
    if (btn) {
      btn.textContent = t === "light" ? "🌙" : "☀️";
      btn.title = t === "light" ? "切换到深色模式" : "切换到浅色模式";
    }
  }
  const savedTheme = (() => {
    try { return localStorage.getItem("azure-lens-theme") || document.documentElement.getAttribute("data-theme") || "dark"; }
    catch { return "dark"; }
  })();
  applyTheme(savedTheme);
  $("btnThemeToggle")?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    applyTheme(cur === "light" ? "dark" : "light");
  });

  let editingAccountId = "";
  const loginWatchTimers = new Map();

  function stopAutoLoginWatch(accountId) {
    const prev = loginWatchTimers.get(accountId);
    if (prev) {
      clearTimeout(prev);
      loginWatchTimers.delete(accountId);
    }
  }

  function startAutoLoginWatch(accountId, maxAttempts = 40) {
    if (!accountId) return;
    stopAutoLoginWatch(accountId);
    let tries = 0;
    const tick = async () => {
      tries += 1;
      if (tries > maxAttempts) { stopAutoLoginWatch(accountId); return; }
      try {
        const r = await api("/api/accounts/inspect", { method: "POST", body: { id: accountId, autoLaunch: false } });
        if (r?.state) {
          state = r.state;
          renderAll();
        }
        const st = r?.info?.status || "";
        if (st === "ready") {
          stopAutoLoginWatch(accountId);
          const acc = (state?.accounts || []).find((a) => a.id === accountId);
          showToast(`已自动检测到「${acc?.label || accountId}」登录成功`);
          return;
        }
        if (!r?.info?.browserRunning) {
          stopAutoLoginWatch(accountId);
          // 用户登录完若顺手关了可见登录窗，自动静默在隐形后台做 1 次最终检测并抓头像和账号名
          if (st !== "ready") {
            try {
              const fin = await api("/api/accounts/inspect", { method: "POST", body: { id: accountId, autoLaunch: true } });
              if (fin?.state) { state = fin.state; renderAll(); }
              if (fin?.info?.status === "ready") {
                const acc = (state?.accounts || []).find((a) => a.id === accountId);
                showToast(`已自动检测到「${acc?.label || accountId}」登录成功`);
              }
            } catch {}
          }
          return;
        }
      } catch {}
      loginWatchTimers.set(accountId, setTimeout(tick, 2500));
    };
    loginWatchTimers.set(accountId, setTimeout(tick, 1800));
  }

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 3200);
  }
  window.__lensToast = showToast;

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (TOKEN) headers["x-sidecar-token"] = TOKEN;
    if (opts.body && typeof opts.body !== "string") {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || data.message || `请求失败 (${res.status})`);
    }
    return data;
  }

  function switchTab(target) {
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.tab === target);
    });
    document.querySelectorAll(".panel").forEach((p) => {
      p.classList.toggle("hidden", p.id !== `tab-${target}`);
    });
  }

  function statusBadge(acc) {
    if (acc.lastStatus === "ready") {
      return acc.browserRunning
        ? '<span class="pill ok">就绪 · 在线</span>'
        : '<span class="pill ok">已登录 · 待命</span>';
    }
    if (acc.lastStatus === "login_required") {
      return '<span class="pill warn">需登录 Google</span>';
    }
    if (acc.lastStatus === "challenge_required") {
      return '<span class="pill err">需手动验证</span>';
    }
    return acc.browserRunning
      ? '<span class="pill warn">浏览器已启动</span>'
      : '<span class="pill">未初始化</span>';
  }

  function renderAccounts() {
    const box = $("accountsList");
    const sel = $("benchAccount");
    const list = state?.accounts || [];

    const runningCount = list.filter((a) => a.browserRunning).length;
    const summaryEl = $("summaryPill");
    if (summaryEl) {
      summaryEl.textContent = runningCount > 0
        ? `${list.length} 槽位 · ${runningCount} 在线`
        : `${list.length} 槽位`;
    }

    sel.innerHTML = list
      .map((a) => `<option value="${esc(a.id)}" ${a.isActive ? "selected" : ""}>${esc(a.label)}${a.detectedEmail ? ` (${esc(a.detectedEmail)})` : ""}</option>`)
      .join("");

    window.AzureLensChat?.syncAccounts(list);

    if (!list.length) {
      box.innerHTML = '<p class="muted">暂无账号槽位</p>';
      return;
    }

    box.innerHTML = list
      .map((a) => `
        <div class="slot-card ${a.isActive ? "active-slot" : ""}">
          <div class="slot-top">
            <div class="slot-title-wrap">
              ${a.accountAvatarDataUrl ? `<img src="${esc(a.accountAvatarDataUrl)}" alt="" style="width:24px;height:24px;border-radius:50%;object-fit:cover;" />` : ""}
              <span class="slot-name">${esc(a.label)}</span>
              ${a.accountTier ? `<span class="pill">${esc(a.accountTier)}</span>` : ""}
              ${a.isActive ? '<span class="pill active">当前默认</span>' : ""}
              ${statusBadge(a)}
            </div>
            <span class="muted">ID: ${esc(a.id)} · CDP:${a.port}</span>
          </div>
          <div class="slot-meta">
            ${a.accountDisplayName ? `<span>昵称: ${esc(a.accountDisplayName)}${a.accountTier ? ` (${esc(a.accountTier)})` : ""}</span>` : ""}
            ${a.detectedEmail ? `<span>账号: ${esc(a.detectedEmail)}</span>` : "<span>账号: 未识别</span>"}
            ${a.detectedModel ? `<span>模型: ${esc(a.detectedModel)}</span>` : ""}
            ${a.proxy ? `<span>独立代理: ${esc(a.proxy)}</span>` : ""}
            ${a.note ? `<span>备注: ${esc(a.note)}</span>` : ""}
          </div>
          <div class="slot-actions">
            <button class="btn primary btn-sm" data-act="open-chat" data-id="${esc(a.id)}">✨ 开始对话</button>
            <button class="btn btn-sm" data-act="edit" data-id="${esc(a.id)}">✏️ 编辑备注</button>
            ${!a.isActive ? `<button class="btn btn-sm" data-act="activate" data-id="${esc(a.id)}">设为默认</button>` : ""}
            <button class="btn btn-sm" data-act="login" data-id="${esc(a.id)}">打开登录窗</button>
            <button class="btn btn-sm" data-act="inspect" data-id="${esc(a.id)}">检测状态</button>
            ${a.browserRunning ? `<button class="btn btn-sm" data-act="stop" data-id="${esc(a.id)}">休眠关闭</button>` : ""}
            ${list.length > 1 ? `<button class="btn danger btn-sm" data-act="delete" data-id="${esc(a.id)}">删除</button>` : ""}
          </div>
          ${editingAccountId === a.id ? `
            <div class="slot-edit-form">
              <div class="form-grid">
                <div class="form-row">
                  <label>槽位名称（留空自动用 Google 账号名）</label>
                  <input type="text" id="editLabel_${esc(a.id)}" value="${esc(a.customLabel ? a.label : "")}" placeholder="${esc(a.accountDisplayName || a.label || "留空自动读取 Google 账号名")}" />
                </div>
                <div class="form-row">
                  <label>备注说明</label>
                  <input type="text" id="editNote_${esc(a.id)}" value="${esc(a.note || "")}" placeholder="填写账号用途或套餐备注" />
                </div>
              </div>
              <div class="form-row">
                <label>独立代理（可选）</label>
                <input type="text" id="editProxy_${esc(a.id)}" value="${esc(a.proxy || "")}" placeholder="留空继承全局代理" />
              </div>
              <div class="form-actions">
                <button type="button" class="btn primary btn-sm" data-act="save-edit" data-id="${esc(a.id)}">保存修改</button>
                <button type="button" class="btn btn-sm" data-act="cancel-edit" data-id="${esc(a.id)}">取消</button>
              </div>
            </div>
          ` : ""}
        </div>
      `)
      .join("");
  }

  function renderHistory() {
    const box = $("historyList");
    const items = state?.history || [];
    if (!items.length) {
      box.innerHTML = '<p class="muted">还没有派单记录，去「副脑派单」试跑一条或直接让主脑调用 lens_ask 吧~</p>';
      return;
    }
    box.innerHTML = items
      .map((h) => `
        <div class="slot-card">
          <div class="slot-top">
            <div class="slot-title-wrap">
              <span class="slot-name">${esc(h.accountLabel || h.accountId)}</span>
              <span class="pill ${h.status === "ok" ? "ok" : "err"}">${esc(h.status)}</span>
              <span class="pill">${h.mode === "deep_research" ? "Deep Research" : "普通"}</span>
            </div>
            <span class="muted">${new Date(h.createdAt).toLocaleString()} · ${(h.durationMs / 1000).toFixed(1)}s</span>
          </div>
          <div class="slot-meta">
            <span>提示词: ${esc(h.promptPreview)}</span>
            ${h.files?.length ? `<span>附件: ${esc(h.files.join(", "))}</span>` : ""}
          </div>
          ${h.answerPreview ? `<p class="muted" style="margin-top:6px;">回复预览: ${esc(h.answerPreview)}</p>` : ""}
          ${h.error ? `<p style="margin:6px 0 0;color:var(--rose);font-size:12px;">${esc(h.error)}</p>` : ""}
          <div class="slot-actions">
            ${h.chatUrl ? `<button class="btn primary btn-sm" data-hact="open-chat-url" data-url="${esc(h.chatUrl)}" data-acc="${esc(h.accountId)}">✨ 在原生对话打开</button>` : ""}
            ${h.chatUrl ? `<button class="btn btn-sm" data-hact="followup" data-url="${esc(h.chatUrl)}" data-acc="${esc(h.accountId)}">带入派单续聊</button>` : ""}
            ${h.answer ? `<button class="btn btn-sm" data-hact="view" data-hid="${esc(h.id)}">查看完整结论</button>` : ""}
          </div>
        </div>
      `)
      .join("");
  }

  function syncAppModeButton(on) {
    const b = $("btnChatAppMode");
    if (!b) return;
    const active = on !== false;
    b.classList.toggle("active", active);
    b.classList.toggle("btn-active", active);
    b.textContent = active ? "纯净窗: 开" : "纯净窗: 关";
  }

  function syncAvoidWidgetUi(on, offsetPx = 185) {
    const active = Boolean(on);
    const px = Math.max(80, Math.min(420, Number(offsetPx) || 185));
    const ws = $("chatWorkspace");
    if (ws) {
      ws.classList.toggle("avoid-right-widget", active);
      ws.style.setProperty("--gm-avoid-right", `${px}px`);
    }
    const b = $("btnChatAvoidWidget");
    if (b) {
      b.classList.toggle("active", active);
      b.classList.toggle("btn-active", active);
      b.textContent = active ? "避让挂件: 开" : "避让挂件: 关";
    }
  }

  function renderSettings() {
    const cfg = state?.config || {};
    $("cfgBrowserPath").value = cfg.browserPath || "";
    $("cfgDefaultProxy").value = cfg.defaultProxy || "";
    $("cfgTimeout").value = cfg.defaultTimeoutSec || 180;
    $("cfgDrTimeout").value = cfg.deepResearchTimeoutSec || 600;
    $("cfgMinimized").checked = cfg.launchMinimized !== false;
    $("cfgAutoStop").checked = cfg.autoStopPreviousAccount !== false;
    $("cfgAppMode").checked = cfg.appWindowMode !== false;
    $("cfgAvoidWidget").checked = Boolean(cfg.avoidRightWidget);
    $("cfgAvoidOffset").value = cfg.avoidRightOffsetPx || 185;
    $("cfgFailover").checked = Boolean(cfg.enableFailoverSwitch);
    $("cfgParallel").checked = Boolean(cfg.enableParallelBatch);
    syncAppModeButton(cfg.appWindowMode);
    syncAvoidWidgetUi(cfg.avoidRightWidget, cfg.avoidRightOffsetPx);
    $("dataDirLabel").textContent = `数据目录: ${state?.dataDir || ""}`;

    const browsers = state?.browsers || [];
    $("detectedBrowsers").innerHTML = browsers.length
      ? browsers.map((b) => `<button type="button" class="chip" data-bpath="${esc(b.path)}">${esc(b.name)}</button>`).join("")
      : '<span class="muted">未自动探测到浏览器，请手动填写路径</span>';
  }

  function renderAll() {
    renderAccounts();
    renderHistory();
    renderSettings();
  }

  async function refreshState() {
    state = await api("/api/state");
    renderAll();
  }

  // 页签切换
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchTab(btn.dataset.tab);
    });
  });

  $("btnRefresh").addEventListener("click", () => {
    const b = $("btnRefresh");
    b.classList.remove("spinning");
    void b.offsetWidth;
    b.classList.add("spinning");
    refreshState().then(() => showToast("已刷新状态")).catch((e) => showToast(e.message));
  });

  $("btnStopAll").addEventListener("click", async () => {
    try {
      const r = await api("/api/accounts/stop", { method: "POST", body: {} });
      state = r.state;
      renderAll();
      window.AzureLensChat?.syncState({ autoLaunch: false, silent: true });
      showToast("已关闭全部托管浏览器");
    } catch (e) { showToast(e.message); }
  });

  $("btnAddSlotToggle").addEventListener("click", () => $("addSlotForm").classList.toggle("hidden"));
  $("btnCancelAdd").addEventListener("click", () => $("addSlotForm").classList.add("hidden"));

  $("addSlotForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      const r = await api("/api/accounts", {
        method: "POST",
        body: {
          label: $("newLabel").value.trim(),
          note: $("newNote").value.trim(),
          proxy: $("newProxy").value.trim()
        }
      });
      state = r.state;
      $("newLabel").value = "";
      $("newNote").value = "";
      $("newProxy").value = "";
      $("addSlotForm").classList.add("hidden");
      renderAll();
      showToast(`已创建槽位「${r.account.label}」`);
    } catch (e) { showToast(e.message); }
  });

  $("accountsList").addEventListener("click", async (ev) => {
    const btn = ev.target.closest("button[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;

    if (act === "open-chat") {
      switchTab("chat");
      window.AzureLensChat?.openAccount(id);
      return;
    }
    if (act === "edit") {
      editingAccountId = editingAccountId === id ? "" : id;
      renderAccounts();
      return;
    }
    if (act === "cancel-edit") {
      editingAccountId = "";
      renderAccounts();
      return;
    }
    if (act === "save-edit") {
      btn.disabled = true;
      try {
        const label = $(`editLabel_${id}`)?.value.trim() || "";
        const note = $(`editNote_${id}`)?.value.trim() ?? "";
        const proxy = $(`editProxy_${id}`)?.value.trim() ?? "";
        const r = await api("/api/accounts/update", { method: "POST", body: { id, label, note, proxy } });
        state = r.state;
        editingAccountId = "";
        renderAll();
        showToast("已保存账号名称与备注");
      } catch (e) {
        showToast(e.message);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    btn.disabled = true;
    try {
      if (act === "activate") {
        const r = await api("/api/accounts/activate", { method: "POST", body: { id } });
        state = r.state;
        renderAll();
        showToast("已切换默认激活槽位");
      } else if (act === "login") {
        const r = await api("/api/accounts/open-login", { method: "POST", body: { id } });
        state = r.state;
        renderAll();
        startAutoLoginWatch(id);
        showToast(r.message || "已打开登录窗口，登录后将自动检测并更新状态");
      } else if (act === "inspect") {
        showToast("正在连接探测槽位状态...");
        const r = await api("/api/accounts/inspect", { method: "POST", body: { id, autoLaunch: true } });
        state = r.state;
        renderAll();
        showToast(`探测完成：${r.info?.status || "unknown"}`);
      } else if (act === "stop") {
        const r = await api("/api/accounts/stop", { method: "POST", body: { id } });
        state = r.state;
        renderAll();
        showToast("已休眠关闭该槽位浏览器");
      } else if (act === "delete") {
        if (!confirm(`确定删除槽位 ${id} 及其独立 Profile 目录吗？`)) return;
        const r = await api("/api/accounts/delete", { method: "POST", body: { id, deleteProfile: true } });
        state = r.state;
        renderAll();
        showToast("已删除槽位");
      }
    } catch (e) {
      showToast(e.message);
    } finally {
      btn.disabled = false;
    }
  });

  $("detectedBrowsers").addEventListener("click", (ev) => {
    const chip = ev.target.closest("button[data-bpath]");
    if (!chip) return;
    $("cfgBrowserPath").value = chip.dataset.bpath;
    showToast("已填入浏览器路径，别忘了点保存");
  });

  $("btnChatAvoidWidget")?.addEventListener("click", async () => {
    const next = !Boolean(state?.config?.avoidRightWidget);
    try {
      const r = await api("/api/settings", { method: "POST", body: { avoidRightWidget: next } });
      if (state) state.config = r.config;
      $("cfgAvoidWidget").checked = Boolean(r.config.avoidRightWidget);
      syncAvoidWidgetUi(r.config.avoidRightWidget, r.config.avoidRightOffsetPx);
      showToast(next ? `已开启右下角挂件避让（右留白 ${r.config.avoidRightOffsetPx || 185}px）` : "已关闭右下角挂件避让");
    } catch (e) { showToast(e.message); }
  });

  $("btnChatAppMode")?.addEventListener("click", async () => {
    const next = !(state?.config?.appWindowMode !== false);
    try {
      const r = await api("/api/settings", { method: "POST", body: { appWindowMode: next } });
      if (state) state.config = r.config;
      $("cfgAppMode").checked = r.config.appWindowMode !== false;
      syncAppModeButton(r.config.appWindowMode);
      showToast(next ? "已开启「纯净无地址栏窗口」模式（点「原网页」即生效）" : "已关闭纯净窗口模式（恢复普通浏览器窗口）");
    } catch (e) { showToast(e.message); }
  });

  $("btnSaveSettings").addEventListener("click", async () => {
    try {
      await api("/api/settings", {
        method: "POST",
        body: {
          browserPath: $("cfgBrowserPath").value.trim(),
          defaultProxy: $("cfgDefaultProxy").value.trim(),
          defaultTimeoutSec: Number($("cfgTimeout").value),
          deepResearchTimeoutSec: Number($("cfgDrTimeout").value),
          launchMinimized: $("cfgMinimized").checked,
          autoStopPreviousAccount: $("cfgAutoStop").checked,
          appWindowMode: $("cfgAppMode").checked,
          avoidRightWidget: $("cfgAvoidWidget").checked,
          avoidRightOffsetPx: Number($("cfgAvoidOffset").value) || 185,
          enableFailoverSwitch: $("cfgFailover").checked,
          enableParallelBatch: $("cfgParallel").checked
        }
      });
      await refreshState();
      showToast("设置已保存");
    } catch (e) { showToast(e.message); }
  });

  $("btnRunBench").addEventListener("click", async () => {
    const prompt = $("benchPrompt").value.trim();
    if (!prompt) { showToast("请先输入提问内容"); return; }
    const files = $("benchFiles").value
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const btn = $("btnRunBench");
    btn.disabled = true;
    $("benchStatus").textContent = "正在独立后台标签页派单给 Gemini，请稍候...";
    try {
      const r = await api("/api/ask", {
        method: "POST",
        body: {
          account: $("benchAccount").value,
          mode: $("benchMode").value,
          modelHint: $("benchModelHint").value.trim(),
          chatUrl: $("benchChatUrl").value.trim(),
          files,
          prompt
        }
      });
      $("benchResultBox").classList.remove("hidden");
      $("benchMeta").innerHTML = `
        <span>槽位: ${esc(r.accountLabel)}</span>
        <span>耗时: ${((r.durationMs || 0) / 1000).toFixed(1)}s</span>
        ${r.modelDetected ? `<span>模型: ${esc(r.modelDetected)}</span>` : ""}
        ${r.chatUrl ? `<span>对话: ${esc(r.chatUrl)}</span>` : ""}
      `;
      $("benchAnswer").textContent = r.answer || "";
      if (r.chatUrl) $("benchChatUrl").value = r.chatUrl;
      state.history = r.history || state.history;
      renderHistory();
      $("benchStatus").textContent = "完成！";
    } catch (e) {
      $("benchStatus").textContent = `失败：${e.message}`;
      showToast(e.message);
    } finally {
      btn.disabled = false;
    }
  });

  $("historyList").addEventListener("click", (ev) => {
    const btn = ev.target.closest("button[data-hact]");
    if (!btn) return;
    if (btn.dataset.hact === "open-chat-url") {
      switchTab("chat");
      window.AzureLensChat?.openAccount(btn.dataset.acc || "", btn.dataset.url);
      showToast("正在原生对话中加载该历史记录");
    } else if (btn.dataset.hact === "followup") {
      $("benchChatUrl").value = btn.dataset.url;
      if (btn.dataset.acc) $("benchAccount").value = btn.dataset.acc;
      switchTab("bench");
      showToast("已填入续聊链接，可以直接追问");
    } else if (btn.dataset.hact === "view") {
      const item = (state?.history || []).find((x) => x.id === btn.dataset.hid);
      if (!item) return;
      $("benchResultBox").classList.remove("hidden");
      $("benchMeta").textContent = `${item.accountLabel} · ${item.chatUrl || ""}`;
      $("benchAnswer").textContent = item.answer || "";
      switchTab("bench");
    }
  });

  $("btnClearHistory").addEventListener("click", async () => {
    if (!confirm("确定清空所有派单历史吗？")) return;
    const r = await api("/api/history/clear", { method: "POST", body: {} });
    state.history = r.history || [];
    renderHistory();
    showToast("已清空历史");
  });

  // 初始刷新：若默认账号曾登录就绪或在线，自动在后台隐形无感重连（关掉原网页窗口也不会断联）
  refreshState()
    .then(() => {
      const active = (state?.accounts || []).find((a) => a.isActive) || state?.accounts?.[0];
      const shouldAuto = Boolean(active && (active.browserRunning || active.lastStatus === "ready"));
      window.AzureLensChat?.syncState({ autoLaunch: shouldAuto, silent: true });
      // 对已打开登录窗但尚未识别完毕的槽位自动后台检测
      for (const a of state?.accounts || []) {
        if (a.browserRunning && (a.lastStatus !== "ready" || !a.detectedEmail || !a.accountAvatarDataUrl)) {
          startAutoLoginWatch(a.id, 12);
        }
      }
    })
    .catch((e) => showToast(`初始化失败：${e.message}`));
})();
