<div align="center">

<p>🌐 &nbsp; <a href="README.md">简体中文</a> &nbsp;·&nbsp; <strong>English</strong></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-en-dark.svg">
  <img src="assets/readme/hero-en-light.svg" alt="Azure Lens — Multi-Account Gemini Sidekick" width="100%">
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
  <strong>Azure Lens — Multi-Account Gemini Sidekick · 1:1 Native Gemini Sidebar · Dual-Tab Isolation · In-App Modals · Multi-Account Auto-Detect · MCP Research</strong>
</p>

<p>
  <a href="#features">✨ Features</a> &nbsp;·&nbsp; <a href="#architecture">🧩 Architecture</a> &nbsp;·&nbsp; <a href="#mcp-tools">🔌 MCP Tools</a> &nbsp;·&nbsp; <a href="#installation">🚀 Installation</a> &nbsp;·&nbsp; <a href="#storage">📂 Storage</a> &nbsp;·&nbsp; <a href="#azure-suite">🌌 Azure Suite</a>
</p>

</div>

> [!WARNING]
> **Notice**: Azure Lens's **primary purpose is using Gemini Web as a subagent (MCP sidekick)**; the 1:1 sidebar chat view is a secondary companion feature, so many sidebar features may not go through exhaustive testing. Combined with live Gemini web DOM changes across different Google accounts, **some features may be missing, incomplete, or temporarily unavailable**. If you run into bugs, broken buttons, layout issues, or missing capabilities, please open a [GitHub Issue](https://github.com/A16Nights/antigravity-azure-lens/issues) to report them!
>
> This plugin strictly respects Google authentication and security checks—**never bypassing login, 2FA, or CAPTCHA challenges**. Whenever sign-in or verification is required, it prompts you to complete it manually in a real visible browser window.

**Azure Lens — Multi-Account Gemini Sidekick** is a zero-dependency native sidebar & MCP plugin for **Google Antigravity 2.35+**. Each Google account slot runs inside its own physically isolated Chromium browser profile and CDP port. Inside Antigravity, it delivers a **1:1 Material Design 3 Gemini chat experience** with **Live / Worker dual-tab physical isolation**—so you can chat interactively in the sidebar while Antigravity's main agent silently uploads local files, runs web research, or triggers Deep Research in a separate background tab using any connected Google account subscription.

