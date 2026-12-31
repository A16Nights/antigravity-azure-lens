// 苍蓝星瞳 · 1:1 原生 Gemini 对话主控（委托 GemIcons / GemMarkdown / GemPreview / GemSidebar）
(() => {
  const qs = new URLSearchParams(location.search);
  const TOKEN = qs.get("token") || "";
  const $ = (id) => document.getElementById(id);

  let currentAccount = "";
  let currentModelName = "";
  let currentThinkingName = "";
  let currentChatMode = "chat";
  let activeTool = "";
  let personalizationOn = false;
  let messages = [];
  let conversations = [];
  let notebooks = [];
  let pendingFiles = [];
  let streaming = false;
  let abortCtrl = null;
  let userScrolledUp = false;
  let speakingIdx = -1;
  let editingMsgIdx = -1;
  let speechRec = null;
  let voiceRecording = false;
  let cachedAccounts = [];

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function proxiedImgSrc(raw) {
    const s = String(raw || "");
    if (!s || s.startsWith("data:image/")) return s;
    const p = new URLSearchParams({ account: currentAccount, src: s });
    if (TOKEN) p.set("token", TOKEN);
    return `/api/chat/image?${p.toString()}`;
  }
  window.__lensProxyImg = proxiedImgSrc;

  function toast(msg) {
    if (typeof window.__lensToast === "function") window.__lensToast(msg);
  }

  function authHeaders(json = false) {
    const h = {};
    if (TOKEN) h["x-sidecar-token"] = TOKEN;
    if (json) h["Content-Type"] = "application/json";
    return h;
  }

  async function api(path, opts = {}) {
    const headers = authHeaders(Boolean(opts.body && typeof opts.body !== "string"));
    const body = opts.body && typeof opts.body !== "string" ? JSON.stringify(opts.body) : opts.body;
    const res = await fetch(path, { ...opts, headers, body });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  function hydrateIcons(root = document) {
    if (!window.GemIcons) return;
    root.querySelectorAll("[data-gm-ico]").forEach((el) => {
      const k = el.getAttribute("data-gm-ico");
      if (k) el.innerHTML = window.GemIcons.get(k);
    });
  }

  function setStatus(text, cls = "") {
    const el = $("chatStatusPill");
    if (!el) return;
    el.textContent = text;
    el.className = "native-pill" + (cls ? " " + cls : "");
  }

  function updateBackBottomBtn() {
    const box = $("chatMessages");
    const btn = $("btnBackBottom");
    if (!box || !btn) return;
    const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
    btn.classList.toggle("hidden", dist < 160);
  }

  function scrollToBottom(force = false) {
    const box = $("chatMessages");
    if (!box) return;
    if (force || !userScrolledUp) {
      box.scrollTop = box.scrollHeight;
      userScrolledUp = false;
    }
    updateBackBottomBtn();
  }

  function updateSendButtonState() {
    const btn = $("btnChatSend");
    const inp = $("chatInput");
    if (!btn) return;
    if (streaming) {
      btn.innerHTML = window.GemIcons.get("stop");
      btn.title = "停止生成";
      btn.className = "gm-send-btn danger";
      return;
    }
    const hasContent = Boolean((inp?.value || "").trim() || pendingFiles.length);
    btn.innerHTML = window.GemIcons.get("send");
    btn.title = "发送消息 (Enter)";
    btn.className = "gm-send-btn" + (hasContent ? " ready" : "");
  }

  function renderAttachments() {
    const wrap = $("chatAttachments");
    if (!wrap) return;
    if (!pendingFiles.length) {
      wrap.classList.add("hidden");
      wrap.innerHTML = "";
      updateSendButtonState();
      return;
    }
    wrap.classList.remove("hidden");
    wrap.innerHTML = pendingFiles.map((f, idx) => {
      const name = f.split(/[\\/]/).pop() || f;
      const ext = name.includes(".") ? name.split(".").pop().toUpperCase() : "FILE";
      return `<span class="att-chip" title="${esc(f)}">${window.GemIcons.fileBadge(ext, 15)} <span>${esc(name)}</span> <button type="button" data-rm-file="${idx}" aria-label="移除">×</button></span>`;
    }).join("");
    updateSendButtonState();
  }

  function findImageForRefName(name) {
    const low = String(name || "").toLowerCase();
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m?.images?.length) continue;
      for (const im of m.images) {
        if (low && ((im.alt || "").toLowerCase().includes(low) || (im.src || "").toLowerCase().includes(low))) {
          return im.src;
        }
      }
    }
    if (/\.(jpg|jpeg|png|webp|gif)$/i.test(low)) {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.role === "user" && messages[i]?.images?.length) {
          return messages[i].images[0].src;
        }
      }
    }
    return "";
  }

  function renderMessages({ showResearchConfirm = false } = {}) {
    const box = $("chatMessages");
    if (!box) return;
    const I = window.GemIcons;

    if (!messages.length) {
      const isTask = currentChatMode === "task";
      if (isTask) {
        box.innerHTML = `
          <div class="gm-welcome gm-welcome-task">
            <div class="gm-task-badge">${I.get("taskSpark")}<span>任务模式</span></div>
            <h2 class="gm-welcome-title">需要我帮你做点什么？</h2>
            <p class="gm-welcome-sub">自动规划与多步执行管线 · 由所选模型直接接管深度思考（该模式无手动思考档位）</p>
            <div class="gm-starter-grid">
              <button type="button" class="gm-starter-btn" data-starter="帮我调研并整理一份完整的对比方案，按表格输出核心指标与结论">多步深度调研并制表</button>
              <button type="button" class="gm-starter-btn" data-starter="帮我梳理当前项目的核心风险清单，并给出可执行的分步修复计划">生成分步执行计划</button>
              <button type="button" class="gm-starter-btn" data-starter="根据我稍后提供的资料，帮我自动提炼要点、生成大纲并起草完整汇报文档">多源资料整理与成稿</button>
            </div>
          </div>
        `;
      } else {
        box.innerHTML = `
          <div class="gm-welcome">
            <div>${I.get("sparkle")}</div>
            <h2 class="gm-welcome-title">你好，今天有什么我可以帮你的？</h2>
            <p class="gm-welcome-sub">1:1 原生 Gemini 体验 · 双标签隔离运行 · 支持多账号槽位无缝切换</p>
            <div class="gm-starter-grid">
              <button type="button" class="gm-starter-btn" data-starter="帮我联网查一下今天最值得关注的 3 条科技与 AI 动态，列出核心结论和来源">今日 AI 动态速览</button>
              <button type="button" class="gm-starter-btn" data-starter="请帮我对比分析这个技术方案的优缺点，并给出更简洁的架构建议">方案对比与架构建议</button>
              <button type="button" class="gm-starter-btn" data-starter="我马上会上传几个项目文件，请先告诉我你需要从哪些维度做深度审查">审阅本地项目文件</button>
            </div>
          </div>
        `;
      }
      updateBackBottomBtn();
      return;
    }

    let userSeq = -1;
    let modelSeq = -1;
    const tableCounterRef = { count: 0 };

    const html = messages.map((m, idx) => {
      if (m.role === "user") {
        userSeq += 1;
        const uIdx = userSeq;
        const attFiles = Array.isArray(m.attachedFiles) ? m.attachedFiles : [];
        const localFiles = Array.isArray(m.files) ? m.files.map((f) => {
          const n = f.split(/[\\/]/).pop() || f;
          return { name: n, ext: n.includes(".") ? n.split(".").pop().toUpperCase() : "FILE" };
        }) : [];
        const allFiles = [...attFiles, ...localFiles];

        const filesHtml = allFiles.length
          ? `<div class="gm-user-files">${allFiles.map((f) => `
              <button type="button" class="gm-user-file-card" data-preview-ref="${esc(f.name)}" data-preview-ext="${esc(f.ext)}" data-preview-uidx="${uIdx}">
                ${I.fileBadge(f.ext, 18)}<span>${esc(f.name)}</span>
              </button>
            `).join("")}</div>`
          : "";

        const imgsHtml = m.images?.length
          ? `<div class="gm-user-imgs">${m.images.map((im, ii) => {
              const u = proxiedImgSrc(im.src);
              return `<button type="button" class="gm-user-img-btn" data-preview-img="${esc(im.src)}" data-preview-name="${esc(im.alt || `图片_${ii + 1}.png`)}"><img src="${esc(u)}" alt="${esc(im.alt || "上传图片")}" /></button>`;
            }).join("")}</div>`
          : "";

        if (editingMsgIdx === idx) {
          return `
            <div class="gm-turn-user">
              <div class="gm-edit-box">
                <textarea id="inlineEditTa_${idx}">${esc(m.text)}</textarea>
                <div class="gm-edit-acts">
                  <button type="button" class="btn btn-sm" data-edit-cancel="1">取消</button>
                  <button type="button" class="btn btn-sm primary" data-edit-submit="${idx}" data-edit-uidx="${uIdx}">更新</button>
                </div>
              </div>
            </div>
          `;
        }

        return `
          <div class="gm-turn-user">
            ${filesHtml}
            ${imgsHtml}
            ${m.text ? `<div class="gm-user-bubble">${esc(m.text)}</div>` : ""}
            <div class="gm-user-actions">
              <button type="button" class="gm-icon-btn sm" data-copy-msg="${idx}" title="复制提示">${I.get("copy")}</button>
              <button type="button" class="gm-icon-btn sm" data-edit-start="${idx}" title="修改">${I.get("edit")}</button>
            </div>
          </div>
        `;
      }

      modelSeq += 1;
      const mIdx = modelSeq;
      const isLastStreaming = streaming && idx === messages.length - 1;
      const thoughtHtml = m.thought
        ? `<details class="gm-thought" ${m._thoughtOpen || (isLastStreaming && !m.text) ? "open" : ""}>
             <summary>${I.get("thoughts")}<span>显示思考过程</span></summary>
             <div class="gm-thought-body">${esc(m.thought)}</div>
           </details>`
        : "";
      const bodyHtml = m.text
        ? window.GemMarkdown.render(m.text, { tableCounterRef })
        : (isLastStreaming ? '<span class="muted">Gemini 正在思考...</span>' : "");
      const imagesHtml = m.images?.length
        ? `<div class="msg-images">${m.images.map((im, ii) => {
            const u = proxiedImgSrc(im.src);
            return `<button type="button" class="gm-user-img-btn" data-preview-img="${esc(im.src)}" data-preview-name="${esc(im.alt || `生成图片_${ii + 1}.png`)}"><img src="${esc(u)}" alt="${esc(im.alt || "image")}" /></button>`;
          }).join("")}</div>`
        : "";
      const sourcesHtml = m.sources?.length
        ? `<div class="msg-sources">${m.sources.slice(0, 8).map((s) => `<a class="source-chip" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title.slice(0, 36))}</a>`).join("")}</div>`
        : "";
      const researchHtml = (showResearchConfirm && idx === messages.length - 1)
        ? `<div class="research-bar"><span>Gemini 已生成 Deep Research 研究计划，确认后开始深度调研：</span><button type="button" class="btn btn-sm primary" data-act-research="1">开始研究</button></div>`
        : "";

      return `
        <div class="gm-turn-model">
          <div class="gm-model-head">${I.get("sparkleSm")}<span>Gemini</span></div>
          ${thoughtHtml}
          <div class="gm-md">${bodyHtml}${isLastStreaming ? '<span class="stream-cursor"></span>' : ""}</div>
          ${imagesHtml}
          ${sourcesHtml}
          ${researchHtml}
          ${!isLastStreaming && m.text ? `
            <div class="gm-msg-actions">
              <button type="button" class="gm-icon-btn sm ${m._vote === "like" ? "active" : ""}" data-mact="like" data-midx="${mIdx}" data-idx="${idx}" title="答得好">${I.get("thumbUp")}</button>
              <button type="button" class="gm-icon-btn sm ${m._vote === "dislike" ? "active" : ""}" data-mact="dislike" data-midx="${mIdx}" data-idx="${idx}" title="答得不好">${I.get("thumbDown")}</button>
              <button type="button" class="gm-icon-btn sm" data-mact="redo" data-midx="${mIdx}" data-idx="${idx}" title="重做">${I.get("redo")}</button>
              <button type="button" class="gm-icon-btn sm" data-copy-msg="${idx}" title="复制">${I.get("copy")}</button>
              <div class="gm-more-wrap">
                <button type="button" class="gm-icon-btn sm" data-toggle-more="${idx}" title="显示更多选项">${I.get("moreVert")}</button>
                <div class="gm-pop-menu up hidden" id="msgMore_${idx}">
                  <button type="button" class="gm-pop-item" data-mact="branch" data-midx="${mIdx}" data-idx="${idx}">${I.get("branch")}<span>创建新的分支对话</span></button>
                  <button type="button" class="gm-pop-item" data-mact="tts" data-midx="${mIdx}" data-idx="${idx}">${I.get("volume")}<span>${speakingIdx === idx ? "停止朗读" : "听回复"}</span></button>
                  <button type="button" class="gm-pop-item" data-mact="export_docs" data-midx="${mIdx}" data-idx="${idx}">${I.get("docs")}<span>导出到 Google 文档</span></button>
                  <button type="button" class="gm-pop-item" data-mact="export_gmail" data-midx="${mIdx}" data-idx="${idx}">${I.get("mail")}<span>导出为 Gmail 邮件草稿</span></button>
                  <button type="button" class="gm-pop-item" data-mact="show_thoughts" data-midx="${mIdx}" data-idx="${idx}">${I.get("thoughts")}<span>显示思考步骤</span></button>
                </div>
              </div>
            </div>
          ` : ""}
        </div>
      `;
    }).join("");

    box.innerHTML = `<div class="gm-messages-inner">${html}</div>`;
    scrollToBottom(false);
  }

  function refreshModelButtonLabel() {
    const lbl = $("chatModelLabel");
    if (!lbl) return;
    const base = currentModelName || "默认模型";
    const think = currentChatMode === "task" ? "" : currentThinkingName;
    lbl.textContent = think && !base.includes(think) ? `${base} ${think}` : base;
  }

  function syncChatModeUi() {
    const isNew = !messages.length;
    const isTask = isNew && currentChatMode === "task";
    const dock = $("chatModeSwitch");
    const ws = $("chatWorkspace");
    const inp = $("chatInput");
    const scr = $("btnChatScreen");

    if (dock) {
      dock.classList.toggle("hidden", !isNew);
      dock.querySelectorAll(".gm-mode-seg-btn").forEach((b) => {
        const active = b.dataset.chatMode === (isTask ? "task" : "chat");
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", String(active));
      });
    }
    ws?.classList.toggle("gm-task-mode", isTask);
    if (inp) inp.placeholder = isTask ? "描述任务" : "问问 Gemini";
    if (scr && $("chatPlusMenu")?.classList.contains("hidden")) {
      scr.classList.toggle("pill-open", isTask);
    }
    if (isTask) {
      currentThinkingName = "";
      if (activeTool) {
        activeTool = "";
        updateActiveToolUi();
      }
    }
    refreshModelButtonLabel();
  }

  function applyStatePayload(d) {
    if (!d) return;
    const authBanner = $("chatAuthBanner");
    const authText = $("chatAuthText");
    let guestBtn = $("btnChatGuest");
    if (!guestBtn) {
      guestBtn = document.createElement("button");
      guestBtn.id = "btnChatGuest";
      guestBtn.className = "btn btn-sm";
      guestBtn.type = "button";
      guestBtn.textContent = "改用未登录访客";
      guestBtn.onclick = () => window.AzureLensChat.openAccount("guest");
      authBanner.append(guestBtn);
    }
    guestBtn.hidden = d.status !== "login_required" || currentAccount === "guest";

    if (d.detectedModel) {
      currentModelName = d.detectedModel;
      refreshModelButtonLabel();
    }

    if (d.status === "login_required") {
      authText.textContent = "当前槽位尚未登录 Google，请点右侧按钮在可见浏览器窗口手动登录（完成后点同步）。";
      authBanner.classList.remove("hidden");
      setStatus("● 待登录", "warn");
    } else if (d.status === "challenge_required") {
      authText.textContent = "触发了 Google 安全验证，请点右侧按钮在可见窗口中手动完成验证。";
      authBanner.classList.remove("hidden");
      setStatus("● 待验证", "warn");
    } else if (d.online) {
      authBanner.classList.add("hidden");
      setStatus("● 已直连", "on");
    } else {
      authBanner.classList.add("hidden");
      setStatus("○ 待机", "");
    }

    if (Array.isArray(d.messages)) messages = d.messages;
    if (Array.isArray(d.conversations)) conversations = d.conversations;
    if (Array.isArray(d.notebooks)) notebooks = d.notebooks;

    if (!messages.length) {
      if (d.chatMode === "task" || d.mode === "task") currentChatMode = "task";
      else if (d.chatMode === "chat" || d.mode === "chat") currentChatMode = "chat";
    } else {
      currentChatMode = "chat";
    }
    syncChatModeUi();

    const accObj = cachedAccounts.find((a) => a.id === currentAccount);
    const displayName = d.accountDisplayName || accObj?.accountDisplayName || accObj?.label || "Google 账号";
    const avatarVal = d.accountAvatarDataUrl || accObj?.accountAvatarDataUrl || d.accountAvatarUrl || accObj?.accountAvatarUrl || "";
    window.GemSidebar?.setData({
      conversations,
      notebooks,
      isNewChat: !messages.length,
      profile: {
        name: displayName,
        tier: d.accountTier || accObj?.accountTier || "",
        avatarUrl: avatarVal
      }
    });

    renderMessages({ showResearchConfirm: Boolean(d.hasStartResearchBtn) });
    scrollToBottom(true);
  }

  async function syncState({ autoLaunch = false, silent = false } = {}) {
    const acc = $("chatAccount")?.value || currentAccount;
    currentAccount = acc;
    if (!silent) setStatus("◌ 同步中...", "warn");
    try {
      const d = await api(`/api/chat/state?account=${encodeURIComponent(acc)}&autoLaunch=${autoLaunch ? "1" : "0"}`);
      applyStatePayload(d);
    } catch (e) {
      setStatus("○ 未连接", "warn");
      if (!silent) toast(e.message);
    }
  }

  function setStreamingUi(on) {
    streaming = on;
    updateSendButtonState();
  }

  async function consumeSse(res, targetIdx, { onDone } = {}) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() || "";
      for (const part of parts) {
        let evName = "message";
        let dataStr = "";
        for (const line of part.split("\n")) {
          if (line.startsWith("event:")) evName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        let payload = null;
        try { payload = JSON.parse(dataStr); } catch { continue; }
        if (evName === "status") {
          setStatus(`◌ ${payload.text || "处理中..."}`, "warn");
        } else if (evName === "chunk") {
          const target = messages[targetIdx];
          if (target) {
            target.text = payload.text || "";
            target.thought = payload.thought || "";
            target.sources = payload.sources || [];
            target.images = payload.images || [];
            renderMessages({ showResearchConfirm: Boolean(payload.hasStartResearchBtn) });
          }
        } else if (evName === "done") {
          if (Array.isArray(payload.messages) && payload.messages.length) messages = payload.messages;
          if (Array.isArray(payload.conversations) && payload.conversations.length) conversations = payload.conversations;
          if (payload.detectedModel) {
            currentModelName = payload.detectedModel;
            refreshModelButtonLabel();
          }
          window.GemSidebar?.setData({ conversations, notebooks, profile: {} });
          setStatus("● 已直连", "on");
          onDone?.(payload);
        } else if (evName === "error") {
          throw new Error(payload.error || "流式响应失败");
        }
      }
    }
  }

  async function sendMessage() {
    if (streaming) {
      try {
        abortCtrl?.abort();
        await api("/api/chat/stop", { method: "POST", body: { account: currentAccount } });
        toast("已停止生成");
      } catch (e) { toast(e.message); }
      setStreamingUi(false);
      renderMessages();
      return;
    }

    const input = $("chatInput");
    const prompt = input.value.trim();
    const files = [...pendingFiles];
    if (!prompt && !files.length) return;

    currentAccount = $("chatAccount")?.value || currentAccount;
    input.value = "";
    input.style.height = "auto";
    pendingFiles = [];
    renderAttachments();

    messages.push({ role: "user", text: prompt || "（已发送附件）", files });
    messages.push({ role: "model", text: "", thought: "", sources: [], images: [] });
    userScrolledUp = false;
    syncChatModeUi();
    setStreamingUi(true);
    setStatus("◌ 思考与生成中...", "warn");
    renderMessages();
    scrollToBottom(true);

    abortCtrl = new AbortController();
    try {
      const res = await fetch("/api/chat/send", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({
          account: currentAccount,
          prompt,
          files,
          tool: activeTool,
          mode: activeTool === "Deep Research" ? "deep_research" : "default"
        }),
        signal: abortCtrl.signal
      });
      if (!res.ok) throw new Error(`发送失败 (HTTP ${res.status})`);
      await consumeSse(res, messages.length - 1);
    } catch (e) {
      if (e.name !== "AbortError") {
        toast(e.message);
        const last = messages[messages.length - 1];
        if (last?.role === "model" && !last.text) last.text = `> 发送中断：${e.message}`;
      }
    } finally {
      setStreamingUi(false);
      abortCtrl = null;
      renderMessages();
      scrollToBottom(false);
    }
  }

  async function submitInlineEdit(msgIdx, userIndex, newText) {
    if (streaming) return;
    editingMsgIdx = -1;
    messages[msgIdx].text = newText;
    const nextModelIdx = msgIdx + 1;
    if (messages[nextModelIdx]?.role === "model") {
      messages = messages.slice(0, nextModelIdx + 1);
      messages[nextModelIdx].text = "";
      messages[nextModelIdx].thought = "";
    } else {
      messages = messages.slice(0, msgIdx + 1);
      messages.push({ role: "model", text: "", thought: "", sources: [], images: [] });
    }
    setStreamingUi(true);
    setStatus("◌ 修改并重新生成...", "warn");
    renderMessages();

    abortCtrl = new AbortController();
    try {
      const res = await fetch("/api/chat/edit-message", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ account: currentAccount, userIndex, newText }),
        signal: abortCtrl.signal
      });
      if (!res.ok) throw new Error(`修改失败 (HTTP ${res.status})`);
      await consumeSse(res, messages.length - 1);
    } catch (e) {
      if (e.name !== "AbortError") toast(e.message);
    } finally {
      setStreamingUi(false);
      abortCtrl = null;
      renderMessages();
    }
  }

  async function regenerateMessage(idx, modelIndex) {
    if (streaming) return;
    const target = messages[idx];
    if (!target || target.role !== "model") return;
    const prevText = target.text;
    target.text = "";
    target.thought = "";
    setStreamingUi(true);
    setStatus("◌ 正在重新生成...", "warn");
    renderMessages();
    abortCtrl = new AbortController();
    try {
      const res = await fetch("/api/chat/regenerate", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ account: currentAccount, modelIndex }),
        signal: abortCtrl.signal
      });
      if (!res.ok) throw new Error(`重做失败 (HTTP ${res.status})`);
      await consumeSse(res, idx);
    } catch (e) {
      if (e.name !== "AbortError") {
        toast(e.message);
        if (!target.text) target.text = prevText;
      }
    } finally {
      setStreamingUi(false);
      abortCtrl = null;
      renderMessages();
    }
  }

  function toggleSpeakMessage(idx) {
    if (!("speechSynthesis" in window)) { toast("当前环境不支持语音朗读"); return; }
    window.speechSynthesis.cancel();
    if (speakingIdx === idx) { speakingIdx = -1; renderMessages(); return; }
    const plain = String(messages[idx]?.text || "").replace(/```[\s\S]*?```/g, "代码略").replace(/\[\[REF:[^\]]+\]\]/g, "").replace(/[#*`>_~[\]()]/g, " ").trim();
    if (!plain) return;
    const u = new SpeechSynthesisUtterance(plain);
    u.lang = "zh-CN";
    u.onend = u.onerror = () => { speakingIdx = -1; renderMessages(); };
    speakingIdx = idx;
    renderMessages();
    window.speechSynthesis.speak(u);
  }

  function setPlusMenuOpen(open) {
    const menu = $("chatPlusMenu");
    const btn = $("btnChatPlus");
    const scr = $("btnChatScreen");
    menu?.classList.toggle("hidden", !open);
    btn?.classList.toggle("open", open);
    scr?.classList.toggle("pill-open", open);
    if (!open) {
      document.querySelectorAll(".gm-sub-wrap.sub-open").forEach((w) => w.classList.remove("sub-open"));
    }
  }

  function updateActiveToolUi() {
    const badge = $("activeToolBadge");
    if (!badge) return;
    if (!activeTool) {
      badge.classList.add("hidden");
      badge.innerHTML = "";
    } else {
      badge.classList.remove("hidden");
      badge.innerHTML = `<span>${esc(activeTool)}</span><span>×</span>`;
    }
    document.querySelectorAll("[data-plus-tool]").forEach((b) => {
      b.classList.toggle("active", b.dataset.plusTool === activeTool);
    });
  }

  async function openModelMenu() {
    const menu = $("chatModelMenu");
    if (!menu) return;
    if (!menu.classList.contains("hidden")) { menu.classList.add("hidden"); return; }
    menu.classList.remove("hidden");
    menu.innerHTML = `<div class="gm-side-empty">正在读取当前账号可用模型...</div>`;
    try {
      const d = await api(`/api/chat/models?account=${encodeURIComponent(currentAccount)}`);
      const I = window.GemIcons;
      if (d.current) currentModelName = d.current;
      if (d.thinkingLevels?.length) {
        if (d.currentThinking) currentThinkingName = d.currentThinking;
      } else {
        currentThinkingName = "";
      }
      refreshModelButtonLabel();

      let html = "";
      if (d.thinkingLevels?.length) {
        html += `<div class="gm-side-empty" style="padding:4px 10px 6px;">思考等级</div><div style="display:flex;gap:6px;padding:0 6px 8px;">` +
          d.thinkingLevels.map((lv) => `
            <button type="button" class="gm-think-pill ${lv.selected ? "active" : ""}" style="flex:1;text-align:center;" data-pick-thinking="${esc(lv.name)}">${esc(lv.name)}</button>
          `).join("") + `</div><div class="gm-pop-sep"></div>`;
      }
      html += (d.models || []).map((m) => `
        <button type="button" class="gm-pop-item ${m.selected ? "active" : ""}" ${m.disabled || m.locked ? "disabled" : ""} data-pick-model="${esc(m.name)}">
          <span style="flex:1;min-width:0;display:flex;flex-direction:column;">
            <span>${esc(m.name)}</span>
            ${m.desc ? `<small style="font-size:11.5px;color:var(--gm-muted);">${esc(m.desc)}</small>` : ""}
          </span>
          ${m.locked ? I.get("lock") : (m.selected ? I.get("check") : "")}
        </button>
      `).join("") || `<div class="gm-side-empty">未读取到模型列表</div>`;
      menu.innerHTML = html;
    } catch (e) {
      menu.innerHTML = `<div class="gm-side-empty">${esc(e.message)}</div>`;
    }
  }

  function toggleVoiceInput() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast("当前环境不支持语音识别"); return; }
    const btn = $("btnChatVoice");
    if (voiceRecording && speechRec) { speechRec.stop(); return; }
    speechRec = new SR();
    speechRec.lang = "zh-CN";
    speechRec.interimResults = true;
    const baseText = $("chatInput").value;
    voiceRecording = true;
    btn?.classList.add("recording");
    speechRec.onresult = (ev) => {
      let txt = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) txt += ev.results[i][0].transcript;
      $("chatInput").value = (baseText ? baseText + " " : "") + txt;
      updateSendButtonState();
    };
    speechRec.onend = speechRec.onerror = () => {
      voiceRecording = false;
      btn?.classList.remove("recording");
    };
    speechRec.start();
  }

  async function handleDroppedOrPastedFiles(fileList) {
    for (const f of Array.from(fileList || [])) {
      if (pendingFiles.length >= 10) break;
      const dataUrl = await new Promise((resolve) => {
        const rd = new FileReader();
        rd.onload = () => resolve(String(rd.result || ""));
        rd.onerror = () => resolve("");
        rd.readAsDataURL(f);
      });
      if (!dataUrl) continue;
      try {
        const r = await api("/api/chat/upload-drop", { method: "POST", body: { name: f.name || "file.png", dataUrl } });
        if (r.path && !pendingFiles.includes(r.path)) {
          pendingFiles.push(r.path);
          renderAttachments();
        }
      } catch (e) { toast(e.message); }
    }
  }

  // 初始化图标与子模块
  hydrateIcons(document);
  window.GemPreview?.init({ api, getAccount: () => currentAccount, proxyImg: proxiedImgSrc, toast });
  window.GemModal?.init({
    api,
    getAccount: () => currentAccount,
    getAccountsList: () => cachedAccounts,
    proxyImg: proxiedImgSrc,
    toast,
    onApplyState: (d) => applyStatePayload(d),
    onPrefillPrompt: (prompt, tool = "") => {
      if (tool) {
        activeTool = tool;
        updateActiveToolUi();
      }
      const inp = $("chatInput");
      if (inp) {
        inp.value = prompt;
        inp.focus();
        inp.style.height = "auto";
        inp.style.height = Math.min(inp.scrollHeight, 200) + "px";
        updateSendButtonState();
      }
    },
    onSelectAccount: (accId) => {
      currentAccount = accId;
      if ($("chatAccount")) $("chatAccount").value = accId;
      window.GemPreview?.close();
      syncState({ autoLaunch: true });
    },
    onSwitchSuiteTab: (tabName) => {
      document.querySelector(`.tabs .tab[data-tab="${tabName}"]`)?.click();
    }
  });
  window.GemSidebar?.init({
    api,
    getAccount: () => currentAccount,
    toast,
    onOpenConv: async ({ url, index }) => {
      setStatus("◌ 切换对话...", "warn");
      try {
        const d = await api("/api/chat/open", { method: "POST", body: { account: currentAccount, url, index } });
        applyStatePayload(d);
      } catch (e) { toast(e.message); }
    },
    onNewChat: async () => {
      setStatus("◌ 新建对话...", "warn");
      window.GemPreview?.close();
      try {
        const d = await api("/api/chat/new", { method: "POST", body: { account: currentAccount } });
        applyStatePayload(d);
      } catch (e) { toast(e.message); }
    },
    onRefresh: () => syncState({ autoLaunch: true, silent: true }),
    onSwitchSuiteTab: (tabName) => {
      document.querySelector(`.tabs .tab[data-tab="${tabName}"]`)?.click();
    }
  });

  // 滚动监听 + 一键回底
  $("chatMessages")?.addEventListener("scroll", () => {
    const box = $("chatMessages");
    userScrolledUp = box.scrollHeight - box.scrollTop - box.clientHeight > 120;
    updateBackBottomBtn();
  });
  $("btnBackBottom")?.addEventListener("click", () => scrollToBottom(true));

  // 消息区事件代理（复制、编辑、预览引用/附件/图片、表格导出/复制、回复 5 操作、开始研究）
  $("chatMessages")?.addEventListener("click", async (ev) => {
    const starter = ev.target.closest("[data-starter]");
    if (starter) { $("chatInput").value = starter.dataset.starter; updateSendButtonState(); sendMessage(); return; }

    const copyCode = ev.target.closest(".md-copy-code");
    if (copyCode) { navigator.clipboard?.writeText(copyCode.dataset.code || "").then(() => toast("已复制代码")); return; }

    const copyTable = ev.target.closest("[data-copy-table]");
    if (copyTable) { navigator.clipboard?.writeText(copyTable.dataset.copyTable || "").then(() => toast("已复制表格内容")); return; }

    const exportTable = ev.target.closest("[data-table-export]");
    if (exportTable) {
      try {
        const r = await api("/api/chat/table-export", { method: "POST", body: { account: currentAccount, tableIndex: Number(exportTable.dataset.tableExport) } });
        toast(r.message || "已触发导出到 Google 表格");
      } catch (e) { toast(e.message); }
      return;
    }

    const imgBtn = ev.target.closest("[data-preview-img]");
    if (imgBtn) {
      window.GemPreview?.openDirectImage({ name: imgBtn.dataset.previewName || "图片.png", ext: "JPG", src: imgBtn.dataset.previewImg });
      return;
    }

    const refBtn = ev.target.closest("[data-preview-ref]");
    if (refBtn) {
      const fname = refBtn.dataset.previewRef || "";
      const ext = refBtn.dataset.previewExt || "FILE";
      const uIdx = refBtn.dataset.previewUidx !== undefined ? Number(refBtn.dataset.previewUidx) : -1;
      window.GemPreview?.openReference({ name: fname, ext, userIndex: uIdx, fallbackImageSrc: findImageForRefName(fname) });
      return;
    }

    const copyMsg = ev.target.closest("[data-copy-msg]");
    if (copyMsg) {
      const m = messages[Number(copyMsg.dataset.copyMsg)];
      if (m?.text) navigator.clipboard?.writeText(m.text).then(() => toast("已复制到剪贴板"));
      return;
    }

    const editStart = ev.target.closest("[data-edit-start]");
    if (editStart) {
      editingMsgIdx = Number(editStart.dataset.editStart);
      renderMessages();
      $(`inlineEditTa_${editingMsgIdx}`)?.focus();
      return;
    }
    if (ev.target.closest("[data-edit-cancel]")) { editingMsgIdx = -1; renderMessages(); return; }
    const editSubmit = ev.target.closest("[data-edit-submit]");
    if (editSubmit) {
      const mIdx = Number(editSubmit.dataset.editSubmit);
      const uIdx = Number(editSubmit.dataset.editUidx);
      const val = $(`inlineEditTa_${mIdx}`)?.value.trim() || "";
      if (val) submitInlineEdit(mIdx, uIdx, val);
      return;
    }

    const researchBtn = ev.target.closest("[data-act-research]");
    if (researchBtn) {
      try {
        await api("/api/chat/confirm-research", { method: "POST", body: { account: currentAccount } });
        toast("已确认开始 Deep Research 深度调研");
      } catch (e) { toast(e.message); }
      return;
    }

    const toggleMore = ev.target.closest("[data-toggle-more]");
    if (toggleMore) {
      ev.stopPropagation();
      const targetId = `msgMore_${toggleMore.dataset.toggleMore}`;
      document.querySelectorAll(".gm-more-wrap .gm-pop-menu").forEach((m) => { if (m.id !== targetId) m.classList.add("hidden"); });
      $(targetId)?.classList.toggle("hidden");
      return;
    }

    const mactBtn = ev.target.closest("[data-mact]");
    if (mactBtn) {
      const act = mactBtn.dataset.mact;
      const idx = Number(mactBtn.dataset.idx);
      const midx = Number(mactBtn.dataset.midx);
      document.querySelectorAll(".gm-more-wrap .gm-pop-menu").forEach((m) => m.classList.add("hidden"));
      if (act === "redo") { regenerateMessage(idx, midx); return; }
      if (act === "tts") { toggleSpeakMessage(idx); return; }
      try {
        const r = await api("/api/chat/msg-action", { method: "POST", body: { account: currentAccount, modelIndex: midx, action: act } });
        if (act === "like" || act === "dislike") {
          messages[idx]._vote = messages[idx]._vote === act ? "" : act;
          renderMessages();
        } else if (act === "show_thoughts") {
          if (r.state?.messages) applyStatePayload(r.state);
          if (messages[idx]) { messages[idx]._thoughtOpen = true; renderMessages(); }
        } else if (act === "branch" && r.state) {
          applyStatePayload(r.state);
        }
        toast(r.message || "已完成操作");
      } catch (e) { toast(e.message); }
    }
  });

  // 输入框交互：Enter 发送、自动增高、Ctrl+V 贴图、拖拽文件上传、官方快捷键
  const chatInput = $("chatInput");
  chatInput?.addEventListener("input", () => {
    chatInput.style.height = "auto";
    chatInput.style.height = Math.min(chatInput.scrollHeight, 200) + "px";
    updateSendButtonState();
  });
  chatInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); sendMessage(); }
  });
  chatInput?.addEventListener("paste", (ev) => {
    const items = Array.from(ev.clipboardData?.items || []);
    const imgs = items.filter((it) => it.type.startsWith("image/")).map((it) => it.getAsFile()).filter(Boolean);
    if (imgs.length) { ev.preventDefault(); handleDroppedOrPastedFiles(imgs); }
  });

  const compBox = $("chatComposerBox");
  compBox?.addEventListener("dragover", (e) => { e.preventDefault(); compBox.classList.add("drag-over"); });
  compBox?.addEventListener("dragleave", () => compBox.classList.remove("drag-over"));
  compBox?.addEventListener("drop", (e) => {
    e.preventDefault();
    compBox.classList.remove("drag-over");
    if (e.dataTransfer?.files?.length) handleDroppedOrPastedFiles(e.dataTransfer.files);
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "d") { ev.preventDefault(); toggleVoiceInput(); }
    else if (ev.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) { ev.preventDefault(); chatInput?.focus(); }
  });

  // + 级联菜单、悬停防抖桥（鼠标滑过缝隙不消失）、共享屏幕、模型菜单、语音、发送、顶部操作
  $("btnChatPlus")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = $("chatPlusMenu").classList.contains("hidden");
    setPlusMenuOpen(open);
    $("chatModelMenu")?.classList.add("hidden");
  });

  // 二级子菜单悬浮意图防抖：移入立刻展开，移出留 240ms 缓冲时间，彻底防止滑过中间空隙时消失
  let subCloseTimer = null;
  document.querySelectorAll(".gm-sub-wrap").forEach((wrap) => {
    wrap.addEventListener("mouseenter", () => {
      if (subCloseTimer) { clearTimeout(subCloseTimer); subCloseTimer = null; }
      document.querySelectorAll(".gm-sub-wrap").forEach((w) => {
        if (w !== wrap) w.classList.remove("sub-open");
      });
      wrap.classList.add("sub-open");
    });
    wrap.addEventListener("mouseleave", () => {
      if (subCloseTimer) clearTimeout(subCloseTimer);
      subCloseTimer = setTimeout(() => {
        wrap.classList.remove("sub-open");
        subCloseTimer = null;
      }, 240);
    });
  });

  $("chatPlusMenu")?.addEventListener("click", async (ev) => {
    const subToggle = ev.target.closest("[data-sub-toggle]");
    if (subToggle) {
      ev.stopPropagation();
      const wrap = $(subToggle.dataset.subToggle);
      document.querySelectorAll(".gm-sub-wrap").forEach((w) => { if (w !== wrap) w.classList.remove("sub-open"); });
      wrap?.classList.toggle("sub-open");
      return;
    }

    if (ev.target.closest("#btnPersonalizationToggle")) {
      ev.stopPropagation();
      const sw = $("personalizationSwitch");
      personalizationOn = !personalizationOn;
      sw?.classList.toggle("on", personalizationOn);
      sw?.setAttribute("aria-checked", String(personalizationOn));
      try {
        const r = await api("/api/chat/personalization", { method: "POST", body: { account: currentAccount, toggle: true } });
        if (typeof r.enabled === "boolean") {
          personalizationOn = r.enabled;
          sw?.classList.toggle("on", personalizationOn);
          sw?.setAttribute("aria-checked", String(personalizationOn));
        }
        toast(personalizationOn ? "已开启个性化智能服务 (Labs)" : "已关闭个性化智能服务");
      } catch (e) { toast(e.message); }
      return;
    }

    const toolBtn = ev.target.closest("[data-plus-tool]");
    if (toolBtn) {
      const t = toolBtn.dataset.plusTool;
      activeTool = activeTool === t ? "" : t;
      updateActiveToolUi();
      setPlusMenuOpen(false);
      return;
    }

    const actBtn = ev.target.closest("[data-plus-act]");
    if (!actBtn) return;
    setPlusMenuOpen(false);
    if (actBtn.dataset.plusAct === "upload") {
      try {
        const r = await api("/api/chat/pick-files", { method: "POST", body: {} });
        for (const f of r.files || []) {
          if (!pendingFiles.includes(f) && pendingFiles.length < 10) pendingFiles.push(f);
        }
        renderAttachments();
      } catch (e) { toast(e.message); }
    } else if (actBtn.dataset.plusAct === "source") {
      try {
        const r = await api("/api/chat/open-source", { method: "POST", body: { account: currentAccount, source: actBtn.dataset.source } });
        toast(r.message || `已打开「${actBtn.dataset.source}」`);
      } catch (e) { toast(e.message); }
    }
  });

  $("activeToolBadge")?.addEventListener("click", () => { activeTool = ""; updateActiveToolUi(); });
  $("chatAttachments")?.addEventListener("click", (ev) => {
    const rm = ev.target.closest("button[data-rm-file]");
    if (!rm) return;
    pendingFiles.splice(Number(rm.dataset.rmFile), 1);
    renderAttachments();
  });

  $("btnChatScreen")?.addEventListener("click", async () => {
    setPlusMenuOpen(false);
    try {
      const r = await api("/api/chat/capture-screen", { method: "POST", body: {} });
      if (r.path && !pendingFiles.includes(r.path)) {
        pendingFiles.push(r.path);
        renderAttachments();
        toast("已截取当前屏幕加入附件栏");
      }
    } catch (e) { toast(e.message); }
  });

  $("btnChatModel")?.addEventListener("click", (e) => { e.stopPropagation(); setPlusMenuOpen(false); openModelMenu(); });
  $("chatModelMenu")?.addEventListener("click", async (ev) => {
    const th = ev.target.closest("[data-pick-thinking]");
    if (th) {
      $("chatModelMenu").classList.add("hidden");
      try {
        const r = await api("/api/chat/thinking", { method: "POST", body: { account: currentAccount, level: th.dataset.pickThinking } });
        currentThinkingName = r.selected || th.dataset.pickThinking;
        refreshModelButtonLabel();
        toast(`已切换思考等级：${currentThinkingName}`);
      } catch (e) { toast(e.message); }
      return;
    }
    const mb = ev.target.closest("[data-pick-model]");
    if (mb && !mb.disabled) {
      $("chatModelMenu").classList.add("hidden");
      try {
        const r = await api("/api/chat/model", { method: "POST", body: { account: currentAccount, model: mb.dataset.pickModel } });
        currentModelName = r.detectedModel || mb.dataset.pickModel;
        refreshModelButtonLabel();
        toast(`已切换模型：${currentModelName}`);
      } catch (e) { toast(e.message); }
    }
  });

  $("btnChatVoice")?.addEventListener("click", toggleVoiceInput);
  $("btnChatSend")?.addEventListener("click", sendMessage);

  // 图 5：右上角官方「临时对话」图标按钮
  $("btnChatTempChat")?.addEventListener("click", async () => {
    const btn = $("btnChatTempChat");
    setStatus("◌ 开启临时对话...", "warn");
    window.GemPreview?.close();
    try {
      const d = await api("/api/chat/temp-chat", { method: "POST", body: { account: currentAccount } });
      btn?.classList.add("temp-on");
      applyStatePayload(d);
      toast("已开启临时对话（不会保存到历史记录与记忆）");
    } catch (e) { toast(e.message); }
  });

  // 官方 1:1：仅新对话输入框正下方「对话 / 任务」双模式分段切换（带深蓝紫光晕体感区分与真实后台切换）
  $("chatModeSwitch")?.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-chat-mode]");
    if (!btn) return;
    const mode = btn.dataset.chatMode === "task" ? "task" : "chat";
    currentChatMode = mode;
    syncChatModeUi();
    renderMessages();
    $("chatModelMenu")?.classList.add("hidden");
    try {
      const d = await api("/api/chat/mode", { method: "POST", body: { account: currentAccount, mode } });
      if (d) applyStatePayload(d);
      toast(mode === "task" ? "已切换到「任务」模式（模型自动接管多步深度思考）" : "已切换到「对话」模式");
    } catch (e) { toast(e.message); }
  });

  $("btnChatSync")?.addEventListener("click", () => {
    $("btnChatTempChat")?.classList.remove("temp-on");
    syncState({ autoLaunch: true });
  });
  $("chatAccount")?.addEventListener("change", () => {
    currentAccount = $("chatAccount").value;
    window.GemPreview?.close();
    syncState({ autoLaunch: true });
  });

  async function openOriginalWindow() {
    try {
      const r = await api("/api/accounts/open-login", { method: "POST", body: { id: currentAccount } });
      toast(r.message || "已打开原生浏览器窗口");
    } catch (e) { toast(e.message); }
  }
  $("btnChatPopout")?.addEventListener("click", openOriginalWindow);
  $("btnChatOpenLogin")?.addEventListener("click", openOriginalWindow);

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".gm-plus-wrap")) setPlusMenuOpen(false);
    if (!e.target.closest(".gm-model-wrap")) $("chatModelMenu")?.classList.add("hidden");
    if (!e.target.closest(".gm-more-wrap")) document.querySelectorAll(".gm-more-wrap .gm-pop-menu").forEach((m) => m.classList.add("hidden"));
  });

  window.AzureLensChat = {
    syncState,
    openAccount: (accountId, url = "") => {
      if (accountId) {
        currentAccount = accountId;
        if ($("chatAccount")) $("chatAccount").value = accountId;
      }
      window.GemPreview?.close();
      if (url) {
        api("/api/chat/open", { method: "POST", body: { account: currentAccount, url } })
          .then(applyStatePayload)
          .catch((e) => toast(e.message));
      } else {
        syncState({ autoLaunch: true });
      }
    },
    syncAccounts: (list = []) => {
      cachedAccounts = list || [];
      const sel = $("chatAccount");
      if (!sel) return;
      const keep = currentAccount || sel.value;
      sel.innerHTML = list
        .map((a) => {
          const shown = a.customLabel ? a.label : (a.accountDisplayName || a.label);
          return `<option value="${esc(a.id)}">${esc(shown)}${a.detectedEmail ? ` (${esc(a.detectedEmail)})` : ""}</option>`;
        })
        .join("");
      if (keep && list.some((a) => a.id === keep)) sel.value = keep;
      else if (list.length) {
        const active = list.find((a) => a.isActive) || list[0];
        sel.value = active.id;
        currentAccount = active.id;
      }
      const curObj = list.find((a) => a.id === (sel.value || currentAccount));
      if (curObj) {
        window.GemSidebar?.setData({
          conversations,
          notebooks,
          isNewChat: !messages.length,
          profile: {
            name: curObj.accountDisplayName || curObj.label || "Google 账号",
            tier: curObj.accountTier || "",
            avatarUrl: curObj.accountAvatarDataUrl || curObj.accountAvatarUrl || ""
          }
        });
      }
    }
  };
})();
