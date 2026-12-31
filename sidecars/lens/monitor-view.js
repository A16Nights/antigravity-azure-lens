// 苍蓝星瞳 · 执行监控模块（对齐苍蓝协奏台：实时进度 + 阶段轨迹 + 点击内联展开）
window.AzureLensMonitor = (() => {
  let ctx = null;
  const expandedIds = new Set();
  let onlyRunning = false;
  let statusFilter = "all";
  let searchQuery = "";
  let pollTimer = null;
  let tickTimer = null;
  let prevActiveIds = new Set();
  let bound = false;

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function fmtTime(ts) {
    if (!ts) return "-";
    try {
      return new Date(ts).toLocaleString("zh-CN", { hour12: false });
    } catch {
      return String(ts);
    }
  }

  function fmtDur(ms) {
    const n = Number(ms) || 0;
    if (n <= 0) return "-";
    if (n < 1000) return `${n}ms`;
    if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
    const m = Math.floor(n / 60000);
    const s = ((n % 60000) / 1000).toFixed(0);
    return `${m}m ${s}s`;
  }

  function fmtLiveDur(startedAt) {
    const diff = Math.max(0, Date.now() - (Number(startedAt) || Date.now()));
    return fmtDur(diff);
  }

  function statusMeta(st) {
    if (st === "cancelled" || st === "aborted") return { cls: "warn", label: "已主动中止" };
    if (st === "ok" || st === "completed") return { cls: "ok", label: "已完成" };
    if (st === "consent_required") return { cls: "warn", label: "需授权任务模式" };
    if (st === "login_required") return { cls: "warn", label: "需手动登录" };
    if (st === "challenge_required") return { cls: "warn", label: "需安全验证" };
    if (st === "running") return { cls: "live", label: "正在执行" };
    return { cls: "err", label: "执行失败" };
  }

  function sourceLabel(src) {
    if (src === "mcp-batch") return "MCP 并行";
    if (src === "bench") return "面板试跑";
    if (src === "mcp") return "MCP 派发";
    return src || "MCP 派发";
  }

  function workModeBadgeHtml(workMode, thinkingLevel) {
    if (workMode === "task") return `<span class="mon-badge neutral">任务</span>`;
    if (workMode === "chat") {
      return `<span class="mon-badge neutral">对话${thinkingLevel ? ` · 思考 ${esc(thinkingLevel)}` : ""}</span>`;
    }
    return "";
  }

  function deepResearchBadgeHtml(mode) {
    return mode === "deep_research" ? `<span class="mon-badge live">Deep Research</span>` : "";
  }

  async function copyText(text, okMsg = "已复制到剪贴板") {
    const val = String(text || "");
    if (!val) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(val);
        ctx?.showToast(okMsg);
        return;
      }
    } catch {}
    try {
      const ta = document.createElement("textarea");
      ta.value = val;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      ctx?.showToast(okMsg);
    } catch {
      ctx?.showToast("复制失败，请手动选中复制");
    }
  }

  function updateTabBadge(activeList) {
    const tabBtn = document.querySelector('button.tab[data-tab="history"]');
    if (!tabBtn) return;
    const count = activeList.length;
    tabBtn.textContent = count > 0 ? `执行监控 (${count} 运行中)` : "执行监控";
  }

  function renderActiveRuns() {
    const box = document.getElementById("activeRunsSection");
    if (!box) return;
    const list = Array.isArray(ctx?.getState()?.activeRuns) ? ctx.getState().activeRuns : [];
    updateTabBadge(list);

    if (!list.length) {
      box.innerHTML = `
        <div class="live-strip">
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="live-dot"></span>
            <span><strong>实时工作状态：</strong>当前空闲待命中，主脑或面板派发 Neon 副脑任务时将自动显示实时阶段与并行进度</span>
          </div>
          <span style="font-size:11px;opacity:0.78;">自动监测中</span>
        </div>
      `;
      return;
    }

    box.innerHTML = list.map((r) => {
      const step = Number(r.step) || 0;
      const total = Number(r.totalSteps) || 6;
      const pct = Math.min(96, Math.max(10, Math.round((step / Math.max(1, total)) * 100)));
      const recentSteps = Array.isArray(r.stepsLog) ? r.stepsLog.slice(-4).reverse() : [];
      const tier = r.modelDetected || r.modelRequested || "Neon";
      return `
        <div class="live-card">
          <div class="run-head" style="margin-bottom:4px;">
            <div class="run-badges">
              <span class="live-dot running"></span>
              <span class="mon-badge live">正在执行</span>
              ${deepResearchBadgeHtml(r.mode)}
              ${workModeBadgeHtml(r.workMode, r.thinkingLevel)}
              <span class="mon-badge tier">档位 · ${esc(tier)}</span>
              <span class="mon-badge ${r.isolatedTab ? "tab-iso" : "neutral"}">${r.isolatedTab ? "并行临时页" : "常规后台页"}</span>
              <span class="mon-badge neutral">${esc(sourceLabel(r.source))}</span>
              <span style="font-size:12px;color:var(--neko-muted,var(--muted));">${esc(r.accountLabel || r.accountId || "-")}</span>
            </div>
            <div class="run-head-right">
              <span class="live-elapsed" data-started="${Number(r.startedAt) || Date.now()}" style="font-size:12px;font-weight:700;color:#38bdf8;">已耗时 ${fmtLiveDur(r.startedAt)}</span>
              <button type="button" class="btn btn-sm" data-cancel-run="${esc(r.runId)}" ${r.cancelRequested ? "disabled" : ""}>${r.cancelRequested ? "正在中止..." : "中止"}</button>
            </div>
          </div>
          <div class="run-title">${esc(r.promptPreview || "(正在执行星瞳分析任务)")}</div>
          <div class="run-meta">
            <span>阶段: <strong>${esc(r.currentStage || "准备中")}</strong> (${step}/${total})</span>
            ${r.currentAction ? `<span>当前动作: ${esc(r.currentAction)}</span>` : ""}
            ${r.outputChars ? `<span>已输出: <strong>${r.outputChars}</strong> 字</span>` : ""}
            ${r.filesCount ? `<span>附件: ${r.filesCount} 个</span>` : ""}
          </div>
          <div class="live-progress-track"><div class="live-progress-fill" style="width:${pct}%;"></div></div>
          ${r.livePreview ? `<div class="live-preview-box">实时输出摘录：${esc(r.livePreview)}</div>` : ""}
          ${recentSteps.length ? `
            <div class="live-steps">
              ${recentSteps.map((s) => `
                <div class="live-step-row">
                  <span>• <strong>${esc(s.stage)}</strong>：${esc(s.detail)}</span>
                  <span>+${fmtDur(s.elapsedMs)}</span>
                </div>
              `).join("")}
            </div>
          ` : ""}
        </div>
      `;
    }).join("");
  }

  function renderStats(items) {
    const box = document.getElementById("monitorStats");
    if (!box) return;
    const total = items.length;
    const okList = items.filter((x) => x.status === "ok");
    const errCount = total - okList.length;
    const rate = total ? `${Math.round((okList.length / total) * 100)}%` : "-";
    const avgMs = okList.length
      ? Math.round(okList.reduce((acc, x) => acc + (Number(x.durationMs) || 0), 0) / okList.length)
      : 0;
    const isolatedCnt = items.filter((x) => x.isolatedTab).length;
    box.innerHTML = `
      <span class="mon-stat-chip">总记录 <strong>${total}</strong></span>
      <span class="mon-stat-chip">成功率 <strong>${rate}</strong>${errCount ? ` (异常 ${errCount})` : ""}</span>
      <span class="mon-stat-chip">平均耗时 <strong>${avgMs ? fmtDur(avgMs) : "-"}</strong></span>
      ${isolatedCnt ? `<span class="mon-stat-chip">并行临时页 <strong>${isolatedCnt}</strong></span>` : ""}
    `;
  }

  function renderDetailHtml(h) {
    const fullPrompt = h.prompt || h.promptPreview || "";
    const steps = Array.isArray(h.stepsLog) ? h.stepsLog : [];
    const sources = Array.isArray(h.sources) ? h.sources : [];
    const warnings = Array.isArray(h.warnings) ? h.warnings : [];
    const failover = Array.isArray(h.failoverHistory) ? h.failoverHistory : [];
    const modelLine = h.modelRequested && h.modelDetected && h.modelRequested.toLowerCase() !== h.modelDetected.toLowerCase()
      ? `${h.modelRequested} → ${h.modelDetected}`
      : (h.modelDetected || h.modelRequested || "页面默认");
    const renderedMd = h.answer
      ? (window.GemMarkdown?.render ? window.GemMarkdown.render(h.answer) : `<pre style="white-space:pre-wrap;margin:0;">${esc(h.answer)}</pre>`)
      : "";

    return `
      <div class="run-detail">
        <div class="run-kv-grid">
          <div class="run-kv-item">
            <span class="run-kv-label">账号槽位</span>
            <span class="run-kv-val">${esc(h.accountLabel || h.accountId || "-")}${h.detectedEmail ? ` (${esc(h.detectedEmail)})` : ""}</span>
          </div>
          <div class="run-kv-item">
            <span class="run-kv-label">工作模式 / 模型档位</span>
            <span class="run-kv-val">${h.workMode === "task" ? "任务" : h.workMode === "chat" ? `对话${h.thinkingLevel ? `（思考 ${esc(h.thinkingLevel)}）` : ""}` : "默认"} · ${esc(modelLine)}${h.mode === "deep_research" ? " · Deep Research" : ""}</span>
          </div>
          <div class="run-kv-item">
            <span class="run-kv-label">执行通道与来源</span>
            <span class="run-kv-val">${esc(sourceLabel(h.source))} · ${h.isolatedTab ? "并行临时页（用完已自动关闭）" : "常规后台页（常驻复用）"}</span>
          </div>
          <div class="run-kv-item">
            <span class="run-kv-label">时间与规模</span>
            <span class="run-kv-val">${fmtDur(h.durationMs)} · ${Number(h.answerLength || (h.answer || "").length)} 字 · ${Number(h.sourcesCount || sources.length)} 条来源</span>
          </div>
          ${h.chatUrl ? `
            <div class="run-kv-item" style="grid-column: 1 / -1;">
              <span class="run-kv-label">Gemini 会话链接</span>
              <span class="run-kv-val">${esc(h.chatUrl)}</span>
            </div>
          ` : ""}
        </div>

        <div>
          <div class="run-section-head">
            <span>完整派发指令（${fullPrompt.length} 字）</span>
            <button type="button" class="btn btn-sm" data-hact="copy-prompt" data-hid="${esc(h.id)}">复制指令</button>
          </div>
          <div class="run-prompt-box">${esc(fullPrompt)}</div>
        </div>

        ${h.files?.length ? `
          <div>
            <div class="run-section-head"><span>上传本机附件（${h.files.length} 个）</span></div>
            <div class="run-badges">
              ${h.files.map((f) => `<span class="mon-badge neutral">📎 ${esc(f)}</span>`).join("")}
            </div>
          </div>
        ` : ""}

        ${warnings.length || failover.length ? `
          <div class="mon-warn-list">
            ${warnings.map((w) => `<div>⚠ ${esc(w)}</div>`).join("")}
            ${h.failoverFrom ? `<div>↻ 触发限流容灾：已从 ${esc(h.failoverFrom)} 自动切换至 ${esc(h.accountId)} 重试成功</div>` : ""}
          </div>
        ` : ""}

        ${steps.length ? `
          <div>
            <div class="run-section-head"><span>执行阶段轨迹（共 ${steps.length} 步）</span></div>
            <div class="step-timeline">
              ${steps.map((s) => `
                <div class="step-node ${s.ok === false ? "is-err" : ""}">
                  <div class="step-node-main">
                    <span class="step-node-title">第 ${s.step} 步 · ${esc(s.stage)}</span>
                    <span class="step-node-detail">${esc(s.detail)}</span>
                  </div>
                  <span class="step-node-time">+${fmtDur(s.elapsedMs)}</span>
                </div>
              `).join("")}
            </div>
          </div>
        ` : ""}

        ${sources.length ? `
          <div>
            <div class="run-section-head"><span>引用来源（${sources.length} 条）</span></div>
            <div class="mon-sources-list">
              ${sources.map((src) => {
                const rawUrl = String(src.url || "").trim();
                const safeHref = /^https?:\/\//i.test(rawUrl) ? rawUrl : "#";
                return `
                <a class="mon-source-chip" href="${esc(safeHref)}" target="_blank" rel="noopener noreferrer" title="${esc(rawUrl || src.title)}">
                  🔗 ${esc(src.title || rawUrl)}
                </a>
              `;
              }).join("")}
            </div>
          </div>
        ` : ""}

        ${h.error ? `
          <div>
            <div class="run-section-head"><span style="color:#fb7185;">错误信息</span></div>
            <div class="mon-err-box">${esc(h.error)}</div>
          </div>
        ` : ""}

        ${renderedMd ? `
          <div>
            <div class="run-section-head">
              <span>完整分析结论（${Number(h.answerLength || h.answer.length)} 字）</span>
              <button type="button" class="btn btn-sm" data-hact="copy-answer" data-hid="${esc(h.id)}">复制结论</button>
            </div>
            <div class="mon-md-box">${renderedMd}</div>
          </div>
        ` : ""}
      </div>
    `;
  }

  function renderHistory() {
    renderActiveRuns();
    const box = document.getElementById("historyList");
    if (!box) return;
    const allItems = Array.isArray(ctx?.getState()?.history) ? ctx.getState().history : [];
    renderStats(allItems);

    if (onlyRunning) {
      const activeCount = (ctx?.getState()?.activeRuns || []).length;
      box.innerHTML = activeCount
        ? ""
        : '<div class="live-strip">当前没有正在运行的星瞳任务，点击上方「显示全部」可查看完整执行历史~</div>';
      return;
    }

    const q = searchQuery.trim().toLowerCase();
    const filtered = allItems.filter((h) => {
      if (statusFilter === "ok" && h.status !== "ok") return false;
      if (statusFilter === "err" && h.status === "ok") return false;
      if (q) {
        const hay = [
          h.accountLabel,
          h.modelDetected,
          h.modelRequested,
          h.prompt,
          h.promptPreview,
          h.answerPreview,
          h.error
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      box.innerHTML = allItems.length
        ? '<p class="muted">没有符合当前筛选条件的执行记录。</p>'
        : '<p class="muted">还没有执行记录，去「副脑派单」试跑一条或让主脑直接调用 lens_ask / lens_batch_ask 吧~</p>';
      return;
    }

    box.innerHTML = filtered.map((h) => {
      const st = statusMeta(h.status);
      const isOpen = expandedIds.has(h.id);
      const tier = h.modelDetected || h.modelRequested || "";
      const stepCount = Array.isArray(h.stepsLog) ? h.stepsLog.length : 0;
      const warnCount = Array.isArray(h.warnings) ? h.warnings.length : 0;
      const outLen = Number(h.answerLength || (h.answer ? h.answer.length : 0));
      const srcCnt = Number(h.sourcesCount || (Array.isArray(h.sources) ? h.sources.length : 0));
      return `
        <div class="run-card ${isOpen ? "is-open" : ""}" data-run-card="${esc(h.id)}">
          <div class="run-head">
            <div class="run-badges">
              <span class="mon-badge ${st.cls}">${esc(st.label)}</span>
              ${deepResearchBadgeHtml(h.mode)}
              ${workModeBadgeHtml(h.workMode, h.thinkingLevel)}
              ${tier ? `<span class="mon-badge tier">档位 · ${esc(tier)}</span>` : ""}
              <span class="mon-badge ${h.isolatedTab ? "tab-iso" : "neutral"}">${h.isolatedTab ? "并行临时页" : "常规后台页"}</span>
              <span class="mon-badge neutral">${esc(sourceLabel(h.source))}</span>
              ${h.failoverFrom ? `<span class="mon-badge warn">已切号容灾</span>` : ""}
              ${warnCount ? `<span class="mon-badge warn">${warnCount} 条警告</span>` : ""}
              <span style="font-size:12px;font-weight:600;color:var(--neko-text,var(--text));">${esc(h.accountLabel || h.accountId || "-")}</span>
            </div>
            <div class="run-head-right">
              <span>${fmtTime(h.startedAt || h.createdAt)}</span>
              <span class="run-caret">▾</span>
            </div>
          </div>
          <div class="run-title">${esc(h.promptPreview || h.prompt || "(无提示词)")}</div>
          <div class="run-meta">
            <span>耗时: <strong>${fmtDur(h.durationMs)}</strong></span>
            <span>输出: <strong>${outLen.toLocaleString()}</strong> 字</span>
            ${srcCnt ? `<span>引用来源: <strong>${srcCnt}</strong> 条</span>` : ""}
            ${stepCount ? `<span>阶段轨迹: ${stepCount} 步</span>` : ""}
            ${h.files?.length ? `<span>附件: ${esc(h.files.join("、"))}</span>` : ""}
          </div>
          ${!isOpen && h.answerPreview ? `<div class="run-preview">${esc(h.answerPreview)}</div>` : ""}
          ${!isOpen && h.error ? `<div class="run-preview" style="color:#fb7185;">报错：${esc(h.error)}</div>` : ""}
          <div class="run-actions-row">
            ${h.status === "consent_required" || h.status === "login_required" || h.status === "challenge_required"
              ? `<button type="button" class="btn primary btn-sm" data-hact="open-auth" data-acc="${esc(h.accountId)}">🔓 打开原网页完成确认</button>`
              : ""}
            ${h.chatUrl ? `<button type="button" class="btn primary btn-sm" data-hact="open-chat-url" data-url="${esc(h.chatUrl)}" data-acc="${esc(h.accountId)}">✨ 在原生对话打开</button>` : ""}
            ${h.answer ? `<button type="button" class="btn btn-sm" data-hact="copy-answer" data-hid="${esc(h.id)}">复制结论</button>` : ""}
            <button type="button" class="btn btn-sm danger" data-hact="delete" data-hid="${esc(h.id)}">删除</button>
          </div>
          ${isOpen ? renderDetailHtml(h) : ""}
        </div>
      `;
    }).join("");
  }

  function applyActiveUpdate(nextList) {
    const list = Array.isArray(nextList) ? nextList : [];
    const nextIds = new Set(list.map((r) => r.runId));
    let finishedAny = false;
    for (const oldId of prevActiveIds) {
      if (!nextIds.has(oldId)) {
        finishedAny = true;
        break;
      }
    }
    prevActiveIds = nextIds;
    const st = ctx?.getState();
    if (st) st.activeRuns = list;
    renderActiveRuns();
    if (onlyRunning) renderHistory();
    if (finishedAny && ctx?.refreshState) {
      ctx.refreshState().catch(() => {});
    }
  }

  async function pollOnce() {
    if (!ctx) return;
    if (document.hidden) {
      schedulePoll(4000);
      return;
    }
    try {
      const res = await ctx.api("/api/active-runs");
      const list = Array.isArray(res?.activeRuns) ? res.activeRuns : [];
      applyActiveUpdate(list);
      schedulePoll(list.length > 0 ? 1200 : 2800);
    } catch {
      schedulePoll(4500);
    }
  }

  function schedulePoll(ms) {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(pollOnce, ms);
  }

  function startElapsedTicker() {
    if (tickTimer) return;
    tickTimer = setInterval(() => {
      document.querySelectorAll(".live-elapsed[data-started]").forEach((el) => {
        el.textContent = `已耗时 ${fmtLiveDur(Number(el.dataset.started))}`;
      });
    }, 1000);
  }

  function bindEvents() {
    if (bound) return;
    bound = true;

    document.getElementById("activeRunsSection")?.addEventListener("click", async (ev) => {
      const btn = ev.target.closest("button[data-cancel-run]");
      const runId = btn?.dataset.cancelRun;
      if (!runId || btn.disabled) return;
      btn.disabled = true;
      btn.textContent = "正在中止...";
      try {
        const result = await ctx.api("/api/runs/cancel", { method: "POST", body: { runId } });
        applyActiveUpdate(result.activeRuns);
        ctx.showToast(result.cancelledCount === 0 ? "任务已不在运行中" : "已发送中止信号，后台正在释放标签页");
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "中止";
        ctx.showToast(`中止失败：${err.message || err}`);
      } finally {
        schedulePoll(400);
      }
    });

    document.getElementById("btnOnlyRunning")?.addEventListener("click", (ev) => {
      onlyRunning = !onlyRunning;
      const btn = ev.currentTarget;
      btn.classList.toggle("primary", onlyRunning);
      btn.textContent = onlyRunning ? "显示全部" : "仅看运行中";
      renderHistory();
    });

    document.getElementById("btnRefreshMonitor")?.addEventListener("click", async () => {
      try {
        await ctx.refreshState();
        ctx.showToast("已刷新执行监控");
      } catch (e) {
        ctx.showToast(e.message);
      }
    });

    document.getElementById("monStatusFilter")?.addEventListener("change", (ev) => {
      statusFilter = ev.target.value || "all";
      renderHistory();
    });

    document.getElementById("monSearchInput")?.addEventListener("input", (ev) => {
      searchQuery = ev.target.value || "";
      renderHistory();
    });

    document.getElementById("historyList")?.addEventListener("click", async (ev) => {
      const btn = ev.target.closest("button[data-hact]");
      if (btn) {
        ev.stopPropagation();
        const act = btn.dataset.hact;
        const hid = btn.dataset.hid || "";
        const item = (ctx?.getState()?.history || []).find((x) => x.id === hid);

        if (act === "open-auth") {
          try {
            const r = await ctx.api("/api/accounts/open-login", { method: "POST", body: { id: btn.dataset.acc || "" } });
            ctx.showToast(r.message || "已打开原网页窗口，请手动完成确认后重试");
          } catch (e) {
            ctx.showToast(e.message);
          }
          return;
        }
        if (act === "open-chat-url") {
          ctx.switchTab("chat");
          window.AzureLensChat?.openAccount(btn.dataset.acc || "", btn.dataset.url);
          ctx.showToast("正在原生对话中加载该会话");
          return;
        }
        if (act === "copy-answer" && item) {
          await copyText(item.answer || item.answerPreview || "", "已复制完整结论");
          return;
        }
        if (act === "copy-prompt" && item) {
          await copyText(item.prompt || item.promptPreview || "", "已复制完整指令");
          return;
        }
        if (act === "delete" && hid) {
          try {
            const r = await ctx.api("/api/history/delete", { method: "POST", body: { id: hid } });
            const st = ctx.getState();
            if (st) st.history = r.history || [];
            expandedIds.delete(hid);
            renderHistory();
            ctx.showToast("已删除该条执行记录");
          } catch (e) {
            ctx.showToast(e.message);
          }
          return;
        }
        return;
      }

      // 展开内容内部点击（选文字/点引用链接）不触发折叠
      if (ev.target.closest(".run-detail") || ev.target.closest("a")) return;

      const card = ev.target.closest(".run-card[data-run-card]");
      if (!card) return;
      const id = card.dataset.runCard;
      if (!id) return;
      if (expandedIds.has(id)) expandedIds.delete(id);
      else expandedIds.add(id);
      renderHistory();
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) schedulePoll(300);
    });
  }

  function init(options) {
    ctx = options;
    bindEvents();
    startElapsedTicker();
    schedulePoll(1200);
  }

  return {
    init,
    render: renderHistory,
    renderActiveRuns
  };
})();
