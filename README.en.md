<p align="center">
  <a href="https://www.mindcraft.com.cn">
    <img src="public/logos/v3/white-app-icon.svg" width="88" alt="MindCraft Agent logo">
  </a>
</p>

<h1 align="center">MindCraft Agent</h1>

<p align="center">
  The open-source multi-agent orchestration IDE for <strong>Claude Code</strong>, <strong>Codex</strong>, <strong>Antigravity</strong>, and <strong>WorkBuddy</strong>.
</p>

<p align="center">
  <sub>Hand a complex task to one commander session: split work across coding agents and repositories, pin per-task models and reasoning effort, and receive coalesced completion reports automatically.</sub>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <a href="README.en.md"><strong>English</strong></a>
</p>

<p align="center">
  <a href="https://github.com/MindCraft-HX/mindcraft-agent/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-3b82f6.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/github/package-json/v/MindCraft-HX/mindcraft-agent/main?color=10b981&label=version" alt="Version">
  <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20WorkBuddy-111827.svg" alt="Four Coding Agents">
  <img src="https://img.shields.io/badge/orchestration-Native%20MCP-f97316.svg" alt="Native MCP Orchestration">
  <img src="https://img.shields.io/badge/desktop-Windows%20%7C%20macOS-47848f.svg" alt="Windows and macOS Desktop App">
</p>

<p align="center">
  <a href="https://www.mindcraft.com.cn"><strong>Download App</strong></a> ·
  <a href="#why-mindcraft-agent">Why MindCraft</a> ·
  <a href="#features">Features</a> ·
  <a href="#orchestration-primitives">Orchestration</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="docs/index.md">Docs</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <img src="docs/images/orchestration-hero.png" width="100%" alt="MindCraft Agent multi-agent orchestration hero: a Claude Opus commander session dispatching parallel tasks to Codex, Antigravity, and WorkBuddy across repositories, with a parent-child session tree in the sidebar and an automated report envelope">
</p>

<p align="center">
  <em>One commander session dispatching parallel work to Codex (<code>acme-api</code>), Antigravity (<code>acme-web</code>), and WorkBuddy, with a collapsible parent-child session tree and an auto-coalesced completion report.</em>
</p>

---

## Why MindCraft Agent?

Modern AI engineering rarely stops at a single terminal thread—yet juggling four separate CLIs, copy-pasting prompts between windows, tracking rate limits, and reviewing diffs by hand destroys flow. **MindCraft Agent gives your local coding agents a unified desktop control plane and native session orchestration**:

- **Bring your own subscriptions or API keys—zero markup**: Drive the official subscriptions you already pay for (Claude, ChatGPT, Google, WorkBuddy) alongside custom API key endpoints and AI Coding Plans. MindCraft never proxies your tokens or pollutes official `~/.claude` / `~/.codex` config and transcript directories.
- **Production-ready MCP orchestration out of the box**: No glue scripts or experimental CLI flags required. Any session can act as an architect commander in plain natural language—spawning worker sessions across providers and repositories, assigning per-task models and reasoning effort, and receiving a single coalesced report when workers finish.
- **One focused loop from dispatch to review**: Collapsible parent-child session trees, a dual-column thinking & tool workbench, side-by-side incremental diffs, split-screen Markdown/Mermaid docs, non-blocking `/btw` Side-Ask, per-project integrated terminals, and local offline neural voice dictation (`Alt+V`).

```text
                       ┌──▶ Codex (acme-api · gpt-5.2-codex · xhigh) ──┐
You / Offline Voice    │                                               ├──▶ 5s Coalesced Report Envelope
    (Alt+V)            ├──▶ Antigravity (acme-web · gemini-3.1-pro) ───┤              │
       │               │                                               │              ▼
       ▼               └──▶ WorkBuddy (contract tests · glm-5.4) ──────┘     Commander Review & Sign-Off
Commander Session
  (Claude Opus)
```

---

## Features

<table>
<tr>
<td width="46%" valign="middle">

