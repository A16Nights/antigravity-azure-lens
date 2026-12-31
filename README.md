<div align="center">

<p>🌐 &nbsp; <strong>简体中文</strong> &nbsp;·&nbsp; <a href="README.en.md">English</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg">
  <img src="assets/readme/hero-light.svg" alt="苍蓝星瞳——多账号 Gemini 网页副脑 · Azure Lens" width="100%">
</picture>

<p>
  <a href="https://github.com/A16Nights/antigravity-azure-lens/releases"><img src="https://img.shields.io/github/v/release/A16Nights/antigravity-azure-lens?style=flat-square&label=Release&color=6366f1&labelColor=1e293b" alt="Release"></a>
  <a href="https://github.com/A16Nights/antigravity-azure-lens/stargazers"><img src="https://img.shields.io/github/stars/A16Nights/antigravity-azure-lens?style=flat-square&label=Stars&color=f59e0b&labelColor=1e293b" alt="Stars"></a>
  <img src="https://img.shields.io/badge/Google_Antigravity-Native_Plugin-3b82f6?style=flat-square&labelColor=1e293b" alt="Antigravity">
  <img src="https://img.shields.io/badge/Version-v1.1.5-8b5cf6?style=flat-square&labelColor=1e293b" alt="v1.1.5">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.0.0-10b981?style=flat-square&labelColor=1e293b" alt="Node.js">
  <img src="https://img.shields.io/badge/Dependencies-Zero-06b6d4?style=flat-square&labelColor=1e293b" alt="Zero Deps">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-6366f1?style=flat-square&labelColor=1e293b" alt="License"></a>
</p>

<p>
  <strong>苍蓝星瞳——多账号 Gemini 网页副脑 · 1:1 原生侧栏 Gemini 界面 · 双标签物理隔离 · 免跳转内部弹窗 · 多账号自动检测 · MCP 副脑调研</strong>
</p>

<p>
  <a href="#features">✨ 功能全景</a> &nbsp;·&nbsp; <a href="#architecture">🧩 工作原理</a> &nbsp;·&nbsp; <a href="#mcp-tools">🔌 MCP 工具</a> &nbsp;·&nbsp; <a href="#installation">🚀 快速安装</a> &nbsp;·&nbsp; <a href="#storage">📂 数据存储</a> &nbsp;·&nbsp; <a href="#azure-suite">🌌 苍蓝全家桶</a>
</p>

</div>

