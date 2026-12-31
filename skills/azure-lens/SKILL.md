---
name: azure-lens
description: 苍蓝星瞳（Azure Lens）— 多账号 Gemini 网页副脑插件。为每个 Google 账号分配独立浏览器 Profile，通过后台 CDP 自动向 gemini.google.com 派发联网调研、Deep Research 或本地文件审阅任务，并回收完整 Markdown 结论。当需要查资料、看本地文档/代码/图片出分析结论，或管理多账号 Gemini 槽位时使用。
---

# 苍蓝星瞳（Azure Lens）

## 何时主动使用（默认任务档位 `Neon`，同级高智能副脑）
- **网页端全功能多模态工具（独立 Gemini 网页额度）**：画图（`mode: "image"`）、制作视频（`mode: "video"`）、制作音乐（`mode: "music"`）、Canvas（`mode: "canvas"`）、Deep Research（`mode: "deep_research"`）、Google 搜索（`mode: "google_search"`）、学习辅导（`mode: "guided_learning"`），以及通过 `tool` 参数调用任意未来新增网页工具；生成的图片/视频/音频自动下载保存到本地并返回绝对路径。
- **深度分析与方案决策**：需要高智能模型进行深度分析、给出结论、推荐方案、执行方向与建议时（与主脑同级协作，非下位分析手）。
- **重任务多会话并行**：复杂任务一个人分析不过来，需要按多个维度/子课题并肩分析时——**单账号直接支持多标签页并发**（`lens_batch_ask` 或并发调用 `lens_ask`，临时标签页用完自动关闭，无需依赖多账号）。
- **深度联网调研 / Deep Research**：需要搜集最新资料、多源横向对比或跑深度研究报告。
- **静默上传审阅**：把本机多个代码文件、Markdown 文档、PDF 或截图上传给 Gemini 拿独立第二意见。
- **不适用场景**：改本地文件/写代码/跑命令交主脑或协奏台；一句话快查直接走 `search_web`。

## 核心 MCP 工具
1. `lens_ask`（Eager）：向激活（或指定）账号的独立后台标签页派发任务，默认自动选用任务档位 `Neon`（`4 Neon / 更深入的分析`），非阻塞派单后立即返回 `runId`。通过 `lens_wait` 回收完整 Markdown 结论、`chatUrl`（支持续聊）、`media`（含本地落盘文件路径）与 `canvas` 内容。
   - 支持参数：`prompt`（必填）、`files`（本机绝对路径数组）、`account`（可选）、`chatUrl`（续聊地址）、`chatTitle`（可选，按网页端已有会话标题/关键词自动定位专属会话并续聊，如 `"蓝汐审查"` / `"Antigravity Azure Lens 代码审查"`）、`mode`（`default` | `image` | `video` | `music` | `canvas` | `deep_research` | `google_search` | `guided_learning`）、`tool`（可选，任意网页工具名透传）、`saveMediaDir`（可选，媒体下载目录）、`downloadMedia`（可选，默认 `true`）、`modelHint`（留空默认 `Neon`，传 `auto` 沿用当前页默认）、`timeoutSec`（常规 180s、画图 >=240s、视频/音乐 >=360s、Deep Research 600s）。
2. `lens_list_chats`（Eager）：列出或按关键词搜索当前/指定账号在网页端 Gemini 的全部云端历史会话（自动展开侧栏并滚动加载），返回标题、URL 与置顶状态。
3. `lens_read_chat`（Eager）：读取网页端 Gemini 任意历史会话的聊天记录（支持传 `chatUrl` 或 `chatTitle` 自动定位，返回高保真 Markdown 消息与来源/图片）。
4. `lens_batch_ask`（Eager）：一次非阻塞并发派发最多 6 条独立分析/调研任务，立即返回 `runIds`，**默认在当前单账号下自动开启多个独立标签页真并行**（传 `multiAccount: true` 时也可按多账号池轮询）。
5. `lens_accounts`（Eager）：列出所有账号槽位、激活状态与浏览器在线态，或切换当前默认槽位、新增槽位。
6. `lens_open_login`：弹出可视化浏览器窗口供用户手动登录 Google 账号或处理安全验证。
7. `lens_history`：查看最近派单记录（含 `chatUrl` 与结论摘要）。
8. `lens_stop_browser`：关闭托管的浏览器进程以释放内存。
9. `lens_wait`：调用 `lens_wait(runIds: [...], mode: "any", timeoutSec: 30)` 增量回收结果；改用 `mode: "all"` 等待收齐。等待超时不报错，返回实时阶段与已输出字数，后台任务继续运行。
10. `lens_cancel`：用户打断或改方向时立即调用 `lens_cancel(runIds: [...])` 中止指定任务；要停止全部活跃任务时调用 `lens_cancel(cancelAll: true)`，释放标签页与并发槽位。

## 异步派单与长任务守望（v1.2.0）
`lens_ask` / `lens_batch_ask` 均在后台执行，毫秒级返回任务 ID。可同轮并发派单，再推进不冲突的本地工作，分轮用 `lens_wait` 收取剩余结果，避免单次 MCP 调用超过 3 分钟。收到 `uncollectedCompletedRuns` 提醒时及时回收或清理。

画图、视频或 Deep Research 等长任务可在插件根目录用原生后台命令运行 `node scripts/watch-runs.mjs --run-ids <id>`，完成即自动唤醒。多个 ID 用逗号分隔，例如 `node scripts/watch-runs.mjs --run-ids id1,id2 --mode any`，任一完成即唤醒；默认 `--mode all` 等待全部完成。

## 侧栏面板
仅当用户明确要求打开管理界面、管理多账号槽位或处理登录验证时，在回复中输出 `[苍蓝星瞳](sidecar://azure-lens/lens/)`。
