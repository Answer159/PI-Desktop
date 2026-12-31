# ADR desktop-live-transport — Authenticated remote desktop transport

## Status

Accepted for the Windows candidate on 2026-12-16.

## Context

Phones need timely progress and approval updates across different networks.
Users should be able to switch networks without manually selecting a route
or authorizing a second execution of an interrupted command.

## Decision

The existing device grant authorizes a desktop WebSocket to the same
MixAI origin. The dashboard exchanges its authenticated session for a
15-second single-use ticket scoped to the live device and owner. Send
the ticket in the first frame. Neither ticket nor secret belongs in a URL.
The relay checks browser origin, validates sessions at admission, on
forwarded browser messages and on heartbeats, and disconnects on revocation.
At most eight clients share a host. A new host replaces the prior connection.

A fresh P-256 exchange through the authenticated relay establishes a
per-peer AES-GCM key. Frames use random 96-bit nonces, direction-specific
authenticated data and replay windows. Trust in the signalling service
is required for public key authenticity. It can observe metadata. There
is no independent device fingerprint verification. Loss of the control
socket closes its peers. A network partition can take up to the heartbeat
deadline to detect.

An isolated sandboxed WebContentsView handles SDP, ICE and ciphertext.
Default STUN is stun:stun.cloudflare.com:3478. Set PI_DESKTOP_STUN_URL to
an approved STUN address or off to disable external discovery. Peers may
learn network addresses. Never expose Electron APIs or local paths through
the renderer. Both routes use the same desktop operation allowlist and
workspace admission checks. Legacy HTTPS command polling remains available
and uses its original trust model. A sticky single worker is needed for
the live path. No TURN service or inbound firewall rule is required.

## Recovery and discovery

A new gateway sends a payload-free ! frame when a host attaches and after
queuing a fallback command. Hosts continue polling to handle other workers
or missed hints. Neither frames nor timers change the command claim rules.
A recover-capable host accepts numbered WebRTC offers over the same
authenticated socket. Both sides ignore stale generations. Echo frames
measure application latency and may include the host's LAN origin only
during opt-in discovery. They never dispatch workspace commands.

LAN discovery is ephemeral. Announce only a version and port to the local
multicast group 239.255.71.80:37181 with TTL 1. Derive addresses from
same-subnet private IPv4 senders, cap the list at 32 and expire stale entries.
Discovery confers no trust. The normal HTTPS and one-time code remain
mandatory. Disable announcements when the listener stops or discovery fails.

## Activity and delivery after reconnect

The account link sends a coalesced activity hint without a session ID or
content, after checking session visibility and account ownership. Clients
read the authorized board again and retain foreground polling for older
hosts. A new online event may replace an incomplete handshake. An active
peer keeps its existing recovery and revocation rules.

When a conversation advertises receipt support, a phone may attach a UUID
to a send or enqueue command. The host keeps at most 256 receipts in memory
per binding. An identical accepted request can return its original result.
Conflicting payloads and pending or ambiguous attempts never cause a second
dispatch. Only a permitted read of the original session can check delivery.
Receipt data expires on eviction, process exit, or binding reset. An unknown
result requires manual review. No transport retries a mutation automatically.
A receipt confirms admission only, not completion of the AI task.

## Consequences

The foreground board can refresh without polling every conversation.
After a restart the phone may still need the user to inspect history
because admission receipts are volatile.

## Validation and references

Test ticket replay, expiry, revocation, owner isolation, foreign origin,
ordered video chunks, direct channel loss and reconnection without replay.
Validate deployment-specific TLS termination and WebSocket forwarding
separately. This decision does not certify the entire system against ASVS.

- [OWASP ASVS 5.0.0](https://owasp.org/www-project-application-security-verification-standard/)
- [Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- [Session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- [WebSockets](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)
