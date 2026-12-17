import assert from "node:assert/strict";
import { test } from "node:test";
import { createMixaiIntegration } from "../electron/main/mixai/integration.ts";
import { createMixaiClient } from "../electron/main/mixai/client.ts";
import { createMixaiAccount } from "../electron/main/mixai/account.ts";

const ok = (data, headers) => Response.json({ success: true, data }, { headers });
const profile = (id) => ({ id, username: `user-${id}` });

test("billing and enrollment share a single refresh of an expiring dashboard session", async () => {
  const now = Date.now();
  let stored = JSON.stringify({ user: {id: 1, email: "owner"}, sid: "s", access: "old", cookie: "first", expiresAt: now });
  const call = async (method, params) => {
    if (method === "secrets.set") stored = params.value;
    return {value: stored};
  };
  let rotations = 0;
  const request = async (path, options) => {
    if (path === "/api/user/auth/refresh") {
      rotations++;
      assert.equal(options.refresh.cookie, "first");
      return {data: {user: profile(1), session: {sid:"s"}, access_token:"new", token_type:"Bearer", access_expires_at: Math.floor(now / 1000) + 900},
        headers: new Headers({"set-cookie":"new_api_refresh=second; HttpOnly"})};
    }
    assert.equal(options.access, "new");
    return {data: true};
  };
  const accounts = Array.from({length: 2}, () => createMixaiAccount(call, request, () => now));
  await Promise.all(accounts.map(account => account.status()));
  assert.deepEqual(await Promise.all(accounts.map(account => account.authenticated("/api/user/self"))), [true,true]);
  assert.equal(rotations, 1);
  assert.equal((await accounts[0].logout()).cookie, "second");
});

