import { forgetDelegations } from "./approvals.ts";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isExternalAgent, memberNames, type AssistantLink, type ChatAgent, type SessionSummary, type UiMessage } from "@pi-desktop/shared";

export type RunChild = (parentId: string, agent: ChatAgent, task: string, signal: AbortSignal, project: string) => Promise<string>;

type Services = {
  activeTurns: ReadonlyMap<string, string>;
  session(id: string): Promise<(SessionSummary & { messages?: UiMessage[] }) | undefined>;
  create(input: object): Promise<string>;
  prompt(id: string, agent: ChatAgent, task: string): Promise<string>;
  abort(id: string, turnId: string): Promise<unknown>;
  changed(): void;
};

// Transcripts, edits and approvals stay in the normal session pipeline. Only
// the relationship and the outcome of the original assignment live here.
export function createChildSessions(dataDir: string, services: Services) {
  const file = join(dataDir, "assistant-threads.json");
  type RecordLink = AssistantLink & { project: string; root: string | null };
  const links = new Map<string, RecordLink>();
  if (existsSync(file)) {
    try {
      for (const [id, value] of Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, RecordLink>)) {
        if (typeof value?.project !== "string" || (value.root !== null && typeof value.root !== "string") || typeof value.parentId !== "string" || value.parentId === id ||
            !(value.agent === "pi" || isExternalAgent(value.agent))) continue;
        const status = value.status === "completed" || value.status === "failed" ? value.status : "stopped";
        links.set(id, { parentId: value.parentId, agent: value.agent, status, project: value.project, root: value.root });
      }
    } catch { /* Standalone transcripts remain accessible if the index is damaged. */ }
  }

  function commit(next: Map<string, RecordLink>) {
    writeFileSync(file + ".tmp", JSON.stringify(Object.fromEntries(next)), { mode: 0o600 });
    renameSync(file + ".tmp", file);
    links.clear();
    for (const [id, link] of next) links.set(id, link);
    services.changed();
  }

  const run: RunChild = async (parentId, agent, task, signal, project) => {
    const parentTurn = services.activeTurns.get(parentId);
    if (!parentTurn || links.has(parentId)) throw new Error("Inactive parent");
    const parent = await services.session(parentId);
    if (!parent || parent.remoteWorkspace || parent.scheduledRun || (parent.mode ?? "agent") !== "agent" ||
        (parent.source && parent.source !== "desktop") || services.activeTurns.get(parentId) !== parentTurn) {
      throw new Error("Invalid parent");
    }
    signal.throwIfAborted();
    const id = await services.create({
      mode: "agent", title: memberNames[agent] + " · " + task.replace(/\s+/g, " ").slice(0, 96),
      projectPath: project, providerId: parent.providerId, modelId: parent.modelId,
      inheritPermissionFromSessionId: parentId,
    });
    if (!id || id === parentId || links.has(id)) throw new Error("Invalid child session");
    const record = { agent, parentId, project, root: parent.projectPath ?? null };
    commit(new Map(links).set(id, { ...record, status: "running" }));
    let status: AssistantLink["status"] = "failed";
    let turnId: string | undefined;
    try {
      if (signal.aborted || services.activeTurns.get(parentId) !== parentTurn) return "Cancelled";
      turnId = await services.prompt(id, agent, task);
      if (!turnId) throw new Error("Missing child turn");
      // Never return a user's subsequent private follow-up to the parent.
      while (services.activeTurns.get(id) === turnId) {
        if (signal.aborted || services.activeTurns.get(parentId) !== parentTurn) return "Cancelled";
        await delay(350, undefined, { signal });
      }
      const messages = (await services.session(id))?.messages ?? [];
      const reply = messages.findLast(m => m.turnId === turnId && m.role === "assistant" &&
        !m.modelSystem && !m.sessionMessage && !!m.content);
      if (reply?.status === "aborted") status = "stopped";
      if (!reply || (reply.status && reply.status !== "complete")) return "No completed answer. Check the child session.";
      status = "completed";
      return reply.content;
    } finally {
      if (signal.aborted || services.activeTurns.get(parentId) !== parentTurn) status = "stopped";
      if (turnId && services.activeTurns.get(id) === turnId) {
        await services.abort(id, turnId);
      }
      if (links.has(id)) commit(new Map(links).set(id, { ...record, status }));
    }
  };

  return {
    run,
    link(id: string): AssistantLink | undefined {
      const entry = links.get(id);
      if (entry) return { agent: entry.agent, status: entry.status, parentId: entry.parentId };
    },
    childProject(id: string, path?: string) {
      const entry = links.get(id);
      return entry && entry.project === path ? entry.root : undefined;
    },
    remove(id: string) {
      forgetDelegations(id);
      const next = new Map(links);
      next.delete(id);
      for (const [child, link] of next) if (link.parentId === id) next.delete(child);
      if (next.size !== links.size) commit(next);
    },
  };
}
