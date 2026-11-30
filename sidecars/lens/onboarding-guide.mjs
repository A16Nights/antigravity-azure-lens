export const LENS_ONBOARDING_GUIDE = {
  version: "1",
  icon: "🔭",
  title: "欢迎使用苍蓝星瞳 (v0.2.0 Beta)",
  subtitle: "1 分钟掌握 1:1 原生 Gemini 侧栏、多账号物理隔离、内部弹窗工作区与 MCP 副脑派单（随时可点顶栏「? 指南」重看）",
  steps: [
    {
      icon: "✨",
      navTitle: "原生双态对话台",
      title: "1:1 原生 Gemini 体验，双标签隔离不打架",
      desc: "侧栏直连独立真实浏览器 Profile（支持 --headless=new 隐形后台无感重连），前台直聊与 Antigravity MCP 后台调研分走两个独立标签页，互不抢页。",
      spotlight: {
        clickBefore: '.tab[data-tab="chat"]',
        selector: "#gemSidebar",
        buttonText: "定位原生侧栏",
        hint: "已定位到 Gemini 原生侧栏：收起为 56px 极简图标窄轨，点星芒展开为 260px 完整导航与历史栏"
      },
      items: [
        {
          icon: "🧭",
          title: "展开 / 收起双态侧栏",
          text: "宽屏可自由铺满全屏，收起时变为 56px 极简图标窄轨；点左上角官方星芒图标或右上收起键即可丝滑切换。"
        },
        {
          icon: "🗂️",
          title: "搜索、状态过滤与对话管理",
          text: "支持跨历史对话搜索、按状态（准备就绪/需要注意/进行中）过滤，以及每条对话的分享公开链接、固定、重命名、标记未读与删除。"
        },
        {
          icon: "🔄",
          title: "关掉原网页也不中断",
          text: "关闭可见浏览器窗口后，下次发消息或点同步会自动在后台隐形恢复连接，零弹窗打扰。"
        }
      ],
      tip: "当前为 v0.2.0 测试版。💡 每个 Google 账号首次使用「任务」模式前需在原网页手动点一次「继续」同意 Google 条款，可在「账号槽位」页独立查看各槽位授权状态。"
    },
    {
      icon: "🧩",
      navTitle: "工具、模型与预览",
      title: "+ 级联工具菜单、思考档位与宽窄屏文件预览",
      desc: "还原 Gemini 原版单列级联工具栏、思考等级直选、内联引用芯片与响应式文件预览面板。",
      spotlight: {
        clickBefore: '.tab[data-tab="chat"]',
        selector: "#btnChatPlus",
        buttonText: "定位 + 工具按钮",
        hint: "已定位到左下角 + 按钮：点开可上传文件、切换 9 种工具、开关个性化服务，也可直接拖拽文件或 Ctrl+V 贴图"
      },
      items: [
        {
          icon: "📎",
          title: "多源上传、拖拽与一键截屏",
          text: "支持点 + 上传本机文件、直接将桌面文件拖进输入框、Ctrl+V 无损贴图，以及点击旁边「共享屏幕」一键截屏附带提问。"
        },
        {
          icon: "⚡",
          title: "模型切换与低/中/高思考等级",
          text: "点击右下角模型选择器可直接切换当前账号可用模型与思考等级；支持对用户消息行内「修改并重发」以及回复底栏 5 项全操作。"
        },
        {
          icon: "🪟",
          title: "宽屏分栏 / 窄屏全屏预览",
          text: "点击聊天里的文档附件、图片或正文内联引用胶囊：宽屏自动在右侧并排滑出预览卡片，窄屏自动全屏覆盖预览。"
        }
      ],
      tip: "在输入框外按 / 可快速聚焦输入框，按 Ctrl+Shift+D 可一键开启中文语音输入。"
    },
    {
      icon: "📦",
      navTitle: "免跳转内部弹窗",
      title: "库、Gem、用量限额与公开链接全在内部完成",
      desc: "点击左侧栏的库、已安排、学生、更多与设置项，均通过后台独立标签页静默同步数据并在内部模态窗展示，尽量不弹出外部浏览器。",
      spotlight: {
        clickBefore: '.tab[data-tab="chat"]',
        selector: "#btnSideSettings",
        buttonText: "定位设置与功能",
        hint: "点左侧栏图标或底部设置齿轮，即可在内部弹窗直接查看用量限额、切换 Gem、管理记忆与公开链接"
      },
      items: [
        {
          icon: "📊",
          title: "实时查看用量限额与 Gem 切换",
          text: "在内部弹窗直观查看当前账号 PRO/Ultra 实时用量进度与重置时间，点击任意 Gem 即可直接在当前对话开启。"
        },
        {
          icon: "🔗",
          title: "个性化记忆与公开链接管理",
          text: "支持在弹窗内直接开关 Gemini 记忆、新增自定义长期指令、复制或一键清理公开分享链接。"
        }
      ],
      tip: "所有数据均通过独立后台 Worker 标签页静默拉取并内置 60 秒缓存，既不打断主对话也防高频风控。"
    },
    {
      icon: "👤",
      navTitle: "多账号隔离槽位",
      title: "多 Google 账号物理隔离，登录后自动识别",
      desc: "每个槽位拥有独立浏览器 Profile 目录与 CDP 端口，可登录与 Antigravity 不同的 Google 账号，一键热切绝不串号。",
      spotlight: {
        clickBefore: '.tab[data-tab="accounts"]',
        selector: "#btnAddSlotToggle",
        buttonText: "定位新增槽位",
        hint: "已定位到「+ 新增槽位」：槽位名称可留空，登录 Google 后将自动同步账号名、Pro 徽章与 2x 高清头像"
      },
      items: [
        {
          icon: "🔐",
          title: "合规人工登录，绝不绕过验证",
          text: "点「打开登录窗」在真实浏览器中手动完成登录，登录完成后会自动后台检测就绪状态并同步账号信息与高清头像。"
        },
        {
          icon: "🏷️",
          title: "留空自动取名，随时可改备注",
          text: "新增槽位无需强制起名，留空即自动使用 Google 账号名称；点击卡片上的「编辑备注」可随时自定义别名、用途备注与独立代理。"
        }
      ],
      tip: "点左侧栏左下角头像也能弹出内部快捷切号窗，无需离开聊天视图即可秒换账号。"
    },
    {
      icon: "⚙️",
      navTitle: "纯净窗与挂件避让",
      title: "MCP 副脑派单、纯净窗与右下角挂件兼容",
      desc: "Antigravity 主脑可通过 lens_ask / lens_batch_ask 静默派发联网调研与本地文件审阅任务，并提供纯净窗口与桌面挂件避让等贴心开关。",
      spotlight: {
        clickBefore: '.tab[data-tab="settings"]',
        selector: "#cfgAvoidWidget",
        buttonText: "定位引擎设置",
        hint: "已定位到引擎设置：纯净 --app 窗口默认开启，可按需开启「避让挂件」兼容右下角猫娘挂件，以及限流自动切号与多号并发"
      },
      items: [
        {
          icon: "🐱",
          title: "右下角挂件避让开关",
          text: "对话顶栏或引擎设置中可一键开启「避让挂件」，将底部对话框右侧平滑向左缩进（默认 185px 可微调），完美避开右下角猫娘挂件。"
        },
        {
          icon: "🪟",
          title: "纯净无地址栏 --app 窗口（默认开启）",
          text: "点击「原网页」默认以无地址栏/无书签栏的原生桌面窗风格打开；引擎设置中还可选开启限流自动切号重试与 MCP 多账号并发派发。"
        }
      ],
      tip: "以后随时可以点击页面顶栏的「? 指南」按钮重新打开本引导。"
    }
  ]
};
