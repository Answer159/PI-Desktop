import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("Voice settings render Live Voice only and preserve legacy settings", async (t) => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "http://localhost" },
      addEventListener() {},
      removeEventListener() {},
      piDesktop: {
        on: () => () => undefined,
        invoke: async () => ({ ok: true, data: { voice: { enabled: true } } }),
      },
    },
  });
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else delete globalThis.window;
  });

  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());

  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { VoiceSettingsSection } = await server.ssrLoadModule(
    "/src/features/settings/voice/VoiceSettingsSection.tsx",
  );
  let savedPatch;
  const html = renderToStaticMarkup(
    React.createElement(VoiceSettingsSection, {
      t: (key) => key,
      settings: {
        voice: {
          enabled: true,
          deviceId: "legacy-microphone",
          languages: ["zh"],
          chineseVariant: "simplified",
          modelId: "legacy-transcription-model",
        },
        liveVoice: { enabled: false, bindings: [] },
      },
      saveSettings: async (patch) => {
        savedPatch = patch;
      },
    }),
  );

  assert.match(html, /liveVoice\.title/);
  assert.match(html, /liveVoice\.enable/);
  for (const legacyLabel of [
    "settings.voiceEnable",
    "settings.voiceMicrophone",
    "settings.voiceLanguages",
    "settings.voiceChineseVariant",
    "settings.voiceModel",
    "legacy-microphone",
    "legacy-transcription-model",
  ]) {
    assert.equal(html.includes(legacyLabel), false, `legacy UI leaked: ${legacyLabel}`);
  }
  assert.equal(savedPatch, undefined);
});

test("local dictation requests consent, inserts once, and cancels across drafts", {
  timeout: 90_000,
  skip: process.platform === "linux" && !process.env.DISPLAY,
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), "pi-dictation-"));
  t.after(() => rm(temp, {recursive:true, force:true}));
  const root = repositoryRoot();
  const appDir = join(root, "apps/desktop");
  const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
  await build({
    stdin: { contents: String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { IPC } from "@pi-desktop/shared";
import { DictationControl } from "./src/features/voice/DictationControl";
import { useVoiceInput } from "./src/features/voice/useVoiceInput";
import { dictationZh as labels } from "./src/locales/dictation";
const listeners = new Map();
let downloaded = false, starts = 0, cancels = 0, key = "first", transcript = "", late;
window.piDesktop = {
  on(name, cb) { listeners.set(name, cb); return () => listeners.delete(name); },
  async invoke(name, options) {
    const ok = data => ({ ok: true, data });
    switch (name) {
      case IPC.invoke.voiceGetModels: return ok(downloaded ? [{ info: { id: "whisper-small-q5" }, status: "downloaded" }] : []);
      case IPC.invoke.voiceDownloadModel: downloaded = true; return ok();
      case IPC.invoke.voiceRequestPermission: return ok(true);
      case IPC.invoke.voiceStart:
        if (!downloaded || options.languages[0] !== "zh") throw Error("unexpected start");
        starts++;
        return ok();
      case IPC.invoke.voiceStop:
        if (starts === 2) return new Promise(resolve => late = () => resolve(ok({text:"stale"})));
        return ok({ text: "  会议记录  " });
      case IPC.invoke.voiceCancel: cancels++; return ok();
      default: throw Error(name);
    }
  },
};
await i18n.use(initReactI18next).init({lng:"zh-CN",resources:{"zh-CN":{dictation:labels}}});
const root = createRoot(document.getElementById("root"));
function Fixture({id}) {
  const voice = useVoiceInput({ enabled:true, draftKey:id, onTranscriptionComplete:text => {transcript += text;} });
  return <DictationControl voice={voice}/>;
}
const render = id => root.render(<Fixture id={id}/>);
render(key);
const button = label => Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === label || b.textContent.trim() === label);
async function wait(fn, label) {
  const end = Date.now()+8000;
  while (!fn()) {
    if (Date.now()>end) throw Error(label + " " + document.body.innerText);
    await new Promise(requestAnimationFrame);
  }
}
async function click(label) {
  await wait(() => button(label), label);
  button(label).click();
  await new Promise(requestAnimationFrame);
}
window.probe = async () => {
  await click(labels.start);
  await click(labels.download);
  await wait(() => downloaded && !document.querySelector('[role="dialog"]'), "download completed");
  if (starts) throw Error("download activated microphone");
  await click(labels.start);
  await click(labels.stop);
  await wait(() => transcript === "会议记录", "transcript appended once");
  await click(labels.start);
  await click(labels.stop);
  await wait(() => late, "second transcript pending");
  render("second");
  await wait(() => cancels === 1, "discard after switching");
  late();
  await click(labels.start);
  await wait(() => button(labels.stop), "listening again");
  window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}));
  await wait(() => cancels === 2 && button(labels.start), "escape cancels");
  root.unmount();
  return { transcript, starts, cancels, subscriptions:listeners.size };
};
`, resolveDir: appDir, loader: "tsx" },
    bundle: true, format: "esm", jsx: "automatic", platform: "browser",
    outfile: join(temp, "ui.js"),
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
    alias: Object.fromEntries(["react","react-dom","react-i18next","i18next"].map(name => [name,join(appDir,"node_modules",name)])),
  });
  await writeFile(join(temp,"index.html"), '<div id="root"></div><script type="module" src="ui.js"></script>');
  await writeFile(join(temp,"main.cjs"), `
const { app, BrowserWindow } = require("electron");
app.disableHardwareAcceleration();
app.setPath("userData", require("node:path").join(__dirname,"profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
  win.webContents.on("console-message", event => { if(event.level==="error")console.error(event.message); });
  await win.loadFile(require("node:path").join(__dirname,"index.html"));
  console.log("VOICE_RESULT "+ JSON.stringify(await win.webContents.executeJavaScript("window.probe()")));
  app.exit(0);
}).catch(err=>{console.error(err);app.exit(1)});
`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(resolveElectronBinary(root).electronBinary, [join(temp,"main.cjs")], {env, signal:t.signal});
  let output = "";
  child.stdout.on("data", data => {output += data;});
  child.stderr.on("data", data => {output += data;});
  const [code] = await once(child, "close");
  assert.equal(code, 0, output.slice(-1200));
  const line = output.split(/\r?\n/).find(row => row.startsWith("VOICE_RESULT "));
  assert.ok(line);
  assert.deepEqual(JSON.parse(line.slice(13)), { transcript: "会议记录", starts: 3, cancels: 2, subscriptions: 0 });
});
