<div align="center">

<img src="apps/desktop/src/assets/brand/mixai-mark.png" alt="PI-Desktop" width="108" />

# PI-Desktop

### [↓ Download for Windows x64 · 立即下载](https://github.com/Answer159/PI-Desktop/releases/download/v0.24.25/PI-Desktop-Setup-0.24.25.exe)

**v0.24.25** · Windows x64 · EXE · [SHA-256 checksum](https://github.com/Answer159/PI-Desktop/releases/download/v0.24.25/PI-Desktop-Setup-0.24.25.exe.sha256) · [Release notes](https://github.com/Answer159/PI-Desktop/releases/tag/v0.24.25)

This installer is unsigned. Windows may show an unknown publisher warning.

</div>

## About this distribution

[Answer159/PI-Desktop](https://github.com/Answer159/PI-Desktop) is an independent source distribution based on [XSZ-xmy/MixAI-Desktop at 732fa3d](https://github.com/XSZ-xmy/MixAI-Desktop/tree/732fa3d05cfa427616ac67a0c4468e70c6aa75ec), with modifications dated 2026-12-16. It retains the upstream [LGPL v3 license](LICENSE) and attributions. For updates to this distribution, use the [PI-Desktop releases page](https://github.com/Answer159/PI-Desktop/releases).

This version adds account-based remote workspaces, LAN pairing links, media transfer and local model configuration import. The WAN client requires a compatible New API gateway with the desktop relay enabled. The gateway is distributed separately.

- For Windows x64 LAN HTTPS packaging, place the extracted `caddy.exe` from [Caddy v2.10.2](https://github.com/caddyserver/caddy/releases/tag/v2.10.2) beside `apps/desktop/resources/caddy/win32-x64/Caddy-LICENSE.txt`. The executable used for testing has SHA-256 `586d4a4cd74bdfd2951b6b81766a32904ffa69c4f1c3d521da3870a2120f1d31`.
- For local transcription on Windows x64, verify that `@transcribe-cpp/win32-x64-cpu-vulkan` and `@koromix/koffi-win32-x64` are included. If the packager skips optional dependencies, copy both locked packages with their scopes to `win-unpacked/resources/node_modules/` and build NSIS with `--prepackaged` pointing to that `win-unpacked` directory.
- Before running local TLS fixture tests, [generate a disposable localhost certificate and key](scripts/e2e/fixtures/certificates/README.md). Test keys, build artifacts and upstream release automation are omitted from this snapshot.

<div align="center">

### A modular desktop workspace for AI agents

**Bring projects, agents, models, plugins, and workflows into one persistent desktop environment.**

Local-first · Model-agnostic · Plugin-powered · macOS / Windows / Linux

<br />

[![Release](https://img.shields.io/github/v/release/Answer159/PI-Desktop?label=release)](https://github.com/Answer159/PI-Desktop/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Answer159/PI-Desktop/total?label=downloads)](https://github.com/Answer159/PI-Desktop/releases)
[![Stars](https://img.shields.io/github/stars/Answer159/PI-Desktop?style=flat\&label=stars)](https://github.com/Answer159/PI-Desktop/stargazers)
[![Upstream CI](https://github.com/XSZ-xmy/MixAI-Desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/XSZ-xmy/MixAI-Desktop/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/Answer159/PI-Desktop)](LICENSE)

<br />

**[Download for Windows x64](https://github.com/Answer159/PI-Desktop/releases/download/v0.24.25/PI-Desktop-Setup-0.24.25.exe)** ·
[MixAI](https://imixai.xyz/) ·
[Documentation](docs/index.md) ·
[Build a Plugin](docs/plugin-development.md) ·
[Screenshots](docs/guide/screenshots.md) ·
[简体中文](README.zh-CN.md)

<br />

<img src="docs/public/readme/home.webp" alt="PI-Desktop" width="94%" />

<br />

**Your projects stay local · Your models stay replaceable · Your workspace stays yours**

</div>

## Screenshots

<p align="center">
  <img src="docs/public/readme/model-settings.png" alt="Model and API service settings" width="32%" />
  <img src="docs/public/readme/agent-workspace.png" alt="PI-Desktop agent workspace" width="32%" />
  <img src="docs/public/readme/remote-computer.png" alt="Remote computer workspace" width="32%" />
</p>

---
> **Current release line: 0.24.x.**

---

## Why PI-Desktop?

Terminal agents are great at execution. IDE agents are great at living inside an editor.

PI-Desktop goes one step further:

> **Give AI agents a persistent, independent, and extensible desktop workspace of their own.**

<table>
<tr>

<td width="25%" valign="top">

### Independent Workspace

No dependency on a specific IDE or terminal.

Projects, sessions, reviews, previews, and agents all live in their own workspace.

</td>

<td width="25%" valign="top">

### Plugin-Powered

Plugins extend more than the agent.

Add panels, views, widgets, tools, MCP servers, themes, and background services.

</td>

<td width="25%" valign="top">

### Agent Orchestration

One agent is not always enough.

Delegate to Subagents or coordinate full Worker Sessions in parallel.

</td>

<td width="25%" valign="top">

### Model Freedom

Cloud models, local models, custom gateways, compatible APIs.

Switch models without rebuilding your workflow.

</td>

</tr>
</table>

<div align="center">

**It is not a wrapper around one model. It is not another IDE extension.**

### It is a desktop platform for agent workflows.

</div>

---

## Plugins are part of the workspace, not an afterthought

PI-Desktop keeps the Core focused.

**Your actual workflow is assembled through extensions.**

<table>
<tr>

<td width="33%" valign="top">

### Agent

Extend what the agent can do

**Agent Tools**
**Skills**
**Completion**
**pi Extensions**

</td>

<td width="33%" valign="top">

### Workspace

Extend the desktop itself

**Commands**
**Panels**
**Work Panel Views**
**Floating Widgets**
**Themes**

</td>

<td width="33%" valign="top">

### Platform

Extend the runtime

**MCP Servers**
**Resident Services**
**Plugin Message Bus**

</td>

</tr>
</table>

A plugin does not have to be “just another tool.”

It can be an entire product:

```text
Voice Agent
├── Floating Widget
├── Speech Service
├── Agent Tool
└── Commands

GitHub Workspace
├── Work Panel
├── MCP Server
├── Agent Tools
└── Background Service

Session Analytics
├── Dashboard
├── Commands
└── Workspace View
```

### What can a plugin add?

| Capability          | What it enables                                                |
| ------------------- | -------------------------------------------------------------- |
| **Command**         | Add actions to the global command system                       |
| **Panel**           | Open a standalone plugin interface                             |
| **Floating Widget** | Build voice orbs, status lights, timers, and other floating UI |
| **Work Panel View** | Add new views to the right-side workspace                      |
| **Agent Tool**      | Register tools callable by the agent                           |
| **Completion**      | Use the models already configured by the user                  |
| **Skill**           | Add reusable agent capabilities and workflows                  |
| **Theme**           | Customize workspace appearance                                 |
| **MCP Server**      | Connect local or remote MCP servers                            |
| **Service**         | Run persistent background work                                 |
| **Message Bus**     | Let plugins communicate with each other                        |

Plugins can be distributed as `.piplug` packages or installed through the marketplace.

<div align="center">

### [Build your first plugin →](docs/plugin-development.md)

</div>

---

## One foundation, many workflows

```text
                         PI-Desktop
                             │
          ┌──────────────────┼──────────────────┐
          │                  │                  │
        Agent            Workspace           Platform
          │                  │                  │
     Agent Tools           Panels              MCP
       Skills             Widgets            Services
     Subagents             Views            Message Bus
   pi Extensions          Themes
          │                  │                  │
          └──────────────────┼──────────────────┘
                             │
                       Your Workflow
```

PI-Desktop can simply be your coding agent.

Or you can turn it into:

**AI Development Workspace · Voice Agent · DevOps Console · GitHub Workspace · Data Assistant · Multi-Agent Control Center · Automation Platform**

> **The Core provides the foundation. Plugins decide what your workspace becomes.**

---

## Three ways to work

<table>
<tr>

<td width="33%" valign="top">

### Agent

**Give it a task. Let it work.**

Read code, edit files, run commands, test, and iterate.

Best for day-to-day development.

</td>

<td width="33%" valign="top">

### Plan

**Review the approach before execution.**

The agent studies the project first and produces an implementation plan.

Best for refactors and high-risk changes.

</td>

<td width="33%" valign="top">

### Goal

**Define the outcome. Let the agent choose the path.**

Lock the objective and acceptance criteria, then let the agent drive execution.

Best for complex and long-running tasks.

</td>

</tr>
</table>

Privileged operations still pass through PI-Desktop's permission layer.

---

## When one agent is not enough

Complex work should not be forced into one context window.

PI-Desktop provides two levels of delegation.

### Subagents

Delegate independent work to background agents:

**Code exploration · Implementation · Test analysis · Research · Review**

Each Subagent gets its own context and reports the result back to the parent agent.

### Session Orchestrator

For longer-lived work, delegate to full Worker Sessions.

```text
Main Session
│
├── Worker A
│   └── Frontend
│
├── Worker B
│   └── Backend
│
├── Worker C
│   └── Tests
│
└── Worker D
    └── Review
```

Workers are full PI-Desktop sessions:

**Independent context · Independent execution · Directly inspectable · Reusable · Full transcript**

<table>
<tr>

<td width="50%">

<img src="docs/public/readme/session-orchestrator-overview.webp" alt="Session Orchestrator" />

<p align="center"><sub>Coordinate multiple Worker Sessions from one parent Session</sub></p>

</td>

<td width="50%">

<img src="docs/public/readme/session-orchestrator-worker.webp" alt="Worker Session" />

<p align="center"><sub>Each Worker remains a full, inspectable Session</sub></p>

</td>

</tr>
</table>

<div align="center">

**Move from “one agent helps me code” to “multiple agents divide and complete the work.”**

</div>

---

## Built for work that lasts

PI-Desktop is organized around:

<div align="center">

### Project → Session → Agent → Work

</div>

—not around disposable chat threads.

You can:

* Manage multiple projects and sessions
* Pin, archive, branch, and search sessions
* Queue prompts while an agent is already running
* Reference project files with `@`
* Use slash commands
* Review diffs
* Inspect command output
* Work with the right-side Work Panel
* Keep streaming checkpoints
* Recover interrupted work whenever possible

**A Session can continue across multiple app launches.**

---

## Agent board and phone access (development version)

Open **Agent board** in the sidebar to find PI sessions by project or task, check requests waiting for input and return to a conversation. A waiting parent shows its reported subagents. For an independent task, choose Codex or Claude Code, enter a prompt and select a trusted folder in the system dialog. The board checks local tools and sign-in. Click Install to download and verify the official platform binary directly into PI’s private tools directory. No separate Node.js or npm installation is required. Click Sign in, complete authorization in the browser and return to Check again. The bundled Claude runtime works without a separate installation when available. Provider charges can apply. These tasks do not use your PI model selection.

Tasks start read-only. **Allow project changes** permits unattended operations within the selected engine's policy. Codex uses workspace-write and Claude receives file editing tools. Use separate worktrees for writes that could conflict. Results are saved locally until dismissed, limited to four concurrent tasks, 24 cards, 30 minutes per task and the last 64,000 output characters. Stopping does not undo previous edits.

Start a local Agent chat and type normally. PI is selected by default. To continue the same chat with Codex or Claude Code, click the assistant name at the top. If needed, click **Install**, then **Sign in**. Try asking for a welcome.txt file in an empty folder. Review the proposed path or command and allow once or deny. Requests expire after two minutes. Safe reads can run automatically. Commands can affect files outside the project. Stopping does not undo previous actions.

For occasional help, ask in plain language or type `@codex`, `@claude` or `@pi`. The current assistant decides when to ask others and can send two separate tasks in parallel. Review the recipients and text before sharing. Each helper receives its own assignment and uses its own quota. PI, Codex and Claude Code can edit files and run commands in their own chats. They work in the same project folder as the parent, so assign separate files when working in parallel.

Expand **Subagents** above the message box to see progress. Open a chat to review requests, stop that assistant or ask a follow-up. Choose **Back to main chat** to return. On a phone, expand **Assistant chats** on the local network or **Tasks** in Remote Computers. The parent receives the answer to the initial assignment. Later messages stay in the child chat. Stopping the parent also stops its outstanding assignments. This does not revert saved changes.

On desktop, select the model and permissions below the composer. Each chat remembers these choices separately for Codex and Claude Code. **Ask first** is the default. **Read only** blocks writes, elevated commands and delegation. Use **+** to attach files or images. The selected service receives the prompt, references to the selected files, supported images and up to 24 recent visible messages (24,000 history characters). If a tool fails to start, check again or repair the private copy in PI. PI saves attributed replies in the session. Interrupted work never resumes automatically.

### Connect a phone

* **Online** — In Settings → System → Remote computers, bind this computer and choose **Show QR code**. Scan with the phone camera and sign in with the same MixAI account. The QR code selects a device and grants no access. Keep PI running. The web client uses the gateway for setup and tries WebRTC directly. Relay remains available if the network blocks direct connections. No local CA is required.
* **Local network only** — On Windows x64 with bundled Caddy, enable LAN WebUI on a private interface. Export the public certificate and transfer it over a trusted channel. Verify the SHA-256 fingerprint on the desktop before installing the CA. This grants device-wide trust, so remove it when no longer needed. Open the displayed HTTPS address and enter a new six-digit pairing code. Never bypass a certificate warning or forward the port to the internet.

Tool decisions require a separate mobile control grant. The phone supports single-use allow or deny for eligible PI tool requests. With the additional **Controls including Auto** grant, use the session model menu to select an installed assistant or return to PI. You can also type an @name in your message for one-time help. Open Approvals on the phone to approve or reject individual actions. The first decision on either device closes that request. This grant also permits switching to Auto, so reserve it for trusted devices. The choice applies to this pairing or linked account and session. Installation, login and standalone board tasks stay on Desktop.

---

## See what the agent is doing

<table>
<tr>

<td width="50%">

<img src="docs/public/readme/chat_en.webp" alt="PI-Desktop Session" />

<p align="center"><sub>Persistent Sessions instead of disposable chats</sub></p>

</td>

<td width="50%">

<img src="docs/public/readme/model_en.webp" alt="PI-Desktop Model" />

<p align="center"><sub>Switch models and reasoning levels inside the Session</sub></p>

</td>

</tr>

<tr>

<td width="50%">

<img src="docs/public/readme/plugins_en.webp" alt="PI-Desktop Plugins" />

<p align="center"><sub>A plugin marketplace that extends both the agent and the desktop</sub></p>

</td>

<td width="50%">

<img src="docs/public/readme/addmodel_en.webp" alt="PI-Desktop Providers" />

<p align="center"><sub>Connect your own provider, gateway, or local model</sub></p>

</td>

</tr>
</table>

<div align="center">

**[Explore more screenshots →](docs/guide/screenshots.md)**

</div>

---

## Swap the model, keep the workflow

PI-Desktop does not tie your workflow to a single model vendor.

Use:

**OpenAI · Anthropic · OpenAI-Compatible APIs · Custom Gateways · Ollama · LM Studio · Local Models**

Configure each model independently:

**Provider · Model ID · Context Window · Output Limit · Reasoning / Thinking · Temperature · OAuth · API Key · Endpoint**

Different Sessions can use different models.

The same Session can switch models at any time.

```text
Planning     → Model A
Coding       → Model B
Review       → Model C
Private Task → Local Model
```

> **The model is a replaceable component of the workflow — not the workflow itself.**

---

## Already using another coding agent?

Keep your existing work.

PI-Desktop can import local sessions from:

**Claude Code · Codex · OpenCode · Pi**

---

## Local-first

PI-Desktop does not require you to move your development environment into our cloud.

| Data                 | Default behavior                          |
| -------------------- | ----------------------------------------- |
| Projects             | Local                                     |
| Sessions             | Local                                     |
| Settings             | Local                                     |
| Logs                 | Local                                     |
| API credentials      | OS Keychain                               |
| PI-Desktop telemetry | None                                      |
| Model requests       | Sent directly to your configured provider |

**No mandatory PI-Desktop account.**

**No mandatory PI-Desktop relay.**

When using a remote model, the context required for the request is sent directly to that provider.

---

## You control the permissions

Agents can read files, edit code, run commands, call tools, use extensions, and delegate work.

Privileged operations still pass through the permission layer:

```text
Agent
  ↓
Tool Request
  ↓
Permission Layer
  ↓
Allow / Ask / Deny
  ↓
Execution
```

**You decide how much autonomy each Session gets.**

---

## Get started

Use local providers without signing in. From the home sidebar, choose **Sign in to MixAI** to connect to [MixAI](https://imixai.xyz/) with your
username or email and password. If two-factor authentication is enabled, enter
your authenticator code in the app. After syncing, select an available MixAI chat
model in the Composer. If you’re returning to a session bound to a legacy iAgent
model, choose a model again before sending.

**Settings → Models → Image generation model** lists MixAI keys, supported
subscriptions and custom providers. Automatic selection checks the current
chat service first, then other connected services. Pick a specific account
to keep requests on it. For unlisted models, mark the image capability in
the provider’s advanced model settings. See [account and catalog behavior](docs/spec/03-runtime/11-provider-model-system.md#mixai-accounts).

<table>
<tr>

<td width="25%" valign="top">

### 01

**[Download for Windows x64](https://github.com/Answer159/PI-Desktop/releases/download/v0.24.25/PI-Desktop-Setup-0.24.25.exe)**

Install PI-Desktop

</td>

<td width="25%" valign="top">

### 02

**Connect a model**

Configure a Provider

</td>

<td width="25%" valign="top">

### 03

**Open a project**

Choose a local repository

</td>

<td width="25%" valign="top">

### 04

**Start working**

Agent / Plan / Goal

</td>

</tr>
</table>

<div align="center">

### [Download for Windows x64 →](https://github.com/Answer159/PI-Desktop/releases/download/v0.24.25/PI-Desktop-Setup-0.24.25.exe)

</div>

### Packages

[PI-Desktop-Setup-0.24.25.exe](https://github.com/Answer159/PI-Desktop/releases/download/v0.24.25/PI-Desktop-Setup-0.24.25.exe) · [SHA-256 checksum](https://github.com/Answer159/PI-Desktop/releases/download/v0.24.25/PI-Desktop-Setup-0.24.25.exe.sha256)

This repository currently publishes Windows x64 installers. Check [Releases](https://github.com/Answer159/PI-Desktop/releases) for updates to this distribution.

Linux desktop packages can be built locally using the [release runbook](docs/spec/06-delivery/06-release-runbook.md#6-native-runner-release-packages). SSH workspace bootstrap requires a separately supplied matching host bundle.

---

## Built on Pi

PI-Desktop is built on the [pi](https://github.com/badlogic/pi-mono) ecosystem.

The Agent Runtime uses:

* `pi-ai`
* `pi-agent-core`
* `pi-coding-agent`

> **Pi provides the Agent Engine. PI-Desktop builds the persistent desktop workspace, sessions, permissions, plugins, and agent orchestration around it.**

---

## For Developers

PI-Desktop can also serve as a host platform for building agent products.

You can build:

**Plugins · MCP Servers · Skills · Agent Tools · pi Extensions · Themes · Panels · Floating Widgets · Background Services**

### Plugin quick start

Built-in templates include:

* `panel-basic`
* `agent-tool-basic`
* `skill-pack`
* `full-demo`

Plugins can be created and loaded directly as Development Plugins.

**[Plugin Development Guide →](docs/plugin-development.md)**

### Run from source

<details>
<summary><strong>Development Setup</strong></summary>

<br />

#### Requirements

* Node.js `>=22.19`
* pnpm `>=10`
* Stable Rust Toolchain

On Windows, install Visual Studio Build Tools with the **Desktop development
with C++** workload and a Windows SDK. Run the commands below in PowerShell.

#### Start

```bash
git clone https://github.com/Answer159/PI-Desktop.git
cd PI-Desktop

pnpm install

cargo build -p host-core
pnpm build:js

pnpm dev
```

#### Validate

```bash
pnpm typecheck
pnpm lint
pnpm test
```

</details>

### Documentation

[Documentation](docs/index.md) ·
[Architecture](docs/spec/02-architecture/01-architecture.md) ·
[Specification](docs/spec/README.md) ·
[Plugin Development](docs/plugin-development.md) ·
[E2E Test Plan](docs/spec/06-delivery/04-e2e-test-plan.md) ·
[Release Runbook](docs/spec/06-delivery/06-release-runbook.md) ·
[AGENTS.md](AGENTS.md)

---

## Contributing

Contributions are welcome:

**Issues · Pull Requests · Plugins · Skills · MCP Integrations · Documentation · Translations**

For standalone capabilities, consider one question first:

> **Would this be better as a Plugin?**

Keep the Core focused. Let the ecosystem grow.

**[Report an Issue](https://github.com/XSZ-xmy/MixAI-Desktop/issues/new/choose)** ·
[Open Issues](https://github.com/XSZ-xmy/MixAI-Desktop/issues) ·
[Build a Plugin](docs/plugin-development.md)

---

## Friends

[Linux.Do](https://linux.do/) — A new ideal community

---

## Model Acknowledgements

> **Not by a lone genius, but by a token-powered construction crew.**

PI-Desktop has been built with the help of models from multiple providers.

More than **27 billion tokens** have been used across development, refactoring, review, design, and debugging.

Thanks to every human contributor — and every model that helped us build it.

---

## License

PI-Desktop is licensed under the **GNU Lesser General Public License v3.0**.

See [LICENSE](LICENSE) for details. MixAI Desktop builds on the [iAgent fork](https://github.com/nbb2025/PI-Desktop) of PI-Desktop by vastsa and its contributors.

---

<div align="center">

<img src="apps/desktop/src/assets/brand/mixai-mark.png" alt="MixAI Desktop" width="72" />

## PI-Desktop

### Build your own Agent workspace.

**Your models · Your agents · Your plugins · Your workspace**

<br />

**[Download for Windows x64](https://github.com/Answer159/PI-Desktop/releases/download/v0.24.25/PI-Desktop-Setup-0.24.25.exe)** ·
[Documentation](docs/index.md) ·
[Build a Plugin](docs/plugin-development.md)

<br /><br />

<sub>Local-first · Model-agnostic · Plugin-powered</sub>

</div>
