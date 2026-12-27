import { X509Certificate } from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { request } from "node:https";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MIXAI_ORIGIN } from "@pi-desktop/shared";
import { directoryLink, startHttpsEdge } from "../electron/main/lan-webui/https-edge.ts";

async function tempDataDir(t) {
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "lan-edge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("directory link contains only public metadata and survives interface changes", async (t) => {
  const dir = await tempDataDir(t);
  const contact = (address) => {
    const link = new URL(directoryLink(dir, { address, port: 8443 }));
    assert.equal(link.origin + link.pathname, `${MIXAI_ORIGIN}/remote-computers`);
    assert.equal(link.search, "");
    assert.ok(link.hash.startsWith("#lan="));
    const record = JSON.parse(decodeURIComponent(link.hash.slice(5)));
    assert.deepEqual(Object.keys(record), ["v", "id", "name", "url"]);
    assert.equal(record.v, 1);
    assert.match(record.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(record.name.trim());
    assert.equal(record.url, `https://${address}:8443/`);
    return record.id;
  };
  assert.equal(contact("10.1.2.3"), contact("172.31.255.254"));
  for (const address of ["127.0.0.1", "8.8.8.8", "172.32.0.1", "192.168.1.1/path", "10.00.0.1", "::1"]) assert.throws(() => contact(address));
});

test("temporary HTTP on a private interface needs no CA and cannot reuse or persist authority", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const nic = Object.values(networkInterfaces()).flat().find(ip => ip?.family === "IPv4" && !ip.internal && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip.address));
  if (!nic) return t.skip("requires a private network interface");
  const dir = await tempDataDir(t);
  const { address } = nic;
  const reserve = createServer().listen(0, address);
  await once(reserve, "listening");
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const { desktop } = await import("./helpers/lan-webui-fixture.mjs");
  const { createLanWebUiService } = await import("../electron/main/lan-webui/service.ts");
  const fixture = desktop();
  const create = () => createLanWebUiService({ workspace: fixture.workspaceDeps, dataDir: dir,
    assets: () => new Map(), sendToRenderer() {}, log() {} });
  let service = create();
  t.after(async () => { await service.dispose(); fixture.workspace.dispose(); });
  assert.equal((await service.admin({ kind: "state" })).transport, "http");
  const start = { kind: "start", transport: "http", address, port };
  const { origin, caFingerprint, directoryLink, enabled } = await service.admin(start);
  assert.equal(origin, `http://${address}:${port}`);
  assert.equal(enabled, true);
  assert.equal(caFingerprint, undefined);
  assert.equal(directoryLink, null);
  for (const grant of ["modes", "controls"]) {
    assert.equal((await service.admin({ kind: "issueCode", grant })).error, "FORBIDDEN");
  }
  let { code } = await service.admin({ kind: "issueCode" });
  const pair = (source = origin) => fetch(origin + "/pair", { method: "POST",
    headers: { "Content-Type": "application/json", Origin: source, Connection: "close" }, body: JSON.stringify({ code: code.value }) });
  assert.equal((await pair("http://other.example")).status, 403);
  const res = await pair();
  assert.equal(res.status, 200);
  assert.equal((await pair()).status, 403);
  const cookie = res.headers.get("set-cookie");
  assert.match(cookie, /^pi_lan_temporary=.*HttpOnly; SameSite=Strict; Max-Age=28800$/);
  const headers = { Cookie: cookie.split(";")[0], Connection: "close" };
  const me = () => fetch(origin + "/v1/me", { headers });
  const identity = await me();
  assert.equal(identity.status, 200);
  assert.equal((await identity.json()).allowAuto, false);
  assert.equal((await fetch(origin + "/v1/directories", { headers })).status, 403);
  assert.equal((await fetch(origin + "/v1/logout", { method: "POST", headers })).status, 403);
  const saved = JSON.parse(await readFile(join(dir, "lan-webui.json"), "utf8"));
  assert.deepEqual(saved.devices, []);
  assert.equal(saved.enabled, false);
  await service.dispose();
  service = create();
  assert.equal((await service.admin({ kind: "state" })).origin, null);
  assert.equal((await service.admin(start)).origin, origin);
  assert.equal((await me()).status, 401);
  code = (await service.admin({ kind: "issueCode" })).code;
  const fresh = await pair();
  assert.equal(fresh.status, 200);
  headers.Cookie = fresh.headers.get("set-cookie").split(";")[0];
  now += 7 * 60 * 60 * 1000;
  const renewal = await me();
  assert.equal(renewal.status, 200);
  assert.match(renewal.headers.get("set-cookie"), /Max-Age=3600$/);
  now += 60 * 60 * 1000;
  assert.equal((await me()).status, 401);
  await service.admin({ kind: "stop" });
  await assert.rejects(me());
});