### Cross-Agent & Cross-Repo Orchestration

Hand a large feature to one commander session. Through the built-in `mindcraft-orchestrator` MCP server, it creates target worker sessions (or new project folders) on demand and fans out tasks across **Claude Code, Codex, Antigravity, and WorkBuddy**.

- **Parent-child session tree**: Same-project worker sessions automatically nest beneath their parent session with one-click folding and drag-and-drop grouping.
- **Envelope cards & live console**: Dispatch and report envelopes carry provider brand pills and cross-project folder badges for one-click jumping, paired with a TopDock session console and background task monitor.
- **Built-in loop breaker**: Orchestrated worker turns automatically drop to read-only orchestration tools, preventing `A → B → A` runaway token loops by design.

[Read the Session Orchestration Contract →](docs/session-orchestration.md)

</td>
<td width="54%">
  <img src="docs/images/orchestration-hero.png" width="100%" alt="Cross-agent and cross-repository session orchestration with parent-child sidebar tree">
</td>
</tr>
<tr>
<td width="46%" valign="middle">

### Per-Task Model Routing & Live Quota Insight

Route frontier reasoning where it counts and fast execution where it scales. When dispatching work, a commander session can pin both `model` and reasoning `effort` per worker session.

- **Live quota popover (`/quota`)**: Inspect 5-hour window usage, weekly allowances, reset timers, and Coding Plan balances right from the composer toolbar so you can route heavy workloads to the provider with headroom.
- **Model & effort palette**: Star default models in place, drag to reorder your model menu, and dial reasoning effort from `low` to `max`.

[Explore the Multi-Agent Architecture →](docs/codehub/architecture.md)

</td>
<td width="54%">
  <img src="docs/images/multi-agent-workspace.png" width="100%" alt="Model and reasoning effort palette over an orchestrated multi-agent report">
</td>
</tr>
<tr>
<td width="46%" valign="middle">

### Unified Tool Workbench & Side-by-Side Diffs

Keep long agent runs readable without losing ground truth. Interleaved thinking blocks, file reads, code edits, and shell commands fold into a clean **dual-column Tool Workbench**:

- **Live follow while running, single-line summary when done**: Expand anytime to filter by Thinking, Read/Search, File Edits, or Commands.
- **In-context split diffs & non-blocking inline cards**: Review syntax-highlighted side-by-side diffs across all four agents. Claude questions and plan reviews render as inline interactive cards instead of modal overlays that lock your window.
- **Rich technical rendering**: Built-in collapsible JSON tree view, interactive Mermaid diagrams, and KaTeX math rendering.

</td>
<td width="54%">
  <img src="docs/images/code-change-review.png" width="100%" alt="Dual-column tool steps workbench and side-by-side incremental diff review">
</td>
</tr>
<tr>
<td width="46%" valign="middle">

### Focus Split View, Side-Ask (`/btw`) & Offline Voice

Switch seamlessly between single-pane focus and split-screen engineering (automatically collapsing the history sidebar into a slim rail):

- **Docs & Mermaid diagrams beside your agent**: Edit and preview Markdown, architecture flowcharts, and source files right next to active conversations.
- **Non-blocking Side-Ask (`/btw`)**: Have a question while an agent is mid-run? Switch to the **Side-Ask** tab (or select message text) to ask with full project context in a split pane—zero context pollution, zero interruption, and one-click insertion back into your main prompt.
- **Integrated project terminal & offline voice (`Alt+V`)**: Toggle per-project terminals inside the input dock, or dictate mixed English/Chinese prompts via the local neural speech engine with **auto-send on silence** (100% local, zero cloud upload).

[Read the Workbench Split & Terminal Design →](docs/workbench-split-and-terminal.md)

</td>
<td width="54%">
  <img src="docs/images/document-workspace.png" width="100%" alt="Focus split view with orchestrated agent on the left and rendered Mermaid architecture doc on the right">
</td>
</tr>
<tr>
<td width="46%" valign="middle">

