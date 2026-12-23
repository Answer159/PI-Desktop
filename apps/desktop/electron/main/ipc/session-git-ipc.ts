import { IPC, type GitPanelRequest, type GitReviewTarget } from "@pi-desktop/shared";
import { gitPanel, gitReviewDiff } from "@pi-desktop/host-runtime";
import { localSessionRoot } from "../remote/workspace-file-scope";
import type { WorktreeIpcDependencies } from "./worktree-ipc";

export function registerSessionGitIpc({
  registrar, getHost, getSidecar, activeTurns, acquireSessionOperation,
}: Pick<WorktreeIpcDependencies, "registrar" | "getHost" | "getSidecar" | "activeTurns" | "acquireSessionOperation">): void {
  const root = (id: string) => localSessionRoot(getHost, id, getSidecar);
  registrar.handleWithEvent(IPC.invoke.workspaceGitReview, async (event, input: {
    sessionId: string; target: GitReviewTarget; ref?: string;
  }) => {
    registrar.assertMainWindowSender(event);
    const cwd = await root(input?.sessionId);
    const result = await gitReviewDiff(cwd, input.target, input.ref);
    if (cwd !== await root(input.sessionId)) throw new Error("Session changed");
    return result;
  });
  registrar.handleWithEvent(IPC.invoke.workspaceGitPanel, async (event, input: GitPanelRequest) => {
    registrar.assertMainWindowSender(event);
    const cwd = await root(input?.sessionId);
    const release = input.action ? await acquireSessionOperation(input.sessionId) : undefined;
    try {
      if (input.action && activeTurns.has(input.sessionId)) throw new Error("Session is running");
      return await gitPanel(cwd, input, async () => {
        registrar.assertMainWindowSender(event);
        if (cwd !== await root(input.sessionId)) throw new Error("Session changed");
      });
    } finally {
      release?.();
    }
  });
}
