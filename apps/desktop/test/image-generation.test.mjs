import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createImageGenerationTool } = await import(
  "../electron/main/services/image-generation-service.ts"
);
const { imageInputLoader } = await import("../electron/main/services/image-inputs.ts");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9mQAAAAASUVORK5CYII=",
  "base64",
);

test("configure, batch generate, edit a result, replace binding, clear; files survive service recreation", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-images-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const requests = [];
  let published = true;
  const server = createServer(async (request, response) => {
    if (request.url === "/v1/models") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ data: published ? [{ id: "studio", supported_endpoint_types: ["image-generation"] }] : [] }));
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk.toString("latin1");
    requests.push({ url: request.url, body, authorization: request.headers.authorization });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  let settings = {
    defaultModelId: "chat",
    defaultProviderId: "chat-provider",
    imageGeneration: { providerId: "image-provider", modelId: "image-one" },
  };
  const sessionReads = [];
  const host = {
    call: async (method, params) => {
      if (method === "session.get") sessionReads.push(params);
      if (method === "settings.get") return structuredClone(settings);
      if (method === "providers.get")
        return {
          provider: {
            id: "image-provider",
            enabled: true,
            authKind: "api_key_and_base_url",
            models: [{ id: "image-one" }, { id: "image-two" }, { id: "gpt-image-2" }],
            baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
          },
        };
      if (method === "providers.getSecret") return { value: "fixture-key" };
      if (method === "session.getScratchPath") return { path: join(dataDir, "scratch", "session") };
      if (method === "session.get") return { session: {} };
      throw new Error(method);
    },
  };
  const options = { dataDir, getHost: () => host };
  const call = (args) =>
    createImageGenerationTool(options)({
      sessionId: "session",
      toolCallId: "call",
      args,
      signal: new AbortController().signal,
    });
  const batch = await call({ items: [{ prompt: "cover", count: 2 }, { prompt: "icon" }] });
  assert.equal(batch.ok, true);
  assert.equal(batch.content.results.length, 3);
  // Only session metadata is needed; never pull the whole transcript.
  assert.ok(sessionReads.length > 0);
  for (const params of sessionReads) assert.deepEqual(params, { id: "session", messageLimit: 1 });
  for (const image of batch.content.results) assert.deepEqual(await readFile(image.path), png);
  assert.ok(
    requests.every(
      (request) =>
        request.url === "/v1/images/generations" && request.authorization === "Bearer fixture-key",
    ),
  );
  const original = batch.content.results[0].path;
  const edited = await call({ items: [{ prompt: "make it green", images: [original], count: 2 }] });
  assert.equal(edited.content.results.length, 2);
  assert.ok(
    requests
      .slice(3)
      .every(
        (request) => request.url === "/v1/images/edits" && request.body.includes('name="image"'),
      ),
  );
  assert.notEqual(edited.content.results[0].path, original);
  assert.deepEqual(await readFile(original), png);
  settings.imageGeneration = { providerId: "image-provider", modelId: "image-two" };
  await call({ items: [{ prompt: "replacement" }] });
  assert.equal(JSON.parse(requests.at(-1).body).model, "image-two");
  settings.imageGeneration = null;
  const unavailable = await call({ items: [{ prompt: "unset" }] });
  assert.equal(unavailable.errorCode, "IMAGE_NOT_CONFIGURED");
  assert.match(unavailable.content.message, /Settings > Models > Image generation model/);
  assert.match(unavailable.content.message, /call an MCP image tool directly/);
  assert.equal(requests.length, 6);
  assert.equal(settings.defaultModelId, "chat");
  settings.defaultProviderId = "image-provider";
  const automatic = await call({ items: [{ prompt: "automatic" }] });
  assert.equal(automatic.ok, true);
  assert.equal(JSON.parse(requests.at(-1).body).model, "gpt-image-2");
  assert.equal(requests.length, 7);
  settings.defaultProviderId = "chat-provider";
  options.listImageProviders = async () => [(await host.call("providers.get")).provider];
  settings.imageGenerationModels = [{ providerId: "image-provider", modelId: "image-two" }];
  assert.equal((await call({ items: [{ prompt: "fallback" }] })).ok, true);
  assert.equal(JSON.parse(requests.at(-1).body).model, "image-two");
  settings.iagentImageGeneration = { accountId: 1, groupId: -43, model: "photo" };
  options.resolveMedia = async () => assert.fail("the automatic route must not replace a pinned key");
  options.resolveDefault = async (_, choice) => ({
    endpoint: { providerId: "mixai:imixai.xyz:1:key:43", apiKey: "art-key", authKind: "api_key",
      modelId: choice.model, baseUrl: `http://127.0.0.1:${server.address().port}` },
    assertCurrent() {},
  });
  assert.equal((await call({ items: [{ prompt: "pinned" }] })).ok, true);
  assert.equal(JSON.parse(requests.at(-1).body).model, "photo");
  assert.equal(requests.at(-1).authorization, "Bearer art-key");
  settings.imageGeneration = { providerId: "image-provider", modelId: "studio" };
  assert.equal((await call({ items: [{ prompt: "live" }] })).ok, true);
  assert.equal(JSON.parse(requests.at(-1).body).model, "studio");
  const count = requests.length;
  published = false;
  assert.equal((await call({ items: [{ prompt: "revoked" }] })).errorCode, "IMAGE_MODEL_UNAVAILABLE");
  assert.equal(requests.length, count);

});

