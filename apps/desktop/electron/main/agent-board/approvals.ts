import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ExternalOptions } from "@pi-desktop/shared";
import { randomUUID } from "node:crypto";
import { memberNames, type AgentEventEnvelope, type ChatAgent, type ToolPermissionRequest } from "@pi-desktop/shared";

export type ToolAction = { kind: "command" | "edit" | "delegate"; description: string; preview?: string; files?: string[]; destructive?: boolean; helpers?: ChatAgent[] };
export type Ask = (action: ToolAction) => Promise<boolean>;

// Only the desktop main frame can remember a delegation. A grant never
// authorizes commands, file operations or other assistants.
const delegationGrants = new Map<string, Set<string>>();

export function forgetDelegations(sessionId: string) {
  delegationGrants.delete(sessionId);
}

const pending = new Map<string, {
  request: ToolPermissionRequest;
  remember?: () => boolean;
  resolve(decision: "allow-once" | "deny"): boolean;
}>();

export function externalPermissions(sessionId: string) {
  return [...pending.values()].map(entry => entry.request).filter(request => request.sessionId === sessionId);
}

export function resolveLocalPermission(id: string, decision: unknown) {
  if (decision !== "allow-session") return resolveExternalPermission(id, decision);
  if (!pending.get(id)?.remember?.()) {
    throw Object.assign(new Error("Session approval unavailable"), { errorCode: "NOT_FOUND" });
  }
}

export function resolveExternalPermission(id: string, decision: unknown) {
  if (decision !== "allow-once" && decision !== "deny") throw new Error("Single-use decision required");
  const entry = pending.get(id);
  if (!entry || !entry.resolve(decision)) {
    throw Object.assign(new Error("Permission expired"), { errorCode: "NOT_FOUND" });
  }
}

// Judge structured edit targets only. A human-readable diff or shell command
// cannot prove containment. Never follow links, junctions or device streams.
function projectEdit(project: string, file: string, assisted: boolean) {
  if (!isAbsolute(project) || !file || file.includes("\0")) return false;
  const target = resolve(project, file);
  const local = relative(project, target);
  if (!local || isAbsolute(local) || local.includes(":")) return false;
  const parts = local.split(sep);
  let path = project;
  try {
    if (!realpathSync(project)) return false;
    for (const part of parts) {
      if (part === ".." || /[. ]$/.test(part)) return false;
      if (assisted && /^(?:\.|node_modules$|credentials|secrets?|id_rsa|id_ed25519|package\.json$|makefile$|dockerfile$)|\.(?:pem|key|pfx|p12|exe|cmd|bat|ps1|sh)$/i.test(part)) return false;
      path = join(path, part);
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (info && (info.isSymbolicLink() || (info.isFile() && info.nlink > 1))) return false;
    }
    return true;
  } catch { return false; }
}

export function chatAccess(stored: unknown, ceiling?: string): ExternalOptions["access"] {
  if (stored === "read-only") return stored;
  if (ceiling !== undefined && ceiling !== "accept-edits" && ceiling !== "auto") return "ask";
  if (stored === "auto") return ceiling === "accept-edits" ? ceiling : "auto";
  return stored === "accept-edits" ? stored : "ask";
}

export function requestApproval(context: {
  access?: ExternalOptions["access"];
  sessionId: string; engine: ChatAgent; project: string; signal: AbortSignal;
  current(): boolean;
  emit(event: AgentEventEnvelope["event"]): void;
  settled(id: string, decision: "allow-once" | "deny"): void;
}, action: ToolAction, lifetime = 120_000): Promise<boolean> {
  const { sessionId, signal, emit, current } = context;
  if (signal.aborted || !current() || !action.description.trim() || action.description.length > 6000) return Promise.resolve(false);
  if (context.access === "read-only") return Promise.resolve(false);
  const automatic = context.access === "auto";
  const assisted = context.access === "accept-edits";
  if (automatic || assisted) {
    if (action.kind === "edit") {
      const inside = !!action.files?.length && action.files.every(file => projectEdit(context.project, file, assisted));
      if (automatic) return Promise.resolve(inside);
      if (inside && !action.destructive) return Promise.resolve(true);
    } else if (automatic) return Promise.resolve(true);
    // Codex has already routed eligible actions through native review. Never re-prompt on fallback.
    if (assisted && context.engine === "codex") return Promise.resolve(false);
  }
  const keys = action.kind === "delegate" && action.helpers?.length
    ? action.helpers.map(helper => JSON.stringify([context.project, context.engine, context.access ?? "ask", helper]))
    : undefined;
  if (keys?.every(key => delegationGrants.get(sessionId)?.has(key))) return Promise.resolve(true);
  const requestId = (keys ? "external:delegate:" : "external:") + randomUUID();
  const toolCallId = randomUUID();
  const toolName = memberNames[context.engine] + " · " + ({ command: "Shell", edit: "Edit", delegate: "Delegate" })[action.kind];
  const reason = context.project + "\n" + action.description + (action.preview ? "\n" + action.preview.slice(0, 3000) +
    (action.preview.length > 3000 ? "\n…" : "") : "");
  const request: ToolPermissionRequest = { requestId, sessionId, toolCallId, toolName,
    argsPreview: {}, risk: "high", reason };
  return new Promise(resolve => {
    const deadline = Date.now() + lifetime;
    const cancel = () => finish("deny");
    const timer = setTimeout(cancel, lifetime);
    function finish(decision: "allow-once" | "deny") {
      if (!pending.delete(requestId)) return false;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      const valid = current() && !signal.aborted && Date.now() < deadline;
      const allowed = valid && decision === "allow-once";
      resolve(allowed);
      context.settled(requestId, allowed ? "allow-once" : "deny");
      emit({ type: "tool_end", toolCallId, result: allowed ? "Approved" : "Denied", isError: !allowed });
      return valid;
    }
    function remember() {
      if (!keys || !finish("allow-once")) return false;
      const grants = delegationGrants.get(sessionId) ?? new Set<string>();
      for (const key of keys) grants.add(key);
      delegationGrants.set(sessionId, grants);
      return true;
    }
    pending.set(requestId, { request, resolve: finish, remember: keys ? remember : undefined });
    signal.addEventListener("abort", cancel, { once: true });
    try { emit({ type: "tool_permission_request", request }); } catch { cancel(); }
  });
}