function fixture({ authorizedOai = false, groups = authorizedOai ? ["oai"] : [], groupModels = {} } = {}) {
  const secrets = new Map([["iagent:desktop:session", "legacy-session"]]);
  const tokens = new Map();
  const calls = [];
  let now = 1_800_000_000_000;
  let keyWait;
  let create = "ok";
  let catalog = "ok";
  let refresh = "ok";
  let user = 1;
  let challenge = false;
  let rotations = 0;
  const groupTokens = new Map();
  const unavailableGroups = new Set();
  const modelQueries = [];
  function signedIn() {
    return ok({ user: profile(user), session: { sid: `sid-${user}` }, token_type: "Bearer",
      access_token: `access-${user}-${rotations}`, access_expires_at: now / 1000 + 600 }, {
      "set-cookie": `new_api_refresh=refresh-${user}-${rotations}; Path=/api/user/auth; Secure; HttpOnly`,
    });
  }
  const integration = () => createMixaiIntegration({
    now: () => now,
    onBackgroundError: () => {},
    call: async (method, { secretRef, value }) => {
      if (method === "secrets.getForRuntime") return { value: secrets.get(secretRef) };
      if (method === "secrets.set") { secrets.set(secretRef, value); return; }
      if (method === "secrets.delete") { secrets.delete(secretRef); return; }
      assert.fail(method);
    },
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      const headers = new Headers(init.headers);
      const body = init.body && JSON.parse(init.body);
      const path = url.pathname;
      const submittedUsername = `user-${user}`;
      calls.push(`${init.method} ${path}`);
      if (keyWait && path.endsWith("/key")) return new Response(null, { status: 429, headers: { "Retry-After": keyWait } });
      assert.equal(url.origin, "https://imixai.xyz");
      assert.equal(init.redirect, "error");
      if (path === "/api/user/login") {
        assert.equal(headers.has("cookie"), false);
        assert.ok([submittedUsername, `${submittedUsername}@example.test`].includes(body.username));
        if (body.password === "wrong") return Response.json({ success: false });
        if (challenge) return ok({ require_verification: true, flow_token: "private-flow",
          expires_at: now / 1000 + 60, methods: [{ method: "2fa" }] });
        return signedIn();
      }
      if (path === "/api/user/login/verify") {
        assert.deepEqual(body, { flow_token: "private-flow", code: "123456" });
        return signedIn();
      }
      if (path === "/api/user/auth/refresh") {
        assert.equal(headers.get("cookie"), `new_api_refresh=refresh-${user}-${rotations}`);
        assert.equal(headers.get("x-auth-session"), `sid-${user}`);
        if (refresh === "expired") return new Response(null, { status: 401 });
        rotations++;
        return signedIn();
      }
      if (path === "/api/user/auth/logout") return ok({});
      assert.equal(headers.has("cookie"), false);
      if (path === "/v1/models") {
        let chatModel = "fixture-chat";
        if (groups.length > 1) {
          const entry = [...groupTokens.values()].find(({ id }) => headers.get("authorization") === `Bearer sk-fixture-${id}`);
          assert.ok(entry, "model discovery uses a group token");
          modelQueries.push(entry.group);
          chatModel = groupModels[entry.group] ?? chatModel;
          if (unavailableGroups.has(entry.group)) return new Response(null, { status: 503 });
        } else {
          assert.equal(headers.get("authorization"), `Bearer sk-fixture-${tokens.get(user)?.id}`);
          if (authorizedOai && tokens.get(user)?.group !== "oai") return Response.json({ data: [] });
        }
        if (catalog === "unauthorized") return new Response(null, { status: 401 });
        if (catalog === "failure") return new Response(null, { status: 503 });
        return Response.json({ data: catalog === "empty" ? [] : [
          { id: chatModel, supported_endpoint_types: ["openai"] },
          { id: "fixture-image", supported_endpoint_types: ["image-generation"] },
          ...(chatModel === "video-group" ? [{ id: "fixture-video", supported_endpoint_types: ["openai-video"] }] : []),
        ] });
      }
      assert.equal(headers.get("authorization"), `Bearer access-${user}-${rotations}`);
      if (path === "/api/user/self") return ok(profile(refresh === "wrong-identity" ? user + 1 : user));
      if (path === "/api/user/self/groups") return ok(Object.fromEntries(groups.map((group) => [group, { ratio: 1, desc: group }])));
      const existing = tokens.get(user);
      if (groups.length > 1) {
        if (path === "/api/token/" && init.method === "GET") {
          const items = [...groupTokens.values()];
          return ok({ total: items.length, items });
        }
        if (path === "/api/token/" && init.method === "POST") {
          assert.ok(groups.includes(body.group), "creation is authorized for the group");
          const id = groupTokens.size + 100;
          groupTokens.set(id, { ...body, id, status: 1, key: "****" });
          return ok(undefined);
        }
        const [, id, reveal] = /^\/api\/token\/(\d+)(\/key)?$/.exec(path) ?? [];
        const entry = groupTokens.get(Number(id));
        assert.ok(entry, "lookup uses the selected group's token ID");
        return ok(reveal ? { key: `fixture-${entry.id}` } : entry);
      }
      if (path === "/api/token/" && init.method === "GET") {
        return ok({ total: existing ? 1 : 0, items: existing ? [existing] : [] });
      }
      if (path === "/api/token/" && init.method === "POST") {
        assert.equal(body.group, authorizedOai ? "oai" : "");
        if (create !== "timeout-before") tokens.set(user, {
          id: user, name: body.name, group: body.group, status: 1, expired_time: -1,
          unlimited_quota: true, key: "****",
        });
        if (create !== "ok") throw new DOMException("lost result", "TimeoutError");
        return ok(undefined);
      }
      const [, id, reveal] = /^\/api\/token\/(\d+)(\/key)?$/.exec(path) ?? [];
      if (id && (!existing || existing.id !== Number(id))) return new Response(null, { status: 404 });
      if (id) return ok(reveal ? { key: `fixture-${id}` } : existing);
      assert.fail(`${init.method} ${path}`);
    },
  });
  return { integration, calls, secrets, tokens, groups, groupTokens, unavailableGroups, modelQueries,
    waitForKeys: (value) => { keyWait = value; },
    setCreate: (v) => { create = v; }, setCatalog: (v) => { catalog = v; },
    setRefresh: (v) => { refresh = v; }, setUser: (v) => { user = v; },
    requireChallenge: () => { challenge = true; }, advance: (ms) => { now += ms; } };
}

const login = (service, user = 1, password = "fixture-password") => service.login({ email: `user-${user}`, password });

function countCreates(f) {
  return f.calls.filter((call) => call === "POST /api/token/").length;
}