test("bundled HTTPS edge forwards traffic and releases only its own listener", {
  skip: process.platform !== "win32" || !process.env.PI_TEST_CADDY_RESOURCES,
}, async (t) => {
  const address = Object.values(networkInterfaces()).flat().find((ip) => ip?.family === "IPv4" && !ip.internal && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip.address))?.address;
  assert.ok(address, "test requires a private local interface");
  const dir = await tempDataDir(t);
  process.resourcesPath = process.env.PI_TEST_CADDY_RESOURCES;
  // Isolate the Caddy CA and configuration from the desktop user's installation.
  process.env.AppData = dir;
  const reserve = createServer().listen(0, address);
  await once(reserve, "listening");
  const binding = { address, port: reserve.address().port };
  await new Promise(resolve => reserve.close(resolve));
  const { desktop } = await import("./helpers/lan-webui-fixture.mjs");
  const { createLanWebUiService } = await import("../electron/main/lan-webui/service.ts");
  const fixture = desktop();
  let exported;
  const service = createLanWebUiService({ exportCa: async der => { exported = der; }, workspace: fixture.workspaceDeps, dataDir: dir, assets: () => new Map(), sendToRenderer() {}, log() {} });
  t.after(async () => { await service.dispose(); fixture.workspace.dispose(); });
  const state = await service.admin({ kind: "start", ...binding });
  assert.equal(state.error, null);
  assert.equal(state.origin, `https://${address}:${binding.port}`);
  assert.equal(state.directoryLink, directoryLink(dir, binding));
  const ca = await readFile(join(dir, "Caddy/pki/authorities/local/root.crt"));
  assert.equal(state.caFingerprint, new X509Certificate(ca).fingerprint256);
  await service.admin({ kind: "exportCa" });
  assert.deepEqual(exported, new X509Certificate(ca).raw);
  const call = (path, headers = {}, body) => new Promise((resolve, reject) => {
    const req = request(state.origin + path, { ca, agent: false, method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...headers } }, res => {
      res.resume(); res.on("end", () => resolve({ status: res.statusCode, cookie: res.headers["set-cookie"]?.[0] }));
    });
    req.on("error", reject); req.end(body ? JSON.stringify(body) : undefined);
  });
  const { code } = await service.admin({ kind: "issueCode" });
  assert.equal((await call("/pair", { Origin: "https://other.example" }, { code: code.value })).status, 403);
  const paired = await call("/pair", { Origin: state.origin }, { code: code.value });
  assert.equal(paired.status, 200);
  assert.match(paired.cookie, /Max-Age=7776000; Secure/);
  assert.equal((await call("/pair", {}, { code: code.value })).status, 403);
  const auth = { Cookie: paired.cookie.split(";")[0] };
  await assert.rejects(startHttpsEdge(binding, 1, () => {}));
  assert.equal((await call("/v1/me", auth)).status, 200);
  const { devices } = await service.admin({ kind: "state" });
  await service.admin({ kind: "revoke", id: devices[0].id });
  assert.equal((await call("/v1/me", auth)).status, 401);
  const stopped = await service.admin({ kind: "stop" });
  assert.equal(stopped.origin, null);
  assert.equal(stopped.caFingerprint, undefined);
  assert.equal((await service.admin({ kind: "exportCa" })).error, "NOT_RUNNING");
  assert.equal(stopped.directoryLink, null);
  await assert.rejects(call("/v1/me"));
});
