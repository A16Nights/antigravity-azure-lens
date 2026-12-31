#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { LensBackgroundRunManager } from "./lib/background-runs.mjs";
import readline from "node:readline";
import { LensStore } from "./lib/lens-store.mjs";
import { BrowserManager } from "./lib/browser-manager.mjs";
import { GeminiDriver } from "./lib/gemini-driver.mjs";
import { SELECTORS, SELECTORS_VERSION, buildSelectorDoctorExpr } from "./lib/selectors.mjs";
import { CdpClient } from "./lib/cdp-client.mjs";
import { discoverGeminiWebTools } from "./lib/gemini-tools.mjs";

const fallbackManifest = { version: "1.2.0" };
const PLUGIN_VERSION = (() => {
  try {
    const manifest = path.join(path.dirname(fileURLToPath(import.meta.url)), "plugin.json");
    const { version } = JSON.parse(fs.readFileSync(manifest, "utf8"));
    if (typeof version === "string" && version.trim()) return version.trim();
  } catch { /* 允许在缺少插件清单时独立启动 */ }
  return fallbackManifest.version;
})();
const PROTOCOL_VERSION = "2024-11-05";
const store = new LensStore();
store.ensureInitialized();
const browser = new BrowserManager(store);
const driver = new GeminiDriver(store, browser);

const bgRuns = new LensBackgroundRunManager({ pendingFile: store.bgPendingPath });

