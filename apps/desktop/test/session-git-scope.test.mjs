import assert from "node:assert/strict";
import test from "node:test";
import { localSessionRoot } from "../electron/main/remote/workspace-file-scope.ts";

test("Git uses the session checkout, refusing unbound and remote workspaces", async () => {
  const host = {
    async call(method, input) {
      if (method === "worktree.location") {
        assert.equal(input.sessionId, "isolated");
        return { path: "/isolated" };
      }
      assert.equal(method, "session.get");
      const projectPath = input.id === "linked" ? "remote-project:r" : "/project";
      return { session: input.id === "missing" ? null : { projectPath, worktree: input.id === "isolated" } };
    },
  };
  assert.equal(await localSessionRoot(() => host, "s"), "/project");
  assert.equal(await localSessionRoot(() => host, "isolated"), "/isolated");
  for (const id of ["", "missing", "linked", "remote:x"]) {
    await assert.rejects(localSessionRoot(() => host, id));
  }
  await assert.rejects(localSessionRoot(() => ({ ...host }), "s"), /replaced/);
});
