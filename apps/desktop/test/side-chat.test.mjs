import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire, register } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { registerReadOnlyIpc } = await import("../electron/main/ipc/read-only-ipc.ts");

test("read-only completion uses only the host session model, cancels independently and rejects invalid requests", async () => {
  const event = { sender: new EventEmitter() };
  const request = { sessionId: "parent", id: "one", system: "Review", prompt: "Diff" };
  const host = { async call(method, params) {
    if (method === "session.get") return { session: { id: params.id, modelId: "bound" } };
    if (method === "settings.get") return {};
    throw Error("Unexpected host mutation");
  } };
  let handle;
  let started;
  const running = new Promise(resolve => { started = resolve; });
  registerReadOnlyIpc({
    assertMainWindowSender(sender) { if (sender !== event) throw Error("Untrusted"); },
    handleWithEvent(channel, callback) {
      assert.equal(channel, "pi-desktop/agent/readOnly");
      handle = callback;
    },
  }, () => host, async session => ({ provider: { modelId: session.modelId } }), {},
  async (provider, context, level, options) => {
    assert.equal(provider.modelId, "bound");
    assert.equal(level, "off");
    assert.deepEqual(context.tools, []);
    assert.notEqual(options.sessionId, "parent");
    if (context.messages[0].content === "wait") {
      started();
      await once(options.signal, "abort");
    }
    return { text: "result" };
  });
  await assert.rejects(handle({}, request), /Untrusted/);
  await assert.rejects(handle(event, { ...request, sessionId: "remote:a" }), /Invalid/);
  await assert.rejects(handle(event, { ...request, prompt: "x".repeat(100000) }), /Invalid/);
  assert.equal(await handle(event, request), "result");
  const job = handle(event, { ...request, prompt: "wait" });
  await running;
  await assert.rejects(handle(event, request), /busy/);
  await handle(event, { cancelId: request.id });
  await assert.rejects(job, /cancelled/);
  assert.equal(event.sender.listenerCount("destroyed"), 0);
});

test("selection opens a side thread, preserves a running parent and returns a reply to its draft", {
  timeout: 180000, skip: process.platform === "linux" && !process.env.DISPLAY,
}, async t => {
  const root = repositoryRoot();
  const { appDir, electronBinary } = resolveElectronBinary(root);
  const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
  const dir = await mkdtemp(join(appDir, ".side-chat-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const contents = `
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import i18n from "i18next";
    import { initReactI18next } from "react-i18next";
    import { SideChat } from "./src/features/chat/SideChat";
    import { TranscriptMenuProvider, useTranscriptMenu } from "./src/features/chat/transcript/TranscriptMenu";
    import { composerDraftBridge } from "./src/features/chat/composer/plugins/draft-bridge";
    import { useAppStore } from "./src/stores/app-store";
    await i18n.use(initReactI18next).init({ lng: "en", resources: {} });
    const prompts = [];
    let resolveLast, cancelled;
    window.piDesktop = { async invoke(channel, input) {
      if (channel !== "pi-desktop/agent/readOnly") throw Error("Unexpected call: " + channel);
      if (input.cancelId) { cancelled = true; return { ok: true }; }
      prompts.push(JSON.parse(input.prompt));
      if (prompts.length === 3) return new Promise(resolve => resolveLast = resolve);
      return { ok: true, data: "reply" + prompts.length };
    }};
    const main = [{ role: "user", content: "Question" }, { role: "assistant", content: "Excerpt", thinking: "secret" },
      { role: "tool", content: "secret" }, { role: "assistant", parentToolCallId: "child", content: "secret" }];
    useAppStore.setState({ activeSessionId: "a", sessions: [{ id: "a" }, { id: "b" }], messages: main, isRunning: true });
    let draft = "existing";
    composerDraftBridge.register({
      read: () => ({ sessionId: "a", draftKey: "a", text: draft, references: [] }),
      write: text => draft = text,
    });
    function Bubble() {
      const open = useTranscriptMenu();
      return <div className="message-bubble" onContextMenu={e => open(e, { items: [{ id:"copy", label:"Copy" }] })}>Excerpt</div>;
    }
    const view = createRoot(document.getElementById("root"));
    flushSync(() => view.render(<><SideChat/><TranscriptMenuProvider sessionId="a"><Bubble/></TranscriptMenuProvider></>));
    const q = s => document.querySelector(s);
    const waitFor = async check => {
      for (let i = 0; i < 120; i++) { if (check()) return; await new Promise(requestAnimationFrame); }
      throw Error("Missing " + check + " in " + document.body.innerText);
    };
    const ask = text => {
      const input = q("textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,text);
      flushSync(() => input.dispatchEvent(new Event("input", {bubbles:true})));
      q("form button[type=submit]").click();
    };
    window.probe = async () => {
      const bubble = q(".message-bubble");
      getSelection().selectAllChildren(bubble);
      bubble.dispatchEvent(new MouseEvent("contextmenu", {bubbles:true, cancelable:true}));
      const menu = () => [...document.querySelectorAll('[role="menuitem"]')].find(item=>item.textContent.includes("chat.sideAsk"));
      await waitFor(menu);
      menu().click();
      await waitFor(() => q("blockquote")?.textContent === "Excerpt");
      ask("Why?");
      await waitFor(() => q("article")?.textContent.includes("reply1"));
      ask("Explain");
      await waitFor(() => document.querySelectorAll("article").length === 2);
      if (prompts[0].excerpt !== "Excerpt" || prompts[0].recent[0].text !== "Question" ||
          prompts[1].earlier[0].answer !== "reply1" || JSON.stringify(prompts).includes("secret")) throw Error("Incorrect history");
      q("article:last-child button").click();
      await waitFor(() => !q("textarea"));
      if (draft !== "existing\\n\\nreply2" || !useAppStore.getState().isRunning || main !== useAppStore.getState().messages) throw Error("Parent changed");
      q('[aria-label="chat.sideTitle"]').click();
      await waitFor(() => q("textarea"));
      ask("Last");
      await waitFor(() => resolveLast);
      useAppStore.setState({ activeSessionId: "b" });
      await waitFor(() => cancelled && !q("textarea"));
      resolveLast({ ok: true, data: "late" });
      q('[aria-label="chat.sideTitle"]').click();
      await waitFor(() => q("textarea"));
      if (q("article") || draft.includes("late")) throw Error("Late reply escaped");
      return true;
    };
  `;
  await build({
    stdin: { contents, loader: "tsx", resolveDir: appDir }, outfile: join(dir, "app.js"),
    loader: { ".woff2": "file", ".woff": "file", ".ttf": "file" },
    bundle: true, platform: "browser", format: "esm", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
  });
  await writeFile(join(dir, "index.html"), '<link rel="stylesheet" href="app.css"><div id="root"></div><script type="module" src="app.js"></script>');
  await writeFile(join(dir, "main.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { join } = require("node:path");
    app.setPath("userData", join(__dirname, "profile"));
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
      win.webContents.on("console-message", e => console.error(e.message));
      await win.loadFile(join(__dirname, "index.html"));
      const result = await win.webContents.executeJavaScript("window.probe().catch(error => String(error) + error.stack)");
      if (result !== true) console.error(result);
      app.exit(result === true ? 0 : 1);
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronBinary, [join(dir, "main.cjs")], { env, signal: t.signal, windowsHide: true });
  let log = "";
  child.stderr.on("data", data => { log += data; });
  const [code] = await once(child, "close");
  assert.equal(code, 0, log.slice(-1600));
});
