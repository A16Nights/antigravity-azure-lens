// 1:1 Gemini 原生内部模态弹窗引擎（库/已安排/学生/Gem/用量限额/个性化/指令/公开链接/新建笔记本/导入记忆/快捷切号，全在内部弹窗完成）
window.GemModal = (() => {
  let apiFn = null;
  let getAccountFn = null;
  let getAccountsListFn = null;
  let onApplyStateFn = null;
  let onPrefillPromptFn = null;
  let onSelectAccountFn = null;
  let onSwitchSuiteTabFn = null;
  let proxyImgFn = null;
  let toastFn = null;
  let currentKey = "";
  let currentRouteUrl = "";

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const META = {
    library: { title: "库", ico: "library", route: "/library" },
    scheduled: { title: "已安排", ico: "schedule", route: "/scheduled" },
    students: { title: "学生", ico: "school", route: "/students" },
    gems: { title: "Gem 管理器", ico: "gem", route: "/gems/view" },
    usage: { title: "用量限额", ico: "usage", route: "/usage" },
    personalization: { title: "个性化智能服务", ico: "personSpark", route: "/personalization-settings" },
    saved_info: { title: "给 Gemini 的指令", ico: "edit", route: "/saved-info" },
    sharing: { title: "你的公开链接", ico: "share", route: "/sharing" },
    notebooks_create: { title: "新建笔记本", ico: "notebook", route: "/notebooks/create" },
    import: { title: "将记忆导入 Gemini", ico: "openNew", route: "/import" },
    customize: { title: "自定义 Gemini", ico: "customizeHex", route: "/customize" },
    customize_connectors: { title: "自定义 Gemini · 关联应用", ico: "customizeHex", route: "/customize/connectors" },
    customize_skills: { title: "自定义 Gemini · 技能", ico: "customizeHex", route: "/customize/skills" },
    video: { title: "制作视频", ico: "makeVideo", route: "/app" },
    accounts_quick: { title: "切换 Google 账号", ico: "personSpark", route: "" }
  };

  function init(opts) {
    apiFn = opts.api;
    getAccountFn = opts.getAccount;
    getAccountsListFn = opts.getAccountsList;
    onApplyStateFn = opts.onApplyState;
    onPrefillPromptFn = opts.onPrefillPrompt;
    onSelectAccountFn = opts.onSelectAccount;
    onSwitchSuiteTabFn = opts.onSwitchSuiteTab;
    proxyImgFn = opts.proxyImg;
    toastFn = opts.toast;

    const backdrop = document.getElementById("gemModalBackdrop");
    document.getElementById("btnModalClose")?.addEventListener("click", close);
    document.getElementById("btnModalRefresh")?.addEventListener("click", () => {
      if (currentKey) open(currentKey, { refresh: true });
    });
    document.getElementById("btnModalPopWeb")?.addEventListener("click", async () => {
      if (!currentRouteUrl) return;
      try {
        await apiFn("/api/chat/open-route", { method: "POST", body: { account: getAccountFn(), route: currentRouteUrl } });
        toastFn?.("已在独立浏览器窗打开");
      } catch (e) { toastFn?.(e.message); }
    });
    // 禁止点击遮罩误关弹窗（防止框选文字拖出窗口时误关）
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && currentKey) close();
    });
    document.getElementById("gemModalBody")?.addEventListener("click", handleBodyClick);
  }

  function close() {
    currentKey = "";
    currentRouteUrl = "";
    document.getElementById("gemModalBackdrop")?.classList.add("hidden");
  }

  function setHeader(meta) {
    const ico = document.getElementById("gemModalIcon");
    const title = document.getElementById("gemModalTitle");
    const pop = document.getElementById("btnModalPopWeb");
    const ref = document.getElementById("btnModalRefresh");
    if (ico) ico.innerHTML = window.GemIcons ? window.GemIcons.get(meta.ico) : "";
    if (title) title.textContent = meta.title;
    if (pop) pop.classList.toggle("hidden", !meta.route);
    if (ref) ref.classList.toggle("hidden", !meta.route || currentKey === "notebooks_create" || currentKey === "import");
  }

  async function open(panelKey, { refresh = false } = {}) {
    const meta = META[panelKey] || { title: panelKey, ico: "sparkle", route: "" };
    currentKey = panelKey;
    currentRouteUrl = meta.route || "";
    setHeader(meta);
    const backdrop = document.getElementById("gemModalBackdrop");
    const body = document.getElementById("gemModalBody");
    backdrop?.classList.remove("hidden");

    // 纯本地交互弹窗（秒开）
    if (panelKey === "accounts_quick") {
      renderAccountsQuick(body);
      return;
    }
    if (panelKey === "notebooks_create") {
      renderCreateNotebook(body);
      return;
    }
    if (panelKey === "import") {
      renderImportMemory(body);
      return;
    }
    if (panelKey === "video") {
      renderVideoQuick(body);
      return;
    }

    if (body) {
      body.innerHTML = `<div class="gm-modal-loading"><span class="gm-spinner"></span><span>正在后台静默同步「${esc(meta.title)}」数据...</span></div>`;
    }

    try {
      const res = await apiFn(`/api/chat/panel?account=${encodeURIComponent(getAccountFn())}&panel=${encodeURIComponent(panelKey)}&refresh=${refresh ? "1" : "0"}`);
      if (currentKey !== panelKey) return;
      if (res.challengeRequired || res.loginRequired) {
        const msg = res.loginRequired
          ? "当前账号需要先完成 Google 登录。"
          : "当前代理出口或频繁切换页面触发了 Google 安全验证（插件绝不绕过），请在可见窗口手动完成一次验证或切稳定节点后点右上角刷新。";
        body.innerHTML = `
          <div class="gm-modal-empty-box">
            <p>${esc(msg)}</p>
            <button type="button" class="gm-m-btn primary" data-mact-open-login="1">打开可见窗口手动完成</button>
          </div>
        `;
        return;
      }
      renderPanelData(body, panelKey, res.data || {});
    } catch (e) {
      if (body) body.innerHTML = `<div class="gm-modal-empty">同步失败：${esc(e.message)}</div>`;
    }
  }

  function parsePct(s) {
    const m = String(s || "").match(/(\d+)/);
    return m ? Math.min(100, Math.max(0, Number(m[1]))) : 0;
  }

  function renderPanelData(body, key, d) {
    const I = window.GemIcons;
    if (key === "usage") {
      const curPct = parsePct(d.currentUsage?.percent);
      const wkPct = parsePct(d.weeklyUsage?.percent);
      body.innerHTML = `
        <div class="gm-m-head-note">
          ${d.tier ? `<span class="gm-tier-pill">${esc(d.tier)}</span>` : ""}
          <span>${esc(d.desc || "方案的用量限额决定你在一段时间内可享受的 Gemini 用量。")}</span>
          ${d.updated ? `<small class="gm-m-muted">${esc(d.updated)}</small>` : ""}
        </div>
        <div class="gm-usage-card">
          <div class="gm-usage-row"><strong>当前用量</strong><span>${esc(d.currentUsage?.percent || "暂无数据")}</span></div>
          <div class="gm-progress"><div class="gm-progress-fill" style="width:${Math.max(curPct, 2)}%"></div></div>
          <div class="gm-m-muted">${esc(d.currentUsage?.reset || "")}</div>
        </div>
        <div class="gm-usage-card">
          <div class="gm-usage-row"><strong>每周限额</strong><span>${esc(d.weeklyUsage?.percent || "暂无数据")}</span></div>
          <div class="gm-progress"><div class="gm-progress-fill" style="width:${Math.max(wkPct, 2)}%"></div></div>
          <div class="gm-m-muted">${esc(d.weeklyUsage?.reset || "")}</div>
        </div>
      `;
      return;
    }

    if (key === "gems") {
      const list = d.gems || [];
      body.innerHTML = `
        ${d.notice ? `<div class="gm-m-banner">${esc(d.notice)}</div>` : ""}
        <div class="gm-m-sec-title">由 Google 预建与我的 Gem（点击直接在当前对话开启）</div>
        <div class="gm-card-grid">
          ${list.map((g) => `
            <button type="button" class="gm-item-card" data-mact-open-gem="${esc(g.name)}" data-gem-url="${esc(g.url || "")}">
              <div class="gm-item-card-title">${I.get("gem")}<span>${esc(g.name)}</span></div>
              <div class="gm-item-card-desc">${esc(g.desc || "点击开启专属 Gem 对话")}</div>
            </button>
          `).join("") || `<div class="gm-modal-empty">未读取到可用 Gem</div>`}
        </div>
      `;
      return;
    }

    if (key === "library") {
      const imgs = d.images || [];
      const docs = d.docs || [];
      if (!imgs.length && !docs.length) {
        body.innerHTML = `
          <div class="gm-modal-empty-box">
            ${I.get("makeImage")}
            <p>生成的所有文档或媒体内容都会显示在此处</p>
            <button type="button" class="gm-m-btn primary" data-mact-newchat="1">发起新对话</button>
          </div>
        `;
        return;
      }
      body.innerHTML = `
        ${imgs.length ? `
          <div class="gm-m-sec-title">媒体文件 (${imgs.length})</div>
          <div class="gm-lib-grid">
            ${imgs.map((im, i) => `
              <button type="button" class="gm-lib-thumb" data-mact-preview-img="${esc(im.src)}" data-img-name="${esc(im.alt || `媒体_${i + 1}.png`)}">
                <img src="${esc(proxyImgFn ? proxyImgFn(im.src) : im.src)}" alt="${esc(im.alt || "")}" />
              </button>
            `).join("")}
          </div>
        ` : ""}
        ${docs.length ? `
          <div class="gm-m-sec-title">相关对话与文档</div>
          <div class="gm-m-list">
            ${docs.map((doc) => `
              <button type="button" class="gm-m-list-row" data-mact-open-conv="${esc(doc.url)}">
                ${I.get("docs")}<span>${esc(doc.title)}</span>
              </button>
            `).join("")}
          </div>
        ` : ""}
      `;
      return;
    }

    if (key === "scheduled") {
      const list = d.suggestions || [];
      body.innerHTML = `
        <div class="gm-m-head-note">让 Gemini 按计划自动处理日常事务与资讯汇总。点击下方任一模板即可一键写入对话创建定时任务：</div>
        <div class="gm-card-grid">
          ${list.map((s) => `
            <button type="button" class="gm-item-card" data-mact-prefill="${esc(s.prompt)}">
              <div class="gm-item-card-title">${I.get("schedule")}<span>${esc(s.title)}</span></div>
              <div class="gm-item-card-desc">${esc(s.desc)}</div>
            </button>
          `).join("")}
        </div>
      `;
      return;
    }

    if (key === "students") {
      const cards = d.cards || [];
      body.innerHTML = `
        <div class="gm-m-head-note">进阶学习体验 · 选择一个学习模式直接开始：</div>
        <div class="gm-card-grid">
          ${cards.map((c) => `
            <button type="button" class="gm-item-card" data-mact-prefill="${esc(c.prompt)}" data-mact-tool="${esc(c.tool || "")}">
              ${c.img ? `<img class="gm-card-cover" src="${esc(proxyImgFn ? proxyImgFn(c.img) : c.img)}" alt="" />` : ""}
              <div class="gm-item-card-title">${I.get("school")}<span>${esc(c.title)}</span></div>
            </button>
          `).join("")}
        </div>
      `;
      return;
    }

    if (key === "personalization") {
      const memOn = Boolean(d.memoryEnabled);
      body.innerHTML = `
        <div class="gm-m-head-note">让 Gemini 根据你的个人情况和历史对话背景，给出更贴合的回答。</div>
        <div class="gm-m-list">
          <div class="gm-m-setting-row">
            <div>
              <strong>记忆（过去对话与任务上下文）</strong>
              <div class="gm-m-muted">允许 Gemini 从过往对话中学习你的偏好</div>
            </div>
            <button type="button" id="btnModalMemSwitch" class="gm-m3-switch ${memOn ? "on" : ""}" data-mact-toggle-mem="1" role="switch" aria-checked="${memOn}"></button>
          </div>
          <button type="button" class="gm-m-setting-row clickable" data-mact-subpanel="saved_info">
            <div>
              <strong>给 Gemini 的指令</strong>
              <div class="gm-m-muted">自定义 Gemini 的回答习惯，例如“回答篇幅较长时分条列出”</div>
            </div>
            ${I.get("chevronRight")}
          </button>
        </div>
      `;
      return;
    }

    if (key === "customize" || key === "customize_connectors" || key === "customize_skills") {
      const tab = d.tab || (key === "customize_connectors" ? "connectors" : (key === "customize_skills" ? "skills" : "explore"));
      const sections = Array.isArray(d.sections) && d.sections.length
        ? d.sections
        : [{ title: "全部", items: d.items || [] }];
      const totalCount = sections.reduce((sum, s) => sum + (s.items?.length || 0), 0);
      const subDesc = d.subtitle || (
        tab === "connectors"
          ? "关联各种工具，高效完成更多工作"
          : (tab === "skills" ? "添加或创建 skill，扩展 Gemini 的功能" : "添加应用和 skill，让 Gemini 更智能地为你服务")
      );
      const mapMaskIco = (name = "") => {
        const n = String(name || "").toLowerCase();
        if (n.includes("whiteboard") || n.includes("edit") || n.includes("draw")) return "edit";
        if (n.includes("plant") || n.includes("explore") || n.includes("school")) return "learn";
        if (n.includes("bulb") || n.includes("spark")) return "sparkleSm";
        if (n.includes("bolt") || n.includes("timer") || n.includes("schedule")) return "schedule";
        if (n.includes("code")) return "code";
        return "customizeHex";
      };
      const renderCardIco = (it) => {
        if (it.iconUrl && proxyImgFn) {
          return `<img class="gm-cust-logo" src="${esc(proxyImgFn(it.iconUrl))}" alt="" loading="lazy" />`;
        }
        return I.get(mapMaskIco(it.maskName));
      };

      body.innerHTML = `
        <div class="gm-cust-top">
          <div class="gm-cust-tabs">
            <button type="button" class="gm-cust-tab ${tab === "explore" ? "active" : ""}" data-mact-subpanel="customize">探索</button>
            <button type="button" class="gm-cust-tab ${tab === "connectors" ? "active" : ""}" data-mact-subpanel="customize_connectors">关联应用</button>
            <button type="button" class="gm-cust-tab ${tab === "skills" ? "active" : ""}" data-mact-subpanel="customize_skills">技能</button>
          </div>
          <div class="gm-cust-top-r">
            <input id="custSearchInp" class="gm-cust-search" type="search" placeholder="搜索应用与技能..." />
            ${tab === "connectors" ? `<button type="button" class="gm-m-btn" data-mact-open-route="/customize/connectors">自定义</button>` : ""}
            ${tab === "skills" ? `<button type="button" class="gm-m-btn primary" data-mact-open-route="/customize/skills">创建</button>` : ""}
          </div>
        </div>
        <div class="gm-cust-intro">
          <span class="gm-m-muted">${esc(subDesc)}</span>
          <span class="gm-cust-count">共 ${totalCount} 项</span>
        </div>
        <div id="custSectionsWrap" class="gm-cust-sections">
          ${sections.map((sec) => `
            <div class="gm-cust-section">
              <div class="gm-cust-sec-title">${esc(sec.title)} <span class="gm-m-muted">(${sec.items.length})</span></div>
              <div class="gm-cust-grid">
                ${sec.items.map((it) => `
                  <div class="gm-cust-card ${it.installed ? "installed" : ""}" data-cust-kw="${esc((it.title + " " + (it.desc || "") + " " + sec.title).toLowerCase())}">
                    <div class="gm-cust-card-l">
                      <span class="gm-cust-card-ico">${renderCardIco(it)}</span>
                      <div class="gm-cust-card-meta">
                        <div class="gm-cust-card-head">
                          <strong>${esc(it.title)}</strong>
                          ${it.installed ? `<span class="gm-cust-badge">已关联</span>` : ""}
                        </div>
                        <small title="${esc(it.desc || "")}">${esc(it.desc || "点击右侧按钮立即启用或调用")}</small>
                      </div>
                    </div>
                    <div class="gm-cust-card-acts">
                      <button type="button" class="gm-icon-btn sm" data-mact-prefill="@${esc(it.title)} " title="在对话中直接 @${esc(it.title)} 调用">${I.get("send")}</button>
                      <button type="button" class="gm-icon-btn sm" data-mact-cust-toggle="${esc(it.cardId || "")}" data-cust-title="${esc(it.title)}" data-cust-tab="${esc(tab)}" title="${it.installed ? `管理「${esc(it.title)}」` : `添加/启用「${esc(it.title)}」`}">${it.installed ? I.get("check") : I.get("add")}</button>
                    </div>
                  </div>
                `).join("")}
              </div>
            </div>
          `).join("") || `<div class="gm-modal-empty">暂未读取到可自定义项目，请点右上角刷新</div>`}
        </div>
      `;
      const sInp = document.getElementById("custSearchInp");
      sInp?.addEventListener("input", () => {
        const q = sInp.value.trim().toLowerCase();
        document.querySelectorAll("#custSectionsWrap .gm-cust-section").forEach((secEl) => {
          let shown = 0;
          secEl.querySelectorAll(".gm-cust-card").forEach((c) => {
            const hide = Boolean(q && !(c.dataset.custKw || "").includes(q));
            c.classList.toggle("hidden", hide);
            if (!hide) shown += 1;
          });
          secEl.classList.toggle("hidden", shown === 0);
        });
      });
      return;
    }

    if (key === "saved_info") {
      const items = d.items || [];
      body.innerHTML = `
        <div class="gm-m-inline-form">
          <input id="savedInfoInput" type="text" placeholder="输入想让 Gemini 一直记住的偏好或回答规则..." />
          <button type="button" class="gm-m-btn primary" data-mact-add-saved="1">添加</button>
        </div>
        <div class="gm-m-list" style="margin-top:12px;">
          ${items.map((t) => `<div class="gm-m-list-static">${esc(t)}</div>`).join("") || `<div class="gm-modal-empty">暂无已保存的自定义指令</div>`}
        </div>
      `;
      return;
    }

    if (key === "sharing") {
      const links = d.links || [];
      body.innerHTML = `
        <div class="gm-m-head-row">
          <span class="gm-m-muted">已创建的公开分享链接可随时复制或撤销删除（不会删除原对话）</span>
          ${links.length ? `<button type="button" class="gm-m-btn danger" data-mact-del-all-shares="1">${I.get("trash")}<span>删除所有链接</span></button>` : ""}
        </div>
        <div class="gm-m-list">
          ${links.map((l) => `
            <div class="gm-share-row">
              <div class="gm-share-meta">
                <strong>${esc(l.title)}</strong>
                <small class="gm-m-muted">${esc(l.date || l.url)}</small>
              </div>
              <div class="gm-share-acts">
                <button type="button" class="gm-icon-btn sm" data-mact-copy-text="${esc(l.url)}" title="复制公开链接">${I.get("copy")}</button>
                <button type="button" class="gm-icon-btn sm" data-mact-del-share="${esc(l.url)}" title="删除此链接">${I.get("trash")}</button>
              </div>
            </div>
          `).join("") || `<div class="gm-modal-empty">当前账号还没有公开分享链接</div>`}
        </div>
      `;
      return;
    }

    body.innerHTML = `<pre class="gm-preview-text">${esc((d.rawLines || []).join("\n") || "暂无内容")}</pre>`;
  }

  function renderCreateNotebook(body) {
    body.innerHTML = `
      <div class="gm-m-head-note">新建一个 Gemini 笔记本，把同一项目的对话、文档与资料归档在一起：</div>
      <div class="gm-m-inline-form">
        <input id="nbCreateInput" type="text" placeholder="输入笔记本名称，例如：项目架构调研" />
        <button type="button" class="gm-m-btn primary" data-mact-create-nb="1">创建</button>
      </div>
    `;
    setTimeout(() => document.getElementById("nbCreateInput")?.focus(), 40);
  }

  function renderImportMemory(body) {
    body.innerHTML = `
      <div class="gm-m-head-note">将你在其他工具里积累的个人偏好或常用指令粘贴在下方，直接写入 Gemini 的「给 Gemini 的指令」长期记忆中：</div>
      <textarea id="importMemTa" class="gm-m-textarea" rows="5" placeholder="例如：回复尽量用简体中文，技术问题直接给结论和可运行命令..."></textarea>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button type="button" class="gm-m-btn" data-mact-close="1">取消</button>
        <button type="button" class="gm-m-btn primary" data-mact-import-save="1">导入为长期指令</button>
      </div>
    `;
  }

  function renderVideoQuick(body) {
    const I = window.GemIcons;
    body.innerHTML = `
      <div class="gm-m-head-note">使用 Gemini 原生视频生成能力创作高清短视频，点击下方直接激活「制作视频」工具并进入对话：</div>
      <div class="gm-card-grid">
        <button type="button" class="gm-item-card" data-mact-prefill="请帮我制作一段 8 秒电影感短视频，场景描述：" data-mact-tool="制作视频">
          <div class="gm-item-card-title">${I.get("makeVideo")}<span>文生视频</span></div>
          <div class="gm-item-card-desc">自动开启「制作视频」模式，描述镜头、光影与氛围即可生成。</div>
        </button>
        <button type="button" class="gm-item-card" data-mact-prefill="我将附带一张参考图，请基于这张画面生成流畅的动态视频：" data-mact-tool="制作视频">
          <div class="gm-item-card-title">${I.get("makeImage")}<span>图生视频</span></div>
          <div class="gm-item-card-desc">激活视频模式后拖入或粘贴图片，让静态画面动起来。</div>
        </button>
      </div>
    `;
  }

  function renderAccountsQuick(body) {
    const list = getAccountsListFn ? getAccountsListFn() : [];
    const cur = getAccountFn();
    const I = window.GemIcons;
    body.innerHTML = `
      <div class="gm-m-list">
        ${list.map((a) => `
          ${a.isGuest ? '<hr style="width:100%;border:0;border-top:1px solid rgba(56,189,248,.3)">' : ''}
          <button type="button" class="gm-m-setting-row clickable ${a.id === cur ? "active" : ""}" data-mact-pick-acc="${esc(a.id)}">
            <div>
              <strong>${esc(a.label)}${a.isGuest ? ' · 免费基础版' : ''}</strong>
              <div class="gm-m-muted">${esc(a.detectedEmail || a.note || a.id)}</div>
            </div>
            ${a.id === cur ? I.get("check") : ""}
          </button>
        `).join("")}
      </div>
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:12px;">
        <button type="button" class="gm-m-btn primary" data-mact-add-account="1">+ 添加账号</button>
        <button type="button" class="gm-m-btn" data-mact-goto-tab="accounts">管理全部账号 / 编辑备注</button>
      </div>
    `;
  }

  async function handleBodyClick(e) {
    const btn = e.target.closest("button");
    if (!btn) return;

    if (btn.dataset.mactClose) { close(); return; }
    if (btn.dataset.mactAddAccount) {
      close();
      if (window.__lensAddAndLogin) return window.__lensAddAndLogin();
      try {
        const r = await apiFn("/api/accounts/add-and-login", { method: "POST", body: {} });
        window.AzureLensChat?.syncAccounts?.([...r.state.accounts, r.state.guestAccount].filter(Boolean));
        toastFn?.("已打开登录窗，请登录 Google 账号");
      } catch (err) { toastFn?.(err.message); }
      return;
    }
    if (btn.dataset.mactOpenLogin) {
      try {
        await apiFn("/api/accounts/open-login", { method: "POST", body: { id: getAccountFn() } });
        toastFn?.("已打开可见窗口，请手动完成验证后点弹窗右上角刷新");
      } catch (err) { toastFn?.(err.message); }
      return;
    }
    if (btn.dataset.mactNewchat) { close(); document.getElementById("btnSideNewChat")?.click(); return; }
    if (btn.dataset.mactGotoTab) { close(); onSwitchSuiteTabFn?.(btn.dataset.mactGotoTab); return; }
    if (btn.dataset.mactPickAcc) { close(); onSelectAccountFn?.(btn.dataset.mactPickAcc); return; }
    if (btn.dataset.mactSubpanel) { open(btn.dataset.mactSubpanel); return; }

    if (btn.dataset.mactOpenRoute) {
      try {
        await apiFn("/api/chat/open-route", { method: "POST", body: { account: getAccountFn(), route: btn.dataset.mactOpenRoute } });
        toastFn?.("已在纯净独立窗口打开对应自定义页");
      } catch (err) { toastFn?.(err.message); }
      return;
    }

    if (btn.dataset.mactCustToggle !== undefined) {
      btn.disabled = true;
      try {
        const r = await apiFn("/api/chat/panel-action", {
          method: "POST",
          body: {
            account: getAccountFn(),
            panel: currentKey || "customize",
            action: "toggle_customize_card",
            payload: { cardId: btn.dataset.mactCustToggle, title: btn.dataset.custTitle || "", tab: btn.dataset.custTab || "explore" }
          }
        });
        toastFn?.(r.message || "已同步到 Gemini");
        open(currentKey || "customize", { refresh: true });
      } catch (err) { toastFn?.(err.message); }
      finally { btn.disabled = false; }
      return;
    }

    if (btn.dataset.mactCopyText) {
      navigator.clipboard?.writeText(btn.dataset.mactCopyText).then(() => toastFn?.("已复制链接"));
      return;
    }

    if (btn.dataset.mactPrefill) {
      const prompt = btn.dataset.mactPrefill;
      const tool = btn.dataset.mactTool || "";
      close();
      onPrefillPromptFn?.(prompt, tool);
      return;
    }

    if (btn.dataset.mactPreviewImg) {
      const src = btn.dataset.mactPreviewImg;
      const name = btn.dataset.imgName || "媒体预览.png";
      close();
      window.GemPreview?.openDirectImage({ name, ext: "JPG", src });
      return;
    }

    if (btn.dataset.mactOpenConv) {
      const url = btn.dataset.mactOpenConv;
      close();
      try {
        const d = await apiFn("/api/chat/open", { method: "POST", body: { account: getAccountFn(), url } });
        onApplyStateFn?.(d);
      } catch (err) { toastFn?.(err.message); }
      return;
    }

    if (btn.dataset.mactOpenGem) {
      toastFn?.(`正在打开 Gem「${btn.dataset.mactOpenGem}」...`);
      try {
        const r = await apiFn("/api/chat/panel-action", {
          method: "POST",
          body: { account: getAccountFn(), panel: "gems", action: "open_gem", payload: { name: btn.dataset.mactOpenGem, url: btn.dataset.gemUrl || "" } }
        });
        close();
        if (r.state) onApplyStateFn?.(r.state);
        toastFn?.(`已切入 Gem「${btn.dataset.mactOpenGem}」`);
      } catch (err) { toastFn?.(err.message); }
      return;
    }

    if (btn.dataset.mactToggleMem) {
      btn.disabled = true;
      try {
        const r = await apiFn("/api/chat/panel-action", { method: "POST", body: { account: getAccountFn(), panel: "personalization", action: "toggle_memory" } });
        btn.classList.toggle("on", Boolean(r.enabled));
        btn.setAttribute("aria-checked", String(Boolean(r.enabled)));
        toastFn?.(r.enabled ? "已开启 Gemini 记忆" : "已关闭 Gemini 记忆");
      } catch (err) { toastFn?.(err.message); }
      finally { btn.disabled = false; }
      return;
    }

    if (btn.dataset.mactDelShare || btn.dataset.mactDelAllShares) {
      const isAll = Boolean(btn.dataset.mactDelAllShares);
      const account = getAccountFn();
      if (!await window.askPanel(isAll ? "确定删除该账号下的所有公开链接吗？" : "确定删除这条公开链接吗？")) return;
      try {
        const r = await apiFn("/api/chat/panel-action", {
          method: "POST",
          body: { account, panel: "sharing", action: isAll ? "delete_all_shares" : "delete_share", payload: { url: btn.dataset.mactDelShare || "" } }
        });
        toastFn?.(r.message || "已删除");
        open("sharing");
      } catch (err) { toastFn?.(err.message); }
      return;
    }

    if (btn.dataset.mactAddSaved || btn.dataset.mactImportSave) {
      const inp = btn.dataset.mactAddSaved ? document.getElementById("savedInfoInput") : document.getElementById("importMemTa");
      const text = (inp?.value || "").trim();
      if (!text) { toastFn?.("请先输入内容"); return; }
      btn.disabled = true;
      try {
        const r = await apiFn("/api/chat/panel-action", {
          method: "POST",
          body: { account: getAccountFn(), panel: "saved_info", action: "add_saved_info", payload: { text } }
        });
        toastFn?.(r.message || "已保存");
        open("saved_info");
      } catch (err) { toastFn?.(err.message); }
      finally { btn.disabled = false; }
      return;
    }

    if (btn.dataset.mactCreateNb) {
      const title = (document.getElementById("nbCreateInput")?.value || "").trim();
      if (!title) { toastFn?.("请输入笔记本名称"); return; }
      btn.disabled = true;
      try {
        const r = await apiFn("/api/chat/panel-action", {
          method: "POST",
          body: { account: getAccountFn(), panel: "notebooks_create", action: "create_notebook", payload: { title } }
        });
        toastFn?.(r.message || "已提交创建");
        close();
      } catch (err) { toastFn?.(err.message); }
      finally { btn.disabled = false; }
    }
  }

  return { init, open, close };
})();
