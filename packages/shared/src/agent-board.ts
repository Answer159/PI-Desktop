export type BoardEngine = "codex" | "claude";
export const memberNames = { pi: "PI", codex: "Codex", claude: "Claude Code" } as const;
export type ExternalAgent = BoardEngine;
export type ExternalModel = { id: string; label: string };
export type ExternalOptions = { model?: string; access: Exclude<import("./types/permissions.js").PermissionMode, "inherit"> };
export function validExternalModel(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:/+\[\]-]{0,127}$/.test(value);
}
export type ChatAgent = "pi" | ExternalAgent;
export function isExternalAgent(value: unknown): value is ExternalAgent {
  return value === "codex" || value === "claude";
}

/** Old multi-agent preferences no longer send every turn to multiple providers. */
export function restoreAgent(value: unknown): ChatAgent {
  if (isExternalAgent(value)) return value;
  if (value === "team" || value === "trio" || value === "pi-codex") return "codex";
  if (value === "pi-claude") return "claude";
  return "pi";
}
export type AssistantLink = {
  parentId: string;
  agent: ChatAgent;
  status: "running" | "completed" | "failed" | "stopped";
};
export type AssistantThread = {
  id: string; title: string; agent: ChatAgent;
  status: AssistantLink["status"] | "waiting";
};
export type AgentSetupAction =
  | { kind: "detect" }
  | { kind: "install" | "login"; engine: BoardEngine };
export type AgentHealth = {
  source: "local" | "managed" | "bundled" | "absent";
  auth: "ready" | "signedOut" | "unknown";
  /** The executable exists but could not complete a status check. */
  unavailable?: boolean;
};
export type AgentSetup = Record<BoardEngine, AgentHealth>;
export type BoardTask = {
  id: string;
  engine: BoardEngine;
  project: string;
  prompt: string;
  output: string;
  status: "running" | "completed" | "failed" | "stopped";
  editable: boolean;
  error?: "missing" | "provider" | "timeout";
};
export type BoardAction =
  | { kind: "list" }
  | { kind: "start"; engine: BoardEngine; prompt: string; editable: boolean }
  | { kind: "remove" | "stop"; id: string };
