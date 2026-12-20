import { restoreAgent, validExternalModel, type ExternalOptions, type ExternalAgent, type ChatAgent } from "@pi-desktop/shared";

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

const optionsByChat = new Map<string, ExternalOptions>();
const defaultOptions: ExternalOptions = { access: "ask" };
function optionsKey(engine: ExternalAgent, session: string | null | undefined, workspace: string) {
  return "pi.external." + engine + "." + (session ? "chat:" + session : "draft:" + workspace);
}

export function externalOptions(engine: ExternalAgent, session: string | null | undefined, workspace: string): ExternalOptions {
  const key = optionsKey(engine, session, workspace);
  const cached = optionsByChat.get(key);
  if (cached) return cached;
  if (!session) return defaultOptions;
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (value?.access === "ask" || value?.access === "read-only") {
      const options = { access: value.access, model: validExternalModel(value.model) ? value.model : undefined };
      optionsByChat.set(key, options);
      return options;
    }
  } catch { /* Use the supervised default for unreadable settings. */ }
  return defaultOptions;
}

export function saveExternalOptions(engine: ExternalAgent, session: string | null | undefined, workspace: string, options: ExternalOptions) {
  const key = optionsKey(engine, session, workspace);
  optionsByChat.set(key, options);
  if (session) {
    try { localStorage.setItem(key, JSON.stringify(options)); } catch { /* Keep this window's choice. */ }
  }
  for (const notify of listeners) notify();
}
