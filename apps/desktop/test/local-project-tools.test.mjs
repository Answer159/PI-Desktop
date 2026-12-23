import assert from "node:assert/strict";
import test from "node:test";
import { IPC } from "@pi-desktop/shared";
import { slotSsr } from "./helpers/slot-ssr.mjs";

test("code review validates structured findings, orders severity and forwards selected notes only", async t => {
  const { load } = await slotSsr(t);
  const { parseFindings, reviewFollowUp } = await load("/src/lib/code-review.ts");
  const finding = { priority: 2, location: "src/file.ts:11", issue: "stale state" };
  const second = { priority: 0, location: "src/file.ts:18", issue: "loses user changes" };
  const ordered = parseFindings("```json\n" + JSON.stringify([finding, second]) + "\n```");
  assert.deepEqual(ordered, [second, finding]);
  assert.deepEqual(parseFindings("[]"), []);
  for (const invalid of [{ priority: -1 }, { location: "no line" }, { issue: "" }, { priority: 1.5 }]) {
    assert.throws(() => parseFindings(JSON.stringify([{ ...finding, ...invalid }])));
  }
  assert.throws(() => parseFindings("Invalid response"));
  const selected = reviewFollowUp([ordered[0].issue]);
  assert.match(selected, /loses user changes/);
  assert.doesNotMatch(selected, /stale state/);
});

test("project actions check the local Agent binding and delegate the exact command to host permissions", async t => {
  const { load } = await slotSsr(t);
  const { registerProjectAction } = await load("/electron/main/ipc/project-action.ts");
  const calls = [];
  let session = { id: "s", mode: "agent", projectPath: "D:/repo" };
  const host = { async call(method, input) {
    if (method === "session.get") return { session };
    if (method === "commandShells.list") return { effective: { id: "pwsh", dialect: "powershell", available: true } };
    assert.equal(method, "tools.execute");
    calls.push(input);
    return { ok: true, content: "started" };
  } };
  let handler;
  let locked = false;
  registerProjectAction({
    assertMainWindowSender(event) { if (event !== "main") throw new Error("untrusted"); },
    handleWithEvent(channel, fn) { assert.equal(channel, IPC.invoke.projectActionRun); handler = fn; },
  }, () => host, async () => {
    assert.equal(locked, false);
    locked = true;
    return () => { locked = false; };
  });
  const request = { sessionId: "s", command: "pnpm test" };
  await assert.rejects(handler("other", request));
  await assert.rejects(handler("main", { ...request, sessionId: "remote:s" }));
  await assert.rejects(handler("main", { ...request, command: "one\ntwo" }));
  for (const patch of [{ mode: "plan" }, { source: "remote" }, { remoteWorkspace: {} }, { scheduledRun: true }, { id: "other" }]) {
    const before = session;
    session = { ...session, ...patch };
    await assert.rejects(handler("main", request));
    session = before;
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await handler("main", request), { ok: true });
  assert.equal(locked, false);
  assert.equal(calls[0].expectedCommandShellId, "pwsh");
  assert.equal(calls[0].sessionId, "s");
  assert.equal(calls[0].runInBackground, true);
  assert.deepEqual(calls[0].args, { command: "pnpm test", runInBackground: true });
});
