import fs from "node:fs";
import path from "node:path";
import os from "node:os";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const ALLOWED_ROUTES = new Set([
  "/app",
  "/library",
  "/scheduled",
  "/students",
  "/gems/view",
  "/usage",
  "/notebooks/create",
  "/personalization-settings",
  "/sharing",
  "/import",
  "/customize",
  "/customize/connectors",
  "/customize/skills"
]);

export function resolveGeminiRouteUrl(route) {
  const r = String(route || "").trim();
  if (/^https:\/\/(gemini\.google\.com|one\.google\.com|myactivity\.google\.com)\//i.test(r)) {
    return r;
  }
  const clean = r.startsWith("/") ? r : `/${r}`;
  if (ALLOWED_ROUTES.has(clean)) {
    return `https://gemini.google.com${clean}`;
  }
  if (/^\/(app|gem|notebook|notebooks)\/[a-zA-Z0-9_-]+/i.test(clean)) {
    return `https://gemini.google.com${clean}`;
  }
  return "https://gemini.google.com/app";
}

export function attachChatActions(ChatBridgeClass) {
  const proto = ChatBridgeClass.prototype;

  proto._ensureSidebarExpanded = async function (cdp) {
    const ok = await cdp.evaluate(`(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const closeBtn = Array.from(document.querySelectorAll('button[aria-label*="关闭边栏"], button[aria-label*="Collapse"], button[aria-label*="Close menu"]')).find(vis);
      if (closeBtn) return "already";
      const openBtn = Array.from(document.querySelectorAll('button[data-test-id="side-nav-menu-button"], button[aria-label*="主菜单"], button[aria-label*="展开"], button[aria-label*="Main menu"]')).find(vis);
      if (openBtn) { openBtn.click(); return "opened"; }
      return "none";
    })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => "none");
    if (ok === "opened") await sleep(500);
    return ok !== "none";
  };

  proto.manageConversation = async function (accountRef, { url = "", title = "", action = "", newTitle = "" } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    const act = String(action || "").toLowerCase();
    if (!["pin", "rename", "share", "unread", "delete"].includes(act)) {
      throw new Error(`不支持的对话操作: ${action}`);
    }

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp) => {
        await this._ensureSidebarExpanded(cdp);
        await this._closeOverlays(cdp);
        await sleep(150);

        // 先定位目标对话行的「更多选项」按钮
        const opened = await cdp.evaluate(`(() => {
          const targetUrl = ${JSON.stringify(String(url || ""))};
          const targetTitle = ${JSON.stringify(String(title || ""))};
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const links = Array.from(document.querySelectorAll('a[href*="/app/"]')).filter(vis);
          let link = null;
          if (targetUrl) {
            const pathPart = targetUrl.replace(/^https?:\\/\\/[^/]+/i, "");
            link = links.find((a) => (a.getAttribute("href") || "").includes(pathPart) || a.href === targetUrl);
          }
          if (!link && targetTitle) {
            link = links.find((a) => (a.innerText || a.getAttribute("aria-label") || "").trim() === targetTitle);
          }
          if (!link) return { ok: false, reason: "未在侧栏找到对应对话" };
          const row = link.closest('div, li, mat-list-item, [role="listitem"]') || link.parentElement;
          const moreBtn =
            (row && Array.from(row.querySelectorAll('button')).find((b) => /更多选项|对话操作|More options/i.test(b.getAttribute("aria-label") || "") || b.getAttribute("data-test-id") === "actions-menu-button")) ||
            Array.from(document.querySelectorAll('button')).find((b) => {
              const a = b.getAttribute("aria-label") || "";
              return targetTitle && a.includes(targetTitle) && /更多|More/i.test(a);
            });
          if (!moreBtn) return { ok: false, reason: "未找到该对话的操作菜单按钮" };
          moreBtn.click();
          return { ok: true };
        })()`, { awaitPromise: false, timeoutMs: 4000 });

        if (!opened?.ok) {
          throw new Error(opened?.reason || "打开对话菜单失败");
        }
        await sleep(450);

        const clicked = await cdp.evaluate(`(() => {
          const act = ${JSON.stringify(act)};
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const items = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"]')).filter(vis);
          const pick = (re, tid) => items.find((el) => (tid && el.getAttribute("data-test-id") === tid) || re.test((el.innerText || el.getAttribute("aria-label") || "").trim()));
          let target = null;
          if (act === "pin") target = pick(/固定|取消固定|Pin|Unpin/i, "pin-button");
          else if (act === "rename") target = pick(/重命名|Rename/i, "rename-button");
          else if (act === "share") target = pick(/分享对话|分享|Share/i, "share-button");
          else if (act === "unread") target = pick(/未读|unread/i, "");
          else if (act === "delete") target = pick(/删除|Delete/i, "delete-button");
          if (!target) return { ok: false, reason: "菜单中未找到该操作项" };
          const label = (target.innerText || "").trim();
          target.click();
          return { ok: true, label };
        })()`, { awaitPromise: false, timeoutMs: 4000 });

        if (!clicked?.ok) {
          await this._closeOverlays(cdp);
          throw new Error(clicked?.reason || "执行操作失败");
        }
        await sleep(550);

        if (act === "rename") {
          const titleVal = String(newTitle || "").trim();
          if (!titleVal) {
            await this._closeOverlays(cdp);
            throw new Error("新标题不能为空");
          }
          const renamed = await cdp.evaluate(`(() => {
            const val = ${JSON.stringify(titleVal)};
            const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const inp = Array.from(document.querySelectorAll('.cdk-overlay-pane input, [role="dialog"] input, input[type="text"]')).find(vis);
            if (!inp) return { ok: false, reason: "未找到重命名输入框" };
            inp.focus();
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            if (setter) setter.call(inp, val);
            else inp.value = val;
            inp.dispatchEvent(new Event("input", { bubbles: true }));
            inp.dispatchEvent(new Event("change", { bubbles: true }));
            const confirmBtn = Array.from(document.querySelectorAll('.cdk-overlay-pane button, [role="dialog"] button')).find((b) => vis(b) && /重命名|保存|确定|Rename|Save/i.test((b.innerText || "").trim()) && !/取消|Cancel/i.test((b.innerText || "").trim()));
            if (confirmBtn) confirmBtn.click();
            return { ok: true, clickedConfirm: Boolean(confirmBtn) };
          })()`, { awaitPromise: false, timeoutMs: 4000 });
          await sleep(600);
          return { ok: Boolean(renamed?.ok), action: act, message: `已重命名为「${titleVal}」` };
        }

        if (act === "delete") {
          await cdp.evaluate(`(() => {
            const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const confirmBtn = Array.from(document.querySelectorAll('.cdk-overlay-pane button, [role="dialog"] button')).find((b) => vis(b) && /删除|Delete/i.test((b.innerText || "").trim()) && !/取消|Cancel/i.test((b.innerText || "").trim()));
            if (confirmBtn) confirmBtn.click();
          })()`, { awaitPromise: false, timeoutMs: 3000 });
          await sleep(700);
          return { ok: true, action: act, message: "已删除该对话" };
        }

        if (act === "share") {
          // 尝试自动点击「创建公开链接」并抓取生成的 URL
          let shareUrl = "";
          await cdp.evaluate(`(() => {
            const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const createBtn = Array.from(document.querySelectorAll('.cdk-overlay-pane button, [role="dialog"] button')).find((b) => vis(b) && /创建公开链接|创建链接|Create public link|Create link|复制公开链接|Copy public link/i.test((b.innerText || "").trim()));
            if (createBtn) createBtn.click();
          })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => {});
          for (let i = 0; i < 8; i++) {
            await sleep(450);
            shareUrl = await cdp.evaluate(`(() => {
              const dialog = document.querySelector('[role="dialog"], .cdk-overlay-pane');
              if (!dialog) return "";
              const inp = dialog.querySelector('input[value*="gemini.google.com/share"], input[readonly]');
              if (inp && inp.value && /https?:\\/\\//i.test(inp.value)) return inp.value.trim();
              const m = (dialog.innerText || "").match(/https:\\/\\/gemini\\.google\\.com\\/share\\/[A-Za-z0-9_-]+/);
              return m ? m[0] : "";
            })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => "");
            if (shareUrl) break;
          }
          await this._closeOverlays(cdp);
          return {
            ok: true,
            action: act,
            shareUrl,
            message: shareUrl ? `已生成公开分享链接` : "已触发分享对话框（如未生成链接请点击原网页查看）"
          };
        }

        return { ok: true, action: act, message: `已执行「${clicked.label || act}」` };
      }, { autoLaunch: true })
    );
  };

  proto.filterConversations = async function (accountRef, filterKey = "all") {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    const map = {
      all: "status-filter-all",
      ready: "status-filter-ready",
      "needs-attention": "status-filter-needs-attention",
      "in-progress": "status-filter-in-progress"
    };
    const tid = map[filterKey] || "status-filter-all";

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp) => {
        await this._ensureSidebarExpanded(cdp);
        const clickedFilter = await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const b = Array.from(document.querySelectorAll('button')).find((x) => vis(x) && /过滤|Filter/i.test(x.getAttribute("aria-label") || ""));
          if (!b) return false;
          b.click();
          return true;
        })()`, { awaitPromise: false, timeoutMs: 3000 });
        if (!clickedFilter) return { ok: true, filter: filterKey, unsupported: true };
        await sleep(400);
        await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const opt = document.querySelector('[data-test-id="${tid}"]') ||
            Array.from(document.querySelectorAll('.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane button')).find(vis);
          if (opt) opt.click();
        })()`, { awaitPromise: false, timeoutMs: 3000 });
        await sleep(550);
        const state = await this._readStateRaw(cdp);
        return { ok: true, filter: filterKey, conversations: state?.conversations || [] };
      }, { autoLaunch: true })
    );
  };

  proto.searchConversations = async function (accountRef, query = "") {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    const q = String(query || "").trim();

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp) => {
        await this._ensureSidebarExpanded(cdp);
        const opened = await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const b = Array.from(document.querySelectorAll('button')).find((x) => vis(x) && /搜索对话|Search/i.test(x.getAttribute("aria-label") || ""));
          if (!b) return false;
          b.click();
          return true;
        })()`, { awaitPromise: false, timeoutMs: 3000 });
        if (!opened) return { ok: true, results: [] };
        await sleep(500);

        if (q) {
          await cdp.evaluate(`(() => {
            const val = ${JSON.stringify(q)};
            const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const inp = Array.from(document.querySelectorAll('input[type="search"], input[placeholder*="搜索"], input[aria-label*="搜索"], input[aria-label*="Search"]')).find(vis);
            if (!inp) return false;
            inp.focus();
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            if (setter) setter.call(inp, val);
            else inp.value = val;
            inp.dispatchEvent(new Event("input", { bubbles: true }));
            inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
            return true;
          })()`, { awaitPromise: false, timeoutMs: 4000 });
          await sleep(1100);
        }

        const results = await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const seen = new Set();
          const out = [];
          const links = Array.from(document.querySelectorAll('a[href*="/app/"]')).filter(vis);
          for (const a of links) {
            const href = a.href || "";
            if (!href || seen.has(href)) continue;
            seen.add(href);
            const title = (a.innerText || a.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 120);
            if (title) out.push({ title, url: href });
          }
          return out.slice(0, 30);
        })()`, { awaitPromise: false, timeoutMs: 4000 });

        await this._closeOverlays(cdp);
        // 退回原本页（如果搜索跳到了 /search 页面则不强制离开，仅返回结果）
        return { ok: true, query: q, results: results || [] };
      }, { autoLaunch: true })
    );
  };

  proto.exportTableToSheets = async function (accountRef, { tableIndex = 0 } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp) => {
        await this._closeOverlays(cdp);
        const clickedMore = await cdp.evaluate(`(() => {
          const tables = Array.from(document.querySelectorAll("table-block"));
          const tbl = tables[${Number(tableIndex) || 0}] || tables[tables.length - 1];
          if (!tbl) return { ok: false, reason: "未找到对应表格块" };
          const direct = tbl.querySelector('button[aria-label*="表格"], button[aria-label*="Sheets"]');
          if (direct) { direct.click(); return { ok: true, direct: true }; }
          const more = tbl.querySelector('button[aria-label*="更多"], button');
          if (!more) return { ok: false, reason: "未找到表格操作按钮" };
          more.click();
          return { ok: true, direct: false };
        })()`, { awaitPromise: false, timeoutMs: 4000 });

        if (!clickedMore?.ok) throw new Error(clickedMore?.reason || "表格导出失败");
        if (!clickedMore.direct) {
          await sleep(450);
          await cdp.evaluate(`(() => {
            const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const opt = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"]'))
              .find((b) => vis(b) && /Google 表格|Sheets/i.test((b.innerText || b.getAttribute("aria-label") || "")));
            if (opt) opt.click();
          })()`, { awaitPromise: false, timeoutMs: 3000 });
        }
        await sleep(700);
        return { ok: true, message: "已触发「导出到 Google 表格」，请稍候在 Google Drive / 表格中查看" };
      }, { autoLaunch: true })
    );
  };

  proto.togglePersonalization = async function (accountRef, { toggle = true } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp) => {
        await this._closeOverlays(cdp);
        // 打开 + 菜单 -> 更多工具 -> 查找「个性化智能服务」开关
        const openedPlus = await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const b = Array.from(document.querySelectorAll('button')).find((x) => vis(x) && /上传和工具|Upload|工具|Tools/i.test(x.getAttribute("aria-label") || ""));
          if (!b) return false;
          b.click();
          return true;
        })()`, { awaitPromise: false, timeoutMs: 3000 });
        if (!openedPlus) return { ok: true, enabled: false, supported: false };
        await sleep(450);

        await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const more = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"]'))
            .find((b) => vis(b) && /更多工具|More tools/i.test((b.innerText || "")));
          if (more) { more.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true })); more.click(); }
        })()`, { awaitPromise: false, timeoutMs: 3000 });
        await sleep(450);

        const res = await cdp.evaluate(`(() => {
          const doToggle = ${JSON.stringify(Boolean(toggle))};
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const row = Array.from(document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemcheckbox"]'))
            .find((el) => vis(el) && /个性化智能服务|Personalization/i.test((el.innerText || el.getAttribute("aria-label") || "")));
          if (!row) return { supported: false, enabled: false };
          const sw = row.querySelector('button[role="switch"], mat-slide-toggle, input[type="checkbox"]') || row;
          const wasOn = sw.getAttribute("aria-checked") === "true" || sw.classList.contains("mdc-switch--selected") || sw.classList.contains("mat-mdc-slide-toggle-checked");
          if (doToggle) {
            sw.click();
            return { supported: true, enabled: !wasOn, toggled: true };
          }
          return { supported: true, enabled: wasOn, toggled: false };
        })()`, { awaitPromise: false, timeoutMs: 3000 });

        await sleep(300);
        await this._closeOverlays(cdp);
        return { ok: true, ...res };
      }, { autoLaunch: true })
    );
  };

  proto.streamEditUserMessage = async function (req, res, { accountRef, userIndex = 0, newText = "" } = {}) {
    const sendEv = (event, data) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    let clientAborted = false;
    req.on("close", () => { clientAborted = true; });

    const acc = this.store.resolveAccount(accountRef);
    const textVal = String(newText || "").trim();
    if (!acc) { sendEv("error", { error: `未找到账号槽位: ${accountRef}` }); res.end(); return; }
    if (!textVal) { sendEv("error", { error: "修改后的提问内容不能为空" }); res.end(); return; }

    try {
      await this._withLiveLock(acc.id, () =>
        this._withLiveCdp(acc.id, async (cdp, account) => {
          sendEv("status", { stage: "editing", text: "正在修改提示词并重新生成..." });
          const snapBefore = await this._readStateRaw(cdp);
          const oldModels = (snapBefore?.messages || []).filter((m) => m.role === "model");
          const oldText = oldModels[userIndex]?.text || "";

          const openedEdit = await cdp.evaluate(`(() => {
            const uqs = Array.from(document.querySelectorAll("user-query"));
            const uq = uqs[${Number(userIndex) || 0}] || uqs[uqs.length - 1];
            if (!uq) return { ok: false, reason: "未找到对应的用户提问" };
            const editBtn = uq.querySelector('button[aria-label*="修改"], button[aria-label*="编辑"], button[aria-label*="Edit"]');
            if (!editBtn) return { ok: false, reason: "该条提问不支持修改" };
            editBtn.click();
            return { ok: true };
          })()`, { awaitPromise: false, timeoutMs: 4000 });
          if (!openedEdit?.ok) throw new Error(openedEdit?.reason || "无法打开编辑框");
          await sleep(450);

          const submitted = await cdp.evaluate(`(() => {
            const val = ${JSON.stringify(textVal)};
            const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const uqs = Array.from(document.querySelectorAll("user-query"));
            const uq = uqs[${Number(userIndex) || 0}] || uqs[uqs.length - 1];
            const scope = uq || document;
            const ta = Array.from(scope.querySelectorAll('textarea, [contenteditable="true"]')).find(vis);
            if (!ta) return { ok: false, reason: "未找到编辑输入框" };
            ta.focus();
            if (ta.tagName === "TEXTAREA" || ta.tagName === "INPUT") {
              const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
              if (setter) setter.call(ta, val);
              else ta.value = val;
              ta.dispatchEvent(new Event("input", { bubbles: true }));
            } else {
              ta.textContent = val;
              ta.dispatchEvent(new Event("input", { bubbles: true }));
            }
            const saveBtn = Array.from(scope.querySelectorAll("button")).find((b) => vis(b) && /更新|发送|保存|Update|Submit|Save/i.test((b.innerText || b.getAttribute("aria-label") || "").trim()) && !/取消|Cancel/i.test((b.innerText || "").trim()));
            if (!saveBtn) return { ok: false, reason: "未找到提交更新按钮" };
            saveBtn.click();
            return { ok: true };
          })()`, { awaitPromise: false, timeoutMs: 4000 });
          if (!submitted?.ok) throw new Error(submitted?.reason || "提交修改失败");

          const deadline = Date.now() + 180000;
          let lastEmitKey = "";
          let stableTicks = 0;
          let finalSnap = snapBefore;
          while (Date.now() < deadline && !clientAborted) {
            await sleep(340);
            this.store.patchRuntimeSession(account.id, { liveActiveUntil: Date.now() + 60000 });
            const cur = await this._readStateRaw(cdp).catch(() => null);
            if (!cur) continue;
            finalSnap = cur;
            const models = (cur.messages || []).filter((m) => m.role === "model");
            const latest = models[models.length - 1] || null;
            const changed = latest && latest.text !== oldText;
            const emitKey = JSON.stringify([latest?.text || "", latest?.thought || "", cur.generating]);
            if (emitKey !== lastEmitKey) {
              lastEmitKey = emitKey;
              stableTicks = 0;
              sendEv("chunk", {
                text: latest?.text || "",
                thought: latest?.thought || "",
                sources: latest?.sources || [],
                images: latest?.images || [],
                generating: cur.generating,
                url: cur.url
              });
            } else if (changed && !cur.generating && latest?.text) {
              stableTicks++;
              if (stableTicks >= 5) break;
            }
          }
          sendEv("done", {
            ok: true,
            url: finalSnap?.url || "",
            messages: finalSnap?.messages || [],
            conversations: finalSnap?.conversations || [],
            detectedModel: finalSnap?.detectedModel || ""
          });
          res.end();
        }, { autoLaunch: true })
      );
    } catch (err) {
      sendEv("error", { error: err?.message || String(err) });
      res.end();
    }
  };

  proto.previewAttachment = async function (accountRef, { name = "", userIndex = -1, refIndex = -1 } = {}) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);

    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp) => {
        const targetName = String(name || "").trim();
        // 先尝试在页面中点击对应的文件预览卡片或引用芯片，采集预览面板文本或高清图 URL
        const clicked = await cdp.evaluate(`(() => {
          const tName = ${JSON.stringify(targetName)};
          const uIdx = ${Number(userIndex)};
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          let btn = null;
          if (uIdx >= 0) {
            const uqs = Array.from(document.querySelectorAll("user-query"));
            const uq = uqs[uIdx];
            if (uq) {
              btn = Array.from(uq.querySelectorAll("user-query-file-preview button, user-query-file-carousel button")).find((b) => {
                const a = (b.getAttribute("aria-label") || "") + " " + (b.innerText || "");
                return !tName || a.includes(tName) || a.includes(tName.replace(/\\.[^.]+$/, ""));
              });
            }
          }
          if (!btn && tName) {
            btn = Array.from(document.querySelectorAll("user-query-file-preview button, source-inline-chip button")).find((b) => {
              const a = (b.getAttribute("aria-label") || "") + " " + (b.innerText || "");
              return vis(b) && (a.includes(tName) || a.includes(tName.replace(/\\.[^.]+$/, "")));
            });
          }
          if (!btn) return { clicked: false };
          const img = btn.querySelector("img");
          const imgSrc = img && img.src && !/drive-thirdparty/i.test(img.src) ? img.src : "";
          btn.click();
          return { clicked: true, imgSrc };
        })()`, { awaitPromise: false, timeoutMs: 4000 });

        await sleep(750);

        const extracted = await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          // 检查灯箱图片或右侧文件预览面板
          const dialog = document.querySelector('[role="dialog"], mat-dialog-container, .file-viewer, [class*="immersive"], [class*="preview-panel"], [class*="citation-panel"]');
          let bigImg = "";
          const imgs = Array.from(document.querySelectorAll('img')).filter((i) => {
            const r = i.getBoundingClientRect();
            return r.width >= 160 && r.height >= 120 && !/drive-thirdparty|gstatic\\.com\\/gb/i.test(i.src || "");
          });
          if (imgs.length) bigImg = imgs[imgs.length - 1].src || "";
          let previewText = "";
          if (dialog && vis(dialog)) {
            previewText = (dialog.innerText || "").trim().slice(0, 24000);
          } else {
            const sidePanels = Array.from(document.querySelectorAll('[class*="panel"], [class*="viewer"], [class*="drawer"], [class*="canvas"]'))
              .filter((el) => {
                const r = el.getBoundingClientRect();
                return vis(el) && r.x > 480 && r.width > 260 && r.height > 260;
              });
            if (sidePanels.length) {
              previewText = (sidePanels[0].innerText || "").trim().slice(0, 24000);
            }
          }
          const cannotPreview = /无法预览|Can.?t preview|No preview available/i.test(previewText);
          // 顺手关掉页面里弹出的灯箱/右侧预览，保持 live 页面整洁
          const closeBtn = Array.from(document.querySelectorAll('button[aria-label*="关闭"], button[aria-label*="Close"]'))
            .find((b) => vis(b) && b.getBoundingClientRect().x > 360 && b.getBoundingClientRect().y < 140);
          if (closeBtn) closeBtn.click();
          return { bigImg, previewText, cannotPreview };
        })()`, { awaitPromise: false, timeoutMs: 4000 });

        await this._closeOverlays(cdp);

        const imageUrl = extracted?.bigImg || clicked?.imgSrc || "";
        return {
          ok: true,
          name: targetName,
          imageUrl,
          content: extracted?.cannotPreview ? "" : (extracted?.previewText || ""),
          cannotPreview: Boolean(!imageUrl && (extracted?.cannotPreview || !extracted?.previewText))
        };
      }, { autoLaunch: true })
    );
  };

  proto.startTempChat = async function (accountRef) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp, account) => {
        await this._closeOverlays(cdp);
        const clicked = await cdp.evaluate(`(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const btn = Array.from(document.querySelectorAll("button, a")).find((b) =>
            vis(b) && /临时对话|temporary chat|incognito/i.test((b.getAttribute("aria-label") || "") + " " + (b.innerText || ""))
          );
          if (btn) { btn.click(); return true; }
          return false;
        })()`, { awaitPromise: false, timeoutMs: 4000 });
        if (!clicked) {
          await cdp.navigate("https://gemini.google.com/app?temp=1", 20000).catch(() => {});
        }
        await sleep(900);
        const snap = await this._readStateRaw(cdp);
        return { ok: true, online: true, accountId: account.id, accountLabel: account.label, tempChat: true, ...snap };
      }, { autoLaunch: true })
    );
  };

  proto.switchChatMode = async function (accountRef, mode = "chat") {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    const targetMode = mode === "task" ? "task" : "chat";
    return this._withLiveLock(acc.id, () =>
      this._withLiveCdp(acc.id, async (cdp, account) => {
        await this._closeOverlays(cdp);
        // 如果当前不在新对话页，先回到 /app 新对话（官方仅新对话支持切换「对话 / 任务」）
        const preSnap = await this._readStateRaw(cdp);
        if ((preSnap?.messages?.length || 0) > 0 && !preSnap?.hasModeSwitch) {
          await cdp.navigate("https://gemini.google.com/app", 22000).catch(() => {});
          await sleep(1100);
        }
        const clicked = await cdp.evaluate(`(() => {
          const wantTask = ${JSON.stringify(targetMode === "task")};
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const re = wantTask ? /^(任务|Tasks?)$/i : /^(对话|Chat)$/i;
          const btn =
            Array.from(document.querySelectorAll("button.gem-segmented-button-action")).find((b) => vis(b) && re.test((b.innerText || "").trim())) ||
            Array.from(document.querySelectorAll("button, [role='tab'], [role='radio']")).find((b) => vis(b) && re.test((b.innerText || b.getAttribute("aria-label") || "").trim()));
          if (!btn) return false;
          const r = btn.getBoundingClientRect();
          btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
          btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
          btn.click();
          btn.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          return true;
        })()`, { awaitPromise: false, timeoutMs: 4000 });
        await sleep(850);
        const snap = await this._readStateRaw(cdp);
        const finalMode = snap?.hasModeSwitch ? (snap.chatMode || targetMode) : targetMode;
        return {
          ok: true,
          online: true,
          mode: finalMode,
          matchedNative: Boolean(clicked),
          accountId: account.id,
          accountLabel: account.label,
          ...snap,
          chatMode: finalMode
        };
      }, { autoLaunch: true })
    );
  };

  proto.openRouteInBrowser = async function (accountRef, route = "/app") {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);
    const url = resolveGeminiRouteUrl(route);
    const res = await this.browser.openLoginWindow(acc.id);
    try {
      const target = await this.browser.getOrCreateGeminiTarget(acc.port, url, {
        accountId: acc.id,
        role: "live"
      });
      const { CdpClient } = await import("./cdp-client.mjs");
      const cdp = new CdpClient(target.webSocketDebuggerUrl, { connectTimeoutMs: 8000 });
      await cdp.connect();
      try {
        await cdp.navigate(url, 20000).catch(() => {});
        await cdp.send("Page.bringToFront", {}, 3000).catch(() => {});
      } finally {
        cdp.close();
      }
    } catch {}
    return { ok: true, url, ...res };
  };

  proto.saveDroppedFile = function ({ name = "file.bin", dataUrl = "" } = {}) {
    const raw = String(dataUrl || "");
    const m = raw.match(/^data:([^;]*);base64,(.+)$/i);
    if (!m) throw new Error("无效的文件数据");
    const safeName = String(name || "upload.bin").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120) || "upload.bin";
    const dir = path.join(os.tmpdir(), "azure-lens-uploads");
    fs.mkdirSync(dir, { recursive: true });
    const outPath = path.join(dir, `${Date.now()}-${safeName}`);
    fs.writeFileSync(outPath, Buffer.from(m[2], "base64"));
    return { ok: true, path: outPath, name: safeName };
  };
}