> [!IMPORTANT]
> **Note on Antigravity's Built-in 3-Minute (`180s`) MCP Tool Timeout**:
> Google Antigravity's host `language_server` (on Windows: `resources/bin/language_server.exe`) enforces a hardcoded **3-minute (`3m0s` / `180s`) timeout** per MCP tool call (failing with `MCP tool call to server ... timed out after 3m0s`).
>
> - **Impact**: When running heavy reasoning (`Neon` / Task mode), multi-file reviews, or **Deep Research** via `lens_ask` / `lens_batch_ask`, Gemini Web responses frequently exceed 3 minutes. Once the official timer expires, Antigravity aborts the tool call and drops the result—even though the background browser tab may still be generating normally.
> - **Three ways to handle it**:
>   1. **Without modifying Antigravity**: Run long Deep Research sessions directly in the foreground Azure Lens sidebar, or split large queries into smaller `lens_ask` calls that finish within 3 minutes.
>   2. **Rule / memory fallback (not recommended as primary)**: Instruct the agent in `AGENTS.md` or long-term memory to check `lens_history` after a 3-minute timeout instead of retrying immediately. **Drawbacks**: the host still hard-cuts at 3 minutes (forcing extra turns to poll/recover), the standing rule consumes context every turn and can trigger false-positive checks on unrelated stalls, and it does not fix long Deep Research runs.
>   3. **Recommended — use our bundled optional 10-minute patch (zero-intrusion by default)**: This repo includes a cross-version adaptive patcher and one-click scripts under [`patches/`](./patches/) (Windows x64 `language_server.exe`, patches only 16 bytes in place with automatic `.bak-mcp-timeout` backup, and aborts safely if the unique signature does not match):
>      - **Apply (10 min / `600s`)**: Completely quit Antigravity, then double-click [`patches/apply-mcp-timeout-10m.bat`](./patches/apply-mcp-timeout-10m.bat) (or run `node patches/patch-mcp-timeout.cjs --apply --timeout 600`; supports `60`–`3600` seconds).
>      - **Restore official 3 min**: Quit Antigravity and double-click [`patches/restore-mcp-timeout-3m.bat`](./patches/restore-mcp-timeout-3m.bat) to restore the official 3-minute timeout.
>      - **💡 Shared patch**: **Azure Lens** and **[External Orchestrator](https://github.com/A16Nights/antigravity-external-orchestrator)** share the exact same host patch—**if you use both plugins, you only need to apply it once from either repo** (it takes effect for both plugins and all other MCP servers). Re-run once after Antigravity updates overwrite `language_server.exe`.

<table>
<tr>
<td width="50%" valign="top">
<h4>✨ 1:1 Native Dual-State Gemini UI &amp; Responsive Preview</h4>
Material Design 3 dark/light tokens, official Gemini aurora sparkle, 56px mini icon rail / 260px expanded sidebar, cascading <code>+</code> tools menu with Labs toggle, and responsive file/citation preview (split pane on wide screens, fullscreen overlay on narrow screens).
</td>
<td width="50%" valign="top">
<h4>📦 Zero-Popout In-App Modals</h4>
Library, Scheduled Actions, Students, Gems Manager, Usage Limits (live PRO/Ultra percentage bars &amp; reset times), Personalization Memory toggle, Saved Info instructions, Public Links management, and quick account switching—all synced silently in-app.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h4>👤 Multi-Account Isolation &amp; Auto-Detection</h4>
Physically isolated browser profiles &amp; ports per slot; optional blank slot names auto-fill from real Google display names, Pro badges, and zero-CORS 2x PNG avatars; defaults to clean <code>--app</code> windows with seamless <code>--headless=new</code> background reconnection.
</td>
<td width="50%" valign="top">
<h4>🔀 Dual-Tab Isolation &amp; 6 MCP Tools</h4>
Interactive chat (Live) and Antigravity MCP jobs (Worker) use separate tabs without stepping on each other; supports uploading up to 10 local files, Deep Research, plus opt-in failover switching and <code>lens_batch_ask</code> parallel multi-account dispatch.
</td>
</tr>
</table>

<h2 id="features">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-features-en-dark.svg">
  <img src="assets/readme/sec-features-en-light.svg" alt="Feature Overview" width="100%">
</picture>
</h2>

### 1. 1:1 Native Material Design 3 Chat & Responsive Layout
- **Dual-State Sidebar & 3-Group Settings**: Expands to a `260px` full navigation sidebar (search, new chat, library, scheduled, students, more → Customize / Video, notebooks, conversation status filters, per-chat share/pin/rename/unread/delete, and the full 3-section settings popover with Theme / Help submenus) and collapses cleanly to a `56px` minimal icon rail.
- **Official "Chat / Task" Mode & Temporary Chat**: 1:1 segmented switch beneath the new-chat composer (switching to Task activates the indigo aurora backdrop and agentic task models; hidden on existing conversations), plus the official Temporary Chat toggle in the top-right bar.
- **Native Cascading `+` Menu & Input Dock**: Single-column Material menu with hover-bridge submenus (upload sources, 9 Gemini tools, Personalization Labs toggle), drag-and-drop local files, `Ctrl+V` lossless image paste, one-click screen capture, `Ctrl+Shift+D` voice dictation, and model + Low/Medium/High thinking-level switching.
- **Full Conversation Actions & Responsive File Preview**: Inline edit & stream-regenerate for user prompts, LaTeX math rendering, scrollable tables with Google Sheets export & copy, inline citation chips with hover cards, full 5-icon response bar (`👍/👎/↻/📋/⋮`), floating scroll-to-bottom button, plus split-pane (wide) / fullscreen (narrow) file preview.
- **Corner Widget Avoidance & Clean App Window**: Toggle **`Avoid Widget`** to smoothly shift the composer's right edge left (default `185px`, customizable) to clear bottom-right desktop widgets, alongside **`Clean Window`** (`--app` mode, enabled by default).

### 2. In-App Native Modals (No Browser Window Spam)
- Library, Scheduled Actions, Students, Gems, Usage Limits, Personalization, Saved Info, Public Links, Create Notebook, Import Memory, and Quick Account Switcher all fetch live data via a dedicated background Worker tab (with 60s TTL caching) and render natively inside modal dialogs.

### 3. First-Run 5-Step Interactive Onboarding (`? Guide`)
- Built on the shared Azure Suite onboarding framework with real-UI spotlight highlighting and persistent local dismissal state (`~/.gemini/azure-onboarding.json`).

<h2 id="architecture">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-arch-en-dark.svg">
  <img src="assets/readme/sec-arch-en-light.svg" alt="How It Works" width="100%">
</picture>
</h2>

```mermaid
flowchart LR
  UI["Azure Lens 1:1 Native Sidebar<br/>Sidecar + In-App Modals"] <-->|"SSE Streaming / Sync CDP"| LIVE["Isolated Profile Browser<br/>Live Tab (Interactive Chat)"]
  AGY["Antigravity Main Agent<br/>MCP (lens_ask / lens_batch_ask)"] <-->|"Background Dispatch / Modals"| WORKER["Dedicated Worker Tab<br/>(Physical Isolation)"]
  LIVE --- PROF["Per-Slot Isolated Profile<br/>--headless=new / --app Mode"]
  WORKER --- PROF
```

<h2 id="mcp-tools">🔌 MCP Tools</h2>

| Tool | Purpose |
| --- | --- |
| `lens_ask` | Dispatch web research, Deep Research, or local file review (up to 10 files) to any Google account slot and retrieve clean Markdown + continuation URL |
| `lens_batch_ask` | Dispatch multiple tasks concurrently across isolated account slots (opt-in in Settings, off by default, up to 6 concurrent) |
| `lens_accounts` | Inspect all account slots, detected emails/models, browser status, switch active slot, or create a new slot |
| `lens_open_login` | Open a visible real browser window (`--app` supported) for manual Google sign-in or verification |
| `lens_history` | Read recent dispatch history |
| `lens_list_chats` | List Gemini cloud chat history for an account slot (keyword matching, pinned detection, auto-scroll; filtered by the privacy switch and hidden keywords) |
| `lens_read_chat` | Read messages of a cloud chat located by `chatUrl` or `chatTitle` (filtered by the privacy switch and hidden keywords) |
| `lens_stop_browser` | Stop one or all managed browsers to free memory |

Full `mode` toolkit for `lens_ask` (v1.1.0):

| `mode` | Capability |
| --- | --- |
| `default` | Normal web-grounded chat (default) |
| `image` | Native web image generation |
| `video` | Native web video generation |
| `music` | Native web music generation |
| `canvas` | Interactive Canvas code playground |
| `deep_research` | Deep Research (default timeout extended to 600s) |
| `google_search` | Forced Google Search grounding |
| `guided_learning` | Guided learning mode |
| `tool` | Pass-through to any web tool name (set via the `tool` parameter, e.g. newly launched tools) |

- **Media download**: with `saveMediaDir` set, images/videos/music/Canvas artifacts in the answer are automatically saved to disk and local paths are returned; set `downloadMedia: false` to extract references only (default `true`).
- **Chat continuation by title**: pass `chatTitle` to `lens_ask` to fuzzy-locate a cloud chat by title (exact match first, pinned boosted) and continue the conversation without hunting for the `chatUrl` manually.
- **Cloud chat privacy switches** (on by default for out-of-the-box use; tighten as needed):
  - `allowCloudChatRead` (default `true`): when set to `false`, `lens_list_chats` / `lens_read_chat` and `chatTitle` continuation always return `CLOUD_CHAT_DISABLED`.
  - `hiddenChatKeywords` (default `[]`, string array): any cloud chat whose title contains one of the keywords (case-insensitive) is hidden from listing/matching/reading; `lens_read_chat` also refuses to return content if the opened chat's title matches a hidden keyword (`CHAT_HIDDEN`).

<h2 id="installation">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-install-en-dark.svg">
  <img src="assets/readme/sec-install-en-light.svg" alt="Installation & Setup" width="100%">
</picture>
</h2>

> **Prerequisites**: **Node.js >= 22.0.0** (zero third-party runtime dependencies, pure native ESM) and any installed Chromium browser (Chrome / Edge / Brave).

### Option 1 · Let Antigravity Install It for You (Recommended)

> Please clone `https://github.com/A16Nights/antigravity-azure-lens.git` into my Antigravity global plugins directory as `azure-lens`, verify the directory structure, and tell me once it is ready so I can press `Ctrl+R` to reload.

### Option 2 · Manual Git Clone

```powershell
# Windows (PowerShell)
git clone https://github.com/A16Nights/antigravity-azure-lens.git "$env:USERPROFILE\.gemini\config\plugins\azure-lens"

# macOS / Linux
git clone https://github.com/A16Nights/antigravity-azure-lens.git ~/.gemini/config/plugins/azure-lens
```

Reload Antigravity (`Ctrl+R`), enable **Azure Lens** in **Plugins**, open it from the sidebar, and select **Account Management → + Add Account** to open an isolated browser window immediately. After sign-in, Azure Lens detects your name, email, membership tier, and high-resolution avatar. Choose **Add with Proxy** to set a proxy or note first.

<h2 id="storage">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-storage-en-dark.svg">
  <img src="assets/readme/sec-storage-en-light.svg" alt="Data & Configuration" width="100%">
</picture>
</h2>

<details open>
<summary><strong>Click to inspect local data paths &amp; shared Azure Suite configs</strong></summary>

<br>

- **Slot Config, Avatars & History**: `~/.gemini/azure-lens/config.json`, `history.json`, `runtime.json`
- **Isolated Browser Profiles**: `~/.gemini/azure-lens/profiles/<slot-id>/`
- **First-Run Onboarding State**: `~/.gemini/azure-onboarding.json`
- **Azure Suite Sidebar Visibility**: `~/.gemini/azure-sidebar-nav.json`
- **Shared Azure Suite Theme**: `~/.gemini/azure-theme.json`

</details>

<h2 id="azure-suite">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-suite-en-dark.svg">
  <img src="assets/readme/sec-suite-en-light.svg" alt="Azure Suite Ecosystem" width="100%">
</picture>
</h2>

All **10 Azure Suite plugins** share a unified **Neko Glass UI**, synchronized **Azure Theme Center** (`~/.gemini/azure-theme.json`), and customizable **Sidebar Navigation Hub** (`~/.gemini/azure-sidebar-nav.json`):

| Plugin | Repository | Core Capability |
| --- | --- | --- |
| ✦ **External Orchestrator — Multi-Model Worker Router** | [antigravity-external-orchestrator](https://github.com/A16Nights/antigravity-external-orchestrator) | Multi-provider external worker routing, custom profiles, circuit breaker & live monitoring |
| 🪐 **Azure Orbit — Native Custom Model Mount** | [antigravity-azure-orbit](https://github.com/A16Nights/antigravity-azure-orbit) | Mount external LLM APIs directly into Antigravity's native bottom-left model selector |
| 🧭 **Azure Compass — Agent Presets & Context Monitor** | [antigravity-azure-compass](https://github.com/A16Nights/antigravity-azure-compass) | Agent mode presets, live context telemetry with auto /compact & Azure Suite sidebar hub |
| 🏛️ **Azure Corridor — Conversation & Workspace Manager** | [antigravity-azure-corridor](https://github.com/A16Nights/antigravity-azure-corridor) | Pure-native conversation & workspace sync, FTS5 search, custom quick tags, cross-workspace transfer, live model picker & interactive onboarding |
| 🌌 **Lanxi Memory — Cognitive Graph Memory** | [antigravity-lanxi-memory](https://github.com/A16Nights/antigravity-lanxi-memory) | 5-layer Markdown cognitive graph, CJK FTS5, tidal forgetting curves & starfield UI |
| 💎 **Soul.md Studio — Persona Cards & Memory** | [antigravity-soul-md](https://github.com/A16Nights/antigravity-soul-md) | Hot-swappable persona cards, workspace binding, external-model anchor & layered memory |
| 💭 **ThinkLang (思语) — Multi-Language Reasoning Switcher** | [antigravity-think-zh](https://github.com/A16Nights/antigravity-think-zh) | Simplified Chinese / Japanese / English reasoning switcher with optional native-model toggle & anti-drift hooks |
| 🪄 **Azure Wand — Windows Desktop & Web Automation** | [antigravity-azure-wand](https://github.com/A16Nights/antigravity-azure-wand) | Low-intrusion Windows desktop & web automation with 15-state independent AI cursor, pack gallery & importer |
| 🍃 **Azure Drop — Drag-Drop Files & Screenshot Helper** | [antigravity-azure-drop](https://github.com/A16Nights/antigravity-azure-drop) | Zero-`app.asar` drag/paste native mention pills, lossless PNG capture, image thumbnails/lightbox & breadcrumb context menu |
| 🔭 **Azure Lens — Multi-Account Gemini Sidekick** &nbsp;`✦ This Repo` | [antigravity-azure-lens](https://github.com/A16Nights/antigravity-azure-lens) | 1:1 native dual-state Gemini sidebar, dual-tab isolation, multi-account auto-detect, in-app modals & MCP research/review |

---

<div align="center">

📄 Released under the <a href="./LICENSE"><strong>MIT License</strong></a> · Crafted for <strong>Google Antigravity</strong>

</div>
