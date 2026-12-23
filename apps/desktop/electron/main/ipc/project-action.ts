import { randomUUID } from "node:crypto";
import { IPC, type CommandShellCatalog, type SessionSummary } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { SessionIpcDependencies } from "./session-ipc";
import type { IpcRegistrar } from "./types";

export function registerProjectAction(
  registrar: IpcRegistrar,
  getHost: () => HostProcess | null,
  acquireSessionOperation: SessionIpcDependencies["acquireSessionOperation"],
) {
  registrar.handleWithEvent(IPC.invoke.projectActionRun, async (event, input: unknown) => {
    registrar.assertMainWindowSender(event);
    if (!input || typeof input !== "object") throw new Error("Invalid project action");
    const { sessionId, command } = input as Record<string, unknown>;
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 512 || sessionId.startsWith("remote:") ||
        typeof command !== "string" || !command.trim() || command.length > 1024 || /[\x00-\x1f\x7f]/.test(command)) {
      throw new Error("Invalid project action");
    }
    const release = await acquireSessionOperation(sessionId);
    try {
      const host = getHost();
      if (!host) throw new Error("Host unavailable");
      const { session } = await host.call<{ session?: SessionSummary }>("session.get", { id: sessionId, messageLimit: 1 });
      if (!session || session.id !== sessionId || !session.projectPath || session.projectPath.startsWith("remote-project:") ||
          session.source === "remote" || session.source === "pi-native" || session.remoteWorkspace ||
          session.scheduledRun || session.mode !== "agent") throw new Error("Local Agent session required");
      const { effective } = await host.call<CommandShellCatalog>("commandShells.list");
      if (!effective?.available || host !== getHost()) throw new Error("Shell unavailable");
      registrar.assertMainWindowSender(event);
      const result = await host.call<{ ok: boolean; isError?: boolean }>("tools.execute", {
        sessionId, toolCallId: randomUUID(), toolName: "Bash", mode: "agent",
        args: { command, runInBackground: true }, runInBackground: true,
        expectedCommandShellId: effective.id, expectedCommandShellDialect: effective.dialect,
      });
      if (!result.ok || result.isError) throw new Error("Command was denied or failed to start");
      return { ok: true };
    } finally {
      release();
    }
  });
}
