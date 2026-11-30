import { CdpClient } from "./cdp-client.mjs";
import { GEMINI_APP_URL } from "./browser-manager.mjs";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const PANEL_ROUTES = {
  library: "/library",
  scheduled: "/scheduled",
  students: "/students",
  gems: "/gems/view",
  usage: "/usage",
  personalization: "/personalization-settings",
  saved_info: "/saved-info",
  sharing: "/sharing",
  notebooks_create: "/notebooks/create",
  import: "/import",
  customize: "/customize",
  customize_connectors: "/customize/connectors",
  customize_skills: "/customize/skills",
  video: "/video"
};

function parsePercentNum(text) {
  const m = String(text || "").match(/(\d+(?:\.\d+)?)\s*%/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
}

function normalizeUsageQuota(data) {
  if (!data || data.type !== "usage") return null;
  const normItem = (raw, fallbackLabel) => {
    if (!raw || typeof raw !== "object") return null;
    const pctText = String(raw.percent || "").trim();
    const used = parsePercentNum(pctText);
    const reset = String(raw.reset || "").trim();
    if (used === null && !pctText && !reset) return null;
    return {
      label: String(raw.label || fallbackLabel).trim() || fallbackLabel,
      usedPercent: used,
      percentText: pctText || (used !== null ? `已使用 ${used}%` : ""),
      reset
    };
  };
  const current = normItem(data.currentUsage, "当前用量");
  const weekly = normItem(data.weeklyUsage, "每周限额");
  if (!current && !weekly) return null;
  return {
    tier: String(data.tier || "").trim().slice(0, 30),
    current,
    weekly,
    updatedAt: Date.now()
  };
}

export function attachChatPanels(ChatBridgeClass) {
  const proto = ChatBridgeClass.prototype;
  const panelCache = new Map();
  const CACHE_TTL_MS = 60 * 1000;

  // 在独立后台标签页执行，严格避开 Live 对话页及所有跨进程活跃任务占用的标签页，绝不抢页也绝不弹出外部浏览器
  proto._withPanelWorker = async function (accountRef, fn) {
    const acc = this.store.resolveAccount(accountRef);
    if (!acc) throw new Error(`未找到账号槽位: ${accountRef || "(default)"}`);

    const probe = await this.browser.probeCdp(acc.port);
    if (!probe.alive) {
      await this.browser.ensureRunning(acc.id, { url: GEMINI_APP_URL });
    }
    const busyIds = new Set(
      (this.store.getActiveRuns?.() || [])
        .filter((r) => r && r.accountId === acc.id && r.targetId)
        .map((r) => String(r.targetId))
    );
    const sessions = this.store.getRuntimeSessions();
    const primaryWorkerId = String(sessions?.[acc.id]?.workerTargetId || "");

    let target = null;
    let ephemeral = false;
    if (primaryWorkerId && busyIds.has(primaryWorkerId)) {
      // 主后台页正被 MCP / 派单任务占用：新开临时隔离页抓完即关，绝不把正在跑任务的页面跳去 /usage
      target = await this.browser.createIsolatedWorkerTarget(acc.port, GEMINI_APP_URL);
      ephemeral = true;
    } else {
      target = await this.browser.getOrCreateGeminiTarget(acc.port, GEMINI_APP_URL, {
        accountId: acc.id,
        role: "worker",
        excludeTargetIds: Array.from(busyIds)
      });
    }

    const cdp = new CdpClient(target.webSocketDebuggerUrl, { connectTimeoutMs: 12000 });
    await cdp.connect();
    try {
      await cdp.send("Runtime.enable");
      await cdp.send("Page.enable");
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false }).catch(() => {});
      return await fn(cdp, acc);
    } finally {
      try { cdp.close(); } catch {}
      if (ephemeral && target?.id) {
        await this.browser.closeTarget(acc.port, target.id).catch(() => {});
      }
    }
  };

  proto.fetchPanelView = async function (accountRef, panelKey = "usage", { forceRefresh = false } = {}) {
    const route = PANEL_ROUTES[panelKey] || (String(panelKey).startsWith("/") ? panelKey : "/usage");
    const targetUrl = `https://gemini.google.com${route}`;
    const cacheKey = `${accountRef || "default"}::${panelKey}`;
    const hit = panelCache.get(cacheKey);
    if (!forceRefresh && hit && Date.now() - hit.ts < CACHE_TTL_MS && !hit.val?.challengeRequired) {
      return hit.val;
    }

    const result = await this._withPanelWorker(accountRef, async (cdp) => {
      await cdp.navigate(targetUrl, 22000).catch(() => {});
      // 智能轮询等待 SPA 子页渲染就绪（自定义分页专等 <customize-card> 出现，最多 7.2 秒，就绪即秒返）
      const isCustomizePanel = panelKey === "customize" || panelKey === "customize_connectors" || panelKey === "customize_skills";
      for (let i = 0; i < 18; i++) {
        await sleep(400);
        const ready = await cdp.evaluate(`(() => {
          const isCust = ${JSON.stringify(isCustomizePanel)};
          if (isCust) {
            const cards = document.querySelectorAll("customize-card");
            if (cards.length > 0) return true;
            const bodyTxt = (document.body?.innerText || "");
            if (/异常流量|unusual traffic|人机身份验证/i.test(bodyTxt)) return true;
            return false;
          }
          const root = document.querySelector("bard-sidenav-content") || document.body;
          const clone = root.cloneNode(true);
          clone.querySelectorAll("bard-sidenav, side-navigation-content, script, style").forEach((n) => n.remove());
          const txt = (clone.innerText || "").trim();
          return txt.length >= 25;
        })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => false);
        if (ready && i >= 2) break;
        // 兜底：若直链进 /customize/skills 等延迟，轻点一次页面内对应 Tab 触发 SPA 渲染
        if (isCustomizePanel && i === 6) {
          const wantTab = panelKey === "customize_skills" ? "技能" : (panelKey === "customize_connectors" ? "关联应用" : "探索");
          await cdp.evaluate(`(() => {
            const side = document.querySelector("bard-sidenav, side-navigation-content");
            const el = Array.from(document.querySelectorAll("button, [role='tab'], a")).find((x) => (!side || !side.contains(x)) && (x.innerText || "").trim() === ${JSON.stringify(wantTab)});
            if (el) el.click();
          })()`, { awaitPromise: false, timeoutMs: 3000 }).catch(() => {});
        }
      }

      const data = await cdp.evaluate(`(() => {
        const key = ${JSON.stringify(panelKey)};
        const fullBody = (document.body?.innerText || "").slice(0, 1500);
        const isChallenge = Boolean(
          document.querySelector('iframe[src*="recaptcha"], iframe[src*="challenge"], #captcha-form') ||
          /异常流量|unusual traffic|confirm you.?re not a robot|人机身份验证|verify it.?s you/i.test(fullBody)
        );
        if (isChallenge) {
          return { type: "challenge", challengeRequired: true };
        }
        const isLogin = /(^|\\.)accounts\\.google\\.com$/i.test(location.hostname || "");
        if (isLogin) {
          return { type: "login", loginRequired: true };
        }
        const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const side = document.querySelector("bard-sidenav, side-navigation-content");
        const inSide = (el) => side && side.contains(el);
        const main = document.querySelector("bard-sidenav-content") || document.body;

        // 绝不对 detached clone 读 innerText（会退化成无换行的 textContent），直接读真实在文档里的节点并剔除侧栏文本
        const cleanLines = (el) => {
          let raw = String(el.innerText || "");
          if (side && el.contains(side)) {
            const sideTxt = String(side.innerText || "").trim();
            if (sideTxt && raw.includes(sideTxt)) raw = raw.replace(sideTxt, "");
          }
          return raw.split(/\\r?\\n/).map((s) => s.trim()).filter((s) => s && !/^(info|photo|delete|content_copy|gemini_chat|more_vert)$/i.test(s));
        };

        if (key === "usage") {
          const lines = cleanLines(main);
          const full = lines.join("\\n");
          const tier = (full.match(/\\b(PRO|ULTRA|PLUS|ADVANCED)\\b/i)?.[1] || "").toUpperCase();
          const desc = (full.match(/(方案的用量限额[^\\n。]+。[^\\n。]*。?)/)?.[1] || lines.find((l) => l.length > 16 && l.length < 120 && /用量|额度|limit|usage/i.test(l)) || "").trim();
          const updated = (full.match(/(刚刚更新|\\d+\\s*分钟前更新|Updated[^\\n]{0,24})/i)?.[1] || "").trim();

          const curSec = full.split(/每周限额|Weekly limit/i)[0] || full;
          const wkSec = full.split(/每周限额|Weekly limit/i)[1] || "";

          const curPct = (curSec.match(/已使用\\s*\\d+%|\\d+%\\s*used/i)?.[0] || curSec.match(/\\d+%/)?.[0] || "").trim();
          const curReset = (curSec.match(/重置时间[：:]\\s*[^\\n]+|Resets[^\\n]+/i)?.[0] || "").replace(/每周限额.*$/, "").trim();

          const wkPct = (wkSec.match(/已使用\\s*\\d+%|\\d+%\\s*used/i)?.[0] || wkSec.match(/\\d+%/)?.[0] || "").trim();
          const wkReset = (wkSec.match(/重置时间[：:]\\s*[^\\n]+|Resets[^\\n]+/i)?.[0] || "").replace(/已使用.*$/, "").trim();

          return {
            type: "usage",
            tier,
            desc,
            updated,
            currentUsage: { label: "当前用量", percent: curPct, reset: curReset },
            weeklyUsage: { label: "每周限额", percent: wkPct, reset: wkReset },
            rawLines: lines.slice(0, 24)
          };
        }

        if (key === "sharing") {
          const links = Array.from(main.querySelectorAll("a[href*='/share/']"))
            .filter((a) => !inSide(a))
            .map((a, idx) => {
              const row = a.closest("div, li, mat-list-item") || a.parentElement;
              const txt = (row?.innerText || "").split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
              const dateLine = txt.find((l) => /创建日期|Created/i.test(l)) || "";
              return { index: idx, title: (a.innerText || "").trim() || "未命名分享", url: a.href, date: dateLine };
            });
          return { type: "sharing", links };
        }

        if (key === "library") {
          const imgs = Array.from(main.querySelectorAll("img"))
            .filter((i) => !inSide(i) && (i.naturalWidth || 0) >= 80 && !/gstatic\\.com\\/lamda|gstatic\\.com\\/gb|googleusercontent\\.com\\/a\\//i.test(i.src || ""))
            .slice(0, 40)
            .map((i) => {
              const a = i.closest("a[href]");
              return { src: i.src, alt: i.alt || "媒体文件", href: a?.href || "" };
            });
          const docs = Array.from(main.querySelectorAll("a[href*='/app/']"))
            .filter((a) => !inSide(a) && !/发起新对话|New chat/i.test(a.innerText || ""))
            .slice(0, 30)
            .map((a) => ({ title: (a.innerText || "").replace(/\\s+/g, " ").trim(), url: a.href }));
          return { type: "library", images: imgs, docs };
        }

        if (key === "gems") {
          const cards = [];
          const seen = new Set();
          const moreBtns = Array.from(main.querySelectorAll("button[aria-label*='Gem 的更多选项'], button[aria-label*='More options for']"));
          for (const b of moreBtns) {
            if (inSide(b)) continue;
            const aria = b.getAttribute("aria-label") || "";
            const m = aria.match(/“([^”]+)”/) || aria.match(/"([^"]+)"/) || aria.match(/for (.+)$/i);
            const name = m ? m[1].trim() : "";
            if (!name || seen.has(name)) continue;
            seen.add(name);
            const card = b.closest("div[class*='card'], mat-card, a, li") || b.parentElement?.parentElement;
            const lines = (card?.innerText || "").split(/\\r?\\n/).map((s) => s.trim()).filter((s) => s && s !== name && !/实验版|more_vert/i.test(s));
            const link = card?.querySelector("a[href*='/gem/']")?.href || (card?.matches("a[href]") ? card.href : "");
            cards.push({ name, desc: lines[0] || "", url: link });
          }
          const lines = cleanLines(main);
          return { type: "gems", gems: cards, notice: lines.find((l) => /skill/i.test(l)) || "" };
        }

        if (key === "scheduled") {
          const lines = cleanLines(main);
          const suggestions = [
            { title: "生成新闻摘要", desc: "每天深入了解我感兴趣的任何主题。", prompt: "请帮我创建一个定时任务：每天早上 9 点整理我关注的科技与 AI 领域核心新闻摘要。" },
            { title: "生成学习测验", desc: "每天出几道题，考考我对所学内容的掌握程度。", prompt: "请帮我创建一个定时任务：每天下午 5 点给我出 3 道精炼的学习巩固测验题。" },
            { title: "跟踪财经趋势", desc: "总结我所关注行业的每周市场趋势和新闻。", prompt: "请帮我创建一个定时任务：每周一上午总结关注行业的市场趋势和重点新闻。" },
            { title: "制定饮食计划", desc: "为全家制定每周饮食计划和购物清单。", prompt: "请帮我创建一个定时任务：每周日晚上生成下一周的均衡饮食计划与购物清单。" },
            { title: "生成竞争对手摘要", desc: "每周整理一份竞争对手动态和行业变化摘要。", prompt: "请帮我创建一个定时任务：每周五整理竞品动态与行业变化简报。" }
          ];
          return { type: "scheduled", suggestions, rawLines: lines.slice(0, 28) };
        }

        if (key === "students") {
          const cards = [
            { title: "根据课程大纲生成学习笔记本", prompt: "请帮我根据以下课程大纲整理一份结构化的学习笔记本与复习计划：" },
            { title: "小测验", prompt: "请针对我想学习的主题，为我出一套循序渐进的互动小测验（每次一题并解析）：" },
            { title: "创建抽认卡", prompt: "请把下面这份知识要点制作成高记忆效率的问答抽认卡（正面问题 / 背面精简答案）：" },
            { title: "使用学习辅导功能", tool: "学习辅导", prompt: "我想系统学习一个新概念，请用苏格拉底式引导一步步教我：" }
          ];
          const imgs = Array.from(main.querySelectorAll("img[src*='bard-robin-zs/learning']"))
            .slice(0, 5)
            .map((i) => i.src);
          return { type: "students", cards: cards.map((c, idx) => ({ ...c, img: imgs[idx] || "" })) };
        }

        if (key === "personalization") {
          const sw = main.querySelector("button[role='switch'], mat-slide-toggle, input[type='checkbox']");
          const memoryEnabled = sw
            ? (sw.getAttribute("aria-checked") === "true" || sw.classList.contains("mdc-switch--selected") || sw.classList.contains("mat-mdc-slide-toggle-checked"))
            : null;
          const lines = cleanLines(main);
          return {
            type: "personalization",
            memoryEnabled,
            summaryText: lines.find((l) => /Memory summary|记忆摘要/i.test(l)) || "",
            rawLines: lines.slice(0, 25)
          };
        }

        if (key === "customize" || key === "customize_connectors" || key === "customize_skills") {
          const page = main.querySelector("customize-page") || main;
          const tab = key === "customize_connectors" ? "connectors" : (key === "customize_skills" ? "skills" : "explore");

          const parseCard = (card) => {
            const primaryBtn = card.querySelector("button.card-primary-action");
            const cardId = primaryBtn?.getAttribute("data-card-id") || "";
            const titleEl = card.querySelector(".title-text, .title");
            const descEl = card.querySelector(".subtitle");
            const title = (titleEl?.innerText || "").replace(/\\s+/g, " ").trim();
            const desc = (descEl?.innerText || "").replace(/\\s+/g, " ").trim();
            const img = card.querySelector("img.card-icon, img");
            const iconUrl = img && img.src && /^https?:/i.test(img.src) ? img.src : "";
            const maskEl = card.querySelector(".tintable-icon");
            const maskStyle = maskEl ? (maskEl.getAttribute("style") || "") : "";
            const maskM = maskStyle.match(/googlesymbols\\/([a-z0-9_]+)\\//i);
            const maskName = maskM ? maskM[1] : "";
            const actBox = card.querySelector(".card-action-container");
            const actHtml = actBox ? actBox.innerHTML : "";
            const sw = actBox?.querySelector("button[role='switch'], mat-slide-toggle, input[type='checkbox']");
            const isInstalled = Boolean(
              (sw && (sw.getAttribute("aria-checked") === "true" || sw.classList.contains("mdc-switch--selected"))) ||
              /fonticonname="check"|fonticonname="more_vert"|fonticonname="settings"|remove|disconnect|已添加|已关联/i.test(actHtml) ||
              card.closest("section, [class*='section']")?.querySelector("h2, h3, .category-title")?.innerText?.includes("已安装")
            );
            const hasAddBtn = Boolean(actBox && /fonticonname="add"|add-button/i.test(actHtml));
            return { cardId, title, desc, iconUrl, maskName, installed: isInstalled, hasAddBtn };
          };

          const sections = [];
          const seenCards = new Set();
          const secNodes = Array.from(page.querySelectorAll("section.category-section, section, [class*='installed-section'], [class*='all-section']"));
          for (const sec of secNodes) {
            if (inSide(sec)) continue;
            const secCards = Array.from(sec.querySelectorAll("customize-card"));
            if (!secCards.length) continue;
            const headEl = sec.querySelector(".category-title, .category-heading, h2, h3, [class*='section-title']");
            const secTitle = (headEl?.innerText || "").replace(/\\s+/g, " ").trim() || "全部";
            const items = [];
            for (const c of secCards) {
              const parsed = parseCard(c);
              if (!parsed.title) continue;
              const uniq = secTitle + "::" + (parsed.cardId || parsed.title);
              if (seenCards.has(uniq)) continue;
              seenCards.add(uniq);
              items.push(parsed);
            }
            if (items.length) sections.push({ title: secTitle, items });
          }

          // 若页面未用 <section> 包裹（如部分账号的「关联应用 / 技能」视图），按 DOM 顺序按分组标题切分 <customize-card>
          if (!sections.length) {
            const allCards = Array.from(page.querySelectorAll("customize-card")).filter((c) => !inSide(c));
            const flat = allCards.map(parseCard).filter((x) => x.title);
            if (flat.length) {
              if (tab === "connectors") {
                const inst = flat.filter((x) => x.installed);
                const rest = flat.filter((x) => !x.installed);
                if (inst.length) sections.push({ title: "已安装 (" + inst.length + ")", items: inst });
                if (rest.length) sections.push({ title: "全部 (" + rest.length + ")", items: rest });
              } else {
                sections.push({ title: "全部 (" + flat.length + ")", items: flat });
              }
            }
          }

          const lines = cleanLines(page);
          const heading = tab === "connectors" ? "关联应用" : (tab === "skills" ? "技能" : "自定义 Gemini");
          const subtitle = lines.find((l) => /添加应用|关联各种工具|添加或创建 skill|Connect|Extend Gemini/i.test(l)) || "";
          const totalCount = sections.reduce((sum, s) => sum + s.items.length, 0);

          return {
            type: "customize",
            tab,
            heading,
            subtitle,
            totalCount,
            sections,
            items: sections.flatMap((s) => s.items),
            rawLines: lines.slice(0, 40)
          };
        }

        if (key === "saved_info") {
          const lines = cleanLines(main);
          const items = Array.from(main.querySelectorAll("li, [role='listitem'], .saved-info-item, mat-card"))
            .filter((el) => !inSide(el) && vis(el))
            .map((el) => (el.innerText || "").replace(/\\s+/g, " ").trim())
            .filter((t) => t.length > 2 && t.length < 300)
            .slice(0, 30);
          return { type: "saved_info", items, rawLines: lines.slice(0, 30) };
        }

        return { type: key, url: location.href, rawLines: cleanLines(main).slice(0, 35) };
      })()`, { awaitPromise: false, timeoutMs: 8000 });

      return {
        ok: true,
        panel: panelKey,
        url: targetUrl,
        challengeRequired: Boolean(data?.challengeRequired),
        loginRequired: Boolean(data?.loginRequired),
        data
      };
    });

    if (!result.challengeRequired && !result.loginRequired) {
      panelCache.set(cacheKey, { ts: Date.now(), val: result });
      if (panelKey === "usage") {
        const quota = normalizeUsageQuota(result.data);
        const acc = this.store.resolveAccount(accountRef);
        if (quota && acc) {
          this.store.updateAccount(acc.id, {
            usageQuota: quota,
            ...(quota.tier ? { accountTier: quota.tier } : {})
          });
        }
      }
    }
    return result;
  };

  proto.refreshAccountUsage = async function (accountRef, { forceRefresh = true } = {}) {
    const res = await this.fetchPanelView(accountRef, "usage", { forceRefresh });
    const quota = normalizeUsageQuota(res?.data);
    return {
      ok: Boolean(res?.ok && !res?.loginRequired && !res?.challengeRequired),
      loginRequired: Boolean(res?.loginRequired),
      challengeRequired: Boolean(res?.challengeRequired),
      usageQuota: quota,
      raw: res?.data || null
    };
  };

  proto.runPanelAction = async function (accountRef, { panel = "", action = "", payload = {} } = {}) {
    if (action === "open_gem") {
      // 直接在 Live 对话页打开指定 Gem（无需外部浏览器！）
      const name = String(payload.name || "").trim();
      const gemUrl = String(payload.url || "").trim();
      const acc = this.store.resolveAccount(accountRef);
      if (!acc) throw new Error(`未找到账号槽位: ${accountRef}`);
      return this._withLiveLock(acc.id, () =>
        this._withLiveCdp(acc.id, async (cdp) => {
          if (gemUrl && /^https:\/\/gemini\.google\.com\//i.test(gemUrl)) {
            await cdp.navigate(gemUrl, 22000).catch(() => {});
            await sleep(1200);
          } else {
            await cdp.navigate("https://gemini.google.com/gems/view", 22000).catch(() => {});
            await sleep(1400);
            await cdp.evaluate(`(() => {
              const target = ${JSON.stringify(name)};
              const all = Array.from(document.querySelectorAll("a, button, [role='button'], mat-card, div"));
              const hit = all.find((el) => {
                const t = (el.innerText || "").trim();
                const r = el.getBoundingClientRect();
                return r.width > 40 && r.height > 20 && r.x > 260 && t.startsWith(target) && t.length < 220;
              });
              if (hit) hit.click();
            })()`, { awaitPromise: false, timeoutMs: 4000 });
            await sleep(1200);
          }
          const snap = await this._readStateRaw(cdp);
          return { ok: true, state: { ok: true, online: true, accountId: acc.id, accountLabel: acc.label, ...snap } };
        }, { autoLaunch: true })
      );
    }

    if (action === "toggle_memory") {
      return this._withPanelWorker(accountRef, async (cdp) => {
        await cdp.navigate("https://gemini.google.com/personalization-settings", 22000).catch(() => {});
        await sleep(1400);
        const res = await cdp.evaluate(`(() => {
          const sw = document.querySelector("button[role='switch'], mat-slide-toggle, input[type='checkbox']");
          if (!sw) return { ok: false, reason: "未找到记忆开关" };
          const before = sw.getAttribute("aria-checked") === "true" || sw.classList.contains("mdc-switch--selected");
          sw.click();
          return { ok: true, enabled: !before };
        })()`, { awaitPromise: false, timeoutMs: 4000 });
        await sleep(500);
        return res?.ok ? { ok: true, enabled: res.enabled } : { ok: false, error: res?.reason || "切换失败" };
      });
    }

    if (action === "delete_share" || action === "delete_all_shares") {
      return this._withPanelWorker(accountRef, async (cdp) => {
        await cdp.navigate("https://gemini.google.com/sharing", 22000).catch(() => {});
        await sleep(1400);
        const clicked = await cdp.evaluate(`(() => {
          const all = ${JSON.stringify(action === "delete_all_shares")};
          const targetUrl = ${JSON.stringify(String(payload.url || ""))};
          const main = document.querySelector("main, [role='main']") || document.body;
          if (all) {
            const btn = Array.from(main.querySelectorAll("button")).find((b) => /删除所有链接|Delete all/i.test(b.innerText || ""));
            if (!btn) return false;
            btn.click();
            return true;
          }
          const link = Array.from(main.querySelectorAll("a[href*='/share/']")).find((a) => a.href === targetUrl);
          if (!link) return false;
          const row = link.closest("div, li, mat-list-item") || link.parentElement;
          const del = Array.from((row || main).querySelectorAll("button")).find((b) => /delete|删除/i.test((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")));
          if (!del) return false;
          del.click();
          return true;
        })()`, { awaitPromise: false, timeoutMs: 4000 });
        if (!clicked) throw new Error("未找到对应的删除按钮");
        await sleep(550);
        await cdp.evaluate(`(() => {
          const confirm = Array.from(document.querySelectorAll("[role='dialog'] button, .cdk-overlay-pane button"))
            .find((b) => /删除|Delete/i.test((b.innerText || "").trim()) && !/取消|Cancel/i.test((b.innerText || "").trim()));
          if (confirm) confirm.click();
        })()`, { awaitPromise: false, timeoutMs: 3000 });
        await sleep(700);
        return { ok: true, message: action === "delete_all_shares" ? "已删除所有公开链接" : "已删除该公开链接" };
      });
    }

    if (action === "add_saved_info") {
      const text = String(payload.text || "").trim();
      if (!text) throw new Error("请输入要保存给 Gemini 的指令内容");
      return this._withPanelWorker(accountRef, async (cdp) => {
        await cdp.navigate("https://gemini.google.com/saved-info", 22000).catch(() => {});
        await sleep(1500);
        const opened = await cdp.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll("button")).find((b) => /添加|新增|Add/i.test((b.innerText || "").trim()));
          if (!btn) return false;
          btn.click();
          return true;
        })()`, { awaitPromise: false, timeoutMs: 3000 });
        if (!opened) throw new Error("未找到「添加」按钮");
        await sleep(450);
        await cdp.evaluate(`(() => {
          const val = ${JSON.stringify(text)};
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const inp = Array.from(document.querySelectorAll("textarea, input[type='text']")).find(vis);
          if (!inp) return;
          inp.focus();
          inp.value = val;
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          const sub = Array.from(document.querySelectorAll("[role='dialog'] button, .cdk-overlay-pane button"))
            .find((b) => vis(b) && /提交|保存|确定|Submit|Save/i.test((b.innerText || "").trim()) && !/取消|Cancel/i.test((b.innerText || "").trim()));
          if (sub) sub.click();
        })()`, { awaitPromise: false, timeoutMs: 4000 });
        await sleep(700);
        return { ok: true, message: "已添加自定义指令给 Gemini" };
      });
    }

    if (action === "create_notebook") {
      const title = String(payload.title || "").trim();
      if (!title) throw new Error("请输入笔记本名称");
      return this._withPanelWorker(accountRef, async (cdp) => {
        await cdp.navigate("https://gemini.google.com/notebooks/create", 22000).catch(() => {});
        await sleep(1600);
        const ok = await cdp.evaluate(`(() => {
          const val = ${JSON.stringify(title)};
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const inp = Array.from(document.querySelectorAll("input[type='text'], textarea, [contenteditable='true']")).find(vis);
          if (!inp) return false;
          inp.focus();
          if (inp.tagName === "INPUT" || inp.tagName === "TEXTAREA") {
            inp.value = val;
          } else {
            inp.textContent = val;
          }
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          const btn = Array.from(document.querySelectorAll("button")).find((b) => vis(b) && /创建|保存|下一步|Create|Save|Next/i.test((b.innerText || "").trim()));
          if (btn) btn.click();
          return true;
        })()`, { awaitPromise: false, timeoutMs: 4000 });
        await sleep(900);
        return { ok: Boolean(ok), message: ok ? `已提交创建笔记本「${title}」` : "该账号笔记本页需要更多来源，请点击弹窗右上角在原页完成" };
      });
    }

    if (action === "toggle_customize_card") {
      const cardId = String(payload.cardId || "").trim();
      const title = String(payload.title || "").trim();
      const tab = String(payload.tab || "explore").trim();
      const targetRoute = tab === "connectors" ? "/customize/connectors" : (tab === "skills" ? "/customize/skills" : "/customize");
      return this._withPanelWorker(accountRef, async (cdp) => {
        await cdp.navigate(`https://gemini.google.com${targetRoute}`, 22000).catch(() => {});
        await sleep(1800);
        const res = await cdp.evaluate(`(() => {
          const cid = ${JSON.stringify(cardId)};
          const title = ${JSON.stringify(title)};
          const cards = Array.from(document.querySelectorAll("customize-card"));
          const hit = cards.find((c) => {
            const p = c.querySelector("button.card-primary-action");
            if (cid && p?.getAttribute("data-card-id") === cid) return true;
            const t = (c.querySelector(".title-text, .title")?.innerText || "").trim();
            return title && t === title;
          });
          if (!hit) return { ok: false, reason: "未在当前分页找到该卡片" };
          const actBtn =
            hit.querySelector(".card-action-container button, .card-action-container gem-icon-button button, .card-action-container [role='switch'], .card-action-container mat-slide-toggle") ||
            hit.querySelector("button.card-primary-action");
          if (!actBtn) return { ok: false, reason: "该卡片暂无直接操作按钮" };
          actBtn.click();
          return { ok: true };
        })()`, { awaitPromise: false, timeoutMs: 4000 });
        await sleep(1000);
        // 清除自定义相关缓存，让前端刷新拿到最新已安装状态
        for (const k of Array.from(panelCache.keys())) {
          if (k.includes("::customize")) panelCache.delete(k);
        }
        return res?.ok
          ? { ok: true, message: `已向 Gemini 提交「${title || cardId}」操作（如涉及账号授权可点右上角在原页确认）` }
          : { ok: false, error: res?.reason || "操作失败" };
      });
    }

    throw new Error(`未知面板操作: ${panel}/${action}`);
  };
}
