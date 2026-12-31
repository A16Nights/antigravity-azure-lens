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

  function startAutoLoginWatch(accountId, opts = {}) {
    if (!accountId) return;
    if (typeof opts === "number") opts = { maxAttempts: opts };
    const { maxAttempts = 40, cleanupIfAbandoned = false, isNew = false } = opts || {};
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
        if (st === "ready" && r.info.hasLoggedInIdentity) {
          stopAutoLoginWatch(accountId);
          const acc = (state?.accounts || []).find((a) => a.id === accountId);
          window.AzureLensChat?.syncAccounts?.([...state.accounts, state.guestAccount].filter(Boolean));
          showToast(isNew ? `已添加并登录「${acc?.label || accountId}」` : `已自动检测到「${acc?.label || accountId}」登录成功`);
          return;
        }
        if (!r?.info?.browserRunning) {
          stopAutoLoginWatch(accountId);
          // 用户登录完若顺手关了可见登录窗，自动静默在隐形后台做 1 次最终检测并抓头像和账号名
          if (st !== "ready") {
            try {
              const fin = await api("/api/accounts/inspect", { method: "POST", body: { id: accountId, autoLaunch: true } });
              if (fin?.state) { state = fin.state; renderAll(); }
              if (fin?.info?.status === "ready" && fin.info.hasLoggedInIdentity) {
                const acc = (state?.accounts || []).find((a) => a.id === accountId);
                window.AzureLensChat?.syncAccounts?.([...state.accounts, state.guestAccount].filter(Boolean));
                showToast(isNew ? `已添加并登录「${acc?.label || accountId}」` : `已自动检测到「${acc?.label || accountId}」登录成功`);
                return;
              }
              const cur = (state?.accounts || []).find((a) => a.id === accountId);
              if (cleanupIfAbandoned && cur?.pendingLogin === true && !cur?.detectedEmail) {
                await api("/api/accounts/delete", { method: "POST", body: { id: accountId, deleteProfile: true, pendingOnly: true, createdAt: cur.createdAt } });
                await refreshState();
                showToast("登录未完成，已自动清理临时账号");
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
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    requestAnimationFrame(() => el.classList.add("show"));
    clearTimeout(showToast._t);
    clearTimeout(showToast._hideT);
    showToast._t = setTimeout(() => {
      el.classList.remove("show");
      showToast._hideT = setTimeout(() => el.classList.add("hidden"), 220);
    }, 2800);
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
    if (acc.pendingLogin && acc.lastStatus !== "ready") {
      return '<span class="pill warn">等待登录中</span>';
    }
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

  function renderQuotaItem(q, fallbackLabel) {
    if (!q) {
      return `
        <div class="quota-item">
          <div class="quota-row">
            <span class="quota-label">${esc(fallbackLabel)}</span>
            <span class="muted">暂无数据</span>
          </div>
          <div class="quota-bar-track"><div class="quota-bar-fill" style="width:0%;"></div></div>
        </div>
      `;
    }
    const used = Number.isFinite(Number(q.usedPercent)) ? Math.max(0, Math.min(100, Number(q.usedPercent))) : 0;
    const remain = Math.max(0, Math.round((100 - used) * 10) / 10);
    const tone = used >= 85 ? "danger" : used >= 65 ? "warn" : "";
    const barWidth = Math.max(remain > 0 ? 4 : 0, Math.min(100, remain));
    return `
      <div class="quota-item">
        <div class="quota-row">
          <span class="quota-label">${esc(q.label || fallbackLabel)}</span>
          <span class="quota-pct ${tone}">剩余 ${remain}% <span class="muted" style="font-weight:400;">(已用 ${used}%)</span></span>
        </div>
        <div class="quota-bar-track">
          <div class="quota-bar-fill ${tone}" style="width:${barWidth}%;"></div>
        </div>
        ${q.reset ? `<div class="quota-reset" title="${esc(q.reset)}">${esc(q.reset)}</div>` : ""}
      </div>
    `;
  }

  function renderSlotQuota(acc) {
    const q = acc?.usageQuota;
    if (!q || (!q.current && !q.weekly)) {
      return `
        <div class="slot-quota-wrap">
          <div class="slot-quota-empty">
            <span>暂未读取当前用量与每周限额</span>
            <span class="muted">${acc.browserRunning ? "点击下方「刷新额度」拉取" : "在线或点「刷新额度」后显示"}</span>
          </div>
        </div>
      `;
    }
    const ts = q.updatedAt ? new Date(q.updatedAt).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" }) : "";
    return `
      <div class="slot-quota-wrap">
        <div class="slot-quota-head">
          <span>用量限额${q.tier ? ` · ${esc(q.tier)}` : ""}</span>
          ${ts ? `<span>更新于 ${esc(ts)}</span>` : ""}
        </div>
        <div class="slot-quota-grid">
          ${renderQuotaItem(q.current, "当前用量")}
          ${renderQuotaItem(q.weekly, "每周限额")}
        </div>
      </div>
    `;
  }

  function taskConsentBadge(acc) {
    const st = acc?.taskConsentStatus || "unknown";
    if (st === "accepted") {
      return '<span class="pill ok" title="该账号已完成「任务」模式首次条款确认，后台任务派单畅通">✓ 任务已授权</span>';
    }
    if (st === "required") {
      return '<span class="pill warn" title="检测到 Google 首次任务免责弹窗拦截，请在原网页切到「任务」手动点一次「继续」">⚠ 任务需授权</span>';
    }
    return '<span class="pill" title="该账号尚未验证过「任务」模式首次授权；首次发任务前可能需在原网页点一次「继续」，成功运行一次任务后自动转绿">任务待确认</span>';
  }

  function renderSlotConsentTip(acc) {
    const st = acc?.taskConsentStatus || "unknown";
    if (st === "accepted") return "";
    if (st === "required") {
      return `
        <div class="task-consent-tip">
          <span>⚠ <strong>该账号被 Google「将任务交给 Gemini」首次免责弹窗拦截</strong>：请点右侧打开原网页，切到「任务」随便发一句并亲手点一次「继续」即可永久解锁。</span>
          <div class="task-consent-tip-acts">
            <button type="button" class="btn primary btn-sm" data-act="login" data-id="${esc(acc.id)}">🔓 去原网页点「继续」</button>
            <button type="button" class="btn btn-sm" data-act="mark-consent" data-id="${esc(acc.id)}">✓ 我已点过</button>
          </div>
        </div>
      `;
    }
    return `
      <div class="task-consent-tip is-subtle">
        <span>💡 <strong>任务模式待确认</strong>：每个账号首次在「任务」模式发消息时需手动点一次「继续」同意 Google 条款（派单成功会自动变绿；如已点过可直接标记）。</span>
        <div class="task-consent-tip-acts">
          <button type="button" class="btn btn-sm" data-act="login" data-id="${esc(acc.id)}">打开原网页确认</button>
          <button type="button" class="btn btn-sm" data-act="mark-consent" data-id="${esc(acc.id)}">✓ 已授权</button>
        </div>
      </div>
    `;
  }

  function renderAccounts() {
    const box = $("accountsList");
    const sel = $("benchAccount");
    const list = state?.accounts || [];

    const runningCount = list.filter((a) => a.browserRunning).length;
    const summaryEl = $("summaryPill");
    if (summaryEl) {
      summaryEl.textContent = runningCount > 0
        ? `${list.length} 账号 · ${runningCount} 在线`
        : `${list.length} 账号`;
    }

    const channels = [...list, state.guestAccount].filter(Boolean);
    renderGuestCard();
    sel.innerHTML = channels
      .map((a) => `<option value="${esc(a.id)}" ${a.isActive ? "selected" : ""}>${esc(a.label)}${a.detectedEmail ? ` (${esc(a.detectedEmail)})` : ""}</option>`)
      .join("");

    window.AzureLensChat?.syncAccounts(channels);

    if (!list.length) {
      box.innerHTML = '<p class="muted">暂无账号，点击右上角「+ 添加账号」直接登录</p>';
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
              ${taskConsentBadge(a)}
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
          ${renderSlotQuota(a)}
          ${renderSlotConsentTip(a)}
          <div class="slot-actions">
            <button class="btn primary btn-sm" data-act="open-chat" data-id="${esc(a.id)}">✨ 开始对话</button>
            <button class="btn btn-sm" data-act="refresh-usage" data-id="${esc(a.id)}">刷新额度</button>
            <button class="btn btn-sm" data-act="edit" data-id="${esc(a.id)}">✏️ 编辑备注</button>
            ${!a.isActive ? `<button class="btn btn-sm" data-act="activate" data-id="${esc(a.id)}">设为默认</button>` : ""}
            <button class="btn btn-sm" data-act="login" data-id="${esc(a.id)}">打开登录窗</button>
            <button class="btn btn-sm" data-act="inspect" data-id="${esc(a.id)}">检测状态</button>
            ${a.browserRunning ? `<button class="btn btn-sm" data-act="stop" data-id="${esc(a.id)}">休眠关闭</button>` : ""}
            ${a.pendingLogin && a.lastStatus !== "ready"
              ? `<button class="btn danger btn-sm" data-act="delete" data-id="${esc(a.id)}" data-created="${esc(String(a.createdAt || ""))}">取消添加</button>`
              : list.length > 1 ? `<button class="btn danger btn-sm" data-act="delete" data-id="${esc(a.id)}">删除</button>` : ""}
          </div>
          ${editingAccountId === a.id ? `
            <div class="slot-edit-form">
              <div class="form-grid">
                <div class="form-row">
                  <label>账号名称（留空自动用 Google 账号名）</label>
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
    if (window.AzureLensMonitor?.render) {
      window.AzureLensMonitor.render();
      return;
    }
    const box = $("historyList");
    if (box) box.innerHTML = '<p class="muted">执行监控模块加载中...</p>';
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

  function syncWorkModeSettingUi() {
    const lockChk = $("cfgLockWorkMode");
    const wmRow = $("rowCfgWorkMode");
    const wmSel = $("cfgDefaultWorkMode");
    const modSel = $("cfgDefaultModel");
    const thkSel = $("cfgDefaultThinking");
    const thkHint = $("cfgThinkingHint");
    const note = $("cfgModelNote");
    if (!wmSel || !modSel || !thkSel) return;
    const locked = Boolean(lockChk?.checked);
    wmSel.disabled = !locked;
    if (wmRow) {
      wmRow.classList.toggle("is-disabled", !locked);
      if (!locked) wmRow.title = "请先勾选上方「限定仅使用任务或对话模式」";
      else wmRow.removeAttribute("title");
    }
    const isTaskOnly = locked && wmSel.value !== "chat";
    thkSel.disabled = isTaskOnly;
    const thkRow = $("rowCfgThinking");
    if (thkRow) {
      thkRow.classList.toggle("is-disabled", isTaskOnly);
      if (isTaskOnly) thkRow.title = "仅在「对话模式」或自动判断模式下生效";
      else thkRow.removeAttribute("title");
    }
    if (thkHint) {
      thkHint.textContent = isTaskOnly
        ? "（任务模式无思考等级选项）"
        : (locked ? "（对话模式生效）" : "（自动选到对话模式时生效）");
    }
    const autoOpt = modSel.querySelector('option[value="auto"]');
    if (autoOpt) autoOpt.disabled = isTaskOnly;
    if (isTaskOnly && modSel.value === "auto") {
      modSel.value = "Neon";
    }
    if (note) {
      const activeAcc = (state?.accounts || []).find((a) => a.isActive) || state?.accounts?.[0];
      const consentTip = (!locked || isTaskOnly) && activeAcc && activeAcc.taskConsentStatus !== "accepted"
        ? `<br/>💡 <strong>账号「${esc(activeAcc.label)}」任务模式${activeAcc.taskConsentStatus === "required" ? "需要手动授权" : "尚未确认授权"}：</strong>新账号首次用任务模式发消息时 Google 会弹出「将任务交给 Gemini」确认窗，请在「账号管理」中打开原网页切到「任务」点一次「继续」即可永久解锁。`
        : "";
      if (modSel.value === "Carbon") {
        note.innerHTML = `提示：<strong>4 Carbon</strong>（代码和复杂工作）仅 Google AI Ultra 订阅解锁；Pro 及以下账号检测到锁定会自动回退沿用当前可用模型。${consentTip}`;
      } else if (!locked) {
        note.innerHTML = `提示：当前为<strong>自动判断模式</strong>——基础查资料/纯一次性查询自动用「对话」，长难推理/规划/代码分析与写代码自动用「任务」。${consentTip}`;
      } else if (isTaskOnly) {
        note.innerHTML = `提示：已限定仅使用「任务」模式（无思考等级与 Deep Research 选项）；每个账号的任务授权状态可在「账号管理」页独立查看。${consentTip}`;
      } else {
        note.textContent = "提示：已限定仅使用「对话」模式，可自由组合模型档位、思考等级（低 / 中 / 高）及 Deep Research；4 Carbon 仅 Ultra 账号可用。";
      }
    }
  }

  function syncBenchWorkModeUi() {
    const wmSel = $("benchWorkMode");
    const modSel = $("benchModelHint");
    const thkSel = $("benchThinkingLevel");
    const drSel = $("benchMode");
    const notice = $("benchTaskNotice");
    const noticeText = $("benchTaskNoticeText");
    if (!wmSel || !modSel || !thkSel) return;
    const effWm = wmSel.value || (state?.config?.defaultWorkMode === "chat" ? "chat" : "task");
    const isTask = effWm !== "chat";
    thkSel.disabled = isTask;
    if (isTask) thkSel.value = "";
    if (drSel) {
      drSel.disabled = isTask;
      if (isTask) drSel.value = "default";
    }
    const selAccId = $("benchAccount")?.value || state?.config?.activeAccountId || "";
    const selAcc = (state?.accounts || []).find((a) => a.id === selAccId);
    const needTip = isTask && selAcc && selAcc.taskConsentStatus !== "accepted";
    if (notice) {
      notice.classList.toggle("hidden", !needTip);
      notice.classList.toggle("is-subtle", selAcc?.taskConsentStatus !== "required");
    }
    if (needTip && noticeText) {
      noticeText.innerHTML = selAcc.taskConsentStatus === "required"
        ? `⚠ <strong>账号「${esc(selAcc.label)}」任务模式需要授权：</strong>上次已被 Google「将任务交给 Gemini」免责弹窗拦截，请先在原网页切到「任务」手动点一次「继续」。`
        : `💡 <strong>账号「${esc(selAcc.label)}」任务模式待确认：</strong>若该账号从未用过「任务」模式，首次发送会被 Google 条款弹窗拦截；请先在原网页点一次「继续」解锁（成功跑完一次任务会自动转绿）。`;
    }
    const autoOpt = modSel.querySelector('option[value="auto"]');
    if (autoOpt) autoOpt.disabled = isTask;
    if (isTask && modSel.value === "auto") modSel.value = "";
  }

  function renderSettings() {
    const cfg = state?.config || {};
    $("cfgBrowserPath").value = cfg.browserPath || "";
    $("cfgDefaultProxy").value = cfg.defaultProxy || "";
    if ($("cfgLockWorkMode")) $("cfgLockWorkMode").checked = Boolean(cfg.lockWorkMode);
    $("cfgDefaultWorkMode").value = cfg.defaultWorkMode === "chat" ? "chat" : "task";
    const mVal = String(cfg.defaultModelHint ?? "Neon").trim() || "Neon";
    const modSel = $("cfgDefaultModel");
    if (modSel) {
      const matchedOpt = Array.from(modSel.options).find((o) => o.value.toLowerCase() === mVal.toLowerCase());
      modSel.value = matchedOpt ? matchedOpt.value : "Neon";
    }
    $("cfgDefaultThinking").value = cfg.defaultThinkingLevel || "";
    $("cfgMaxConcurrency").value = cfg.maxConcurrencyPerAccount || 2;
    $("cfgTimeout").value = cfg.defaultTimeoutSec || 180;
    $("cfgDrTimeout").value = cfg.deepResearchTimeoutSec || 600;
    $("cfgMinimized").checked = cfg.launchMinimized !== false;
    $("cfgAutoStop").checked = cfg.autoStopPreviousAccount !== false;
    $("cfgAppMode").checked = cfg.appWindowMode !== false;
    $("cfgAvoidWidget").checked = Boolean(cfg.avoidRightWidget);
    $("cfgAvoidOffset").value = cfg.avoidRightOffsetPx || 185;
    $("cfgFailover").checked = Boolean(cfg.enableFailoverSwitch);
    $("cfgParallel").checked = cfg.enableParallelBatch !== false;
    $("cfgPerTurnReinforce").checked = cfg.perTurnReinforce !== false;
    const elAllow = $("setAllowCloudChatRead");
    if (elAllow) elAllow.checked = cfg.allowCloudChatRead !== false;
    const elKeywords = $("setHiddenChatKeywords");
    if (elKeywords) elKeywords.value = (cfg.hiddenChatKeywords || []).join(", ");
    renderHiddenKeywordsPreview(elKeywords ? elKeywords.value : "");
    syncCloudChatPrivacyUi();
    syncWorkModeSettingUi();
    syncBenchWorkModeUi();
    syncDependentSettingsUi();
    syncAppModeButton(cfg.appWindowMode);
    syncAvoidWidgetUi(cfg.avoidRightWidget, cfg.avoidRightOffsetPx);
    $("dataDirLabel").textContent = `数据目录: ${state?.dataDir || ""}`;

    const browsers = state?.browsers || [];
    $("detectedBrowsers").innerHTML = browsers.length
      ? browsers.map((b) => `<button type="button" class="chip" data-bpath="${esc(b.path)}">${esc(b.name)}</button>`).join("")
      : '<span class="muted">未自动探测到浏览器，请手动填写路径</span>';
  }

  function renderAll() {
    syncVersionBadge();
    renderAccounts();
    renderHistory();
    renderSettings();
    window.AzureLensProxy?.render(state);
  }

  let latestUpdateInfo = null;

  function syncVersionBadge() {
    if (window.__AGY_KIT_UPDATE_HANDLED__) return;
    const btn = $("agy-upd-btn");
    if (!btn) return;
    const ver = state?.version || "0.2.0";
    const hasUpd = Boolean(latestUpdateInfo?.hasUpdate);
    btn.textContent = hasUpd ? `v${ver} ↑` : `v${ver}`;
    btn.classList.toggle("has-update", hasUpd);
    btn.title = hasUpd
      ? `发现新版本 v${latestUpdateInfo.latestVersion}（点击查看并更新）`
      : `苍蓝星瞳 v${ver}（点击检查更新）`;
  }

  function positionVersionPopover() {
    const pop = $("versionPopover");
    const btn = $("agy-upd-btn");
    if (!pop || !btn || pop.classList.contains("hidden")) return;
    const rect = btn.getBoundingClientRect();
    const popW = pop.offsetWidth || 320;
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.right - popW));
    const top = Math.min(window.innerHeight - 160, rect.bottom + 8);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function closeVersionPopover() {
    $("versionPopover")?.classList.add("hidden");
  }

  function renderVersionPopover(checking = false) {
    const pop = $("versionPopover");
    if (!pop) return;
    const curVer = state?.version || latestUpdateInfo?.currentVersion || "0.2.0";
    const info = latestUpdateInfo;
    const latestVer = info?.ok ? `v${info.latestVersion}` : (checking ? "检查中..." : "-");
    const statusColor = info?.hasUpdate ? "#fbbf24" : (info?.ok ? "#4ade80" : "var(--text-muted)");
    const statusText = checking
      ? "正在连接 GitHub 检查最新版本..."
      : info?.ok
        ? (info.message || (info.hasUpdate ? `发现新版本 v${info.latestVersion}` : `当前已是最新版本 v${curVer}`))
        : (info?.error ? `检查失败：${info.error}` : "点击下方按钮检查 GitHub 最新版本");
    const releaseUrl = info?.releaseUrl || "https://github.com/A16Nights/antigravity-azure-lens/releases";

    pop.innerHTML = `
      <div class="ver-pop-head">
        <span class="ver-pop-title">苍蓝星瞳 · 版本更新</span>
        <button type="button" class="btn btn-sm" id="btnCloseVerPop" style="padding:2px 7px;">✕</button>
      </div>
      <div class="ver-pop-grid">
        <div class="ver-pop-box">
          <div class="ver-pop-k">当前安装版本</div>
          <div class="ver-pop-v">v${esc(curVer)}</div>
        </div>
        <div class="ver-pop-box">
          <div class="ver-pop-k">GitHub 最新版</div>
          <div class="ver-pop-v">${esc(latestVer)}</div>
        </div>
      </div>
      <div class="ver-pop-status" style="color:${statusColor};">${esc(statusText)}</div>
      <div class="ver-pop-actions">
        <button type="button" class="btn btn-sm" id="btnOpenReleaseUrl" data-url="${esc(releaseUrl)}">前往 Release ↗</button>
        <button type="button" class="btn primary btn-sm" id="btnRecheckUpd" ${checking ? "disabled" : ""}>${checking ? "检查中..." : "↻ 检查更新"}</button>
      </div>
    `;
    pop.querySelector("#btnCloseVerPop")?.addEventListener("click", closeVersionPopover);
    pop.querySelector("#btnRecheckUpd")?.addEventListener("click", () => runCheckUpdate(true, true));
    pop.querySelector("#btnOpenReleaseUrl")?.addEventListener("click", async (ev) => {
      const url = ev.currentTarget.dataset.url;
      try {
        await api("/api/open-url", { method: "POST", body: { url } });
        showToast("已在默认浏览器打开 Release 页面");
      } catch {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    });
    requestAnimationFrame(positionVersionPopover);
  }

  async function runCheckUpdate(force = false, showPopover = false) {
    if (showPopover) {
      $("versionPopover")?.classList.remove("hidden");
      renderVersionPopover(true);
    }
    try {
      latestUpdateInfo = await api(`/api/check-update${force ? "?force=1" : ""}`);
      syncVersionBadge();
      if (showPopover) {
        renderVersionPopover(false);
        if (latestUpdateInfo.ok) {
          showToast(latestUpdateInfo.message || `当前版本 v${latestUpdateInfo.currentVersion}`);
        }
      }
    } catch (e) {
      latestUpdateInfo = { ok: false, error: e?.message || "检查失败", currentVersion: state?.version || "0.2.0" };
      if (showPopover) renderVersionPopover(false);
    }
  }

  $("agy-upd-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const pop = $("versionPopover");
    if (!pop) return;
    const isOpen = !pop.classList.contains("hidden");
    if (isOpen) {
      closeVersionPopover();
      return;
    }
    runCheckUpdate(true, true);
  });

  document.addEventListener("click", (ev) => {
    const pop = $("versionPopover");
    const btn = $("agy-upd-btn");
    if (!pop || pop.classList.contains("hidden")) return;
    if (pop.contains(ev.target) || (btn && btn.contains(ev.target))) return;
    closeVersionPopover();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeVersionPopover();
  });
  window.addEventListener("resize", positionVersionPopover);
  if (!window.__AGY_KIT_UPDATE_HANDLED__) {
    setTimeout(() => runCheckUpdate(false, false), 2200);
  }

  async function refreshState() {
    state = await api("/api/state");
    renderAll();
  }

  let autoUsageSyncing = false;
  function maybeSyncOnlineQuotas() {
    if (autoUsageSyncing) return;
    const accounts = state?.accounts || [];
    const staleMs = 5 * 60 * 1000;
    const needSync = accounts.some(
      (a) => a.browserRunning && (!a.usageQuota?.updatedAt || Date.now() - Number(a.usageQuota.updatedAt) > staleMs)
    );
    if (!needSync) return;
    autoUsageSyncing = true;
    api("/api/accounts/usage", { method: "POST", body: { onlyOnline: true, forceRefresh: false } })
      .then((r) => {
        if (r?.state) {
          state = r.state;
          renderAccounts();
        }
      })
      .catch(() => {})
      .finally(() => { autoUsageSyncing = false; });
  }

  // 页签切换
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchTab(btn.dataset.tab);
      if (btn.dataset.tab === "accounts") maybeSyncOnlineQuotas();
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

  function setProxyFormVisible(visible) {
    $("addSlotForm").classList.toggle("hidden", !visible);
    $("btnAddProxyToggle").setAttribute("aria-expanded", String(visible));
  }

  async function handleQuickAddAndLogin(body = {}) {
    const btn = $("btnAddSlotToggle");
    const submit = $("addSlotForm").querySelector('[type="submit"]');
    if (btn.disabled) return;
    btn.disabled = submit.disabled = true;
    btn.textContent = "正在打开登录窗...";
    try {
      const r = await api("/api/accounts/add-and-login", { method: "POST", body });
      state = r.state;
      $("addSlotForm").reset();
      setProxyFormVisible(false);
      renderAll();
      startAutoLoginWatch(r.account.id, { cleanupIfAbandoned: !r.reused, isNew: true });
      showToast("已打开登录窗，请登录 Google 账号，完成后将自动识别并保存");
    } catch (e) { showToast(e.message); }
    finally {
      btn.disabled = submit.disabled = false;
      btn.textContent = "+ 添加账号";
    }
  }
  window.__lensAddAndLogin = handleQuickAddAndLogin;
  $("btnAddSlotToggle").addEventListener("click", () => handleQuickAddAndLogin());
  $("btnAddProxyToggle").addEventListener("click", () => setProxyFormVisible($("addSlotForm").classList.contains("hidden")));
  $("btnCancelAdd").addEventListener("click", () => setProxyFormVisible(false));
  $("addSlotForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    handleQuickAddAndLogin({
      label: $("newLabel").value.trim(),
      note: $("newNote").value.trim(),
      proxy: $("newProxy").value.trim()
    });
  });

  function renderGuestCard() {
    const a = state.guestAccount;
    if (!a) return;
    const button = (act, label) => `<button type="button" class="btn btn-sm ${act === 'open-chat' ? 'primary' : ''}" data-act="${act}" data-id="guest">${label}</button>`;
    $("guestAccountCard").innerHTML = `<div class="slot-card guest-slot-card ${a.isActive ? 'active-slot' : ''}">
      <div class="slot-top"><strong>未登录（免登访客）</strong><span class="pill">${a.browserRunning && a.lastStatus === 'ready' ? '访客在线' : '免登可用'}</span>${a.isActive ? '<span class="pill active">当前默认</span>' : ''}</div>
      <div class="slot-meta">模型：${esc(a.detectedModel || '免费基础版')} · 独立代理：${esc(a.proxy || '继承全局')} · CDP:${a.port}</div>
      <p class="muted">支持：基础文字问答与简单联网查询 · 不支持：Neon 档位、文件上传、画图/视频/Canvas 与云端历史</p>
      <div class="slot-actions">${button('open-chat','✨ 访客对话')}${a.isActive ? '' : button('activate','设为默认')}${button('inspect','检测状态')}${button('edit','🌐 独立代理')}${a.browserRunning ? button('stop','休眠关闭') : ''}</div>
      ${editingAccountId === 'guest' ? `<div class="slot-edit-form"><input id="editProxy_guest" aria-label="访客独立代理" placeholder="留空继承全局代理" value="${esc(a.proxy)}">${button('save-edit','保存修改')}${button('cancel-edit','取消')}</div>` : ''}</div>`;
  }

  $("tab-accounts").addEventListener("click", async (ev) => {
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
        const r = await api("/api/accounts/update", { method: "POST", body: id === "guest" ? { id, proxy } : { id, label, note, proxy } });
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
        showToast("已切换默认激活账号");
      } else if (act === "login") {
        const r = await api("/api/accounts/open-login", { method: "POST", body: { id } });
        state = r.state;
        renderAll();
        startAutoLoginWatch(id);
        showToast(r.message || "已打开登录窗口，登录后将自动检测并更新状态");
      } else if (act === "mark-consent") {
        const r = await api("/api/accounts/task-consent", { method: "POST", body: { id, status: "accepted" } });
        state = r.state;
        renderAll();
        showToast("已标记该账号「任务」模式已授权");
      } else if (act === "refresh-usage") {
        showToast("正在后台静默拉取当前用量与每周限额...");
        const r = await api("/api/accounts/usage", { method: "POST", body: { id, forceRefresh: true } });
        state = r.state;
        renderAll();
        if (r.loginRequired) showToast("该账号尚未登录 Google 账号");
        else if (r.challengeRequired) showToast("触发安全验证，请打开登录窗处理");
        else if (r.usageQuota) showToast("双额度已更新");
        else showToast("未能解析该账号的额度页面");
      } else if (act === "inspect") {
        showToast("正在连接探测账号状态...");
        const r = await api("/api/accounts/inspect", { method: "POST", body: { id, autoLaunch: true } });
        state = r.state;
        renderAll();
        showToast(`探测完成：${r.info?.status || "unknown"}`);
      } else if (act === "stop") {
        const r = await api("/api/accounts/stop", { method: "POST", body: { id } });
        state = r.state;
        renderAll();
        showToast("已休眠关闭该账号浏览器");
      } else if (act === "delete") {
        const isPending = btn.dataset.created || "";
        if (!isPending && !await window.askPanel(`确定移除账号 ${id} 及其独立浏览器数据吗？`)) return;
        stopAutoLoginWatch(id);
        const r = await api("/api/accounts/delete", { method: "POST", body: { id, deleteProfile: true, ...(isPending ? { pendingOnly: true, createdAt: Number(isPending) } : {}) } });
        state = r.state;
        renderAll();
        showToast(isPending ? "已取消添加" : "已移除账号");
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
    autoSaveSettings("cfgBrowserPath");
  });

  $("btnChatAvoidWidget")?.addEventListener("click", async () => {
    const next = !Boolean(state?.config?.avoidRightWidget);
    try {
      const r = await api("/api/settings", { method: "POST", body: { avoidRightWidget: next } });
      if (state) state.config = r.config;
      $("cfgAvoidWidget").checked = Boolean(r.config.avoidRightWidget);
      syncAvoidWidgetUi(r.config.avoidRightWidget, r.config.avoidRightOffsetPx);
      syncDependentSettingsUi();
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

  function syncDependentSettingsUi() {
    const avoidOn = Boolean($("cfgAvoidWidget")?.checked);
    const wrapAvoid = $("wrapAvoidOffset");
    const inpAvoid = $("cfgAvoidOffset");
    if (wrapAvoid) {
      wrapAvoid.classList.toggle("is-disabled", !avoidOn);
      if (!avoidOn) wrapAvoid.title = "需先勾选「底部对话框右侧向左避让」才会生效";
      else wrapAvoid.removeAttribute("title");
    }
    if (inpAvoid) inpAvoid.disabled = !avoidOn;

    const parallelOn = Boolean($("cfgParallel")?.checked);
    const rowConc = $("rowCfgConcurrency");
    const inpConc = $("cfgMaxConcurrency");
    if (rowConc) {
      rowConc.classList.toggle("is-disabled", !parallelOn);
      if (!parallelOn) rowConc.title = "需先勾选「允许并行多会话派发」才会生效";
      else rowConc.removeAttribute("title");
    }
    if (inpConc) inpConc.disabled = !parallelOn;
  }

  function parseKeywords(raw) {
    const seen = new Set();
    const out = [];
    for (const part of String(raw ?? "").split(/[,，\n]/)) {
      const k = part.trim();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
      if (out.length >= 50) break;
    }
    return out;
  }

  function renderHiddenKeywordsPreview(raw) {
    const box = $("hiddenKeywordsPreview");
    if (!box) return;
    const keywords = parseKeywords(raw);
    box.innerHTML = keywords.length
      ? keywords.map((k) => `<span class="keyword-chip">${esc(k)}</span>`).join("")
      : '<span class="muted" style="font-size:11.5px;">未设置隐藏关键词</span>';
  }

  function syncCloudChatPrivacyUi() {
    const on = Boolean($("setAllowCloudChatRead")?.checked);
    const inp = $("setHiddenChatKeywords");
    const block = $("cloudChatPrivacyBlock");
    if (inp) {
      inp.classList.toggle("is-disabled", !on);
      inp.placeholder = on
        ? "支持中英文逗号或换行分隔，例如：银行, 密码, 隐私（命中任意关键词的云端会话标题会在列表、匹配与读取时自动隐藏，最多 50 条）"
        : "已关闭云端历史会话读取，关键词仍可编辑但暂不生效";
    }
    if (block) block.classList.toggle("is-off", !on);
  }

  let _autoSaveTimer = null;
  function collectSettingsPayload() {
    const lockWorkMode = Boolean($("cfgLockWorkMode")?.checked);
    const workMode = $("cfgDefaultWorkMode").value === "chat" ? "chat" : "task";
    const avoidRightWidget = Boolean($("cfgAvoidWidget")?.checked);
    const avoidRightOffsetPx = Math.max(80, Math.min(420, Number($("cfgAvoidOffset")?.value) || 185));
    const defaultProxy = ($("cfgDefaultProxy")?.value ?? "").trim();
    return {
      browserPath: $("cfgBrowserPath").value.trim(),
      defaultProxy,
      proxyBypassList: ($("cfgProxyBypass")?.value ?? "localhost;127.0.0.1").trim(),
      backgroundMode: $("cfgBgMode")?.value === "headed-minimized" ? "headed-minimized" : "headless",
      stealthMode: $("cfgStealthMode") ? $("cfgStealthMode").checked : true,
      humanJitter: $("cfgHumanJitter") ? $("cfgHumanJitter").checked : true,
      failoverRequireDistinctProxy: $("cfgDistinctProxyFailover") ? $("cfgDistinctProxyFailover").checked : true,
      batchStaggerMs: Math.max(0, Math.min(15000, Number($("cfgBatchStagger")?.value ?? 3000) || 0)),
      minRequestIntervalMs: Math.max(0, Math.min(10000, Number($("cfgMinReqInterval")?.value ?? 1500) || 0)),
      riskCooldownSec: Math.max(30, Math.min(3600, Number($("cfgRiskCooldown")?.value ?? 300) || 300)),
      lockWorkMode,
      defaultWorkMode: workMode,
      defaultModelHint: $("cfgDefaultModel").value.trim(),
      defaultThinkingLevel: (!lockWorkMode || workMode === "chat") ? $("cfgDefaultThinking").value.trim() : "",
      maxConcurrencyPerAccount: Math.max(1, Math.min(6, Number($("cfgMaxConcurrency").value) || 2)),
      defaultTimeoutSec: Number($("cfgTimeout").value) || 180,
      deepResearchTimeoutSec: Number($("cfgDrTimeout").value) || 600,
      launchMinimized: $("cfgMinimized").checked,
      autoStopPreviousAccount: $("cfgAutoStop").checked,
      appWindowMode: $("cfgAppMode").checked,
      avoidRightWidget,
      avoidRightOffsetPx,
      enableFailoverSwitch: $("cfgFailover").checked,
      enableParallelBatch: $("cfgParallel").checked,
      perTurnReinforce: $("cfgPerTurnReinforce").checked,
      allowCloudChatRead: Boolean($("setAllowCloudChatRead")?.checked),
      hiddenChatKeywords: parseKeywords($("setHiddenChatKeywords")?.value || "")
    };
  }

  function describeSettingChange(changedId, payload) {
    switch (changedId) {
      case "cfgLockWorkMode":
        return payload.lockWorkMode
          ? `已开启「限定工作模式」（当前仅使用${payload.defaultWorkMode === "chat" ? "对话" : "任务"}模式）`
          : "已关闭「限定工作模式」（恢复由 AI 自动判断对话 / 任务）";
      case "cfgDefaultWorkMode":
        return `已将「限定工作模式」切换为「${payload.defaultWorkMode === "chat" ? "仅使用对话模式" : "仅使用任务模式"}」`;
      case "cfgDefaultModel": {
        const map = { Neon: "4 Neon", Hydrogen: "4 Hydrogen", Carbon: "4 Carbon", auto: "自动" };
        return `已将「默认模型档位」设为「${map[payload.defaultModelHint] || payload.defaultModelHint || "Neon"}」`;
      }
      case "cfgDefaultThinking":
        return `已将「对话模式默认思考等级」设为「${payload.defaultThinkingLevel || "沿用页面当前默认"}」`;
      case "cfgBrowserPath":
        return payload.browserPath ? "已更新「自定义浏览器路径」" : "已清空「自定义浏览器路径」（恢复自动探测）";
      case "cfgDefaultProxy":
      case "cfgProxyPageDefault":
        return payload.defaultProxy ? `已将「全局专用代理」设为 ${payload.defaultProxy}（休眠重启浏览器生效）` : "已清空「全局专用代理」（改走系统默认网络）";
      case "cfgProxyBypass":
        return `已更新「代理绕过列表」为 ${payload.proxyBypassList || "(空)"}`;
      case "cfgBgMode":
        return payload.backgroundMode === "headless"
          ? "已将后台运行形态切为「纯无头模式 (--headless=new)」"
          : "已将后台运行形态切为「真有头最小化窗口（推荐）」";
      case "cfgStealthMode":
        return payload.stealthMode ? "已开启「反自动化隐身特征」" : "已关闭「反自动化隐身特征」";
      case "cfgHumanJitter":
        return payload.humanJitter ? "已开启「人类节奏随机抖动」" : "已关闭「人类节奏随机抖动」";
      case "cfgDistinctProxyFailover":
        return payload.failoverRequireDistinctProxy ? "已开启「同出口 IP 防连坐保护」" : "已关闭「同出口 IP 防连坐保护」";
      case "cfgBatchStagger":
        return `已将「批量并发错峰间隔」设为 ${payload.batchStaggerMs} ms`;
      case "cfgMinReqInterval":
        return `已将「同出口最小请求间隔」设为 ${payload.minRequestIntervalMs} ms`;
      case "cfgRiskCooldown":
        return `已将「风控熔断冷却时长」设为 ${payload.riskCooldownSec} 秒`;
      case "cfgMaxConcurrency":
        return `已将「单账号最大并行会话数」设为 ${payload.maxConcurrencyPerAccount}`;
      case "cfgTimeout":
        return `已将「普通任务超时」设为 ${payload.defaultTimeoutSec} 秒`;
      case "cfgDrTimeout":
        return `已将「Deep Research 超时」设为 ${payload.deepResearchTimeoutSec} 秒`;
      case "cfgMinimized":
        return payload.launchMinimized ? "已开启「后台拉起浏览器最小化」" : "已关闭「后台拉起浏览器最小化」";
      case "cfgAutoStop":
        return payload.autoStopPreviousAccount ? "已开启「切换账号自动休眠旧账号浏览器」" : "已关闭「切换账号自动休眠旧账号浏览器」";
      case "cfgAppMode":
        return payload.appWindowMode ? "已开启「原网页纯净独立窗口 (--app)」" : "已关闭「原网页纯净独立窗口 (--app)」";
      case "cfgAvoidWidget":
        return payload.avoidRightWidget
          ? `已开启「底部对话框避让挂件」（避让宽度 ${payload.avoidRightOffsetPx} px）`
          : "已关闭「底部对话框避让挂件」";
      case "cfgAvoidOffset":
        return `已将「避让挂件宽度」调整为 ${payload.avoidRightOffsetPx} px`;
      case "cfgFailover":
        return payload.enableFailoverSwitch ? "已开启「限流/异常自动切号重试」" : "已关闭「限流/异常自动切号重试」";
      case "cfgParallel":
        return payload.enableParallelBatch ? "已开启「并行多会话派发」" : "已关闭「并行多会话派发」";
      case "cfgPerTurnReinforce":
        return payload.perTurnReinforce ? "已开启「外接自定义模型每轮轻量提醒」" : "已关闭「外接自定义模型每轮轻量提醒」";
      default:
        return "设置已保存并生效";
    }
  }

  async function autoSaveSettings(changedId = "") {
    if (_autoSaveTimer) {
      clearTimeout(_autoSaveTimer);
      _autoSaveTimer = null;
    }
    const payload = collectSettingsPayload();
    syncWorkModeSettingUi();
    syncDependentSettingsUi();
    syncAppModeButton(payload.appWindowMode);
    syncAvoidWidgetUi(payload.avoidRightWidget, payload.avoidRightOffsetPx);
    try {
      const r = await api("/api/settings", { method: "POST", body: payload });
      if (state && r?.config) state.config = r.config;
      const cfg = r?.config || payload;
      syncBenchWorkModeUi();
      syncAppModeButton(cfg.appWindowMode);
      syncAvoidWidgetUi(cfg.avoidRightWidget, cfg.avoidRightOffsetPx);
      window.AzureLensProxy?.render(state);
      showToast(describeSettingChange(changedId, cfg));
    } catch (e) {
      showToast(e.message || "保存失败");
    }
  }

  function scheduleAutoSaveSettings(changedId = "", delayMs = 300) {
    if (_autoSaveTimer) clearTimeout(_autoSaveTimer);
    _autoSaveTimer = setTimeout(() => { autoSaveSettings(changedId); }, delayMs);
  }

  // 所有下拉与勾选类设置：改动立即热切生效并自动保存
  for (const id of [
    "cfgLockWorkMode", "cfgDefaultWorkMode", "cfgDefaultModel", "cfgDefaultThinking",
    "cfgMinimized", "cfgAutoStop", "cfgAppMode", "cfgAvoidWidget",
    "cfgFailover", "cfgParallel", "cfgPerTurnReinforce",
    "cfgBgMode", "cfgStealthMode", "cfgHumanJitter", "cfgDistinctProxyFailover",
    "setAllowCloudChatRead"
  ]) {
    $(id)?.addEventListener("change", () => { autoSaveSettings(id); });
  }

  $("setAllowCloudChatRead")?.addEventListener("change", () => {
    syncCloudChatPrivacyUi();
  });
  $("setHiddenChatKeywords")?.addEventListener("input", (e) => {
    renderHiddenKeywordsPreview(e.target.value);
  });

  // 所有文本与数字输入类设置：输入防抖自动保存，失焦/回车立即保存
  // 代理输入框在输入阶段仅同步两处输入框文本，待失焦或回车（change）时再校验保存，避免打字中途弹出格式错误提示
  for (const id of [
    "cfgBrowserPath", "cfgDefaultProxy", "cfgProxyPageDefault", "cfgProxyBypass",
    "cfgMaxConcurrency", "cfgTimeout", "cfgDrTimeout", "cfgAvoidOffset",
    "cfgBatchStagger", "cfgMinReqInterval", "cfgRiskCooldown", "setHiddenChatKeywords"
  ]) {
    $(id)?.addEventListener("input", () => {
      if (id === "cfgProxyPageDefault" && $("cfgDefaultProxy")) {
        $("cfgDefaultProxy").value = $("cfgProxyPageDefault").value;
        return;
      }
      if (id === "cfgDefaultProxy" && $("cfgProxyPageDefault")) {
        $("cfgProxyPageDefault").value = $("cfgDefaultProxy").value;
        return;
      }
      if (id === "cfgAvoidOffset") {
        const on = Boolean($("cfgAvoidWidget")?.checked);
        const px = Math.max(80, Math.min(420, Number($("cfgAvoidOffset")?.value) || 185));
        syncAvoidWidgetUi(on, px);
      }
      scheduleAutoSaveSettings(id, 300);
    });
    $(id)?.addEventListener("change", () => {
      if (id === "cfgProxyPageDefault" && $("cfgDefaultProxy")) {
        $("cfgDefaultProxy").value = $("cfgProxyPageDefault").value;
      } else if (id === "cfgDefaultProxy" && $("cfgProxyPageDefault")) {
        $("cfgProxyPageDefault").value = $("cfgDefaultProxy").value;
      }
      autoSaveSettings(id);
    });
  }

  $("benchWorkMode")?.addEventListener("change", syncBenchWorkModeUi);
  $("benchAccount")?.addEventListener("change", syncBenchWorkModeUi);
  $("btnBenchOpenAuth")?.addEventListener("click", async () => {
    const id = $("benchAccount")?.value || state?.config?.activeAccountId || "";
    try {
      const r = await api("/api/accounts/open-login", { method: "POST", body: { id } });
      showToast(r.message || "已打开原网页，请在「任务」模式发任意一句并点一次「继续」完成首次授权");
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
          workMode: $("benchWorkMode").value,
          modelHint: $("benchModelHint").value.trim(),
          thinkingLevel: $("benchThinkingLevel").disabled ? "" : $("benchThinkingLevel").value.trim(),
          chatUrl: $("benchChatUrl").value.trim(),
          files,
          prompt
        }
      });
      $("benchResultBox").classList.remove("hidden");
      $("benchMeta").innerHTML = `
        <span>账号: ${esc(r.accountLabel)}</span>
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

  window.loadState = refreshState;
  window.AzureLensMonitor?.init({
    api,
    getState: () => state,
    refreshState,
    showToast,
    switchTab
  });

  window.AzureLensProxy?.init({
    api,
    getState: () => state,
    refreshState,
    showToast,
    autoSaveSettings
  });

  $("btnClearHistory").addEventListener("click", async () => {
    if (!await window.askPanel("确定清空所有执行监控历史吗？")) return;
    const r = await api("/api/history/clear", { method: "POST", body: {} });
    state.history = r.history || [];
    renderHistory();
    showToast("已清空执行监控历史");
  });

  // 初始刷新：若默认账号曾登录就绪或在线，自动在后台隐形无感重连（关掉原网页窗口也不会断联）
  refreshState()
    .then(() => {
      const active = (state?.accounts || []).find((a) => a.isActive) || state?.accounts?.[0];
      const shouldAuto = Boolean(active && (active.browserRunning || active.lastStatus === "ready"));
      window.AzureLensChat?.syncState({ autoLaunch: shouldAuto, silent: true });
      // 对已打开登录窗但尚未识别完毕的账号自动后台检测
      for (const a of state?.accounts || []) {
        if (a.browserRunning && (a.lastStatus !== "ready" || !a.detectedEmail || !a.accountAvatarDataUrl)) {
          startAutoLoginWatch(a.id, 12);
        }
      }
    })
    .catch((e) => showToast(`初始化失败：${e.message}`));
})();
