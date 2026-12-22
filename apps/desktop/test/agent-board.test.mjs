import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createBoard } from "../electron/main/agent-board/tasks.ts";
import { installAgent } from "../electron/main/agent-board/install.ts";
import { createSetup } from "../electron/main/agent-board/setup.ts";
import { createChildSessions } from "../electron/main/agent-board/children.ts";
import { chatWorkspace, piDelegationHandler, delegateTasks, delegateTool, externalTurn, startExternalChat } from "../electron/main/agent-board/conversation.ts";
import { forgetDelegations, resolveLocalPermission, chatAccess, requestApproval, externalPermissions, resolveExternalPermission } from "../electron/main/agent-board/approvals.ts";
import { claudePermission, codexTurn } from "../electron/main/agent-board/engines.ts";

test("direct installer rejects an altered official download before unpacking or running anything", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-install-integrity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fetcher = t.mock.method(globalThis, "fetch", async () => new Response("not the official package"));
  await assert.rejects(installAgent(dir, "codex", new AbortController().signal), /integrity/);
  assert.match(fetcher.mock.calls[0].arguments[0], /^https:\/\/registry\.npmjs\.org\/@openai\/codex\//);
  assert.equal(fetcher.mock.calls[0].arguments[1].redirect, "error");
});

test("a truncated Codex executable leaves Claude usable and can be repaired privately", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-broken-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let repaired = false;
  const setup = createSetup(dir, async () => { repaired = true; }, async file => {
    if (file === "truncated") throw Object.assign(new Error("spawn failed"), { code: "EFTYPE" });
    return 0;
  }, engine => engine === "claude" ? { file: "claude", source: "local" } :
    repaired ? { file: "codex", source: "managed" } : { file: "truncated", source: "local" });
  t.after(() => setup.dispose());
  const status = await setup.handle({ kind: "detect" });
  assert.deepEqual(status.claude, { source: "local", auth: "ready" });
  assert.deepEqual(status.codex, { source: "local", auth: "unknown", unavailable: true });
  const after = await setup.handle({ kind: "install", engine: "codex" });
  assert.deepEqual(after.codex, { source: "managed", auth: "ready" });
});

test("setup handles missing agents, allowlisted private installs and failed browser login without leaking credentials", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-setup-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  let installed = false, signedIn = false;
  const setup = createSetup(dir, async (cwd, spec) => {
    assert.equal(cwd, join(dir, "agent-tools", "codex"));
    assert.equal(spec, "codex");
    installed = true;
  }, async (path, args) => {
    calls.push([path, args]);
    return signedIn ? 0 : 1;
  }, engine => installed && engine === "codex" ? { file: "trusted", source: "managed" } : undefined);
  assert.equal((await setup.handle({ kind: "detect" })).codex.source, "absent");
  await assert.rejects(setup.handle({ kind: "install", engine: "codex;evil" }));
  await assert.rejects(setup.handle({ kind: "login", engine: "claude" }));
  assert.deepEqual(calls, []);
  const state = await setup.handle({ kind: "install", engine: "codex" });
  assert.deepEqual(state.codex, { source: "managed", auth: "signedOut" });
  await assert.rejects(setup.handle({ kind: "login", engine: "codex" }), /Login failed/);
  signedIn = true;
  assert.equal((await setup.handle({ kind: "login", engine: "codex" })).codex.auth, "ready");
  assert.deepEqual(calls.at(-2), ["trusted", ["login"]]);
  assert.deepEqual(calls.at(-1), ["trusted", ["login", "status"]]);
  setup.dispose();
  await assert.rejects(setup.handle({ kind: "detect" }));
});

test("switching keeps recent visible context and contacts only one assistant per ordinary message", async () => {
  const history = [{ role: "user", content: "PI question" }, { role: "assistant", content: "PI answer", thinking: "hidden" },
    { role: "tool", content: "secret" }, { role: "system", content: "internal" }];
  const events = [];
  const calls = [];
  const step = async (agent, turnId, execute, options = {}) => {
    const done = Promise.withResolvers();
    const result = await startExternalChat({
      ...options, sessionId: "s", turnId, agent, project: "root", runChild: async () => assert.fail("Unexpected child"), history: [...history],
      host: { call: async (method, params) => {
        assert.equal(method, "session.appendMessage");
        assert.equal(params.turnId, turnId);
        history.push(params.message);
      } },
      user: { role: "user", id: turnId, content: "next " + turnId },
      current: () => true, emit: envelope => events.push(envelope.event),
      finish: (id, status) => done.resolve(status),
    }, async run => {
      calls.push(run);
      assert.equal(run.editable, false);
      assert.match(run.prompt, /PI answer/);
      assert.doesNotMatch(run.prompt, /hidden|secret|internal/);
      await execute(run);
    });
    assert.deepEqual(result, { accepted: true, turnId });
    return done.promise;
  };
  assert.equal(await step("codex", "t1", run => run.publish("first answer")), "completed");
  assert.equal(await step("claude", "t2", run => {
    assert.match(run.prompt, /first answer/);
    assert.equal(typeof run.delegate.execute, "function");
    run.publish("second answer");
  }), "completed");
  assert.deepEqual(calls.map(run => run.engine), ["codex", "claude"]);
  assert.equal(history.length, 8);
  assert.match(history.at(-1).content, /Claude Code[\s\S]*second answer/);
  assert.equal(await step("claude", "files", run => {
    assert.equal(run.model, "sonnet");
    assert.equal(run.ask, undefined);
    assert.equal(run.delegate, undefined);
    assert.match(run.prompt, /notes.txt/);
    assert.deepEqual(run.images, [{ mimeType: "image/png", data: "AQ==" }]);
    run.publish("read it");
  }, { options: { model: "sonnet", access: "read-only" }, promptText: "read @notes.txt",
    images: [{ mimeType: "image/png", data: "AQ==" }] }), "completed");
  assert.equal(await step("claude", "t3", run => { run.publish("draft"); throw Error("token"); }), "error");
  assert.doesNotMatch(history.at(-1).content, /token/);
  assert.equal(await step("claude", "t4", run => {
    externalTurn("s").controller.abort();
    run.publish("late");
  }), "aborted");
  assert.equal(history.at(-1).status, "aborted");
  assert.doesNotMatch(history.at(-1).content, /late/);
  assert.equal(externalTurn("s"), undefined);
  assert.ok(events.some(event => event.type === "message_update"));
});

