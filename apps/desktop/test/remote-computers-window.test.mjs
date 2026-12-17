import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");

test("remote computers opens an isolated dashboard once and closes it on quit", {
  timeout: 60000, skip: process.platform === "linux" && !process.env.DISPLAY,
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), "pi-remote-window-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const entry = join(temp, "main.cjs");
  await build({
    stdin: { resolveDir: join(root, "apps/desktop"), contents: `
      import assert from "node:assert/strict";
      import { app, BrowserWindow, session } from "electron";
      import { registerRemoteComputersWindow } from "./electron/main/mixai/remote-computers-window";
      import { runConfirmedQuitTeardown } from "./electron/main/bootstrap/confirmed-quit";

      app.setPath("userData", __dirname);
      app.whenReady().then(async () => {
        let open;
        const main = {};
        registerRemoteComputersWindow({
          assertMainWindowSender(event) { assert.equal(event, main); },
          handleWithEvent(channel, fn) {
            assert.equal(channel, "pi-desktop/remote-computers/open");
            open = fn;
          },
        });
        await assert.rejects(open({}));
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        const isolated = session.fromPartition("pi-remote-computers");
        const requests = [];
        isolated.protocol.handle("https", request => {
          requests.push(request.url);
          return new Response("<title>Devices</title><input>", { headers: { "content-type": "text/html" } });
        });
        await open(main, "https://untrusted.invalid");
        const [win] = BrowserWindow.getAllWindows();
        const page = win.webContents;
        assert.equal(page.session, isolated);
        assert.notEqual(page.session, session.defaultSession);
        assert.equal(await page.executeJavaScript("typeof window.piDesktop + ':' + typeof require"), "undefined:undefined");
        await page.executeJavaScript("document.querySelector('input').value = 'draft'");
        await open(main);
        assert.equal(BrowserWindow.getAllWindows().length, 1);
        assert.equal(await page.executeJavaScript("document.querySelector('input').value"), "draft");
        assert.equal(await page.executeJavaScript("window.open('https://untrusted.invalid') === null"), true);
        const prevented = new Promise(resolve => page.once("will-navigate", e => resolve(e.defaultPrevented)));
        await page.executeJavaScript("location.href = 'https://imixai.xyz.untrusted.invalid/'");
        assert.equal(await prevented, true);
        assert.deepEqual(requests.filter(url => !url.endsWith("/favicon.ico")), ["https://imixai.xyz/remote-computers"]);
        runConfirmedQuitTeardown({ app() {} });
        assert.equal(win.isDestroyed(), true);
        await open(main);
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        app.exit(0);
      }).catch(error => { console.error(error); app.exit(1); });
    ` },
    bundle: true, platform: "node", format: "cjs", external: ["electron"], outfile: entry,
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(resolveElectronBinary(root).electronBinary, [entry], { env, signal: t.signal, windowsHide: true });
  let output = "";
  child.stderr.on("data", data => { output += data; });
  child.stdout.on("data", data => { output += data; });
  const [code] = await once(child, "close");
  assert.equal(code, 0, output.slice(-3000));
});
