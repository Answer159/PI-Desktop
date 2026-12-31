# ADR mixai-account-remote-computers — Access local project conversations through the MixAI account

## Status

Accepted

## Context

A phone can be on a different network from the desktop that owns the project.
The user needs access without configuring a public listener or port forwarding.

## Decision

Desktop users can explicitly bind a computer in System settings. A signed-in phone browser selects that computer in the web playground. The desktop makes outbound HTTPS requests to the configured MixAI origin, so the phone and computer can use different networks.

The server scopes enrollment, discovery, conversation commands and revocation to the authenticated dashboard account. It returns a random device credential at enrollment and stores its hash. Desktop persists the credential in the host secret store and checks the local account before dispatch. Removing a device invalidates its credential. Closing the desktop stops delivery.

The service can read relayed prompts and conversation results. It holds one outstanding command per device in the database so separate API instances can handle the browser and desktop requests. The browser request removes the row on completion or disconnect. Exchanges sweep expired rows after a server interruption. A claim is conditional and a claimed command is never redelivered. A timed-out phone submission can already have started a turn, so the phone refreshes the conversation before the user decides whether to resend.

The desktop accepts project listing, session listing and creation, conversation reads, and user messages. Each goes through the existing local-project eligibility and remote agent permission checks. Standard access leaves approvals on Desktop. A mobile control grant allows specific reviews under the [account policy](../spec/01-product/03-lan-webui-mvp.md#linked-mixai-account-interactions).

## Consequences

The account binding is independent of the LAN listener and its pairing codes.
The [live transport](desktop-live-transport.md) adds a direct route and
delivery checks while preserving the same authorization boundary.

## Remote workspace regression scenarios (2026-12-16)

Create a conversation from a local directory while another draft is active
on Desktop. Its project must appear once in the sidebar and survive restart
without replacing the current draft. A later message must not reopen a
closed project. Check the inherited model before making an explicit choice.
Send a photo and reload. The browser should restore only a project and
session present in the same account's current device catalog, show the
updated title and render the photo. A removed session must not be queried.
Check the conversation area with the project sheet closed on a short screen.

## Desktop controller

The main renderer invokes a parameterless command to open the fixed MixAI
remote computers route. A single sandboxed window uses an in-memory partition
without a preload. This keeps the control surface out of the agent-controlled
browser and avoids copying credentials into the renderer. The web application
owns account selection, device discovery and remote commands. Other origins
cannot replace the dashboard through navigation or redirects. External login
popups and device permissions are unavailable in this window.