const TOOLS = [
  {
    name: "lens_ask",
    description:
      "始终以非阻塞后台模式毫秒级启动并返回 runId，可同轮并发多单，不阻塞主脑同时推进其他工作，规避 3 分钟 MCP 超时。随后用 lens_wait 增量回收结果或用 lens_cancel 主动中止。调用苍蓝星瞳（默认任务档位 Neon，同级高智能分析副脑）：向 Gemini 网页端派发深度分析、架构决策、方案推荐/执行方向建议、联网调研、Google 搜索、制作图片（Imagen）、制作视频（Veo）、制作音乐（Lyria）、Canvas、Deep Research、学习辅导，或静默上传本机代码/文档/PDF/图片审阅并回收完整 Markdown 结论。生成的图片/视频/音频会自动下载落盘（可通过 saveMediaDir 指定目录，downloadMedia=false 关闭），Canvas 面板内容随结果一并返回。支持单账号下同时并发开多个独立会话标签页互不干扰，也可指定账号槽位或传 chatUrl 续聊。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "发给 Gemini 的完整问题或深度分析指令"
        },
        files: {
          type: "array",
          items: { type: "string" },
          description: "可选：需要静默上传给 Gemini 审阅的本机文件绝对路径数组（最多 10 个，支持代码/文档/PDF/图片）"
        },
        account: {
          type: "string",
          description: "可选：指定账号槽位 ID、昵称或已识别邮箱；留空使用当前激活账号（单账号也支持多标签页并发）"
        },
        chatUrl: {
          type: "string",
          description: "可选：上次返回的 https://gemini.google.com/app/... 链接，传入后将在原对话中继续追问"
        },
        chatTitle: {
          type: "string",
          description: "可选：网页端已有历史会话的标题或关键词（如『蓝汐审查』『苍蓝星瞳』），自动在云端历史会话中定位该专属会话并续聊；与 chatUrl 二选一"
        },
        mode: {
          type: "string",
          enum: ["default", "image", "video", "music", "canvas", "deep_research", "google_search", "guided_learning"],
          description: "工具模式：default（常规）/ image（制作图片）/ video（制作视频 Veo）/ music（制作音乐 Lyria）/ canvas（Canvas 画布）/ deep_research（深度研究）/ google_search（在 Google 上搜索）/ guided_learning（学习辅导）。除 default 外均自动切到「对话」工作模式并激活对应网页工具"
        },
        tool: {
          type: "string",
          description: "可选：任意自定义网页工具名（如「更多工具」里的新项），优先按该名称在 + 菜单中匹配激活"
        },
        saveMediaDir: {
          type: "string",
          description: "可选：生成媒体（图片/视频/音频）的保存目录绝对路径；留空保存到 dataDir/media/YYYYMMDD"
        },
        downloadMedia: {
          type: "boolean",
          description: "可选：是否自动下载生成的媒体文件落盘，默认 true"
        },
        workMode: {
          type: "string",
          enum: ["task", "chat"],
          description: "可选：Gemini 页面工作模式：chat（对话，适用于基础查资料、无后续步骤的一次性查询）或 task（任务，适用于长难推理、规划、代码分析与写代码等复杂任务）；设置未锁定模式时由调用方自主判断传入，留空则自动路由"
        },
        modelHint: {
          type: "string",
          description: "可选：目标模型档位（Neon / Hydrogen / Carbon[仅 Ultra] / auto）；留空自动使用配置的默认档位（默认 Neon）"
        },
        thinkingLevel: {
          type: "string",
          enum: ["低", "中", "高"],
          description: "可选：仅在 workMode='chat'（对话模式）下生效的思考等级档位（低/中/高）；任务模式无此选项"
        },
        timeoutSec: {
          type: "number",
          description: "可选：后台单次生成超时秒数（留空或传 0 表示使用默认后台超时：常规 180 秒、image 至少 240 秒、video/music 至少 360 秒、deep_research 600 秒；不同于 lens_wait 的 timeoutSec=0 立即查快照）"
        }
      },
      required: ["prompt"]
    }
  },
  {
    name: "lens_batch_ask",
    description:
      "始终以非阻塞后台模式毫秒级启动并返回 runIds，可同轮并发多单，不阻塞主脑同时推进其他工作，规避 3 分钟 MCP 超时。随后用 lens_wait 增量回收结果或用 lens_cancel 主动中止。并行多会话派发高智能分析/调研任务（默认在当前激活的单账号下开启多个独立后台标签页真并行，无需多账号，用完自动关闭临时标签页）：最多一次并发 6 条独立提问，默认均采用任务档位 Neon。每条任务均支持 mode（画图/视频/音乐/Canvas/Deep Research/Google 搜索/学习辅导）、tool（自定义网页工具）、saveMediaDir 与 downloadMedia（自动下载媒体落盘）。",
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          description: "待并行执行的任务数组（最多 6 条）",
          items: {
            type: "object",
            properties: {
              prompt: { type: "string", description: "提问或深度分析指令" },
              account: { type: "string", description: "可选：指定账号槽位；留空默认在当前激活账号的独立标签页中并行执行" },
              chatUrl: { type: "string", description: "可选：继续某条已有 Gemini 对话链接" },
              chatTitle: { type: "string", description: "可选：网页端已有历史会话的标题或关键词（如『蓝汐审查』『苍蓝星瞳』），自动在云端历史会话中定位该专属会话并续聊；与 chatUrl 二选一" },
              files: { type: "array", items: { type: "string" }, description: "可选：本机文件绝对路径数组" },
              mode: { type: "string", enum: ["default", "image", "video", "music", "canvas", "deep_research", "google_search", "guided_learning"], description: "可选：工具模式，见 lens_ask" },
              tool: { type: "string", description: "可选：任意自定义网页工具名" },
              saveMediaDir: { type: "string", description: "可选：该任务生成媒体的保存目录" },
              downloadMedia: { type: "boolean", description: "可选：是否自动下载生成媒体，默认 true" },
              workMode: { type: "string", enum: ["task", "chat"], description: "可选：task（任务）或 chat（对话）" },
              modelHint: { type: "string", description: "可选：模型档位（Neon / Hydrogen / Carbon[仅 Ultra]）；留空默认 Neon" },
              thinkingLevel: { type: "string", enum: ["低", "中", "高"], description: "可选：仅 chat 模式有效" },
              timeoutSec: { type: "number", description: "可选：单任务超时秒数" }
            },
            required: ["prompt"]
          }
        },
        multiAccount: {
          type: "boolean",
          description: "可选：是否按多个就绪账号槽位轮询分发；默认 false（优先单账号多标签页并行，省内存不额外开浏览器）"
        }
      },
      required: ["tasks"]
    }
  },
  {
    name: "lens_wait",
    description: "等待并增量回收一个或多个后台星瞳任务的结果。超时不报错，返回已完成结果与仍在运行的任务进度。",
    inputSchema: {
      type: "object",
      properties: {
        runIds: { type: "array", items: { type: "string" }, minItems: 1 },
        mode: { type: "string", enum: ["all", "any"], default: "all", description: "等待全部完成或任一完成" },
        timeoutSec: { type: "number", minimum: 0, maximum: 120, default: 30, description: "最长等待秒数，0 表示立即查询" },
        includeSteps: { type: "boolean", default: false, description: "是否附带执行步骤日志" }
      },
      required: ["runIds"],
      additionalProperties: false
    }
  },
  {
    name: "lens_cancel",
    description: "主动中止后台星瞳任务：实时中断等待、尝试停止网页生成、关闭临时标签页并释放并发槽位。对已完成任务则清理未收割提醒。",
    inputSchema: {
      type: "object",
      properties: {
        runIds: { type: "array", items: { type: "string" }, description: "要中止或清理的任务 ID，未指定时需传 cancelAll: true" },
        cancelAll: { type: "boolean", default: false, description: "中止全部运行中任务并清理全部未收割提醒" },
        reason: { type: "string", description: "中止原因" }
      },
      additionalProperties: false
    }
  },
  {
    name: "lens_list_chats",
    description: "列出或按关键词搜索当前/指定账号在网页端 Gemini 的全部云端历史会话（返回标题、URL、是否置顶），便于挑选专属会话续聊或查阅。",
    inputSchema: { type: "object", properties: {
      account: { type: "string", description: "可选：指定账号槽位；留空使用当前激活账号" },
      query: { type: "string", description: "可选：标题关键词，不区分大小写模糊匹配" },
      limit: { type: "number", description: "可选：最多返回条数，默认 80" },
      scrollAll: { type: "boolean", description: "可选：是否滚动加载全部历史会话，默认 true" }
    } }
  },
  {
    name: "lens_read_chat",
    description: "读取网页端 Gemini 任意历史会话的聊天记录（支持传 chatUrl 或 chatTitle 模糊定位），返回按顺序排列的用户/模型消息 Markdown。",
    inputSchema: { type: "object", properties: {
      account: { type: "string", description: "可选：指定账号槽位；留空使用当前激活账号" },
      chatUrl: { type: "string", description: "可选：历史会话链接 https://gemini.google.com/app/..." },
      chatTitle: { type: "string", description: "可选：历史会话标题或关键词，与 chatUrl 二选一" },
      maxMessages: { type: "number", description: "可选：最多返回最近消息条数，默认 30" }
    } }
  },
  {
    name: "lens_doctor",
    description: "苍蓝星瞳健康自检：返回当前统一 DOM 选择器注册表版本、账号槽位数量与缓存状态，用于快速排查页面改版或连接异常。",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "lens_accounts",
    description:
      "查看或管理苍蓝星瞳的多账号 Gemini 槽位：支持列出全部槽位及在线状态、切换当前默认激活账号、或新增一个独立 Profile 账号槽位。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "switch", "add", "inspect"],
          description: "list=列出槽位，switch=切换激活槽位，add=新增独立槽位，inspect=探测指定槽位登录态与模型"
        },
        account: {
          type: "string",
          description: "switch/inspect 时的目标槽位 ID 或昵称"
        },
        openLogin: {
          type: "boolean",
          default: false,
          description: "add 时立即打开可见登录窗，默认仅创建账号"
        },
        label: {
          type: "string",
          description: "add 时的槽位显示名称（如“Pro 主号”“备用号 B”）"
        },
        note: {
          type: "string",
          description: "add 时的备注说明"
        },
        proxy: {
          type: "string",
          description: "add 时的独立代理地址（可选，如 http://127.0.0.1:7890）"
        },
        autoLaunch: {
          type: "boolean",
          description: "inspect 时若浏览器未启动是否自动在后台拉起检查，默认 false"
        }
      }
    }
  },
  {
    name: "lens_open_login",
    description:
      "为指定账号槽位打开可见的独立浏览器窗口（进入 gemini.google.com），供用户手动登录对应 Google 账号或完成安全验证。",
    inputSchema: {
      type: "object",
      properties: {
        account: {
          type: "string",
          description: "可选：目标槽位 ID 或昵称，留空使用当前激活槽位"
        }
      }
    }
  },
  {
    name: "lens_history",
    description: "查看苍蓝星瞳最近的派单历史记录（含 chatUrl、账号、附件名、耗时与回复摘要），便于复用对话继续追问。",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "直接读取指定任务的完整磁盘运行记录" },
        limit: {
          type: "number",
          description: "返回条数，默认 15，最多 120"
        },
        includeAnswer: {
          type: "boolean",
          description: "是否附带完整 answer 正文（默认 false 仅返回摘要以节省上下文）"
        }
      }
    }
  },
  {
    name: "lens_stop_browser",
    description: "优雅关闭苍蓝星瞳托管的浏览器进程以释放内存（Cookie 与登录态会自动保留在独立 Profile 目录中）。",
    inputSchema: {
      type: "object",
      properties: {
        account: {
          type: "string",
          description: "可选：仅关闭指定槽位；留空则关闭所有运行中的槽位浏览器"
        }
      }
    }
  }
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function okResult(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }]
  };
}

