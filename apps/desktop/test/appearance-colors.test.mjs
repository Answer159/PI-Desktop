import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";
import { presets, validPalette } from "../src/features/settings/palette.ts";

test("built-in palettes are readable and storage cannot inject CSS or invisible text", () => {
  for (const mode of ["light", "dark"]) {
    for (const colors of Object.values(presets(mode))) assert.ok(validPalette(mode, colors));
    const colors = presets(mode).default;
    assert.ok(!validPalette(mode, { ...colors, foreground: colors.background }));
    assert.ok(!validPalette(mode, { ...colors, accent: "url(file:///example)" }));
    assert.ok(!validPalette(mode, null));
  }
});

test("change scheme, customize a preset, reload and reset in the desktop renderer", {
  timeout: 60000, skip: process.platform === "linux" && !process.env.DISPLAY,
}, async t => {
  const root = repositoryRoot();
  const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
  const dir = await mkdtemp(join(tmpdir(), "pi-colors-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const contents = `
    import { createRoot } from "react-dom/client";
    import { useState, useLayoutEffect } from "react";
    import i18n from "i18next";
    import { initReactI18next } from "react-i18next";
    import { appearanceEn } from "./src/locales/appearance";
    import { ColorSettings } from "./src/features/settings/ColorSettings";
    import { applyPalette, usePalettes } from "./src/features/settings/palette";
    import "./src/styles/tokens.css";
    import "./src/styles/ui-kit.css";
    import "./src/styles/settings.css";
    await i18n.use(initReactI18next).init({ lng:"en", resources:{en:{appearance:appearanceEn}} });
    function View() {
      const [theme,setTheme] = useState(location.search ? "dark" : "light");
      const colors = usePalettes(state => state.colors);
      useLayoutEffect(() => {
        document.documentElement.dataset.theme = theme;
        applyPalette(document.documentElement, colors[theme]);
      }, [theme, colors]);
      return <ColorSettings theme={theme} saveSettings={async patch=>setTheme(patch.theme)}/>;
    }
    createRoot(document.getElementById("root")).render(<View/>);
    const q = selector => document.querySelector(selector);
    async function until(check) {
      for(let i=0;i<100;i++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      throw Error(check.toString() + document.body.innerText);
    }
    const accent = () => getComputedStyle(document.documentElement).getPropertyValue("--ds-accent").trim();
    window.probe = async () => {
      await until(()=>q(".color-modes"));
      if (location.search) {
        await until(()=>accent()==="#c8aaff");
        q(".palette-actions .btn").click();
        await until(()=>!q("[data-custom-colors]"));
        return;
      }
      q('[data-mode="dark"]').click();
      await until(()=>q('[data-theme="dark"]'));
      q(".palette-actions [aria-haspopup]").click();
      await until(()=>q('[role=option]'));
      [...document.querySelectorAll('[role=option]')].find(el=>el.textContent==="Monokai").click();
      await until(()=>accent()==="#a6e22e");
      const field = q('input[aria-label="Accent"]');
      function change(value) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,value);
        field.dispatchEvent(new Event("input",{bubbles:true}));
      }
      change("#272822");
      await until(()=>q('[role=alert]') && accent()==="#a6e22e");
      const hex = q('input[aria-label="Accent hex value"]');
      hex.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(hex,"C8AAFF");
      hex.dispatchEvent(new Event("input",{bubbles:true}));
      await until(()=>hex.value==="C8AAFF");
      hex.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
      await until(()=>accent()==="#c8aaff");
      q('[data-mode="light"]').click();
      await until(()=>!q('[data-custom-colors]'));
    };
  `;
  await build({
    stdin: { contents, loader:"tsx", resolveDir:join(root, "apps/desktop") },
    outfile:join(dir,"app.js"), bundle:true, platform:"browser", format:"esm", jsx:"automatic",
    define:{"process.env.NODE_ENV":'"production"', "import.meta.env.DEV":"false"},
  });
  await writeFile(join(dir,"index.html"), '<link rel="stylesheet" href="app.css"><div id="root"></div><script type="module" src="app.js"></script>');
  await writeFile(join(dir,"main.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { join } = require("node:path");
    app.setPath("userData",join(__dirname,"profile"));
    app.whenReady().then(async()=>{
      const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
      win.webContents.on("console-message", e=>console.error(e.message));
      for (const search of ["", "reload"]) {
        await win.loadFile(join(__dirname,"index.html"), {search});
        await win.webContents.executeJavaScript("window.probe()");
      }
      app.exit(0);
    }).catch(err=>{console.error(err);app.exit(1)});
  `);
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(resolveElectronBinary(root).electronBinary,[join(dir,"main.cjs")],{env, signal:t.signal});
  let log = "";
  child.stderr.on("data", data => {log += data});
  t.signal.addEventListener("abort", () => { if (child.exitCode === null) t.diagnostic(log.slice(-1800)); });
  const [code] = await once(child,"close");
  assert.equal(code,0,log.slice(-1800));
});
