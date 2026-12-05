(() => {
  const $ = (id) => document.getElementById(id);
  let ctx = {
    api: null,
    getState: () => null,
    refreshState: async () => {},
    showToast: () => {},
    autoSaveSettings: async () => {}
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function normalizeProxyDisplay(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const withProto = /^[a-z0-9+.-]+:\/\//i.test(s) ? s : `http://${s}`;
    try {
      const u = new URL(withProto);
      const port = Number(u.port) || (u.protocol === "https:" ? 443 : (u.protocol.startsWith("socks") ? 1080 : 80));
      const host = String(u.hostname || "").replace(/^\[(.*)\]$/, "$1");
      const hostPart = host.includes(":") ? `[${host}]` : host;
      return `${u.protocol.toLowerCase()}//${hostPart}:${port}`.toLowerCase();
    } catch {
      return s.toLowerCase();
    }
  }

  function effectiveProxy(acc, cfg) {
    const raw = String(acc?.proxy || cfg?.defaultProxy || "").trim();
    return raw ? normalizeProxyDisplay(raw) : "direct";
  }

  let _lastSlotSig = "";

  function setInputIfNotFocused(el, val) {
    if (!el) return;
    if (document.activeElement === el) return;
    if (el.value !== String(val ?? "")) el.value = String(val ?? "");
  }

  function renderSlotProxyTable(state, { force = false } = {}) {
    const box = $("proxySlotList");
    if (!box) return;
    const cfg = state?.config || {};
    const list = state?.accounts || [];
    const sig = JSON.stringify({
      dp: cfg.defaultProxy || "",
      slots: list.map((a) => [a.id, a.label, a.detectedEmail || "", a.proxy || ""])
    });
    if (!force && sig === _lastSlotSig) return;
    // 若用户正在编辑某个槽位代理输入框，避免重绘打断光标和未保存草稿
    if (!force && document.activeElement && box.contains(document.activeElement)) return;
    _lastSlotSig = sig;
    if (!list.length) {
      box.innerHTML = '<p class="muted">暂无账号槽位</p>';
      return;
    }

    const exitCount = new Map();
    for (const a of list) {
      const k = effectiveProxy(a, cfg);
      exitCount.set(k, (exitCount.get(k) || 0) + 1);
    }

    box.innerHTML = list
      .map((a) => {
        const eff = effectiveProxy(a, cfg);
        const shared = (exitCount.get(eff) || 0) > 1;
        const badge = a.proxy
          ? (shared ? '<span class="pill warn">独立代理 · 与他号共用</span>' : '<span class="pill active">独立出口</span>')
          : (cfg.defaultProxy
              ? (shared ? '<span class="pill">继承全局 · 同出口</span>' : '<span class="pill active">继承全局</span>')
              : (shared ? '<span class="pill warn">系统直连 · 同出口</span>' : '<span class="pill">系统直连</span>'));
        return `
          <div class="proxy-slot-row" data-slot-id="${esc(a.id)}">
            <div class="proxy-slot-head">
              <div>
                <strong>${esc(a.label)}</strong>
                <span class="muted" style="margin-left:6px;font-size:11.5px;">${esc(a.detectedEmail || a.id)}</span>
              </div>
              ${badge}
            </div>
            <div class="proxy-slot-controls">
              <input type="text" class="proxy-slot-input" data-proxy-input="${esc(a.id)}" value="${esc(a.proxy || "")}" placeholder="留空继承全局代理，如 socks5://127.0.0.1:10808 或 http://127.0.0.1:7891" />
              <button type="button" class="btn btn-sm" data-proxy-act="test-slot" data-id="${esc(a.id)}">测通</button>
              <button type="button" class="btn primary btn-sm" data-proxy-act="save-slot" data-id="${esc(a.id)}">保存</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderCooldowns(state) {
    const box = $("riskCooldownList");
    if (!box) return;
    const list = state?.riskCooldowns || [];
    if (!list.length) {
      box.innerHTML = '<div class="risk-ok-banner">● 当前所有出口均处于正常可用状态，无风控熔断冷却记录。</div>';
      return;
    }
    box.innerHTML = list
      .map((c) => `
        <div class="risk-cool-item">
          <div class="risk-cool-info">
            <div><strong>出口：</strong><code>${esc(c.proxyKey === "direct" ? "系统直连 / 默认节点" : c.proxyKey)}</code> · <span class="pill warn">冷却剩余 ${c.remainingSec}s</span></div>
            <div class="muted" style="font-size:11.5px;margin-top:3px;">触发槽位：${esc(c.accountLabel || c.accountId || "-")} · 原因：${esc(c.reason || "Google 安全验证")}</div>
          </div>
          <button type="button" class="btn btn-sm" data-clear-proxy="${esc(c.proxyKey)}">解除冷却</button>
        </div>
      `)
      .join("");
  }

  function render(state) {
    const cfg = state?.config || {};
    setInputIfNotFocused($("cfgProxyPageDefault"), cfg.defaultProxy || "");
    setInputIfNotFocused($("cfgProxyBypass"), cfg.proxyBypassList ?? "localhost;127.0.0.1");
    if ($("cfgBgMode")) $("cfgBgMode").value = cfg.backgroundMode === "headed-minimized" ? "headed-minimized" : "headless";
    if ($("cfgStealthMode")) $("cfgStealthMode").checked = cfg.stealthMode !== false;
    if ($("cfgHumanJitter")) $("cfgHumanJitter").checked = cfg.humanJitter !== false;
    if ($("cfgDistinctProxyFailover")) $("cfgDistinctProxyFailover").checked = cfg.failoverRequireDistinctProxy !== false;
    setInputIfNotFocused($("cfgBatchStagger"), cfg.batchStaggerMs ?? 3000);
    setInputIfNotFocused($("cfgMinReqInterval"), cfg.minRequestIntervalMs ?? 1500);
    setInputIfNotFocused($("cfgRiskCooldown"), cfg.riskCooldownSec ?? 300);
    renderSlotProxyTable(state);
    renderCooldowns(state);
  }

  async function runProxyTest(proxyStr, labelEl) {
    const p = String(proxyStr || "").trim();
    if (!p) {
      ctx.showToast("当前未填写代理地址（留空表示走系统默认网络）");
      return;
    }
    if (labelEl) labelEl.textContent = "测试中...";
    try {
      const r = await ctx.api("/api/proxy/test", { method: "POST", body: { proxy: p } });
      const t = r?.test || {};
      if (t.ok) {
        const msg = `代理连通正常 (${t.protocol}://${t.host}:${t.port} · ${t.latencyMs}ms)`;
        if (labelEl) labelEl.textContent = `✓ ${msg}`;
        ctx.showToast(msg);
      } else {
        const msg = t.error || "代理连接失败";
        if (labelEl) labelEl.textContent = `✕ ${msg}`;
        ctx.showToast(msg);
      }
    } catch (e) {
      if (labelEl) labelEl.textContent = `✕ ${e.message}`;
      ctx.showToast(e.message || "代理测试失败");
    }
  }

  function bindEvents() {
    $("btnTestGlobalProxy")?.addEventListener("click", () => {
      runProxyTest($("cfgProxyPageDefault")?.value, $("globalProxyTestResult"));
    });

    $("btnClearGlobalProxy")?.addEventListener("click", async () => {
      if ($("cfgProxyPageDefault")) $("cfgProxyPageDefault").value = "";
      if ($("cfgDefaultProxy")) $("cfgDefaultProxy").value = "";
      if ($("globalProxyTestResult")) $("globalProxyTestResult").textContent = "";
      await ctx.autoSaveSettings("cfgDefaultProxy");
    });

    $("btnClearAllCooldowns")?.addEventListener("click", async () => {
      try {
        const r = await ctx.api("/api/risk/clear", { method: "POST", body: {} });
        const st = ctx.getState();
        if (st) st.riskCooldowns = r.riskCooldowns || [];
        renderCooldowns(st);
        ctx.showToast(r.cleared ? `已解除 ${r.cleared} 条风控冷却记录` : "当前没有生效中的风控冷却");
      } catch (e) {
        ctx.showToast(e.message);
      }
    });

    $("btnRestartBrowsersForProxy")?.addEventListener("click", async () => {
      try {
        await ctx.api("/api/accounts/stop", { method: "POST", body: {} });
        await ctx.refreshState();
        ctx.showToast("已休眠全部托管浏览器，下次调用将按最新代理与隐身参数重新启动");
      } catch (e) {
        ctx.showToast(e.message);
      }
    });

    $("proxySlotList")?.addEventListener("click", async (ev) => {
      const btn = ev.target.closest("button[data-proxy-act]");
      if (!btn) return;
      const act = btn.dataset.proxyAct;
      const id = btn.dataset.id;
      const inp = document.querySelector(`input[data-proxy-input="${CSS.escape(id)}"]`);
      const val = (inp?.value || "").trim();
      if (act === "test-slot") {
        await runProxyTest(val, null);
      } else if (act === "save-slot") {
        try {
          await ctx.api("/api/accounts/update", { method: "POST", body: { id, proxy: val } });
          await ctx.refreshState();
          ctx.showToast(val ? `已保存槽位独立代理（重启对应浏览器后生效）` : "已清空槽位独立代理（改回继承全局设置）");
        } catch (e) {
          ctx.showToast(e.message);
        }
      }
    });

    $("riskCooldownList")?.addEventListener("click", async (ev) => {
      const btn = ev.target.closest("button[data-clear-proxy]");
      if (!btn) return;
      const proxyKey = btn.dataset.clearProxy || "";
      try {
        const r = await ctx.api("/api/risk/clear", { method: "POST", body: { proxyKey } });
        const st = ctx.getState();
        if (st) st.riskCooldowns = r.riskCooldowns || [];
        renderCooldowns(st);
        ctx.showToast("已手动解除该出口风控冷却");
      } catch (e) {
        ctx.showToast(e.message);
      }
    });
  }

  window.AzureLensProxy = {
    init(options = {}) {
      ctx = { ...ctx, ...options };
      bindEvents();
    },
    render
  };
})();