function backgroundResult(payload) {
  const uncollectedCompletedRuns = bgRuns.listUncollected();
  return okResult(uncollectedCompletedRuns.length ? { ...payload, uncollectedCompletedRuns } : payload);
}

function newRunId() {
  return `run_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
}

function runSummary(validated, params) {
  return {
    accountId: validated.acc.id,
    accountLabel: validated.acc.label,
    mode: params.mode,
    workMode: validated.effWorkMode,
    modelRequested: validated.effModelHint || "auto",
    promptPreview: validated.cleanPrompt.slice(0, 200)
  };
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "lens_ask": {
      const askParams = {
        prompt: args.prompt,
        files: args.files || [],
        account: args.account || "",
        chatUrl: args.chatUrl || "",
        chatTitle: args.chatTitle || "",
        mode: args.mode || "default",
        tool: args.tool || "",
        saveMediaDir: args.saveMediaDir || "",
        downloadMedia: args.downloadMedia !== false,
        workMode: args.workMode || "",
        modelHint: args.modelHint || "",
        thinkingLevel: args.thinkingLevel || "",
        timeoutSec: args.timeoutSec || 0
      };
      const validated = driver.validateAskRequest(askParams);
      if (validated.earlyResult) return backgroundResult(validated.earlyResult);
      const runId = newRunId();
      const summary = runSummary(validated, askParams);
      bgRuns.register({
        runId, kind: "ask", store,
        meta: { ...summary, filesCount: validated.resolvedFiles.length },
        runner: ({ signal }) => driver.ask({ ...askParams, runId, signal, source: "mcp" })
      });
      return backgroundResult({
        ok: true, background: true, runId, status: "running", ...summary,
        activeBackgroundCount: bgRuns.getActiveCount(),
        hint: "苍蓝星瞳任务已在后台非阻塞启动，你可立即继续处理其他工作或并发派发更多任务；随后用 lens_wait(runIds: [runId]) 回收结论，或用 lens_cancel 主动中止；长任务也可挂起 scripts/watch-runs.mjs 零延迟唤醒。"
      });
    }
    case "lens_batch_ask": {
      const batch = driver.prepareBatchTasks(args.tasks || [], { multiAccount: Boolean(args.multiAccount) });
      if (!batch.ok) return backgroundResult(batch);
      const startedRunIds = [];
      const tasksSummary = [];
      for (const item of batch.tasks) {
        const { index } = item;
        try {
          const validated = driver.validateAskRequest(item.params);
          if (validated.earlyResult) {
            tasksSummary.push({ index, ok: false, earlyResult: validated.earlyResult });
            continue;
          }
          const runId = newRunId();
          const summary = runSummary(validated, item.params);
          bgRuns.register({
            runId, batchId: batch.batchId, kind: "batch_item", store,
            meta: { ...summary, filesCount: validated.resolvedFiles.length },
            runner: ({ signal }) => driver.ask({
              ...item.params, runId, signal, initialDelayMs: item.staggerMs, source: "mcp-batch"
            })
          });
          startedRunIds.push(runId);
          tasksSummary.push({ index, ok: true, runId, status: "running", ...summary });
        } catch (err) {
          tasksSummary.push({ index, ok: false, error: err?.message || String(err) });
        }
      }
      return backgroundResult({
        ok: startedRunIds.length > 0, background: true, batchId: batch.batchId,
        total: batch.tasks.length, startedCount: startedRunIds.length,
        failedStartCount: batch.tasks.length - startedRunIds.length,
        runIds: startedRunIds, tasks: tasksSummary,
        activeBackgroundCount: bgRuns.getActiveCount(),
        hint: startedRunIds.length
          ? "可继续其他工作或并发派单。用 lens_wait({ runIds, mode: 'any' }) 增量回收结果，或用 lens_cancel 中止任务。"
          : "没有任务启动，请检查 tasks 中的失败原因。"
      });
    }
    case "lens_wait":
      return okResult(await bgRuns.wait(store, args));
    case "lens_cancel":
      return okResult(await bgRuns.cancel(store, args));
    case "lens_list_chats": {
      const res = await driver.listWebChats({ account: args.account || "", query: args.query || "", limit: args.limit || 80, scrollAll: args.scrollAll !== false });
      return okResult(res);
    }
    case "lens_read_chat": {
      const res = await driver.readWebChat({ account: args.account || "", chatUrl: args.chatUrl || "", chatTitle: args.chatTitle || "", maxMessages: args.maxMessages || 30 });
      return okResult(res);
    }
    case "lens_doctor": {
      const cfg = store.getConfig();
      const acc = store.resolveAccount(args.account || "");
      let browserRunning = false;
      let liveDomReport = null;
      let availableWebTools = null;
      if (acc?.port) {
        try {
          const probe = await browser.probeCdp(acc.port);
          const targets = Array.isArray(probe?.targets) ? probe.targets : [];
          const pageTarget = targets.find((t) => t?.type === "page" && t?.webSocketDebuggerUrl && /gemini\.google\.com/i.test(String(t.url || "")));
          if (probe?.alive) {
            browserRunning = true;
          }
          if (pageTarget) {
            browserRunning = true;
            const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
            try {
              await cdp.connect();
              await cdp.send("Runtime.enable");
              liveDomReport = await cdp.evaluate(buildSelectorDoctorExpr()).catch(() => null);
              availableWebTools = await discoverGeminiWebTools(cdp).catch(() => null);
            } finally {
              try { cdp.close(); } catch {}
            }
          }
        } catch {}
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            selectorsVersion: SELECTORS_VERSION,
            selectorKeys: Object.keys(SELECTORS),
            accountsCount: Array.isArray(cfg.accounts) ? cfg.accounts.length : 0,
            activeAccountId: cfg.activeAccountId || "",
            browserRunning,
            ...(liveDomReport ? { liveDomReport } : {}),
            ...(availableWebTools ? { availableWebTools } : {})
          }, null, 2)
        }]
      };
    }
    case "lens_accounts": {
      const action = args.action || "list";
      if (action === "switch") {
        const acc = store.setActiveAccount(args.account);
        return backgroundResult({ ok: true, activeAccountId: acc.id, account: acc });
      }
      if (action === "add") {
        const acc = store.addAccount({
          label: args.label,
          note: args.note,
          proxy: args.proxy,
          pendingLogin: args.openLogin === true
        });
        if (args.openLogin === true) {
          try {
            const login = await browser.openLoginWindow(acc.id);
            return backgroundResult({ ok: true, added: acc, login });
          } catch (err) {
            await browser.stopAccount(acc.id).catch(() => {});
            store.removeAccount(acc.id, { deleteProfile: true, allowEmpty: true });
            throw err;
          }
        }
        return backgroundResult({
          ok: true,
          added: acc,
          hint: "已创建独立 Profile 目录，请调用 lens_open_login 或在苍蓝星瞳侧栏点击「打开登录窗」完成首次登录。"
        });
      }
      if (action === "inspect") {
        const info = await driver.inspectAccount(args.account || "", {
          autoLaunch: Boolean(args.autoLaunch)
        });
        return backgroundResult({ ok: true, ...info });
      }
      const cfg = store.getConfig();
      const accounts = [];
      for (const acc of cfg.accounts) {
        const probe = await browser.probeCdp(acc.port);
        accounts.push({
          ...acc,
          isActive: acc.id === cfg.activeAccountId,
          browserRunning: probe.alive
        });
      }
      return backgroundResult({
        ok: true,
        activeAccountId: cfg.activeAccountId,
        accounts,
        activeBackgroundRuns: bgRuns.listActive(),
        dataDir: store.dataDir
      });
    }
    case "lens_open_login": {
      const acc = store.resolveAccount(args.account || "");
      if (!acc) throw new Error(`未找到账号槽位: ${args.account}`);
      const res = await browser.openLoginWindow(acc.id);
      return okResult(res);
    }
    case "lens_history": {
      if (args.runId !== undefined) {
        const record = store.getRunRecord(args.runId);
        if (!record) throw new Error(`未找到运行记录: ${args.runId}`);
        return okResult(record);
      }
      const items = store.getHistory(args.limit || 15);
      const list = args.includeAnswer
        ? items
        : items.map(({ answer, ...rest }) => rest);
      return okResult({ ok: true, count: list.length, items: list });
    }
    case "lens_stop_browser": {
      if (args.account) {
        const acc = store.resolveAccount(args.account);
        if (!acc) throw new Error(`未找到账号槽位: ${args.account}`);
        const res = await browser.stopAccount(acc.id);
        return okResult({ ok: true, ...res });
      }
      const stopped = await browser.stopAll();
      return okResult({ ok: true, stopped });
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;
  try {
    switch (method) {
      case "initialize":
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "azure-lens", version: PLUGIN_VERSION }
          }
        });
        return;
      case "ping":
        send({ jsonrpc: "2.0", id, result: {} });
        return;
      case "tools/list":
        send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
        return;
      case "tools/call": {
        const result = await handleToolCall(params?.name, params?.arguments || {});
        send({ jsonrpc: "2.0", id, result });
        return;
      }
      default:
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err) {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }]
      }
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    handleMessage(JSON.parse(trimmed));
  } catch {}
});
