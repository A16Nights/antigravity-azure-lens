---
name: azure-lens
description: 苍蓝星瞳（Azure Lens）— 多账号 Gemini 网页副脑插件。为每个 Google 账号分配独立浏览器 Profile，通过后台 CDP 自动向 gemini.google.com 派发联网调研、Deep Research 或本地文件审阅任务，并回收完整 Markdown 结论。当需要查资料、看本地文档/代码/图片出分析结论，或管理多账号 Gemini 槽位时使用。
---

# 苍蓝星瞳（Azure Lens）

## 何时使用
- 需要利用其他 Google 账号（或本机消费端订阅号）的 Gemini 网页额度做**联网查资料 / 深度研究（Deep Research）**。
- 需要把本机多个代码文件、Markdown 文档、PDF 或截图静默上传给 Gemini，让它作为高性能副脑给出审阅意见、总结或方案对比。
- 需要新增、切换、检查或手动登录多个独立的 Gemini 账号槽位。

## 核心 MCP 工具
1. `lens_ask`：向指定（或当前激活）账号槽位的 Gemini 派发提问或本地文件审阅任务，返回完整 Markdown 结论与 `chatUrl`（可用于后续追问）。
   - 支持参数：`prompt`（必填）、`files`（本机绝对路径数组）、`account`（槽位 ID 或昵称）、`chatUrl`（续聊地址）、`mode`（`default` | `deep_research`）、`modelHint`（如 `Pro` / `Thinking` / `Flash`）、`timeoutSec`（默认 180，Deep Research 默认 600）。
2. `lens_accounts`：列出所有账号槽位、激活状态与浏览器在线态，或切换当前默认槽位、新增槽位。
3. `lens_open_login`：弹出可视化浏览器窗口供用户在独立 Profile 中手动登录对应 Google 账号或处理安全验证。
4. `lens_history`：查看最近派单记录（含 `chatUrl` 与结论摘要）。
5. `lens_stop_browser`：关闭托管的浏览器进程以释放内存。

## 侧栏面板
仅当用户明确要求打开管理界面、管理多账号槽位或处理登录验证时，在回复中输出 `[苍蓝星瞳](sidecar://azure-lens/lens/)`。
