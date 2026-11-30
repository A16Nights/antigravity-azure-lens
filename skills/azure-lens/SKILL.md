---
name: azure-lens
description: 苍蓝星瞳（Azure Lens）— 多账号 Gemini 网页副脑插件。为每个 Google 账号分配独立浏览器 Profile，通过后台 CDP 自动向 gemini.google.com 派发联网调研、Deep Research 或本地文件审阅任务，并回收完整 Markdown 结论。当需要查资料、看本地文档/代码/图片出分析结论，或管理多账号 Gemini 槽位时使用。
---

# 苍蓝星瞳（Azure Lens）

## 何时主动使用（默认任务档位 `Neon`，同级高智能副脑）
- **深度分析与方案决策**：需要高智能模型进行深度分析、给出结论、推荐方案、执行方向与建议时（与主脑同级协作，非下位分析手）。
- **重任务多会话并行**：复杂任务一个人分析不过来，需要按多个维度/子课题并肩分析时——**单账号直接支持多标签页并发**（`lens_batch_ask` 或并发调用 `lens_ask`，临时标签页用完自动关闭，无需依赖多账号）。
- **深度联网调研 / Deep Research**：需要搜集最新资料、多源横向对比或跑深度研究报告。
- **静默上传审阅**：把本机多个代码文件、Markdown 文档、PDF 或截图上传给 Gemini 拿独立第二意见。
- **不适用场景**：改本地文件/写代码/跑命令交主脑或协奏台；一句话快查直接走 `search_web`。

## 核心 MCP 工具
1. `lens_ask`（Eager）：向激活（或指定）账号的独立后台标签页派发任务，默认自动选用任务档位 `Neon`（`4 Neon / 更深入的分析`），返回完整 Markdown 结论与 `chatUrl`（支持续聊）。
   - 支持参数：`prompt`（必填）、`files`（本机绝对路径数组）、`account`（可选）、`chatUrl`（续聊地址）、`mode`（`default` | `deep_research`）、`modelHint`（留空默认 `Neon`，传 `auto` 沿用当前页默认）、`timeoutSec`（默认 180，Deep Research 默认 600）。
2. `lens_batch_ask`（Eager）：一次并发派发最多 6 条独立分析/调研任务，**默认在当前单账号下自动开启多个独立标签页真并行**（传 `multiAccount: true` 时也可按多账号池轮询）。
3. `lens_accounts`（Eager）：列出所有账号槽位、激活状态与浏览器在线态，或切换当前默认槽位、新增槽位。
4. `lens_open_login`：弹出可视化浏览器窗口供用户手动登录 Google 账号或处理安全验证。
5. `lens_history`：查看最近派单记录（含 `chatUrl` 与结论摘要）。
6. `lens_stop_browser`：关闭托管的浏览器进程以释放内存。

## 侧栏面板
仅当用户明确要求打开管理界面、管理多账号槽位或处理登录验证时，在回复中输出 `[苍蓝星瞳](sidecar://azure-lens/lens/)`。