test("children use real session admission, inherit the project, resume separately and stop only their assigned turn", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-threads-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const activeTurns = new Map([["parent", "turn"]]);
  const created = [], prompts = [], aborted = [];
  const started = Promise.withResolvers();
  const deps = {
    activeTurns, changed() {},
    async session(id) {
      if (id === "parent") return { id, projectPath: "root", worktree: true, mode: "agent", providerId: "p", modelId: "m" };
      return { messages: [
        { role: "assistant", content: "done", turnId: "first" },
        { role: "assistant", content: "private", turnId: "second" },
      ] };
    },
    async create(input) { created.push(input); return "child" + created.length; },
    async prompt(id, agent, task) {
      prompts.push([id, agent, task]);
      if (agent === "claude") { activeTurns.set(id, "first"); started.resolve(); }
      else activeTurns.set(id, "second");
      return "first";
    },
    async abort(id, turn) { aborted.push([id, turn]); },
  };
  const children = createChildSessions(dir, deps);
  const controller = new AbortController();
  assert.equal(await children.run("parent", "pi", "Edit a", controller.signal, "tree"), "done");
  assert.equal(created[0].projectPath, "tree");
  assert.equal(created[0].inheritPermissionFromSessionId, "parent");
  assert.deepEqual(prompts, [["child1", "pi", "Edit a"]]);
  assert.equal(children.childProject("child1", "other"), undefined);
  assert.equal(children.childProject("child1", "tree"), "root");
  await assert.rejects(children.run("child1", "codex", "recursive", controller.signal, "tree"));
  const live = children.run("parent", "claude", "Edit b", controller.signal, "tree");
  await started.promise;
  controller.abort();
  await live.catch(error => assert.equal(error.name, "AbortError"));
  assert.deepEqual(aborted, [["child2", "first"]]);
  const restored = createChildSessions(dir, deps);
  assert.deepEqual(restored.link("child1"), { parentId: "parent", agent: "pi", status: "completed" });
  assert.equal(restored.link("child2").status, "stopped");
  restored.remove("parent");
  assert.equal(restored.link("child1"), undefined);
  assert.equal(prompts.length, 2);
});

test("PI delegates its scratch files and only repeats approved helpers in the same session", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-share-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "scratch", "parent");
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "counting_sort.py"), "source");
  const host = { async call(method, params) {
    assert.equal(method, "session.getScratchPath");
    assert.equal(params.sessionId, "parent");
    return { path };
  } };
  const project = await chatWorkspace(host, "parent", {}, dir);
  assert.equal(project, path);
  const legacy = join(dir, "agent-workspaces", "parent");
  await mkdir(legacy, { recursive: true });
  assert.equal(await chatWorkspace(host, "parent", {}, dir, "external"), legacy);
  assert.equal(await chatWorkspace(host, "parent", {}, dir), path);
  await assert.rejects(chatWorkspace({ call: async () => ({}) }, "parent", {}, dir), /unavailable/);
  assert.equal(await chatWorkspace(host, "parent", { projectPath: dir }, dir), dir);
  const requests = [];
  const ctx = { agent: "pi", targets: ["codex", "claude"], sessionId: "parent", project, rememberDelegation: true,
    signal: new AbortController().signal, current: () => true, settled() {},
    emit(event) {
      if (event.type !== "tool_permission_request") return;
      requests.push(event.request);
      assert.throws(() => resolveExternalPermission(event.request.requestId, "allow-session"));
      resolveLocalPermission(event.request.requestId, requests.length === 1 ? "allow-session" : "deny");
    },
    async runChild(parent, agent, task, signal, cwd) {
      return readFile(join(cwd, "counting_sort.py"), "utf8");
    } };
  const ask = (agent, overrides = {}) => delegateTasks({ ...ctx, ...overrides }, { tasks: [{ agent, task: "Review" }] });
  assert.match(await ask("codex"), /source/);
  assert.match(await ask("codex"), /source/);
  assert.equal(requests.length, 1);
  assert.match(await ask("claude"), /denied/);
  assert.match(await ask("codex", { sessionId: "other" }), /denied/);
  assert.match(await ask("codex", { project: dir }), /denied/);
  assert.match(await ask("codex", { access: "read-only" }), /denied/);
  assert.match(await ask("codex", { rememberDelegation: false }), /denied/);
  assert.equal(requests.length, 5);
  assert.ok(requests[0].requestId.startsWith("external:delegate:"));
  assert.ok(!requests.at(-1).requestId.startsWith("external:delegate:"));
  forgetDelegations("parent");
  assert.match(await ask("codex"), /denied/);
});

