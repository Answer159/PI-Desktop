// Isolated Desktop, real Host and Agent Runtime, and a loopback MixAI fixture.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveElectronBinary } from "./e2e/boot.mjs";
import { Host, resolveHostBinary } from "./e2e/host.mjs";
import { waitFor } from "./e2e/wait.mjs";

const { appDir, electronBinary } = resolveElectronBinary();
const hostBinary = resolveHostBinary();
const root = realpathSync(mkdtempSync(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "pi-mixai-e2e-")));
const dataDir = join(root, "data");
const project = join(root, "project");
mkdirSync(project);
const host = new Host(hostBinary, dataDir);
await host.start();
await host.call("workspace.set", { path: project });
await host.call("settings.set", {
  language: "zh-CN",
  defaultMode: "agent",
  defaultPermissionMode: "auto",
  onboardingDismissed: true,
  startupAnimation: { enabled: false },
});
await host.stop();

const model = "mixai-chat-fixture";
const groupOrder = ["oai", "ccmax"];
const user = { id: 71, username: "chat-fixture" };
const legacyToken = { id: 80, name: "PI-Desktop MixAI", group: "", status: 1, expired_time: -1, unlimited_quota: true };
const externalUrls = [];
const requests = [];
const faults = [];
const tokens = new Map();
const routedGroups = [];
let replies = 0;
let loggedOut = false;
const reply = (res, data, headers = {}) => {
  res.writeHead(200, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(data));
};
const ok = (res, data, headers) => reply(res, { success: true, data }, headers);
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://fixture");
  requests.push(`${req.method} ${pathname}`);
  try {
    if (pathname === "/os/open-external") {
      externalUrls.push(await readBody(req));
      return reply(res, {});
    }
    if (pathname === "/api.json") return reply(res, {});
    if (pathname === "/api/user/login") {
      assert.deepEqual(JSON.parse(await readBody(req)), { username: user.username, password: "fixture-password" });
      return ok(res, {
        user, session: { sid: "fixture-sid" }, access_token: "fixture-access", token_type: "Bearer",
        access_expires_at: Math.floor(Date.now() / 1000) + 3600,
      }, { "set-cookie": "new_api_refresh=fixture-refresh; Path=/api/user/auth; Secure; HttpOnly" });
    }
    if (pathname === "/api/user/auth/logout") {
      assert.equal(req.headers["x-auth-session"], "fixture-sid");
      assert.equal(req.headers.cookie, "new_api_refresh=fixture-refresh");
      loggedOut = true;
      return ok(res, {});
    }
    assert.equal(req.headers.cookie, undefined);
    if (pathname.startsWith("/v1/")) {
      const auth = [...tokens.values()].find(({ id }) => req.headers.authorization === `Bearer sk-fixture-${id}`);
      assert.ok(auth, "inference uses a dedicated group token");
      if (pathname === "/v1/models") return reply(res, { object: "list", data: [
        { id: model, supported_endpoint_types: ["openai"] },
        { id: "image-only-fixture", supported_endpoint_types: ["image-generation"] },
      ] });
      assert.equal(pathname, "/v1/chat/completions");
      const payload = JSON.parse(await readBody(req));
      assert.equal(payload.model, model);
      routedGroups.push(auth.group);
      assert.equal(payload.stream, true);
      const base = { id: `fixture-${++replies}`, object: "chat.completion.chunk", model, created: 1800000000 };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const content of ["MixAI fixture reply ", String(replies)]) {
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      return res.end("data: [DONE]\n\n");
    }
    assert.equal(req.headers.authorization, "Bearer fixture-access");
    if (pathname === "/api/user/self") return ok(res, user);
    if (pathname === "/api/user/self/groups") {
      return ok(res, Object.fromEntries(groupOrder.map((group) => [group, { ratio: 1, desc: group }])));
    }
    if (pathname === "/api/token/" && req.method === "GET") {
      const items = [legacyToken, ...tokens.values()];
      return ok(res, { items, total: items.length });
    }
    if (pathname === "/api/token/" && req.method === "POST") {
      const payload = JSON.parse(await readBody(req));
      assert.equal(payload.name, "PI-Desktop MixAI");
      assert.equal(payload.group, groupOrder[tokens.size]);
      const id = 81 + tokens.size;
      tokens.set(id, { ...payload, id, key: "****", status: 1 });
      return ok(res, undefined);
    }
    const [, tokenId, keyPath] = /^\/api\/token\/(\d+)(\/key)?$/.exec(pathname) ?? [];
    const token = tokens.get(Number(tokenId));
    if (token && !keyPath) return ok(res, token);
    if (token && keyPath && req.method === "POST") return ok(res, { key: `fixture-${token.id}` });
    throw new Error(`Unexpected fixture request ${req.method} ${pathname}`);
  } catch (error) {
    faults.push(String(error));
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const fetchHook = join(root, "fetch-fixture.mjs");
writeFileSync(fetchHook, `import { createRequire } from "node:module";
const target = "http://127.0.0.1:${server.address().port}";
let inner = globalThis.fetch;
if (process.type === "browser") {
  const { shell } = createRequire(import.meta.url)("electron");
  shell.openExternal = async (url) => {
    const response = await inner(target + "/os/open-external", { method: "POST", body: url });
    if (!response.ok) throw new Error("External URL fixture failed");
  };
  console.log("External URL fixture installed");
}
const redirecting = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "imixai.xyz" && url.hostname !== "models.dev") return inner(input, init);
  if (init?.headers) {
    const headers = new Headers(init.headers);
    if (headers.get("Origin") === url.origin) {
      headers.set("Origin", target);
      init = { ...init, headers };
    }
  }
  const fixture = target + url.pathname + url.search;
  return input instanceof Request ? inner(new Request(fixture, input), init) : inner(fixture, init);
};
Object.defineProperty(globalThis, "fetch", {
  configurable: true, get: () => redirecting, set: (value) => { if (value !== redirecting) inner = value; },
});`);

const env = {
  ...process.env, PI_DESKTOP_DATA_DIR: dataDir, PI_DESKTOP_HOST_BIN: hostBinary,
  PI_DESKTOP_START_MAXIMIZED: "0", ELECTRON_RENDERER_URL: "",
  NODE_OPTIONS: `--import=${pathToFileURL(fetchHook).href}`,
  ELECTRON_ENABLE_LOGGING: "1",
};
delete env.ELECTRON_RUN_AS_NODE;
const detached = process.platform !== "win32";
const profileDir = join(root, "profile");
const child = spawn(electronBinary, [
  "--remote-debugging-port=0", `--user-data-dir=${profileDir}`,
  "--host-resolver-rules=MAP imixai.xyz ~NOTFOUND, MAP ai.iagent.dev ~NOTFOUND, MAP models.dev ~NOTFOUND", ".",
], { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"], detached });
const closed = once(child, "close");
let output = "";
child.stdout.on("data", (chunk) => { output += chunk; });
child.stderr.on("data", (chunk) => { output += chunk; });

let ws;
let screen = async () => "";
try {
  let target;
  await waitFor(async () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Electron closed before creating a window (${child.exitCode ?? child.signalCode})`);
    }
    try {
      const port = output.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1]
        ?? readFileSync(join(profileDir, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((entry) =>
        entry.type === "page" && entry.url.includes("index.html") && !entry.url.includes("plugin-launcher"));
      return !!target;
    } catch { return false; }
  }, 30_000, "isolated Desktop target");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws, "open");
  let sequence = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") {
      output += `\nRenderer exception: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`;
    }
    const operation = pending.get(message.id);
    if (!operation) return;
    pending.delete(message.id);
    if (message.error) operation.reject(new Error(message.error.message));
    else operation.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "Renderer action failed");
    return result.result.value;
  };
  screen = () => evaluate(`JSON.stringify({
    body: document.body.innerText.slice(-3000),
    booting: !!document.querySelector(".app-shell.is-booting"),
    settingsOpen: document.querySelector('[data-nav="settings"]')?.getAttribute("aria-expanded"),
    documentVisibility: document.visibilityState,
  })`);
  const invoke = (name, ...args) => evaluate(`window.piDesktop.invoke(window.piDesktop.channels.invoke.${name}, ...${JSON.stringify(args)}).then((result) => {
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  })`);
  await send("Runtime.enable");
  await send("Page.bringToFront");
  await waitFor(() => evaluate('!!window.__PI_DESKTOP__ && !!document.querySelector(\'[data-nav="settings"]\') && !document.querySelector(".app-shell.is-booting")'),
    30_000, "desktop usable as guest");
  assert.equal((await invoke("iagentStatus")).account, undefined);
  await evaluate('window.__PI_DESKTOP__.skipStartupOverlays(); window.__PI_DESKTOP__.setSettingsTab("agent");');
  const usernameInput = '.settings-dialog input[autocomplete="username"]';
  const passwordInput = '.settings-dialog input[autocomplete="current-password"]';
  await waitFor(() => evaluate(`document.querySelector(${JSON.stringify(usernameInput)})
    ?.closest(".settings-card-block")?.querySelector(".settings-card-heading")?.textContent.includes("MixAI")`),
  10_000, "MixAI sign-in card");
  assert.match(output, /External URL fixture installed/);
  const button = (label) => `[...document.querySelectorAll(".settings-dialog button")].find((item) => item.textContent.trim() === ${JSON.stringify(label)})`;
  await evaluate(`${button("注册账号")}.click()`);
  await waitFor(() => externalUrls.length === 1, 5_000, "registration opens MixAI");
  assert.deepEqual(externalUrls, ["https://imixai.xyz/register"]);
  await waitFor(() => evaluate(`Boolean(${button("登录 ChatGPT")})`), 10000, "Codex login shortcut");
  assert.ok(await evaluate(`Boolean(${button("一键配置 Codex")})`));
  for (const [label, url] of [
    ["管理 API 密钥", "https://imixai.xyz/keys"],
    ["Claude", "https://platform.claude.com/settings/keys"],
    ["Gemini", "https://aistudio.google.com/apikey"],
  ]) {
    await evaluate(`${button(label)}.click()`);
    await waitFor(() => externalUrls.at(-1) === url, 5000, label);
  }
  const typeInto = async (selector, text) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await send("Input.insertText", { text });
  };
  await typeInto(usernameInput, user.username);
  await typeInto(passwordInput, "fixture-password");
  await evaluate(`document.querySelector(${JSON.stringify(passwordInput)}).form.requestSubmit()`);
  await waitFor(async () => (await invoke("iagentStatus")).sync === "ready", 10_000, "MixAI account verified and synced");
  assert.equal((await invoke("iagentStatus")).account.email, user.username);
  const { providers } = await invoke("providersList");
  assert.deepEqual(providers.map(({ name, models }) => [name, models.map(({ id }) => id)]),
    groupOrder.map((group) => [`MixAI · ${group}`, [model]]));
  await evaluate('window.__PI_DESKTOP__.setPage("chat")');
  const composer = '.composer-input[contenteditable="true"]';
  await waitFor(() => evaluate(`!!document.querySelector(${JSON.stringify(composer)})`), 15_000, "agent composer");
  for (const [index, group] of groupOrder.entries()) {
    const turn = index + 1;
    await evaluate('document.querySelector(".composer-model-thinking-chip").click()');
    const groupLabel = JSON.stringify(`MixAI · ${group}`);
    const railItem = `[...document.querySelectorAll(".composer-model-rail-item")].find(
      (item) => item.querySelector(".composer-model-rail-label")?.textContent.trim() === ${groupLabel})`;
    await waitFor(() => evaluate(`Boolean(${railItem})`), 10_000, "MixAI group in picker");
    await evaluate(`${railItem}.click()`);
    const option = `[...document.querySelectorAll(".composer-model-option")].find((item) => item.title === ${JSON.stringify(model)})`;
    await waitFor(() => evaluate(`Boolean(${option})`), 10_000, "MixAI model in picker");
    await evaluate(`${option}.click()`);
    await evaluate(`if (document.querySelector(".composer-model-thinking-menu")) {
      document.querySelector(".composer-model-thinking-chip").click();
    }`);
    await waitFor(() => evaluate('!document.querySelector(".composer-model-thinking-menu")'), 5_000, "model picker closes");
    await typeInto(composer, `Test message ${turn}`);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await waitFor(() => evaluate(`document.body.innerText.includes("MixAI fixture reply ${turn}")
      && !!document.querySelector(".send-btn")
      && !document.querySelector(".composer-model-thinking-chip")?.disabled`), 25_000, "complete streaming reply");
  }
  assert.equal(tokens.size, groupOrder.length);
  assert.deepEqual(routedGroups, groupOrder);
  await evaluate(`document.querySelector('[data-nav="settings"]').click()`);
  await waitFor(() => evaluate(`Boolean(${button("退出登录")})`), 10_000, "disconnect action");
  tokens.set(94, { ...legacyToken, id: 94, name: "Artwork", group: "oai" });
  await evaluate(`${button("立即同步")}.click()`);
  await waitFor(async () => (await invoke("iagentStatus")).groups.length === 3, 10000, "new website key");
  const selector = '.settings-dialog [aria-label="MixAI 生图模型"]';
  await evaluate(`document.querySelector('${selector}').click()`);
  const art = `[...document.querySelectorAll('[role="option"]')].find(item => item.textContent.includes("Artwork"))`;
  await waitFor(() => evaluate(`Boolean(${art})`), 5000, "image model for website key");
  await evaluate(`${art}.click()`);
  await waitFor(() => evaluate(`document.querySelector('${selector}')?.textContent.includes("Artwork")`),
    5000, "selected image key persisted");
  assert.equal(tokens.size, 3);
  await evaluate(`${button("退出登录")}.click()`);
  await waitFor(() => loggedOut, 5_000, "server-side logout");
  assert.equal((await invoke("iagentStatus")).account, undefined);
  assert.deepEqual((await invoke("providersList")).providers, []);
  assert.deepEqual(faults, []);
  console.log("PASS: account shortcuts, sign-in, streaming chat, website key sync, image selection and logout");
} catch (error) {
  console.error("Fixture requests", requests, faults);
  if (ws?.readyState === WebSocket.OPEN) console.error(await screen().catch(() => ""));
  console.error(output.slice(-3800));
  throw error;
} finally {
  ws?.close();
  try { if (detached) process.kill(-child.pid, "SIGTERM"); else child.kill(); } catch {}
  let timer;
  await Promise.race([closed, new Promise((resolve) => { timer = setTimeout(resolve, 5_000); })]);
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) {
    try { if (detached) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch {}
    await closed;
  }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
}