test("media uses live capabilities and stays bound to the signed-in account", async () => {
  const f = fixture({ groups: ["oai", "video"], groupModels: { video: "video-group" } });
  const service = f.integration();
  await login(service);
  const [provider] = service.providers();
  assert.equal(countCreates(f), 1);
  const image = await service.resolveMedia(provider.id, "image");
  assert.equal(image.endpoint.modelId, "fixture-image");
  const video = await service.resolveMedia(provider.id, "video");
  assert.equal(video.endpoint.modelId, "fixture-video");
  assert.notEqual(video.endpoint.apiKey, image.endpoint.apiKey);
  assert.equal(countCreates(f), 2);
  assert.equal(await service.resolveMedia(provider.id.replace(":1:", ":2:"), "image"), undefined);
  await service.logout();
  assert.throws(video.assertCurrent);
  assert.equal(await service.resolveMedia(provider.id, "image"), undefined);
});

test("login proves identity and projects chat models with one reusable token", async () => {
  const f = fixture();
  const service = f.integration();
  assert.equal((await service.status()).account, undefined);
  const denied = await login(service, 1, "wrong");
  assert.equal(denied.status.loginError, "credentials");
  const result = await login(service);
  assert.deepEqual(result.status.account, { id: 1, email: "user-1" });
  assert.equal(result.status.sync, "ready");
  const [provider] = service.providers();
  assert.ok(provider.id.startsWith("mixai:"));
  assert.equal(provider.baseUrl, "https://imixai.xyz/v1");
  assert.equal(provider.apiStyle, "chat_completions");
  assert.deepEqual(provider.models.map(({ id }) => id), ["fixture-chat"]);
  assert.equal((await service.resolveChat(provider.id, "fixture-chat")).value, "sk-fixture-1");
  const restarted = f.integration();
  f.advance(610_000);
  assert.equal((await restarted.refresh(true)).sync, "ready");
  assert.equal((await restarted.resolveChat(provider.id, "fixture-chat")).value, "sk-fixture-1");
  assert.equal(countCreates(f), 1);
  assert.equal(f.secrets.get("iagent:desktop:session"), "legacy-session");
  assert.ok(!JSON.stringify(result).includes("access-1"));
  await restarted.logout();
  assert.deepEqual(restarted.providers(), []);
  await assert.rejects(restarted.resolveChat(provider.id, "fixture-chat"));
  f.setUser(2);
  await login(restarted, 2);
  await assert.rejects(restarted.resolveChat(provider.id, "fixture-chat"));
  assert.notEqual(restarted.providers()[0].id, provider.id);
});

test("2FA challenge is opaque and expired sessions remove the model catalog", async () => {
  const f = fixture();
  f.requireChallenge();
  const service = f.integration();
  const step = await login(service);
  assert.equal(step.requiresTwoFactor, true);
  assert.notEqual(step.challengeId, "private-flow");
  assert.equal((await service.confirm({ challengeId: step.challengeId, code: "123456" })).sync, "ready");
  f.setRefresh("expired");
  f.advance(610_000);
  assert.equal((await service.refresh(true)).sync, "expired");
  assert.deepEqual(service.providers(), []);
});

test("uncertain key creation is reconciled without retrying the write", async () => {
  for (const outcome of ["timeout-before", "timeout-after"]) {
    const f = fixture();
    f.setCreate(outcome);
    assert.equal((await login(f.integration())).status.sync, "stale");
    const restarted = f.integration();
    const updates = await Promise.all([restarted.refresh(true), restarted.refresh(true)]);
    assert.equal(updates[1].sync, outcome === "timeout-after" ? "ready" : "stale");
    assert.equal(countCreates(f), 1);
  }
});

test("model discovery failures and disabled keys cannot authorize dispatch", async () => {
  const f = fixture();
  f.setCatalog("failure");
  const service = f.integration();
  const { status } = await login(service);
  assert.equal(status.account.id, 1);
  assert.equal(status.sync, "stale");
  f.setCatalog("empty");
  assert.equal((await service.refresh(true)).sync, "empty");
  f.setCatalog("ok");
  await service.refresh(true);
  const [provider] = service.providers();
  f.setCatalog("failure");
  assert.equal((await service.refresh(true)).sync, "stale");
  assert.deepEqual(service.providers(), [provider]);
  const restarted = f.integration();
  assert.equal((await restarted.status()).sync, "stale");
  assert.deepEqual(restarted.providers(), [provider]);
  assert.doesNotMatch(f.secrets.get("mixai:catalog-preview:v1"), /sk-fixture/);
  await assert.rejects(restarted.resolveChat(provider.id, "fixture-chat"));
  await assert.rejects(service.resolveChat(provider.id, "fixture-chat"));
  f.setCatalog("ok");
  assert.equal((await service.refresh(true)).sync, "ready");
  f.tokens.get(1).status = 2;
  await assert.rejects(service.resolveChat(provider.id, "fixture-chat"));
  assert.deepEqual(service.providers(), []);
  assert.equal(countCreates(f), 1);
});