test("PI refuses requests from an earlier turn, a background turn or a non-agent session", async () => {
  const helperTurns = new Map([["s", "active"]]);
  let reads = 0;
  const handler = piDelegationHandler({
    host: { async call() { reads++; return { session: { mode: "plan" } }; } },
    policy: () => undefined, current: () => true, helperTurns, emit: () => assert.fail("No approval should appear"), settled() {},
  });
  const call = turnId => handler({ args: {}, sessionId: "s", turnId, signal: new AbortController().signal });
  for (const id of [undefined, "old", "background"]) assert.equal((await call(id)).ok, false);
  assert.equal(reads, 0);
  assert.equal((await call("active")).ok, false);
  assert.equal(reads, 1);
});

test("PI starts only approved child chats in parallel without forwarding history", async () => {
  const ready = Promise.withResolvers();
  const started = [];
  const controller = new AbortController();
  let request;
  const ctx = { agent: "pi", targets: ["codex", "claude"], sessionId: "d", project: "repo",
    signal: controller.signal, current: () => true, settled() {},
    emit(event) { if (event.type === "tool_permission_request") request = event.request; } };
  const jobs = { tasks: [{ agent: "codex", task: "Check tests" }, { agent: "claude", task: "Review UI" }] };
  ctx.runChild = async (parent, agent, task, signal, project) => {
    started.push([parent, agent, task, project]);
    await ready.promise;
    signal.throwIfAborted();
    return agent + " feedback";
  };
  for (const tasks of [[jobs.tasks[0], jobs.tasks[0]], [{ agent: "pi", task: "cycle" }], []]) {
    assert.match(await delegateTasks(ctx, { tasks }), /Invalid/);
  }
  assert.equal(request, undefined);
  const denied = delegateTasks(ctx, jobs);
  assert.match(request.reason, /Codex\nCheck tests[\s\S]*Claude Code\nReview UI/);
  resolveExternalPermission(request.requestId, "deny");
  assert.match(await denied, /denied/);
  const answer = delegateTasks(ctx, jobs);
  assert.deepEqual(started, []);
  resolveExternalPermission(request.requestId, "allow-once");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, [["d", "codex", "Check tests", "repo"],
    ["d", "claude", "Review UI", "repo"]]);
  ready.resolve();
  assert.deepEqual(JSON.parse(await answer).map(item => item.answer), ["codex feedback", "claude feedback"]);
  const pending = delegateTasks(ctx, jobs);
  controller.abort();
  assert.match(await pending, /denied/);
  assert.equal(started.length, 2);
});

test("the phone or caller ceiling only narrows stored chat permissions", () => {
  assert.equal(chatAccess("auto", "ask"), "ask");
  assert.equal(chatAccess("auto", "accept-edits"), "accept-edits");
  assert.equal(chatAccess("auto", "invalid"), "ask");
  assert.equal(chatAccess("ask", "auto"), "ask");
  assert.equal(chatAccess("read-only", "auto"), "read-only");
  assert.equal(chatAccess("accept-edits"), "accept-edits");
  assert.equal(chatAccess("unknown"), "ask");
});

test("assisted edits, automatic commands and delegation honor the active turn", async t => {
  const project = await mkdtemp(join(tmpdir(), "pi-access-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  for (const [agent, access] of [["claude", "accept-edits"], ["codex", "accept-edits"], ["codex", "auto"]]) {
    const done = Promise.withResolvers();
    const cards = [], outcomes = [];
    let children = 0;
    await startExternalChat({
      agent, sessionId: "session", turnId: "turn", project, dataDir: project, options: { access },
      user: { id: "u", role: "user", content: "update" }, history: [],
      current: () => true, settled() {},
      emit({ event }) {
        if (event.type === "tool_permission_request") {
          cards.push(event.request.toolName);
          resolveExternalPermission(event.request.requestId, "deny");
        }
      },
      host: { async call() {} },
      runChild: async () => { children++; return "done"; },
      finish: async (_, status) => done.resolve(status),
    }, async run => {
      for (const file of ["main.ts", ".env", "../elsewhere.ts"]) {
        const edit = await claudePermission(run.ask, "Edit", { file_path: join(project, file), old_string: "a", new_string: "b" });
        outcomes.push(edit.hookSpecificOutput.permissionDecision);
      }
      outcomes.push(await run.ask({ kind: "command", description: "npm test" }));
      await run.delegate.execute({ tasks: [{ agent: "pi", task: "Check logic" }] });
      run.publish("done");
    });
    assert.equal(await done.promise, "completed");
    assert.deepEqual(outcomes, access === "auto" ? ["allow", "allow", "deny", true] : ["allow", "deny", "deny", false]);
    assert.equal(children, access === "auto" ? 1 : 0);
    assert.equal(cards.length, agent === "codex" ? 0 : 4);
  }
});

test("external assistant can ask PI for a single task and saves its own final answer", async () => {
  const done = Promise.withResolvers();
  const rows = [], prompts = [];
  await startExternalChat({
    agent: "codex", sessionId: "s", turnId: "turn", project: "repo", dataDir: "home",
    user: { id: "u", role: "user", content: "@pi help" }, history: [{ role: "user", content: "private" }],
    current: () => true, settled() {},
    emit({ event }) {
      if (event.type === "tool_permission_request") resolveExternalPermission(event.request.requestId, "allow-once");
    },
    host: { async call(_, { message }) { rows.push(message); } },
    runChild: async (_id, agent, text) => { assert.equal(agent, "pi"); prompts.push(text); return "PI checklist"; },
    finish: async (_, status) => done.resolve(status),
  }, async run => {
    const result = await run.delegate.execute({ tasks: [{ agent: "pi", task: "Check logic" }] });
    assert.match(result, /PI checklist/);
    run.publish("final answer");
  });
  assert.equal(await done.promise, "completed");
  assert.deepEqual(prompts, ["Check logic"]);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].content, "**Codex**\n\nfinal answer");
});

