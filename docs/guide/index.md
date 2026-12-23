---
title: Start here
description: A short orientation to the PI-Desktop product and its documentation.
---

# Start here

PI-Desktop is a local-first AI coding agent desktop client. The app keeps the
workspace, host process, agent runtime, and provider configuration visible and
inspectable while still making everyday coding work feel direct.

## Desktop changes in 0.24.24

With mobile control, review and approve or deny individual tool requests and answer questions from a linked device. Full control also supports plan, goal and external agent reviews. Operating system dialogs stay on the computer.

## Desktop changes in 0.24.23

In Settings → Appearance, choose a light or dark mode or follow the system.
Start from a color preset, then change the accent, background and foreground.
Reset colors restores the current mode on this device. A plugin theme uses
its own colors.

To review a file that PI just wrote, ask PI to call @codex in the same chat.
New helpers inherit the permission mode below the input box. Open the child
chat to change its mode for follow-ups. Choose **Allow for session** on the
delegation card to reuse that choice for the named helpers in this workspace
until restart. Command and edit approvals remain separate. The Agent board
menu starts independent tasks using a folder you choose.

With PI, **Approve for me** covers ordinary file edits. Bash commands,
including test runs, still require approval. Granting Bash for the session
covers later Bash commands in that chat, beyond the specific test.
Codex uses its own automatic review and declines manual-only requests.

The Windows installer registers the PI-Desktop notification name and icon.
It also removes stale PI Start menu links when the old target is missing.
Running windows use the PI icon for the taskbar.

## Choose a path

| If you want to… | Start with |
|---|---|
| See what the app looks like | [Screens](/guide/screenshots) |
| Run recurring local tasks | [Scheduled tasks](/guide/automations) |
| Add an MCP catalog and its key | [MCP market](/guide/mcp-market) |
| Understand what is shipped | [Product scope](/spec/01-product/01-product-scope) |
| Learn how the system fits together | [Architecture](/spec/02-architecture/01-architecture) |
| Trace a protocol or storage boundary | [Runtime specs](/spec/03-runtime/01-ipc-protocol) |
| Build an extension | [Plugin development](/plugin-development) |
| Understand why a decision exists | [ADR index](/adr/README) |
| Validate a user-visible change | [E2E test plan](/spec/06-delivery/04-e2e-test-plan) |

The Chinese entry follows this same path: [open the bilingual guide](/zh-CN/guide/)
to read the localized orientation and jump into the matching topic map.

## The mental model

```text
Renderer UI  →  Electron orchestration  →  Rust host core
      ↓                    ↓                       ↓
  transcript          pi Node sidecar          SQLite + processes
```

The renderer owns presentation. Electron main coordinates desktop capabilities:
window lifecycle, IPC routing, process supervision, the update client, and the
plugin, MCP-bridge, and optional loopback MCP-control services. The Rust host
owns tool execution and the workspace sandbox, the permission gateway, plugin
host services, RPC, and persistence. The pi sidecar owns the agent loop and
provider-facing model work.

## Working with the docs

The documentation is English-first at the source-of-truth level. The [中文入口](/zh-CN/)
provides the same information architecture and a complete translated companion
for every specification. Each Chinese page links back to its English source;
technical identifiers remain unchanged so search and cross-reference paths stay
stable. Use global search when you know a term, protocol method, or decision
number; use the sidebar when you are exploring a domain.

## Before you change a boundary

1. Read the relevant spec.
2. Check the linked ADRs and the decisions log.
3. Update the E2E scenario when behavior is user-visible or protocol-visible.
4. Run the narrowest useful validation, then record the result in the change.

See the [AI development workflow](/spec/06-delivery/03-ai-development-workflow)
and [change checklist](/spec/06-delivery/05-change-checklist) for the complete
repository rules.

## StepFun Plan

See [StepFun Plan setup](stepfun.md) for the subscription endpoint and model configuration.