test("email sign-in still requires the account identity returned by the protected endpoint", async () => {
  const f = fixture();
  const service = f.integration();
  f.setRefresh("wrong-identity");
  const loginWithEmail = () => service.login({ email: "user-1@example.test", password: "fixture-password" });
  assert.equal((await loginWithEmail()).status.loginError, "protocol");
  assert.equal((await service.status()).account, undefined);
  assert.equal(countCreates(f), 0);
  f.setRefresh("ok");
  assert.equal((await loginWithEmail()).status.sync, "ready");
});

test("MixAI accounts with access to oai sync and dispatch even when their default group has no chat models", async () => {
  const f = fixture({ authorizedOai: true });
  const service = f.integration();
  assert.equal((await login(service)).status.sync, "ready");
  const [provider] = service.providers();
  assert.match(provider.id, /:oai$/);
  assert.equal(f.tokens.get(1).group, "oai");
  assert.equal((await service.resolveChat(provider.id, "fixture-chat")).value, "sk-fixture-1");
  const restarted = f.integration();
  assert.equal((await restarted.refresh(true)).sync, "ready");
  assert.equal(restarted.providers()[0].id, provider.id);
  assert.equal(countCreates(f), 1);
});

test("authorized groups keep their own models and keys when one group is unavailable", async () => {
  const f = fixture({ groups: ["oai", "ccmax", "gemini", "claude pro", "kiro", "oai-pro", "image2"] });
  f.unavailableGroups.add("gemini");
  const service = f.integration();
  const { status } = await login(service);
  assert.equal(status.sync, "stale");
  const available = ["oai", "ccmax", "claude pro", "kiro", "oai-pro"];
  assert.deepEqual(status.groups.map(({ name }) => name), available);
  const providers = service.providers();
  assert.deepEqual(providers.map(({ name }) => name), available.map((group) => `MixAI · ${group}`));
  assert.ok(providers.every(({ models }) => models[0].id === "fixture-chat"));
  assert.equal(countCreates(f), 6);
  const keyByGroup = new Map([...f.groupTokens.values()].map(({ group, id }) => [group, `sk-fixture-${id}`]));
  f.modelQueries.length = 0;
  const ccmax = providers[1];
  assert.equal((await service.resolveChat(ccmax.id, "fixture-chat")).value, keyByGroup.get("ccmax"));
  assert.deepEqual(f.modelQueries, ["ccmax"]);
  f.groups.splice(f.groups.indexOf("ccmax"), 1);
  await assert.rejects(service.resolveChat(ccmax.id, "fixture-chat"));
  assert.ok(!service.providers().some(({ id }) => id === ccmax.id));
  f.unavailableGroups.clear();
  assert.equal((await service.refresh(true)).sync, "ready");
  assert.equal(countCreates(f), 6);
});

test("a deleted binding recovers to an existing usable token in the same group", async () => {
  const f = fixture({ authorizedOai: true });
  const service = f.integration();
  assert.equal((await login(service)).status.sync, "ready");
  const [provider] = service.providers();
  f.tokens.set(1, { ...f.tokens.get(1), id: 8 });
  assert.equal((await service.refresh(true)).sync, "ready");
  assert.equal((await service.resolveChat(provider.id, "fixture-chat")).value, "sk-fixture-8");
  assert.equal(countCreates(f), 1);
});