test("external approvals are bound to one active turn, single use, time limited and never grant a session", async () => {
  let active = true;
  const controller = new AbortController();
  const events = [];
  const context = { sessionId: "a", engine: "claude", project: "repo", signal: controller.signal,
    emit: e => events.push(e), settled() {}, current: () => active };
  const ask = action => requestApproval(context, action);
  const input = { command: "npm test" };
  const accepted = claudePermission(ask, "Bash", input);
  const id = externalPermissions("a")[0].requestId;
  assert.equal(externalPermissions("b").length, 0);
  assert.match(events[0].request.reason, /npm test/);
  assert.throws(() => resolveExternalPermission(id, "allow-session"));
  assert.throws(() => resolveLocalPermission(id, "allow-session"));
  resolveExternalPermission(id, "allow-once");
  assert.equal((await accepted).hookSpecificOutput.permissionDecision, "allow");
  assert.throws(() => resolveExternalPermission(id, "allow-once"));
  const edit = claudePermission(ask, "Edit", { file_path: "a.ts", old_string: "foo", new_string: "bar" });
  const request = externalPermissions("a")[0];
  assert.match(request.reason, /a.ts[\s\S]*foo[\s\S]*bar/);
  resolveExternalPermission(request.requestId, "deny");
  assert.equal((await edit).hookSpecificOutput.permissionDecision, "deny");
  const expired = requestApproval(context, { kind: "command", description: "test" }, 0);
  assert.throws(() => resolveExternalPermission(externalPermissions("a")[0].requestId, "allow-once"));
  assert.equal(await expired, false);
  const stale = ask({ kind: "edit", description: "file" });
  active = false;
  assert.throws(() => resolveExternalPermission(externalPermissions("a")[0].requestId, "allow-once"));
  assert.equal(await stale, false);
  active = true;
  const stopped = claudePermission(ask, "PowerShell", input);
  controller.abort();
  assert.equal((await stopped).hookSpecificOutput.permissionDecision, "deny");
  assert.deepEqual(externalPermissions("a"), []);
  assert.equal(events.at(-1).type, "tool_end");
});

test("Codex images reach the live and saved transcript without exposing raw data or foreign files", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-codex-images-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9mQAAAAASUVORK5CYII=";
  const home = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dataDir;
  t.after(() => {
    if (home === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = home;
  });
  const root = join(dataDir, "generated_images", "thread");
  await mkdir(root, { recursive: true });
  const savedPath = join(root, "ig_2.png");
  await writeFile(savedPath, Buffer.from(png, "base64"));
  const outside = join(dataDir, "outside.png");
  await writeFile(outside, Buffer.from(png, "base64"));
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, kill() { this.killed = true; },
  });
  const reply = value => child.stdout.write(JSON.stringify(value) + "\n");
  const messages = [], events = [], approvals = [], done = Promise.withResolvers();
  const image = { id: "pic", type: "imageGeneration", status: "completed", result: png };
  const params = { threadId: "thread", turnId: "native", item: image };
  child.stdin.on("data", data => {
    const { id, method, params: request } = JSON.parse(data);
    if (id === 77) approvals.push(JSON.parse(data).result?.decision);
    if (method === "thread/images/read") {
      assert.deepEqual(request, { threadId: "thread", turnId: "native", itemId: "ref", index: 0 });
      reply({ id, result: { result: png } });
    }
    if (id === 1) reply({ id, result: {} });
    if (id === 2) reply({ id, result: { thread: { id: "thread" } } });
    if (id !== 3) return;
    reply({ id, result: { turn: { id: "native" } } });
    for (const patch of [{ turnId: "old" }, { threadId: "other" }, {}, {},
      { item: { ...image, id: "ref", result: undefined, fileId: "file-1" } },
      { item: { ...image, id: "outside", result: "", savedPath: outside } },
      { item: { ...image, id: "bad", result: "ZmFrZQ==", savedPath: outside } },
      { item: { ...image, id: "blocked", status: "failed" } }]) {
      reply({ method: "item/completed", params: { ...params, ...patch } });
    }
    reply({ method: "turn/completed", params: { threadId: "thread",
      turn: { id: "native", status: "completed", items: [image, { ...image, id: "disk", result: "", savedPath }] } } });
    reply({ id: 77, method: "item/commandExecution/requestApproval",
      params: { threadId: "thread", turnId: "native", itemId: "late", command: "echo late" } });
  });
  await startExternalChat({
    sessionId: "s", turnId: "turn", dataDir, agent: "codex", project: dataDir, history: [], options: { access: "auto" },
    user: { id: "u", role: "user", content: "draw" }, current: () => true,
    host: { async call(method, { message }) {
      if (method === "session.getScratchPath") return { path: join(dataDir, "scratch", "s") };
      messages.push(message);
    } },
    emit: ({ event }) => events.push(event), finish: (_, reason) => done.resolve(reason),
  }, run => codexTurn(run, child));
  assert.equal(await done.promise, "completed");
  assert.ok(!approvals.includes("accept"), "No command may run while draining image reads");
  const tools = messages.filter(m => m.toolName === "GenerateImages");
  const results = tools.flatMap(m => m.toolResult.results);
  assert.equal(results.filter(r => r.status === "succeeded").length, 3);
  assert.equal(results.filter(r => r.status === "failed").length, 3);
  assert.equal(new Set(results.filter(r => r.path).map(r => r.path)).size, 3);
  assert.equal(results[0].mimeType, "image/png");
  assert.equal(dirname(results[0].path), join(dataDir, "scratch", "s"));
  assert.equal((await readFile(results[0].path)).toString("base64"), png);
  assert.deepEqual(events.filter(e => e.type === "tool_end").map(e => e.result), tools.map(m => m.toolResult));
  assert.equal(events.find(e => e.type === "tool_start").toolName, "GenerateImages");
  assert.equal(JSON.stringify([events, messages]).includes(png), false);
  assert.equal(JSON.stringify([events, messages]).includes(JSON.stringify(outside)), false);
});

