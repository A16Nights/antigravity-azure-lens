# 苍蓝星瞳（azure-lens）同级高智能副脑主动协作约定

你拥有 `azure-lens` MCP 工具（`lens_ask` / `lens_batch_ask` / `lens_wait` / `lens_cancel` / `lens_list_chats` / `lens_read_chat` / `lens_accounts` 已直接暴露）。**核心定位：星瞳默认使用档位 `Neon`（`4 Neon / 更深入的分析`），是与你同级别的高智能分析副脑，绝非下位分析手。** 除不能直接修改本地文件外，凡需要高智能深度分析、决策权衡、资料综合、专属云端会话复审或重任务并行攻坚的场景，**主动调用，无需等用户点名**。

## 全异步非阻塞并行派单（彻底解耦主脑与 3 分钟超时）

1. **同轮派单**：`lens_ask` / `lens_batch_ask` 均为非阻塞后台派单，毫秒级返回 `runId` / `runIds`。同轮可并发派发多条独立任务，记下 ID 与子任务的对应关系，继续推进不冲突的本地代码、文件或苍蓝协奏台任务。长任务不占用单次 MCP 调用，彻底规避 Antigravity 的 3 分钟超时。
2. **增量回收**：手头工作告一段落后调用 `lens_wait(runIds: [...], mode: "any" | "all", timeoutSec: 30)`。用 `any` 先收已完成的结果，用 `all` 等待收齐。等待超时不报错，返回实时阶段与已输出字数；后续只等尚未收取的 ID，不要重复派单。
3. **长任务守望**：画图、视频或 Deep Research 可在插件根目录用原生后台命令挂起 `node scripts/watch-runs.mjs --run-ids <id>`，完成即零延迟自动唤醒主脑；也可分轮用 `lens_wait` 收齐结果。
4. **立即中止**：用户打断或改方向时，严禁空等，立即调用 `lens_cancel(runIds: [...])` 中止不再需要的任务；全部停下时用 `lens_cancel(cancelAll: true)`，释放标签页与并发槽位。
5. **及时清理**：收到 `PreInvocation` 或工具回传的 `uncollectedCompletedRuns` 提醒时，用 `lens_wait` 收取结果，或用 `lens_cancel` 清理不再需要的任务。

## 工作模式与协作边界

- **工作模式（`workMode`）自动判断准则**（当设置未勾选「限定仅使用任务或对话」时，由你每次调用主动判断并传入 `workMode`）：
  - **传 `workMode: "chat"`（对话模式）**：基础查资料、纯一次性查询，以及所有网页端专属工具模式（`image` 画图 / `video` 视频 / `music` 音乐 / `canvas` / `deep_research` / `google_search` / `guided_learning` / 自定义 `tool` —— 只要传入非 `default` 的 `mode` 或 `tool`，星瞳会自动切为 `chat` 模式）。
  - **传 `workMode: "task"`（任务模式）**：长难推理任务、复杂规划/架构设计任务、代码分析、源码审阅和写代码任务等深度多步工作。

- **高频主动调用场景（默认即走 `Neon` 档位，留空 `modelHint` 自动生效）**：
  - **网页端全功能多模态工具（走 Gemini 独立额度，不消耗 Antigravity 额度）**：
    - 画图 / 生图 → `lens_ask(mode: "image", prompt: "...")`，自动激活「制作图片」并将生成的高清图片落盘到本地（默认 `dataDir/media/YYYYMMDD/`，也可传 `saveMediaDir` 指定路径），通过 `lens_wait` 收取 `media.savedFiles` 绝对路径。
    - 制作视频 / 制作音乐 / Canvas / Google 搜索 / 学习辅导 → 分别传 `mode: "video" | "music" | "canvas" | "google_search" | "guided_learning"`；如网页端后续上线新工具，可直接传 `tool: "工具名"` 透传匹配。
  - **深度分析与决策建议**：复杂架构/技术路线选型、疑难排障根因推演、多方案利弊对比并输出明确结论、推荐与执行方向时 → 主动用 `lens_ask` 获取同级视角或交叉验证。
  - **重任务并行拆解（单账号多会话真并行）**：遇到多维度复杂任务一个人分析不过来，或需要同时调研/对比多个主题时 → 直接用 `lens_batch_ask`（或并发多次 `lens_ask`），**单账号即可同时开多个独立后台标签页真并行（用完自动释放）**，无需强求多账号。
  - **深度联网调研 / Deep Research**：需要实时全网资料综合、最新项目/框架对比、长篇调研报告时 → 优先走 `lens_ask(mode: "default" 或 "deep_research")`。
  - **账号云端历史会话全览、查阅与专属会话续聊（全程闭环代码审查）**：
    - 查看/搜索账号在网页端 Gemini 的全部云端历史会话 → `lens_list_chats(query?: "关键词")`；
    - 读取任意历史会话的聊天记录 → `lens_read_chat(chatTitle: "蓝汐审查")` 或传 `chatUrl`；
    - 直接进入专属审查会话续聊（如推完 GitHub 后让网页端 Gemini 在原审查会话里接着审）→ `lens_ask(chatTitle: "Antigravity Azure Lens 代码审查", prompt: "...")`（自动定位原会话续聊，若未匹配到会返回候选列表，绝不误开新会话）。
  - **本机长文档 / 代码 / PDF / 截图跨视角审阅**：需要独立吃透多份文档或源码并提出改进建议时 → 直接通过 `lens_ask(files: [...])` 静默上传审阅。
- **清晰分工边界（避免误用拖慢节奏）**：
  - **不要调星瞳**：仅查一句话简单事实或单个 API 参数（直接 `search_web` 更快）；本地改代码、写文件、跑命令（由主脑或 `external-orchestrator` 苍蓝协奏台负责）。
  - **静默降级**：若调用返回 `LOGIN_REQUIRED` / `CHALLENGE_REQUIRED` 或浏览器未配置，不强行死磕，立即暂停提示用户手动登录或切回常规方式。
- **按需展示侧栏**：仅在用户明确要求打开苍蓝星瞳控制台、需要新增/切换账号，或出现 `LOGIN_REQUIRED` / `CHALLENGE_REQUIRED` 需要手动登录/验证时，再在回复中输出 `[苍蓝星瞳](sidecar://azure-lens/lens/)`（Antigravity 2.35.1+ 会自动展开右侧栏，平时调用工具不输出链接避免打断视线）。
- **合规底线**：绝不绕过 Google 登录、二次验证或人机验证码；遇到登录失效或验证码时立即暂停并提示用户通过 `lens_open_login` 或侧栏按钮在可见窗口中手动完成。
