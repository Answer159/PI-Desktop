import { restoreAgent, type ChatAgent } from "@pi-desktop/shared";

const memory = new Map<string, ChatAgent>();
// Unsaved drafts are per workspace and never stored on disk.
const drafts = new Map<string, ChatAgent>();
export function draftChoice(workspace: string): ChatAgent {
  return drafts.get(workspace) ?? "pi";
}

export function selectDraftAgent(workspace: string, agent: ChatAgent) {
  if (agent === "pi") drafts.delete(workspace);
  else drafts.set(workspace, agent);
  for (const notify of listeners) notify();
}
const listeners = new Set<() => void>();

export function subscribeAgent(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function savedAgent(sessionId: string | null | undefined): ChatAgent {
  if (!sessionId) return "pi";
  const cached = memory.get(sessionId);
  if (cached) return cached;
  try {
    const value = localStorage.getItem("pi.chat-agent." + sessionId);
    return restoreAgent(value);
  } catch { /* Session storage may be unavailable. */ }
  return "pi";
}

export function rememberAgent(sessionId: string, agent: ChatAgent) {
  memory.set(sessionId, agent);
  for (const notify of listeners) notify();
  try {
    if (agent === "pi") localStorage.removeItem("pi.chat-agent." + sessionId);
    else localStorage.setItem("pi.chat-agent." + sessionId, agent);
  } catch { /* Keep the in-memory selection for this window. */ }
}