test("Codex assisted chat steers only the current turn and records acknowledged input", async t => {
  t.after(() => externalTurn("steer")?.controller.abort());
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, kill() { this.killed = true; },
  });
  const reply = value => child.stdout.write(JSON.stringify(value) + "\n");
  const ready = Promise.withResolvers(), done = Promise.withResolvers();
  const messages = [];
  child.stdin.on("data", data => {
    const { id, method, params } = JSON.parse(data);
    if (id === 1) reply({ id, result: {} });
    if (id === 2) {
      ready.resolve(params);
      reply({ id, result: { thread: { id: "thread" } } });
    }
    if (id === 3) reply({ id, result: { turn: { id: "native" } } });
    if (method === "turn/steer") {
      assert.equal(params.threadId, "thread");
      assert.equal(params.expectedTurnId, "native");
      reply(params.input[0].text === "retry" ? { id, error: { code: -1 } } : { id, result: { turnId: "native" } });
    }
  });
  await startExternalChat({
    sessionId: "steer", turnId: "pi-turn", agent: "codex", project: "repo", history: [],
    options: { access: "accept-edits" }, user: { id: "u", role: "user", content: "start" },
    host: { call: async (_, { message }) => messages.push(message) },
    current: () => true, emit() {}, finish: (_, reason) => done.resolve(reason),
  }, run => codexTurn(run, child));
  const params = await ready.promise;
  assert.equal(params.approvalsReviewer, "auto_review");
  assert.equal(params.approvalPolicy, "on-request");
  assert.equal(params.sandbox, "read-only");
  await new Promise(resolve => setImmediate(resolve));
  const chat = externalTurn("steer");
  const steer = (id, content) => chat.steer({ id, role: "user", content, steering: true }, content, []);
  await assert.rejects(steer("bad", "retry"));
  await steer("ok", "change direction");
  reply({ method: "item/agentMessage/delta", params: { threadId: "thread", delta: "ok" } });
  reply({ method: "turn/completed", params: { threadId: "thread", turn: { id: "native", status: "completed" } } });
  assert.equal(await done.promise, "completed");
  assert.deepEqual(messages.filter(m => m.steering).map(m => [m.content, m.turnId]), [["change direction", "pi-turn"]]);
  await assert.rejects(steer("late", "late"));
  assert.equal(externalTurn("steer"), undefined);
});

test("Codex requests are limited to the active thread and turn and show the actual change", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, kill() { this.killed = true; },
  });
  const write = m => child.stdout.write(JSON.stringify(m) + "\n");
  const actions = [], answers = [];
  const params = { threadId: "t", turnId: "r", itemId: "i" };
  child.stdin.on("data", data => {
    const request = JSON.parse(data.toString());
    if (request.id === 1) write({ id: 1, result: {} });
    if (request.id === 2) {
      assert.equal(request.params.approvalsReviewer, "user");
      assert.equal(request.params.approvalPolicy, "untrusted");
      assert.equal(request.params.model, "test-model");
      assert.equal(request.params.dynamicTools[0].name, "delegate_task");
      assert.equal(request.params.sandbox, "read-only");
      write({ id: 2, result: { thread: { id: "t" } } });
    }
    if (request.id === 3) {
      assert.deepEqual(request.params.input[1], { type: "image", url: "data:image/png;base64,AQ==" });
      write({ id: 3, result: { turn: { id: "r" } } });
      write({ method: "item/started", params: { ...params, item: { type: "fileChange", id: "i",
        changes: [{ path: "a.ts", kind: { type: "update" }, diff: "+let x" }] } } });
      for (const turnId of ["old", "r"]) write({ id: 20, method: "item/tool/call", params: {
        ...params, turnId, tool: "delegate_task", arguments: { tasks: [{ agent: "pi", task: "Check" }] },
      } });
      write({ id: 21, method: "item/fileChange/requestApproval", params });
      for (const [n, patch] of [{}, { threadId: "other" }, { turnId: "old" }, { additionalPermissions: {} }].entries()) {
        write({ id: 22 + n, method: "item/commandExecution/requestApproval", params: { ...params, command: "npm test", ...patch } });
      }
      write({ method: "turn/completed", params: { threadId: "t", turn: { status: "completed" } } });
    }
    if (request.result?.success) answers.push(request.result.contentItems[0].text);
    else if (request.result) answers.push(request.result.decision);
  });
  await codexTurn({ ...action, project: "repo", controller: new AbortController(), publish() {},
    model: "test-model", images: [{ mimeType: "image/png", data: "AQ==" }],
    delegate: { ...delegateTool(["pi"]), execute: async input => input.tasks[0].task },
    ask: async item => { actions.push(item); return item.kind === "edit"; } }, child);
  assert.deepEqual(actions.map(x => x.description), ["update a.ts", "npm test"]);
  assert.equal(actions[0].preview, "+let x");
  assert.deepEqual(answers, ["Check", "accept", "decline", "decline", "decline", "decline"]);
});