test("LAN session models use the local Composer and MixAI channel snapshot, not a browser-initiated refresh", async (t) => {
  const { desktop } = await import("./helpers/lan-webui-fixture.mjs");
  const { createLanWorkspace } = await import("../electron/main/lan-webui/workspace.ts");
  const f = fixture({ groups: ["oai", "claude pro", "kiro"], groupModels: { oai: "fixture-gpt", "claude pro": "fixture-claude" } });
  f.unavailableGroups.add("kiro");
  const managed = f.integration();
  const fake = desktop();
  const workspace = createLanWorkspace({ ...fake.workspaceDeps, managedModels: managed,
    organization: { read: () => fake.meta }, notifyDesktop() {} });
  t.after(() => workspace.dispose());
  const call = (method, sub, body = {}) => workspace.handle({ method, path: `/v1/sessions/s-tmp/${sub}`,
    deviceId: "paired", query: new URLSearchParams(), body }, null);
  const catalog = () => call("GET", "models");
  const local = (await catalog()).items;
  assert.deepEqual(local.map(({ modelId }) => modelId), ["swift-chat", "steady-chat"]);
  assert.equal(f.calls.length, 0);
  await login(managed);
  const networkCalls = f.calls.length;
  const list = await catalog();
  assert.deepEqual(list.items, [
    { providerId: "mixai:imixai.xyz:1:oai", modelId: "fixture-gpt", label: "fixture-gpt", providerLabel: "MixAI · oai" },
    { providerId: "mixai:imixai.xyz:1:claude%20pro", modelId: "fixture-claude", label: "fixture-claude", providerLabel: "MixAI · claude pro" },
    ...local,
  ]);
  const [gpt, claude] = list.items;
  const choose = (item, revision) => call("POST", "model", { providerId: item.providerId, modelId: item.modelId, revision });
  await assert.rejects(choose({ ...gpt, modelId: claude.modelId }, list.revision), { code: "MODEL_UNAVAILABLE" });
  await choose(claude, list.revision);
  const selected = await catalog();
  assert.deepEqual(selected.selected, { providerId: claude.providerId, modelId: claude.modelId });
  assert.equal(f.calls.length, networkCalls);
  await managed.logout();
  await assert.rejects(choose(gpt, selected.revision), { code: "MODEL_UNAVAILABLE" });
  assert.deepEqual((await catalog()).items, local);
});

test("six channels reuse their session keys while checking permissions and available models", async () => {
  const groups = ["oai", "ccmax", "gemini", "claude pro", "kiro", "oai-pro"];
  const f = fixture({ groups });
  const service = f.integration();
  await login(service);
  const reveals = () => f.calls.filter(path => path.endsWith("/key")).length;
  assert.equal(reveals(), 6);
  for (let i = 0; i < 4; i++) {
    f.advance(60_000);
    assert.equal((await service.refresh()).sync, "ready");
  }
  const id = service.providers()[0].id;
  await service.resolveChat(id, "fixture-chat");
  assert.equal(f.modelQueries.length, 31);
  assert.equal(reveals(), 6);
  assert.ok(!JSON.stringify([...f.secrets]).includes("sk-fixture-"));
  await service.logout();
  await login(service);
  assert.equal(reveals(), 12);
});

test("a key rate limit pauses all key IDs and background polling until Retry-After", async () => {
  const f = fixture({ groups: ["oai", "ccmax"] });
  f.waitForKeys("120");
  const service = f.integration();
  await login(service);
  const reveals = () => f.calls.filter(path => path.endsWith("/key")).length;
  assert.equal(reveals(), 1);
  const before = f.calls.length;
  f.advance(119_999);
  assert.equal((await service.refresh()).sync, "stale");
  assert.equal(f.calls.length, before);
  await service.refresh(true);
  assert.equal(reveals(), 1);
  f.waitForKeys(undefined);
  f.advance(1);
  assert.equal((await service.refresh()).sync, "ready");
  assert.equal(reveals(), 3);
});

test("a rejected inference key is discarded before the next catalog sync", async () => {
  const f = fixture();
  const service = f.integration();
  await login(service);
  const [provider] = service.providers();
  f.setCatalog("unauthorized");
  await assert.rejects(service.resolveChat(provider.id, "fixture-chat"));
  assert.deepEqual(service.providers(), []);
  f.setCatalog("ok");
  assert.equal((await service.refresh(true)).sync, "ready");
  assert.equal(f.calls.filter(path => path.endsWith("/key")).length, 2);
});

test("HTTP-date cooldown covers other key IDs without blocking account requests", async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  const request = createMixaiClient(async () => {
    calls++;
    if (calls === 1) return new Response(null, {
      status: 429, headers: { "Retry-After": new Date(now + 90_000).toUTCString() },
    });
    return ok({});
  }, () => "en", () => now);
  await assert.rejects(request("/api/token/1/key", { method: "POST" }), { status: 429 });
  now += 89_999;
  await assert.rejects(request("/api/token/2/key", { method: "POST" }), { status: 429 });
  assert.equal(calls, 1);
  await request("/api/user/self");
  assert.equal(calls, 2);
  now++;
  await request("/api/token/2/key", { method: "POST" });
  assert.equal(calls, 3);
});