### Unified Four-Agent Home & Honest Token Metrics

Jump straight back into recent projects across all four coding agents, frequently used engineering docs, multi-topic background lightweight chats, and 7/30-day token usage trends.

- **Strict metrics contract**: Provider raw usage is normalized exclusively in the main process into consistent `in`, `out`, `cache`, and `context` ring indicators—never fabricated or mixed across turns.

[Read the Token Metrics Contract →](docs/token-metrics-contract.md)

</td>
<td width="54%">
  <img src="docs/images/overview.png" width="100%" alt="MindCraft Agent home dashboard showing recent projects across four agents and 7-day token usage">
</td>
</tr>
</table>

---

## Orchestration Primitives

With Session Orchestration enabled (on by default), any commander session can drive multi-agent workflows through the built-in `mindcraft-orchestrator` MCP server:

| Capability | Mechanism | Why It Matters |
| --- | --- | --- |
| **On-demand session & repo creation** | `orchestrate_send(create: true, cwd, provider)` | Spin up named worker sessions across any local repository without pre-opening tabs manually. |
| **Per-task model & effort pinning** | `model` + `effort` (`minimal` to `ultra` auto-clamping) | Match frontier reasoning or fast execution models to each subtask's complexity. |
| **Busy FIFO queueing** | `when_busy: "queue"` (main-process queue) | Queue follow-up stages cleanly on a busy worker; tasks drain automatically on turn completion. |
| **Mid-run live injection** | `when_busy: "interrupt"` (Claude `streamInput`) | Fold new constraints into an active Claude turn without aborting ongoing work. |
| **Cross-session image handoff** | `image_paths` (up to 4 local mockups/screenshots) | Pass UI designs or error screenshots directly from the commander to target workers. |
| **5s coalesced completion reports** | `notify: true` + full assistant tail extraction | Multiple workers finishing together wake the commander once with a unified, attributed report. |

---

## Quick Start

### 1. Download the Desktop App

Visit **[mindcraft.com.cn](https://www.mindcraft.com.cn)** to download the latest installer and start orchestrating your local coding agents immediately.

### 2. Run from Source

**Prerequisites**: Node.js 20+, npm, and at least one authenticated coding agent CLI (Claude Code, Codex, Antigravity, or WorkBuddy) or compatible API key.

```powershell
git clone https://github.com/MindCraft-HX/mindcraft-agent.git
cd mindcraft-agent
npm install
npm run dev
```

> **Clean Data Boundary**: All MindCraft-owned state (session registry, workbench layout, encrypted provider channels) lives strictly inside Electron `userData`—never inside your project repositories or official provider transcript folders.

---

## Documentation & Contributing

| Looking for | Start here |
| --- | --- |
| Full engineering documentation map | [Documentation index](docs/index.md) |
| System boundaries, ownership & data model | [Architecture guide](docs/agent-architecture.md) |
| Multi-agent session orchestration contract | [Session orchestration](docs/session-orchestration.md) |
| Open multi-agent core & adding new providers | [CodeHub architecture](docs/codehub/architecture.md) · [Provider onboarding](docs/provider-onboarding-guide.md) |
| Session identity & recovery troubleshooting | [Session pitfalls](docs/session-pitfalls.md) |
| Local development, packaging & release | [Build and deploy guide](docs/build-and-deploy.md) |
| Pull requests & contributor workflow | [Contributing guide](CONTRIBUTING.md) |
| Reporting security vulnerabilities | [Security policy](SECURITY.md) |

## Project Layout

```text
packages/agent/  shared multi-agent core & orchestration engine (renderer, main, preload)
src/             host workbench shell, split layout, document controller, and home views
electron/        desktop runtime, native surface coordinator, isolated PTY terminal, packaging
tests/           unit, architecture boundary contracts, golden metrics, and Electron E2E smoke
docs/            versioned engineering contracts and architecture decisions
```

## License

Released under the [MIT License](LICENSE).