test("independent tasks only notify after successful execution", async () => {
  const completed = [];
  const board = createBoard(async () => "project", async run => {
    if (run.engine === "claude") throw new Error("unavailable");
  }, undefined, engine => completed.push(engine));
  await board.handle(action);
  await board.handle({ ...action, engine: "claude" });
  await new Promise(resolve => setImmediate(resolve));
  board.dispose();
  assert.deepEqual(completed, ["codex"]);
});

test("board restart restores history without replaying interrupted work", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-board-history-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "history.json");
  let calls = 0;
  const open = () => createBoard(async () => "work", async run => {
    calls++;
    run.publish("partial");
    await new Promise(resolve => run.controller.signal.addEventListener("abort", resolve, { once: true }));
  }, file);
  const first = open();
  await first.handle(action);
  first.dispose();
  const next = open();
  const [row] = await next.handle(list);
  assert.equal(row.status, "stopped");
  assert.equal(row.output, "partial");
  assert.equal(calls, 1);
  await next.handle({ kind: "remove", id: row.id });
  next.dispose();
  assert.deepEqual(await open().handle(list), []);
});

const action = { kind: "start", engine: "codex", prompt: "Review this project", editable: false };
const list = { kind: "list" };

test("only native folder selections run, tasks are independent and a stopped task ignores late output", async () => {
  const runs = [];
  const projects = [undefined, "A", "B"];
  const board = createBoard(async () => projects.shift(), async run => {
    runs.push(run);
    run.publish("Working " + run.project);
    await new Promise(resolve => run.controller.signal.addEventListener("abort", resolve, { once: true }));
    run.publish("Too late");
  });
  try {
    await assert.rejects(board.handle({ ...action, engine: "shell" }));
    await assert.rejects(board.handle({ ...action, editable: "true" }));
    await assert.rejects(board.handle({ ...action, prompt: " " }));
    assert.deepEqual(await board.handle(action), []);
    const [a] = await board.handle({ ...action, project: "ignored" });
    const [b] = await board.handle({ ...action, engine: "claude", editable: true });
    assert.deepEqual(runs.map(r => [r.engine, r.project, r.editable]), [["codex", "A", false], ["claude", "B", true]]);
    assert.equal((await board.handle({ kind: "remove", id: a.id })).length, 2);
    await board.handle({ kind: "stop", id: a.id });
    const [live, stopped] = await board.handle(list);
    assert.equal(live.id, b.id);
    assert.equal(live.status, "running");
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.output, "Working A");
    assert.equal((await board.handle({ kind: "remove", id: a.id })).length, 1);
  } finally {
    board.dispose();
  }
  assert.ok(runs.every(run => run.controller.signal.aborted));
  await assert.rejects(board.handle(list));
});

test("Codex app-server negotiates a read-only task and ignores unrelated thread output", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, kill() { this.killed = true; },
  });
  const send = msg => child.stdout.write(JSON.stringify(msg) + "\n");
  const requests = [];
  child.stdin.on("data", data => {
    const request = JSON.parse(data.toString());
    requests.push(request);
    if (request.id === 1) send({ id: 1, result: {} });
    if (request.id === 2) send({ id: 2, result: { thread: { id: "mine" } } });
    if (request.id === 3) {
      send({ id: 42, method: "item/commandExecution/requestApproval" });
      for (const threadId of ["other", "mine"]) {
        send({ method: "item/agentMessage/delta", params: { threadId, delta: threadId } });
      }
      send({ method: "turn/completed", params: { threadId: "mine", turn: { status: "completed" } } });
    }
  });
  const output = [];
  await codexTurn({ ...action, project: "selected", controller: new AbortController(), publish: text => output.push(text) }, child);
  assert.deepEqual(requests.slice(0, 4).map(r => r.method), ["initialize", "initialized", "thread/start", "turn/start"]);
  assert.equal(requests[2].params.sandbox, "read-only");
  assert.equal(requests[3].params.input[0].text, action.prompt);
  assert.ok(requests[4].error);
  assert.deepEqual(output, ["mine"]);
  assert.equal(child.killed, true);
});

