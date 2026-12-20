import { randomUUID } from "node:crypto";
import { memberNames, type AgentEventEnvelope, type ChatAgent, type ToolPermissionRequest } from "@pi-desktop/shared";

export type ToolAction = { kind: "command" | "edit" | "delegate"; description: string; preview?: string };
export type Ask = (action: ToolAction) => Promise<boolean>;

const pending = new Map<string, {
  request: ToolPermissionRequest;
  resolve(decision: "allow-once" | "deny"): boolean;
}>();

export function externalPermissions(sessionId: string) {
  return [...pending.values()].map(entry => entry.request).filter(request => request.sessionId === sessionId);
}

export function resolveExternalPermission(id: string, decision: unknown) {
  if (decision !== "allow-once" && decision !== "deny") throw new Error("Single-use decision required");
  const entry = pending.get(id);
  if (!entry || !entry.resolve(decision)) {
    throw Object.assign(new Error("Permission expired"), { errorCode: "NOT_FOUND" });
  }
}

export function requestApproval(context: {
  sessionId: string; engine: ChatAgent; project: string; signal: AbortSignal;
  current(): boolean;
  emit(event: AgentEventEnvelope["event"]): void;
  settled(id: string, decision: "allow-once" | "deny"): void;
}, action: ToolAction, lifetime = 120_000): Promise<boolean> {
  const { sessionId, signal, emit, current } = context;
  if (signal.aborted || !current() || !action.description.trim() || action.description.length > 6000) return Promise.resolve(false);
  const requestId = "external:" + randomUUID();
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
    pending.set(requestId, { request, resolve: finish });
    signal.addEventListener("abort", cancel, { once: true });
    try { emit({ type: "tool_permission_request", request }); } catch { cancel(); }
  });
}
