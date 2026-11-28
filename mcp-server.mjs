#!/usr/bin/env node
import readline from "node:readline";
import { LensStore } from "./lib/lens-store.mjs";
import { BrowserManager } from "./lib/browser-manager.mjs";
import { GeminiDriver } from "./lib/gemini-driver.mjs";

const PROTOCOL_VERSION = "2024-11-05";
const store = new LensStore();
store.ensureInitialized();
const browser = new BrowserManager(store);
const driver = new GeminiDriver(store, browser);

const TOOLS = [
  {
    name: "lens_ask",
    description:
      "通过苍蓝星瞳向独立浏览器 Profile 中的 Gemini 网页端派发任务：支持联网资料搜集、Deep Research 深度研究、静默上传本机代码/文档/PDF/图片审阅并回收完整 Markdown 结论，支持指定不同 Google 账号槽位和续聊。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "发给 Gemini 的完整问题或分析指令"
        },
        files: {
          type: "array",
          items: { type: "string" },
          description: "可选：需要静默上传给 Gemini 审阅的本机文件绝对路径数组（最多 10 个，支持代码/文档/PDF/图片）"
        },
        account: {
          type: "string",
          description: "可选：指定账号槽位 ID、昵称或已识别邮箱；留空使用当前激活账号"
        },
        chatUrl: {
          type: "string",
          description: "可选：上次返回的 https://gemini.google.com/app/... 链接，传入后将在原对话中继续追问"
        },
        mode: {
          type: "string",
          enum: ["default", "deep_research"],
          description: "模式：default（默认联网/文件分析）或 deep_research（深度研究，自动等待并确认研究计划）"
        },
        modelHint: {
          type: "string",
          description: "可选：期望切换的模型关键词（如 Pro、Thinking、Flash），未匹配时自动沿用页面默认模型"
        },
        timeoutSec: {
          type: "number",
          description: "可选：等待超时秒数（默认 180 秒，deep_research 默认 600 秒）"
        }
      },
      required: ["prompt"]
    }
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
  },
  {
    name: "lens_batch_ask",
    description:
      "多账号并行派发调研任务（默认关闭，需用户在苍蓝星瞳「引擎设置」中手动开启后方可执行）：可将最多 6 条独立提问按不同 Google 账号槽位并发派发给 Gemini 并汇总 Markdown 结论。",
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          description: "待并行执行的任务数组（最多 6 条）",
          items: {
            type: "object",
            properties: {
              prompt: { type: "string", description: "提问或分析指令" },
              account: { type: "string", description: "可选：指定账号槽位；留空按就绪账号池轮询分配" },
              files: { type: "array", items: { type: "string" }, description: "可选：本机文件绝对路径数组" },
              mode: { type: "string", enum: ["default", "deep_research"] },
              modelHint: { type: "string" }
            },
            required: ["prompt"]
          }
        }
      },
      required: ["tasks"]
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

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "lens_ask": {
      const res = await driver.ask({
        prompt: args.prompt,
        files: args.files || [],
        account: args.account || "",
        chatUrl: args.chatUrl || "",
        mode: args.mode || "default",
        modelHint: args.modelHint || "",
        timeoutSec: args.timeoutSec || 0
      });
      return okResult(res);
    }
    case "lens_accounts": {
      const action = args.action || "list";
      if (action === "switch") {
        const acc = store.setActiveAccount(args.account);
        return okResult({ ok: true, activeAccountId: acc.id, account: acc });
      }
      if (action === "add") {
        const acc = store.addAccount({
          label: args.label,
          note: args.note,
          proxy: args.proxy
        });
        return okResult({
          ok: true,
          added: acc,
          hint: "已创建独立 Profile 目录，请调用 lens_open_login 或在苍蓝星瞳侧栏点击「打开登录窗」完成首次登录。"
        });
      }
      if (action === "inspect") {
        const info = await driver.inspectAccount(args.account || "", {
          autoLaunch: Boolean(args.autoLaunch)
        });
        return okResult({ ok: true, ...info });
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
      return okResult({
        ok: true,
        activeAccountId: cfg.activeAccountId,
        accounts,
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
    case "lens_batch_ask": {
      const res = await driver.batchAsk(args.tasks || []);
      return okResult(res);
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
            serverInfo: { name: "azure-lens", version: "0.1.0" }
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
