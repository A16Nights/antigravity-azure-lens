# 苍蓝星瞳（azure-lens）使用约定

- 当需要借助外部高性能 Gemini 网页订阅额度进行**深度联网调研（Deep Research / 实时资料搜集）**、**审阅本机代码/长文档/PDF/截图并获取独立结论**，或切换不同 Google 账号槽位分担分析任务时，优先使用 `azure-lens` MCP 工具（`lens_ask`、`lens_accounts`、`lens_history`、`lens_open_login`、`lens_stop_browser`）。
- **分工边界**：改本地代码/跑命令优先走 `external-orchestrator`（苍蓝协奏台）或主脑；深度资料调研、大文档跨视角审阅、利用异号 Gemini 订阅额度出结论优先走 `azure-lens`（苍蓝星瞳）。
- **按需展示侧栏**：仅在用户明确要求打开苍蓝星瞳控制台、需要新增/切换账号，或出现 `LOGIN_REQUIRED` / `CHALLENGE_REQUIRED` 需要手动登录/验证时，再在回复中输出 `[苍蓝星瞳](sidecar://azure-lens/lens/)`（Antigravity 2.35.1+ 会自动展开右侧栏，平时调用工具不输出链接避免打断视线）。
- **合规底线**：绝不绕过 Google 登录、二次验证或人机验证码；遇到登录失效或验证码时立即暂停并提示用户通过 `lens_open_login` 或侧栏按钮在可见窗口中手动完成。