test("edit inputs reject outside paths, traversal and non-image files", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-image-input-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const scratchPath = join(dataDir, "scratch", "s");
  await mkdir(scratchPath, { recursive: true });
  await writeFile(join(dataDir, "outside.png"), png);
  await writeFile(join(scratchPath, "fake.png"), "not an image");
  const load = imageInputLoader({ dataDir, scratchPath });
  await assert.rejects(load([join(dataDir, "outside.png")]), /outside/);
  await assert.rejects(load(["../../outside.png"]), /outside/);
  await assert.rejects(load(["fake.png"]), /IMAGE_INVALID_CONTENT/);
});

test("the default imagegen skill is discoverable and loads in an ordinary session", async () => {
  const {
    assertBuiltinSkillEnabled,
    builtinSkillCatalog,
    builtinSkills,
    loadBuiltinSkillBody,
  } = await import("../electron/main/builtin-skills.ts");
  const catalogIds = builtinSkillCatalog().map((skill) => skill.id);
  assert.ok(catalogIds.includes("pi-desktop/imagegen"));
  assert.ok(catalogIds.includes("pi-desktop/plugin-development"));
  const skills = builtinSkills({});
  assert.equal(skills.find((skill) => skill.id === "pi-desktop/imagegen")?.name, "imagegen");
  assert.ok(!skills.some((skill) => skill.id === "pi-desktop/plugin-development"));
  const pluginSkills = builtinSkills({
    workspacePath: "/repo",
    pluginPaths: ["/repo/example-plugin"],
    disabledIds: ["pi-desktop/imagegen"],
  });
  assert.ok(!pluginSkills.some((skill) => skill.id === "pi-desktop/imagegen"));
  assert.ok(pluginSkills.some((skill) => skill.id === "pi-desktop/plugin-development"));
  await assert.rejects(
    assertBuiltinSkillEnabled("pi-desktop/imagegen", async () => ["pi-desktop/imagegen"]),
    /disabled in Settings/,
  );
  let queriedActivation = false;
  await assertBuiltinSkillEnabled("plugin/review", async () => {
    queriedActivation = true;
    return ["pi-desktop/imagegen"];
  });
  assert.equal(queriedActivation, false);
  const body = loadBuiltinSkillBody("pi-desktop/imagegen").body;
  assert.match(body, /GenerateImages/);
  assert.match(body, /previous result path/);
  assert.match(body, /Do not retry/);
  assert.match(body, /desktop renders successful images directly from the tool result/i);
  assert.match(body, /Do not repeat those result paths as Markdown image links/i);
  assert.equal(loadBuiltinSkillBody("../../outside"), null);
});

/** The user path for a ChatGPT (Codex) login: pick its image model, then generate. */
test("a signed-in Codex account generates and edits through its own image routes", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-images-codex-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk.toString("utf8");
    requests.push({
      url: request.url,
      body,
      authorization: request.headers.authorization,
      originator: request.headers.originator,
      contentType: request.headers["content-type"],
    });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const host = {
    call: async (method) => {
      if (method === "settings.get")
        return {
          defaultModelId: "gpt-6.1-sol",
          defaultProviderId: "codex-account",
        };
      if (method === "providers.get")
        return {
          provider: {
            id: "codex-account",
            enabled: true,
            authKind: "oauth",
            hasOauth: true,
            vendorKey: "openai-codex",
            // The account's chat models; its image model is not one of them.
            models: [{ id: "gpt-6.1-sol" }],
            baseUrl: `http://127.0.0.1:${server.address().port}/backend-api`,
          },
        };
      if (method === "session.getScratchPath") return { path: join(dataDir, "scratch", "session") };
      if (method === "session.get") return { session: {} };
      throw new Error(method);
    },
  };
  const call = (args) =>
    createImageGenerationTool({
      dataDir,
      getHost: () => host,
      resolveAuth: async () => ({ apiKey: "chatgpt-account-token" }),
    })({ sessionId: "session", toolCallId: "call", args, signal: new AbortController().signal });

  const batch = await call({ items: [{ prompt: "cover" }] });
  assert.equal(batch.ok, true);
  assert.deepEqual(await readFile(batch.content.results[0].path), png);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/backend-api/codex/images/generations");
  assert.equal(requests[0].authorization, "Bearer chatgpt-account-token");
  assert.equal(requests[0].originator, "pi");
  assert.deepEqual(JSON.parse(requests[0].body), { model: "gpt-image-2.5", prompt: "cover", size: "auto" });

  const edited = await call({
    items: [{ prompt: "make it blue", images: [batch.content.results[0].path] }],
  });
  assert.equal(edited.ok, true);
  assert.equal(requests.at(-1).url, "/backend-api/codex/images/edits");
  assert.equal(requests.at(-1).contentType, "application/json");
  assert.match(requests.at(-1).body, /"image_url":"data:image\/png;base64,/);
});