test("operator filters PI work, opens a session and starts and stops an independent task", {
  timeout: 90000,
  skip: process.platform === "linux" && !process.env.DISPLAY,
}, async t => {
  const root = repositoryRoot();
  const appDir = join(root, "apps/desktop");
  const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
  const dir = await mkdtemp(join(tmpdir(), "pi-board-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const contents = `
    import { createRoot } from "react-dom/client";
    import i18n from "i18next";
    import { initReactI18next } from "react-i18next";
    import { boardEn } from "./src/locales/board";
    import AgentBoard from "./src/features/agent-board/AgentBoard";
    import { useComposerAutocomplete } from "./src/hooks/use-composer-autocomplete";
    import { GeneratedImages } from "./src/features/chat/transcript/GeneratedImages";
    import { ComposerPermissionPicker } from "./src/features/chat/composer/ComposerPermissionPicker";
    import { PermissionCard } from "./src/components/PermissionCard";
    import { AssistantThreads } from "./src/features/agent-board/AssistantThreads";
    import { SessionAgents, useAssistantHints } from "./src/features/agent-board/AgentControls";
    import { savedAgent } from "./src/features/agent-board/preference";
    import { useAppStore } from "./src/stores/app-store";
    import "./src/styles/tokens.css";
    import "./src/styles/base.css";
    import "./src/styles/ui-kit.css";
    await i18n.use(initReactI18next).init({ lng:"en", resources:{en:{board:boardEn}} });
    let tasks = [], selected, closed = false;
    window.piDesktop = { platform:"win32", invoke: async (channel, action) => {
      if(channel === "pi-desktop/fs/readImageDataUrl" && action.sessionId === "chat" && action.ref === "generated.png")
        return {ok:true,data:{kind:"image",dataUrl:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9mQAAAAASUVORK5CYII="}};
      if(channel === "pi-desktop/agent-setup") {
        if(action.kind==="detect" && !window.retried) {
          window.retried=true;
          return {ok:false,error:{message:"setup unavailable"}};
        }
        if(action.kind==="install") window.installed=true;
        if(action.kind==="login") window.signedIn=true;
        return {ok:true,data:{codex:{source:window.installed?"managed":"absent",auth:window.signedIn?"ready":"signedOut"},claude:{source:"bundled",auth:"ready"}}};
      }
      if(channel !== "pi-desktop/agent-board") throw Error(channel);
      if(action.kind === "start") tasks = [{...action, project:"Folder", id:"native", status:"running", output:"Checking"}];
      if(action.kind === "stop") tasks = [{...tasks[0],status:"stopped"}];
      return {ok:true,data:tasks};
    }};
    useAppStore.setState({
      activeSessionId:"chat", sessions:[{id:"chat",mode:"agent",title:"Current"},{id:"a",title:"Review UI"},{id:"b",title:"Monitor tests"},{id:"c",title:"Hidden",scheduledRun:true}],
      runningSessions:{a:true,b:true},pendingPermissions:{a:[{}]},
      agentStatuses:{b:{activity:{phase:"waiting-subagents",subagentCount:1,agents:[{name:"Explorer"}]}}},
      selectSession: async id => { selected=id; }
    });
    function Suggestions({assistant, value}) {
      const assistantHints = useAssistantHints(assistant);
      window.ac = useComposerAutocomplete({ value, cursor:value.length, composing:false, enabled:true,
        agentMode:"agent", agentsEnabled:true, external:assistant!=="pi", assistantHints });
      return null;
    }
    const root = createRoot(document.getElementById("root"));
    root.render(<SessionAgents/>);
    const q = selector => document.querySelector(selector);
    const button = title => [...document.querySelectorAll("button")].find(el=>el.textContent===title);
    async function until(condition) {
      for(let i=0;i<100;i++) {
        if(condition()) return;
        await new Promise(resolve=>setTimeout(resolve,0));
      }
      throw Error(condition.toString() + " " + q("[role=dialog]")?.textContent);
    }
    function input(el,value) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,value);
      el.dispatchEvent(new Event("input",{bubbles:true}));
    }
    window.probe = async () => {
      await until(()=>q(".session-assistant")?.textContent==="PI");
      q(".session-assistant").click();
      await until(()=>button(boardEn.refresh));
      if(q(".assistant-dialog").textContent.includes(boardEn.detect)) throw Error("Still checking after failure");
      button(boardEn.refresh).click();
      await until(()=>button(boardEn.install));
      const option=id=>q('[data-assistant="'+id+'"] button');
      if(document.querySelectorAll(".assistant-option").length!==3 || !option("codex").disabled) throw Error("Unexpected options");
      button(boardEn.install).click();
      await until(()=>button(boardEn.login));
      button(boardEn.login).click();
      await until(()=>window.signedIn && !option("codex").disabled);
      for(const choice of ["codex","claude","pi"]){
        if(!option(choice)) q(".session-assistant").click();
        await until(()=>option(choice) && !option(choice).disabled);
        option(choice).click();
        await until(()=>!q(".assistant-dialog") && savedAgent("chat")===choice && savedAgent("other")==="pi");
      }
      for(const [assistant,name] of [["pi","codex"],["claude","pi"]]){
        root.render(<Suggestions assistant={assistant} value={"@"+name}/>);
        await until(()=>window.ac?.items.some(item=>item.agent?.name===name));
        const completion=window.ac.accept(window.ac.items.findIndex(item=>item.agent?.name===name));
        if(completion.value!=="@"+name+" " || completion.mention || savedAgent("chat")!=="pi") throw Error("Unexpected assistant reference");
      }
      useAppStore.setState({sessions:[...useAppStore.getState().sessions,
        {id:"sub",title:"Inspect changes",assistantLink:{parentId:"chat",agent:"codex",status:"running"}}],
        pendingPermissions:{a:[{}],sub:[{}]}});
      root.render(<AssistantThreads sessionId="chat"/>);
      await until(()=>q(".assistant-threads"));
      if(q(".assistant-threads").open || !q(".assistant-threads summary").textContent.includes("Needs input")) throw Error("Collapsed pending state");
      q(".assistant-threads summary").click();
      q(".assistant-threads button").click();
      await until(()=>selected==="sub");
      root.render(<AssistantThreads sessionId="sub"/>);
      await until(()=>q(".assistant-return button"));
      q(".assistant-return button").click();
      await until(()=>selected==="chat");
      let decision;
      useAppStore.setState({resolvePermission: async (id, requestId, value)=>{decision=value}});
      const card = {sessionId:"chat", toolName:"PI · Delegate", argsPreview:{}, risk:"high"};
      root.render(<PermissionCard permission={{...card,requestId:"external:delegate:local"}}/>);
      await until(()=>button(boardEn.allowDelegation));
      button(boardEn.allowDelegation).click();
      await until(()=>decision==="allow-session");
      root.render(<PermissionCard key="command" permission={{...card,toolName:"Codex · Shell",requestId:"external:once"}}/>);
      await until(()=>q(".permission-card") && !button(boardEn.allowDelegation));
      root.render(<AgentBoard onClose={()=>closed=true}/>);
      await until(()=>button("Review UI"));
      if(!q('[aria-label="Needs input"]').textContent.includes("Current")) throw Error("Child approval missing from parent card");
      if(button("Hidden") || !q('[aria-label="Needs input"]').textContent.includes("Review UI")
        || !q('[aria-label="Running"]').textContent.includes("Explorer")) throw Error("Task grouping");
      input(q("header input"),"Monitor");
      await until(()=>!button("Review UI") && button("Monitor tests"));
      input(q("form input:not([type=checkbox])"),"Check new changes");
      q('form [aria-haspopup="listbox"]').click();
      await until(()=>q('[role="option"][aria-selected="true"]'));
      [...document.querySelectorAll('[role="option"]')].find(el=>el.textContent==="Claude Code").click();
      await until(()=>q('form [aria-haspopup="listbox"]').textContent.includes("Claude Code"));
      await until(()=>!button(boardEn.start).disabled);
      button(boardEn.start).click();
      await until(()=>button("Stop") && !button("Stop").disabled);
      q("summary").click();
      await until(()=>q("details[open] pre")?.innerText==="Checking");
      if(tasks[0].engine!=="claude" || tasks[0].editable) throw Error("Unexpected engine or authority");
      button("Stop").click();
      await until(()=>button("Dismiss"));
      button("Review UI").click();
      await until(()=>closed);
      for (const [agent, expected] of [["pi", "Bash"], ["claude", "Claude"], ["codex", "Codex"]]) {
        root.render(<ComposerPermissionPicker t={i18n.t} mode="agent" chatAgent={agent}
          composerPermissionMode="accept-edits" permissionOpen={true} controlsBlocked={false}
          setPermissionOpen={()=>{}} onCloseOtherMenus={()=>{}} onSelect={()=>{}}/>);
        await until(()=>q('.chat-access-menu [aria-checked="true"]')?.textContent.includes(expected));
      }
      root.render(<GeneratedImages message={{toolName:"GenerateImages", toolResult:{kind:"generated-images",
        results:[{status:"succeeded",path:"generated.png",mimeType:"image/png"}]}}}/>);
      await until(()=>q(".generated-image-preview img")?.naturalWidth === 1);
      if(!q(".generated-image-actions a[download]")) throw Error("Missing generated image download");
      return selected;
    };
  `;
  await build({
    loader: { ".woff2":"file", ".woff":"file", ".ttf":"file" },
    stdin: {contents, loader:"tsx", resolveDir:appDir}, outfile:join(dir,"app.js"),
    bundle:true, platform:"browser", format:"esm", jsx:"automatic",
    define:{"process.env.NODE_ENV":'"production"', "import.meta.env.DEV":"false"},
  });
  await writeFile(join(dir,"index.html"), '<link rel="stylesheet" href="app.css"><div id="root"></div><script type="module" src="app.js"></script>');
  await writeFile(join(dir,"main.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { join } = require("node:path");
    app.setPath("userData",join(__dirname,"profile"));
    app.whenReady().then(async()=>{
      const win=new BrowserWindow({show:false,width:1100,height:750,webPreferences:{backgroundThrottling:false}});
      win.webContents.on("console-message", e=>console.error(e.message));
      win.webContents.on("render-process-gone",(_event,d)=>{console.error(d.reason);app.exit(1)});
      win.webContents.on("unresponsive",()=>app.exit(1));
      await win.loadFile(join(__dirname,"index.html"));
      const id=await win.webContents.executeJavaScript("window.probe().catch(error => String(error) + error.stack)");
      if (id !== "a") console.error(id);
      app.exit(id==="a" ? 0 : 1);
    }).catch(err=>{console.error(err);app.exit(1)});
  `);
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(resolveElectronBinary(root).electronBinary,[join(dir,"main.cjs")],{env,signal:t.signal});
  let log = "";
  child.stdout.on("data", data => {log += data});
  child.stderr.on("data", data => {log += data});
  const [code] = await once(child,"close");
  assert.equal(code,0,log.slice(-1800));
});
