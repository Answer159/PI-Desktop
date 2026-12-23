import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { IPC } from "@pi-desktop/shared";
import { slotSsr } from "./helpers/slot-ssr.mjs";

const session = { id: "pane", projectPath: "C:\\work\\second" };

test("only local project messages and finished replies offer saving from the pane", async (t) => {
  const { load, render } = await slotSsr(t);
  const { useAppStore } = await load("/src/stores/app-store.ts");
  const { MessageRow } = await load("/src/features/chat/transcript/MessageRow.tsx");
  const { AssistantTurn } = await load("/src/features/chat/transcript/AssistantTurn.tsx");
  const { buildTranscriptEntries } = await load("/src/lib/assistant-turns.ts");
  const user = { id: "u", role: "user", content: "Use SQLite", status: "complete", createdAt: "2026-12-01T00:00:00Z" };
  const reply = { ...user, role: "assistant", id: "a", content: "Agreed" };
  const entry = buildTranscriptEntries([user, reply]).entries.find((e) => e.kind === "assistant-turn");
  const pane = { sessionId: session.id };
  const row = (message = user) => render(createElement(MessageRow, { message, isRunning: false }), pane);
  const turn = (isActive) => render(createElement(AssistantTurn, { entry, isActive }), pane);
  const label = /aria-label="Add to project memory"/;
  Object.assign(useAppStore.getInitialState(), { sessions: [session], activeSessionId: "another" });
  assert.match(row(), label);
  assert.match(turn(false), label);
  assert.doesNotMatch(turn(true), label);
  assert.doesNotMatch(row({ ...user, content: " " }), label);
  for (const other of [{ id: session.id }, { ...session, source: "remote" }]) {
    Object.assign(useAppStore.getInitialState(), { sessions: [other] });
    assert.doesNotMatch(row(), label);
    assert.doesNotMatch(turn(false), label);
  }
});

test("saves preserve existing notes, serialize rapid clicks and recover from errors", async (t) => {
  const { load } = await slotSsr(t);
  const { addMessageToProjectMemory, suggestProjectMemories } = await load("/src/lib/chat-project-memory.ts");
  const original = globalThis.window;
  t.after(() => { globalThis.window = original; });
  let memory = { content: "Earlier note" };
  let rejectWrite = false;
  const groups = [
    { id: "wrong", roots: [{ path: "D:/work/second" }] },
    { id: "owner", roots: [{ path: "C:/first" }, { path: "C:/work/second" }] },
  ];
  globalThis.window = { piDesktop: { async invoke(channel, input) {
    if (channel === IPC.invoke.projectGroupList) return { ok: true, data: { groups } };
    assert.equal(input.groupId, "owner");
    if (channel === IPC.invoke.projectGroupMemorySave) {
      if (rejectWrite) return { ok: false, error: { message: "write failed" } };
      memory = { entries: input.entries, content: input.entries.map((e) => e.content).join("\n\n") };
    } else assert.equal(channel, IPC.invoke.projectGroupMemoryGet);
    return { ok: true, data: { memory } };
  } } };
  const save = (text) => addMessageToProjectMemory(session.projectPath, text);
  await Promise.all([save("Decision"), save("Reply"), save(" Decision ")]);
  assert.deepEqual(memory.entries.map((e) => e.content), ["Earlier note", "Decision", "Reply"]);
  assert.equal(new Set(memory.entries.map((e) => e.id)).size, 3);
  rejectWrite = true;
  await assert.rejects(save("Failed"), /write failed/);
  rejectWrite = false;
  await save("Retry");
  assert.equal(memory.content, "Earlier note\n\nDecision\n\nReply\n\nRetry");
  const notes = suggestProjectMemories([
    "Done", "- This project uses pnpm.", "项目必须运行测试", "项目必须运行测试", "Always use API_KEY=abc",
    "```", "Never persist code in a fence", "```",
  ].join("\n"));
  assert.deepEqual(notes, ["This project uses pnpm.", "项目必须运行测试"]);
  await addMessageToProjectMemory(session.projectPath, [...notes, "Earlier note"], "pane / reply");
  assert.deepEqual(memory.entries.slice(-2).map(e => e.title), ["pane / reply", "pane / reply"]);
  assert.equal(await addMessageToProjectMemory(session.projectPath, notes), "duplicate");
  groups.pop();
  await assert.rejects(save("No longer owned"));
});