test("ChatGPT subscription generates and edits via the session Responses model without setup", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-chatgpt-auto-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body), auth: init.headers.get("authorization") });
    return Response.json({ output: [{ type: "image_generation_call", result: png.toString("base64") }] });
  });
  const provider = {
    id: "subscription", enabled: true, hasOauth: true, authKind: "oauth",
    vendorKey: "openai", baseUrl: "https://api.openai.com/v1", models: [{ id: "chat-latest" }],
  };
  const host = {
    async call(method, params) {
      if (method === "settings.get") return { defaultProviderId: "other" };
      if (method === "session.get") return { session: { providerId: provider.id, modelId: "gpt-6.3-astra" } };
      if (method === "providers.get") {
        assert.equal(params.id, provider.id);
        return { provider };
      }
      if (method === "session.getScratchPath") return { path: join(dataDir, "scratch", "session") };
      throw new Error(method);
    },
  };
  const tool = createImageGenerationTool({
    dataDir, getHost: () => host,
    resolveAuth: async id => {
      assert.equal(id, provider.id);
      return { apiKey: "fixture" };
    },
  });
  const call = item => tool({ sessionId: "session", toolCallId: "call", args: { items: [item] },
    signal: new AbortController().signal });
  const generated = await call({ prompt: "city" });
  assert.equal(generated.ok, true, JSON.stringify(generated.content));
  const edited = await call({ prompt: "rain", images: [generated.content.results[0].path] });
  assert.equal(edited.ok, true);
  assert.equal(requests[0].url, "https://api.openai.com/v1/responses");
  assert.equal(requests[0].auth, "Bearer fixture");
  assert.equal(requests[0].body.model, "gpt-6.3-astra");
  assert.deepEqual(requests[0].body.tool_choice, { type: "image_generation" });
  assert.equal(requests[0].body.store, false);
  assert.match(requests[1].body.input[0].content[1].image_url, /^data:image\/png;base64,/);
  provider.baseUrl = "https://example.org/v1";
  assert.equal((await call({ prompt: "blocked" })).errorCode, "IMAGE_NOT_CONFIGURED");
  assert.equal(requests.length, 2);
});

test("single-model custom imports discover image and video capabilities without another settings save", async t => {
  const { mediaModel } = await import("../electron/main/services/media-model.ts");
  const provider = { id: "custom", baseUrl: "https://example.test/v1", apiStyle: "chat_completions",
    authKind: "api_key", models: [{ id: "chat" }] };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([String(url), new Headers(init.headers).get("Authorization")]);
    return Response.json({ data: [
      { id: "chat", supported_endpoint_types: ["openai"] },
      { id: "artist", supported_endpoint_types: ["image-generation"] },
      { id: "director", supported_endpoint_types: ["openai-video"] },
    ] });
  });
  const signal = new AbortController().signal;
  assert.equal(await mediaModel(provider, "image", "fixture", signal), "artist");
  assert.equal(await mediaModel(provider, "video", "fixture", signal), "director");
  assert.equal(await mediaModel({ ...provider, authKind: "oauth" }, "video", "fixture", signal), undefined);
  assert.deepEqual(calls, Array(2).fill(["https://example.test/v1/models", "Bearer fixture"]));
});

test("a Codex image binding without a signed-in credential is refused", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-images-codex-empty-"));
  await rm(dataDir, { recursive: true, force: true });
  const host = {
    call: async (method) => {
      if (method === "settings.get")
        return { imageGeneration: { providerId: "codex-account", modelId: "gpt-image-2" } };
      if (method === "providers.get")
        return {
          provider: {
            id: "codex-account",
            enabled: true,
            authKind: "oauth",
            hasOauth: false,
            vendorKey: "openai-codex",
            models: [],
            baseUrl: "https://chatgpt.example/backend-api",
          },
        };
      throw new Error(method);
    },
  };
  const result = await createImageGenerationTool({ dataDir, getHost: () => host })({
    sessionId: "session",
    toolCallId: "call",
    args: { items: [{ prompt: "cover" }] },
    signal: new AbortController().signal,
  });
  assert.equal(result.errorCode, "IMAGE_MODEL_UNAVAILABLE");
});