> [!WARNING]
> **使用说明**：苍蓝星瞳的**主要功能是将 Gemini 网页端作为子代理（MCP 副脑）使用**；1:1 侧栏聊天副页为附带功能，因此副页中的很多功能不一定会经过完整功能测试，加之依赖 Gemini 网页端实时 DOM 结构与多账号环境适配，**可能存在功能缺失、表现不完整或暂时无法使用的情况**。如果你在体验中遇到任何异常、页面错位、按钮无响应或功能建议，非常欢迎直接提交 [GitHub Issue](https://github.com/A16Nights/antigravity-azure-lens/issues) 反馈！
>
> 本插件严格遵守合规底线，**绝不绕过 Google 登录、二次验证或人机安全挑战**；遇到登录或安全验证时将温和提示用户在真实可见浏览器窗口中手动完成。

**苍蓝星瞳——多账号 Gemini 网页副脑**（Azure Lens）是面向 **Google Antigravity 2.35+** 的零第三方依赖原生侧栏与 MCP 副脑插件。它为每个 Google 账号分配物理隔离的真实 Chrome/Edge 浏览器 Profile 与独立 CDP 端口，在 Antigravity 侧栏中 **1:1 复刻原生 Material Design 3 Gemini 对话体验**，并实现 **Live / Worker 双标签页物理隔离**——让你在前台流畅直聊的同时，Antigravity 主脑也能在独立后台标签页静默上传本机代码/文档/PDF/图片，借助不同 Google 账号的 Gemini 订阅额度完成联网调研、Deep Research 深度研究与跨视角审阅。

> [!IMPORTANT]
> **关于 Antigravity 官方 3 分钟（`180s`）MCP 超时计时器的注意事项**：
> Google Antigravity 宿主 `language_server`（Windows 下位于 `resources/bin/language_server.exe`）对单次 MCP 工具调用内置了硬编码的 **3 分钟（`3m0s` / `180s`）超时限制**（超时会直接报错 `MCP tool call to server ... timed out after 3m0s`）。
>
> - **可能遇到的问题**：通过 `lens_ask` / `lens_batch_ask` 进行复杂深度推理（`Neon` / 任务模式）、多文件上传审阅或 **Deep Research** 深度研究时，Gemini 网页端的生成耗时经常会超过 3 分钟；一旦撞上官方计时器，Antigravity 会单方面提前断开并报错，导致主脑拿不到最终结论（即使后台网页端其实仍在继续生成）。
> - **三条应对路径对比**：
>   1. **保守做法（不改宿主）**：耗时较长的 Deep Research 或超长深度分析建议直接在星瞳侧栏前台发起，或将大问题拆分为多个较短的子问题分批通过 `lens_ask` 派发。
>   2. **写进规则 / 长期记忆兜底（不推荐作为主力方案）**：在 `AGENTS.md` 或记忆里写明“遇到 3 分钟超时先别急着重跑，先查 `lens_history` 确认后台是否已生成完成”。**缺点**：满 3 分钟宿主依然会硬掐断，主脑得多花轮次绕弯查状态；常驻规则还会每轮占用上下文，并在其他无关任务卡顿时容易诱发多余联想，且对天然需要 4～6 分钟的 Deep Research 治标不治本。
>   3. **推荐：使用本仓库内置的可选 10 分钟补丁（默认零侵入，按需手动启用）**：我们已在 [`patches/`](./patches/) 目录提供了跨版本自适应补丁与一键双击脚本（支持 Windows x64 `language_server.exe`，仅原地改写 16 字节并自动备份 `.bak-mcp-timeout`，找不到唯一签名直接中止绝不盲改）：
>      - **启用 10 分钟超时**：先彻底退出 Antigravity，再双击运行 [`patches/apply-mcp-timeout-10m.bat`](./patches/apply-mcp-timeout-10m.bat)（或命令行 `node patches/patch-mcp-timeout.cjs --apply --timeout 600`，支持 60～3600 秒自定义）；
>      - **随时一键还原**：退出 Antigravity 后双击 [`patches/restore-mcp-timeout-3m.bat`](./patches/restore-mcp-timeout-3m.bat) 即可还原回官方 3 分钟超时；
>      - **💡 共用提示**：**苍蓝星瞳**与**[苍蓝协奏台](https://github.com/A16Nights/antigravity-external-orchestrator)**共用同一个 Antigravity 宿主补丁——**同时安装了两款插件只需在任意一个仓库里打一次补丁即可，两边（及所有其他 MCP 插件）都会同时生效，无需重复打**；每次 Antigravity 官方版本更新覆盖 `language_server.exe` 后重新双击运行一次即可。

<table>
<tr>
<td width="50%" valign="top">
<h4>✨ 1:1 原生双态 Gemini 侧栏与宽窄屏预览</h4>
完整复刻 Google Material Design 3 质感、官方极光四色星芒、56px 极简图标窄轨 / 260px 展开侧栏、<code>+</code> 级联工具菜单与蓝紫个性化开关；点击附件或内联引用胶囊时，宽屏右侧并排分栏、窄屏全屏覆层预览。
</td>
<td width="50%" valign="top">
<h4>📦 全功能免跳转内部弹窗</h4>
库、已安排、学生、Gem 管理器、用量限额（实时 PRO/Ultra 百分比进度条与重置时间）、个性化记忆开关、给 Gemini 的指令、公开链接管理与快捷切号，全部经独立后台标签页静默同步并在内部原生弹窗完成。
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h4>👤 多账号物理隔离 &amp; 登录后自动检测</h4>
每个槽位独立 Profile 与端口，支持与 Antigravity 登录不同 Google 账号互不串号；槽位名可留空自动读取真实 Google 账号名、Pro 徽章与零 CORS 2x 高清头像；支持纯净 <code>--app</code> 独立窗（默认开启）与隐形后台无感重连。
</td>
<td width="50%" valign="top">
<h4>🔀 双标签物理隔离 &amp; 6 项 MCP 副脑工具</h4>
侧栏直聊（Live）与 Antigravity MCP 后台任务（Worker）分走两个独立标签页互不抢页；支持静默上传最多 10 个本机文件、Deep Research、以及可选开启的限流自动切号重试与 <code>lens_batch_ask</code> 多账号并发调研。
</td>
</tr>
</table>

<h2 id="features">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-features-dark.svg">
  <img src="assets/readme/sec-features-light.svg" alt="功能全景" width="100%">
</picture>
</h2>

### 1. 1:1 原生 Material Design 3 对话界面与宽窄屏自适应
- **双态原生侧栏与官方三分组设置**：展开时为 `260px` 完整导航栏（搜索、发起新对话、库、已安排、学生、更多 → 自定义/视频、笔记本、全部 + 状态过滤、对话 `⋮` 管理：分享公开链接/固定/重命名/标记未读/删除、底部头像与三分组完整设置菜单含「主题 › / 帮助 ›」级联子菜单）；收起时切换为 `56px` 极简图标窄轨；全宽适配自由延展。
- **官方「对话 / 任务」模式与「临时对话」**：新对话输入框正下方 1:1 复刻官方「对话 / 任务」分段切换（选「任务」自动切深蓝紫光晕背景与任务执行模型列表，已有对话自动隐藏），右上角配备官方「临时对话」快捷按钮。
- **原版 `+` 级联工具栏与输入体验**：单列圆角卡片 + 悬停防抖透明连接桥展开二级菜单（`更多上传选项`：`导入代码 / Google 相册 / 笔记本`；`更多工具`：`Deep Research / 学习辅导 / 个性化智能服务 (Labs)` 蓝紫开关）；支持桌面文件直接拖拽上传、`Ctrl+V` 无损贴图、一键「共享屏幕」截屏、`Ctrl+Shift+D` 中文语音输入、模型与低/中/高思考等级一键切换。
- **对话内全量操作与宽窄屏文件预览**：用户提问支持「复制提示」与「行内修改并流式重发」；模型回复支持 LaTeX 数学公式、代码块复制、横向滚动表格（「导出到 Google 表格」+ 复制）、内联引用胶囊 + 悬停卡片、底栏 5 项完整操作（赞/踩/重做/复制/`⋮` 分支对话·听回复·导出文档·导出 Gmail·显示思考步骤）与悬浮回底按钮；点开附件/图片/内联引用时宽屏右侧并排分栏、窄屏全屏覆层预览。
- **右下角挂件避让与纯净窗**：对话顶栏提供一键 **`避让挂件`** 开关（默认关闭，开启后底部输入坞右侧平滑向左缩进默认 `185px` 且可微调，兼容右下角桌面/猫娘挂件）以及 **`纯净窗`** 开关（`--app` 无地址栏原生独立窗，默认开启）。

### 2. 免跳转内部模态弹窗（0 外部浏览器打扰）
- 点击侧栏与设置中的 **库、已安排、学生、Gem 管理器、用量限额、个性化智能服务、给 Gemini 的指令、你的公开链接、新建笔记本、将记忆导入 Gemini、快捷切号**，全部通过后台独立 Worker 标签页静默抓取（内置 60s 缓存防高频触发）并在苍蓝星瞳内部原生弹窗呈现与操作（支持直切 Gem、开关记忆、新增指令、复制/删除公开链接）。

### 3. 多账号物理隔离、自动检测与无感重连
- 每个账号槽位使用独立的 `--user-data-dir` Profile 与 CDP 端口，支持为不同槽位单独配置代理、备注与自定义别名（留空自动采用 Google 真实账号名）。
- 打开登录窗完成登录后自动后台检测就绪状态（即使登完顺手关窗也会隐形终检一次），通过 CDP `Page.captureScreenshot` 零 CORS 裁剪 2x 高清真实头像永久本地缓存；关闭可见浏览器后，侧栏发消息或同步会自动通过 `--headless=new` 隐形后台无感恢复连接。

### 4. 首次 5 步交互式新手引导与苍蓝统一视觉
- 内置苍蓝套件通用 5 步交互式首次新手引导（`? 指南`），支持点击「定位到界面」脉冲高亮对应真实控件，已读状态持久化到 `~/.gemini/azure-onboarding.json`，同时完全兼容苍蓝主题色调中心与顶栏右侧统一按钮排布。

<h2 id="architecture">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-arch-dark.svg">
  <img src="assets/readme/sec-arch-light.svg" alt="工作原理与架构" width="100%">
</picture>
</h2>

```mermaid
flowchart LR
  UI["苍蓝星瞳 1:1 原生侧栏<br/>Sidecar + 内部弹窗"] <-->|"SSE 流式 / 同步 CDP"| LIVE["独立 Profile 托管浏览器<br/>Live 标签页（前台直聊）"]
  AGY["Antigravity 主脑<br/>MCP (lens_ask / lens_batch_ask)"] <-->|"后台静默派单 / 抓取内部弹窗"| WORKER["同一浏览器内<br/>Worker 独立标签页（物理隔离）"]
  LIVE --- PROF["按槽位物理隔离 Profile<br/>--headless=new 无感后台 / --app 纯净窗"]
  WORKER --- PROF
```

<h2 id="mcp-tools">🔌 MCP 工具清单</h2>

| 工具名 | 作用 |
| --- | --- |
| `lens_ask` | 向指定 Google 账号槽位派发联网调研、Deep Research 或本机文件（最多 10 个）审阅任务，回收完整 Markdown 结论与续聊链接 |
| `lens_batch_ask` | 多账号并行派发多个调研子任务（需在引擎设置中手动开启，默认关闭，最多 6 并发） |
| `lens_accounts` | 列出所有账号槽位状态、邮箱、模型与浏览器运行状态，支持切换激活槽位或新增槽位 |
| `lens_open_login` | 为指定槽位打开可见真实浏览器窗口（支持纯净 `--app` 模式）供人工手动登录或过安全验证 |
| `lens_history` | 读取最近派单历史记录 |
| `lens_list_chats` | 列出指定账号的 Gemini 云端历史会话（支持关键词匹配、置顶识别与滚动翻页，受隐私开关与隐藏关键词过滤） |
| `lens_read_chat` | 读取指定云端历史会话的消息内容（按 `chatUrl` 或 `chatTitle` 定位，受隐私开关与隐藏关键词过滤） |
| `lens_stop_browser` | 关闭指定槽位或全部托管浏览器释放内存 |

`lens_ask` 的 `mode` 全功能工具一览（v1.1.0）：

| `mode` | 能力 |
| --- | --- |
| `default` | 普通联网对话（默认） |
| `image` | 网页端原生画图 |
| `video` | 网页端原生视频生成 |
| `music` | 网页端原生音乐生成 |
| `canvas` | Canvas 交互式代码画布 |
| `deep_research` | Deep Research 深度调研（默认超时放宽至 600s） |
| `google_search` | 强制 Google 搜索 grounding |
| `guided_learning` | 引导式学习模式 |
| `tool` | 透传任意网页端工具名（配合 `tool` 参数指定，如自定义/新上线工具） |

- **多媒体落盘**：`saveMediaDir` 指定目录后，回答中的图片/视频/音乐/Canvas 产物会自动下载落盘并返回本地路径；`downloadMedia: false` 可仅提取引用不下载（默认 `true`）。
- **专属会话续聊**：`lens_ask` 传入 `chatTitle` 可按标题在云端历史会话中模糊定位（精确优先、置顶加权）并续聊，无需手动翻找 `chatUrl`。
- **云端会话隐私开关**（默认全开箱即用，开源用户可按需收紧）：
  - `allowCloudChatRead`（默认 `true`）：设为 `false` 后，`lens_list_chats` / `lens_read_chat` 与 `chatTitle` 续聊一律返回 `CLOUD_CHAT_DISABLED`，MCP 无法读取账号云端历史会话。
  - `hiddenChatKeywords`（默认 `[]`，字符串数组）：标题命中任意关键词（忽略大小写）的云端会话会在列表/匹配/读取时自动过滤隐藏；`lens_read_chat` 打开会话后若标题命中隐藏词同样拒绝返回内容（`CHAT_HIDDEN`）。

<h2 id="installation">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-install-dark.svg">
  <img src="assets/readme/sec-install-light.svg" alt="快速安装与上手" width="100%">
</picture>
</h2>

> **前置要求**：**Node.js >= 22.0.0**（零第三方 npm 运行时依赖，纯 Node.js 原生 ESM 实现），本机已安装 Chrome / Edge / Brave 任一 Chromium 浏览器。

### 方式一 · 一句话让 Antigravity 帮你自动安装（推荐）

直接把下面这句话发给 Antigravity 即可自动完成克隆与核验：

> 帮我把 `https://github.com/A16Nights/antigravity-azure-lens.git` 克隆到本机 Antigravity 全局插件目录，目录名设为 `azure-lens`，检查目录无误后告诉我，我再按 `Ctrl+R` 重载生效。

### 方式二 · 命令行手动克隆

```powershell
# Windows (PowerShell)
git clone https://github.com/A16Nights/antigravity-azure-lens.git "$env:USERPROFILE\.gemini\config\plugins\azure-lens"

# macOS / Linux
git clone https://github.com/A16Nights/antigravity-azure-lens.git ~/.gemini/config/plugins/azure-lens
```

重启或重载 Antigravity（`Ctrl+R`），在 **Plugins** 面板启用 **苍蓝星瞳——多账号 Gemini 网页副脑**，在左侧栏打开后进入「账号管理」，点 **「+ 添加账号」** 直接打开独立浏览器登录窗。登录后自动识别昵称、邮箱、会员等级与高清头像；需要先设置代理或备注时，选「带代理添加」。

<h2 id="storage">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-storage-dark.svg">
  <img src="assets/readme/sec-storage-light.svg" alt="数据与配置存储" width="100%">
</picture>
</h2>

<details open>
<summary><strong>点击展开查看本机数据目录与苍蓝套件共享配置路径</strong></summary>

<br>

- **槽位配置、代理、缓存头像与派单历史**：`~/.gemini/azure-lens/config.json`、`history.json`、`runtime.json`
- **各账号物理隔离浏览器 Profile**：`~/.gemini/azure-lens/profiles/<slot-id>/`
- **首次新手引导已读状态**：`~/.gemini/azure-onboarding.json`
- **苍蓝套件左侧栏显示配置**：`~/.gemini/azure-sidebar-nav.json`
- **苍蓝套件共享主题配置**：`~/.gemini/azure-theme.json`

</details>

<h2 id="azure-suite">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-suite-dark.svg">
  <img src="assets/readme/sec-suite-light.svg" alt="苍蓝套件全家桶" width="100%">
</picture>
</h2>

**苍蓝套件（Azure Suite）** 10 款插件共享统一的 **Neko Glass 毛玻璃界面**、跨插件同步的 **苍蓝主题色调中心**（`~/.gemini/azure-theme.json`）以及可自由开关的 **左侧栏快捷入口**（`~/.gemini/azure-sidebar-nav.json`）：

| 插件 | 仓库 | 核心能力 |
| --- | --- | --- |
| ✦ **苍蓝协奏台——外部模型调度与省流** | [antigravity-external-orchestrator](https://github.com/A16Nights/antigravity-external-orchestrator) | 多渠道外部模型协同调度、自定义调度角色、容灾断路器与全链路实时监控 |
| 🪐 **苍蓝星轨——原生菜单外接模型挂载** | [antigravity-azure-orbit](https://github.com/A16Nights/antigravity-azure-orbit) | 将外部大模型直接挂载进 Antigravity 左下角原生模型下拉菜单担任主脑 |
| 🧭 **苍蓝罗盘——Agent 预设与上下文监控** | [antigravity-azure-compass](https://github.com/A16Nights/antigravity-azure-compass) | Agent 工作模式预设中心、上下文水位监测与自动 /compact、苍蓝套件左侧栏总控 |
| 🏛️ **苍蓝回廊——会话与工作区管理** | [antigravity-azure-corridor](https://github.com/A16Nights/antigravity-azure-corridor) | 纯官方原生会话与工作区同步、FTS5 全文检索、自选快捷标签栏、跨工作区转移续聊、官方模型选择与交互式新手引导 |
| 🌌 **蓝汐——认知图谱长期记忆** | [antigravity-lanxi-memory](https://github.com/A16Nights/antigravity-lanxi-memory) | 五层纯 Markdown 真源记忆、CJK FTS5、潮汐遗忘曲线与交互式潮汐星海图谱 |
| 💎 **苍蓝魂匣——人设卡与分层记忆** | [antigravity-soul-md](https://github.com/A16Nights/antigravity-soul-md) | 多人设卡热切换、工作区专属绑定、外接模型智能防掉线锚点与分层文件记忆 |
| 💭 **思语 · ThinkLang——多语思考语言切换** | [antigravity-think-zh](https://github.com/A16Nights/antigravity-think-zh) | 简体中文 / 日语 / 默认英文三档思考热切换、独立内部模型开关、双通道防漂移与实时注入预览 |
| 🪄 **苍蓝魔杖——Windows 桌面与网页操控** | [antigravity-azure-wand](https://github.com/A16Nights/antigravity-azure-wand) | Windows 桌面与网页低打扰操控台、独立输入 15 状态 AI 光标、套装画廊混搭与外部光标导入 |
| 🍃 **苍蓝流笺——拖拽发图与原生文件标签** | [antigravity-azure-drop](https://github.com/A16Nights/antigravity-azure-drop) | 零 `app.asar` 侵入、拖拽与粘贴插入原生文件标签、无损 PNG 截图落盘、图片缩略图灯箱与顶栏面包屑右键菜单 |
| 🔭 **苍蓝星瞳——多账号 Gemini 网页副脑** &nbsp;`✦ 当前仓库` | [antigravity-azure-lens](https://github.com/A16Nights/antigravity-azure-lens) | 1:1 原生双态 Gemini 侧栏、双标签物理隔离、多账号独立 Profile 自动检测、免跳转内部弹窗与 MCP 静默调研审阅 |

---

<div align="center">

📄 Released under the <a href="./LICENSE"><strong>MIT License</strong></a> · Crafted for <strong>Google Antigravity</strong>

</div>
