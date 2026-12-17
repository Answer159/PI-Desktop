import { readMainSource } from "./helpers/source-contracts.mjs";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const { scanModelConfigs, importedModelBindings } = await import("../electron/main/importers/model-config.ts");
const { publicModelConfigCandidate, configuredChatModels } = await import("@pi-desktop/shared");

test("import adds the full published catalog once and retains custom bindings", () => {
  const existing = { id: "chat", alias: "My default", contextWindow: 8192 };
  const rows = ["CHAT", " gpt-image-2 ", "other", "other", "veo-3"].map(modelId => ({
    modelId, discoveryState: "published", contextWindow: 64000,
  }));
  rows.push({ modelId: "old", discoveryState: "unlisted" });
  const merged = importedModelBindings([existing], rows);
  assert.deepEqual(merged.map(m => m.id), ["chat", "gpt-image-2", "other", "veo-3"]);
  assert.deepEqual(merged[0], existing);
  assert.equal(merged[2].contextWindow, 64000);
  const menu = configuredChatModels({ id: "provider", models: merged });
  assert.deepEqual(menu.map(m => m.modelId), ["chat", "other"]);
  assert.deepEqual(importedModelBindings(merged, rows), merged);
});


test("scanModelConfigs reads Claude Code, OpenCode, Codex, and Pi stores", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-model-import-"));
  await mkdir(join(home, ".claude"), { recursive: true });
  await mkdir(join(home, ".config", "opencode"), { recursive: true });
  await mkdir(join(home, ".local", "share", "opencode"), { recursive: true });
  await mkdir(join(home, ".codex"), { recursive: true });
  await mkdir(join(home, ".pi", "agent"), { recursive: true });

  await writeFile(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      env: {
        ANTHROPIC_API_KEY: "sk-claude",
        ANTHROPIC_BASE_URL: "https://proxy.example",
      },
      model: "claude-sonnet",
    }),
  );
  await writeFile(
    join(home, ".config", "opencode", "opencode.json"),
    JSON.stringify({
      provider: {
        ink: {
          npm: "@ai-sdk/openai-compatible",
          name: "ink",
          options: { baseURL: "https://api.oj.ink/v1", apiKey: "sk-oc" },
          models: { "mimo-v2.5": { name: "mimo-v2.5" } },
        },
      },
    }),
  );
  await writeFile(
    join(home, ".codex", "config.toml"),
    `model = "llama3"
[model_providers.local]
name = "Local"
base_url = "http://127.0.0.1:11434/v1"
api_key = "ollama"
wire_api = "chat"
`,
  );
  await writeFile(
    join(home, ".pi", "agent", "models.json"),
    JSON.stringify({
      providers: {
        custom: {
          baseUrl: "https://pi.example/v1",
          api: "openai-completions",
          apiKey: "sk-pi",
          models: [{ id: "pi-model" }],
        },
      },
    }),
  );

  const drafts = await scanModelConfigs({ homeDir: home, env: {} });
  assert.deepEqual(
    drafts.map((d) => `${d.source}:${d.externalId}`).sort(),
    ["claude-code:default", "codex:local", "opencode:ink", "pi:custom"].sort(),
  );
  assert.equal(
    drafts.find((d) => d.source === "claude-code")?.secretValue,
    "sk-claude",
  );
  assert.ok(!JSON.stringify(drafts.map((d) => ({ ...d, secretValue: undefined }))).includes("sk-claude"));
});

test("respects explicit Codex and Claude directories without exposing keys to the renderer", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-model-roots-"));
  const env = { CODEX_HOME: join(home, "dev"), CLAUDE_CONFIG_DIR: join(home, "work") };
  await mkdir(env.CODEX_HOME);
  await mkdir(env.CLAUDE_CONFIG_DIR);
  await writeFile(join(env.CODEX_HOME, "config.toml"), `model = "demo"
[model_providers.local]
base_url = "https://models.example/v1"
api_key = "test-key"`);
  await writeFile(join(env.CLAUDE_CONFIG_DIR, "settings.json"), JSON.stringify({
    env: { ANTHROPIC_API_KEY: "test-key", ANTHROPIC_MODEL: "demo" },
  }));
  const candidates = (await scanModelConfigs({ homeDir: home, env })).map(publicModelConfigCandidate);
  assert.deepEqual(candidates.map((row) => row.source).sort(), ["claude-code", "codex"]);
  assert.ok(candidates.every((row) => row.hasSecret));
  assert.ok(!JSON.stringify(candidates).includes("test-key"));
});

test("single-tool scan uses only the built-in Codex API key and never a subscription token", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-codex-import-"));
  const opts = { homeDir: home, env: { CODEX_HOME: home }, source: "codex" };
  const config = join(home, "config.toml");
  await writeFile(config, 'model = "demo"');
  await writeFile(join(home, "auth.json"), JSON.stringify({ tokens: { access_token: "ignored" } }));
  assert.deepEqual(await scanModelConfigs(opts), []);
  await writeFile(join(home, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "example" }));
  const [draft] = await scanModelConfigs(opts);
  assert.equal(draft.secretValue, "example");
  assert.equal(draft.baseUrl, "https://api.openai.com/v1");
  assert.deepEqual(draft.modelIds, ["demo"]);
  await writeFile(config, 'model = "demo"\n[model_providers.other]\nbase_url = "https://other.example/v1"');
  assert.ok((await scanModelConfigs(opts)).every((item) => !item.hasSecret));
});

test("Gemini CLI uses the user dotenv file and API auth, never OAuth, workspace settings or a mixed endpoint", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "pi-gemini-"));
  const dir = join(homeDir, ".gemini");
  await mkdir(dir);
  const opts = { homeDir, source: "gemini", env: {} };
  const settings = join(dir, "settings.json");
  await writeFile(settings, JSON.stringify({ security: { auth: { selectedType: "gemini-api-key" } }, model: { name: "models/gemini-example" } }));
  await writeFile(join(dir, ".env"), 'export GEMINI_API_KEY="fixture-local"\nGOOGLE_GEMINI_BASE_URL=https://gateway.example/google/\n');
  const [draft] = await scanModelConfigs(opts);
  assert.equal(draft.secretValue, "fixture-local");
  assert.deepEqual(publicModelConfigCandidate(draft), {
    source: "gemini", externalId: "default", name: "Gemini CLI", baseUrl: "https://gateway.example/google/v1beta",
    apiStyle: "google_generative_ai", modelIds: ["gemini-example"], hasSecret: true,
  });
  assert.deepEqual(await scanModelConfigs({ ...opts, env: { GEMINI_API_KEY: "fixture-unrelated" } }), []);
  assert.deepEqual(await scanModelConfigs({ ...opts, source: "antigravity" }), []);
  await writeFile(settings, JSON.stringify({ security: { auth: { selectedType: "oauth-personal" } } }));
  assert.deepEqual(await scanModelConfigs(opts), []);
  await writeFile(settings, "{ invalid");
  assert.deepEqual(await scanModelConfigs(opts), []);
});

test("Antigravity imports the selected CLI label only for its configured Gemini endpoint", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "pi-agy-"));
  const dir = join(homeDir, ".gemini", "antigravity-cli");
  await mkdir(dir, { recursive: true });
  const env = { GEMINI_API_KEY: "fixture-agy", GOOGLE_GEMINI_BASE_URL: "https://gateway.example/v1beta" };
  const opts = { homeDir, env, source: "antigravity" };
  const settings = join(dir, "settings.json");
  await writeFile(settings, JSON.stringify({ model: "Gemini 3.5 Flash" }));
  assert.deepEqual(await scanModelConfigs(opts), []);
  const config = { modelProvider: "gemini", model: "Coding", customModelsConfig: { customModels: [
    { label: "Fast", modelName: "gemini-api://gateway.example/models/flash" },
    { label: "Coding", modelName: "gemini-api://https://gateway.example/v1beta/models/code" },
    { label: "Other", modelName: "gemini-api://unrelated.example/models/other" },
  ] } };
  await writeFile(settings, JSON.stringify(config));
  const [draft] = await scanModelConfigs(opts);
  assert.equal(draft.source, "antigravity");
  assert.equal(draft.secretValue, "fixture-agy");
  assert.equal(draft.apiStyle, "google_generative_ai");
  assert.deepEqual(draft.modelIds, ["code", "flash"]);
  assert.ok(!JSON.stringify(publicModelConfigCandidate(draft)).includes("fixture-agy"));
  assert.equal((await scanModelConfigs({ homeDir, env })).length, 1);
  await writeFile(settings, JSON.stringify({ ...config, model: "Other" }));
  assert.deepEqual(await scanModelConfigs(opts), []);
  assert.deepEqual(await scanModelConfigs({ ...opts, env: {} }), []);
});

test("Google API key setup rejects unsafe values and resolves valid defaults", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "pi-gemini-env-"));
  const scan = (env) => scanModelConfigs({ homeDir, source: "gemini", env: { GEMINI_API_KEY: "fixture-gemini", ...env } });
  const [defaultDraft] = await scan({});
  assert.equal(defaultDraft.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
  assert.equal(defaultDraft.vendorKey, "google");
  assert.deepEqual(defaultDraft.modelIds, ["gemini-flash-latest"]);
  for (const env of [
    { GEMINI_API_KEY: "$MISSING" }, { GEMINI_API_KEY: "!read-key" },
    { GOOGLE_GENAI_USE_VERTEXAI: "true" }, { GOOGLE_GEMINI_BASE_URL: "https://user:pass@example.org" },
    { GOOGLE_GEMINI_BASE_URL: "https://example.org?key=fixture" }, { GOOGLE_GEMINI_BASE_URL: "http://example.org" },
    { GEMINI_MODEL: "fixture-gemini" }, { GEMINI_CLI_HOME: "./local" },
  ]) assert.deepEqual(await scan(env), []);
  const [local] = await scan({ GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:7777/v1beta/", GEMINI_MODEL: "gemini-demo" });
  assert.equal(local.baseUrl, "http://127.0.0.1:7777/v1beta");
  assert.deepEqual(local.modelIds, ["gemini-demo"]);
});

test("scanModelConfigs returns nothing when the home directory is empty", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-model-import-empty-"));
  const drafts = await scanModelConfigs({ homeDir: home, env: {} });
  assert.deepEqual(drafts, []);
});

test("model settings embeds the model-config importer while retaining its protocol", async () => {
  const { readFile } = await import("node:fs/promises");
  const modelPage = await readFile(
    new URL("../src/components/settings/ModelConfigPage.tsx", import.meta.url),
    "utf8",
  );
  const modelImport = await readFile(
    new URL("../src/features/settings/imports/ModelConfigImportPanel.tsx", import.meta.url),
    "utf8",
  );
  const apiSource = await readFile(new URL("../src/lib/api.ts", import.meta.url), "utf8");
  const protocol = await readFile(
    new URL("../../../packages/shared/src/protocol.ts", import.meta.url),
    "utf8",
  );
  const mainSource = await readMainSource();
  assert.match(modelPage, /ImportToggleButton/);
  assert.match(modelPage, /<ModelConfigImportPanel \/>/);
  assert.match(modelImport, /scanImportModelConfigs/);
  assert.match(apiSource, /modelConfigImportScan/);
  assert.match(protocol, /pi-desktop\/modelConfig\/importScan/);
  assert.match(mainSource, /providers\.create/);
  assert.match(mainSource, /providers\.getSecret/);
  assert.match(mainSource, /secretValue: draft\.secretValue/);
  assert.match(mainSource, /publicModelConfigCandidate/);
});

test("scanModelConfigs keeps same-endpoint CC Switch profiles with different keys", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-cc-switch-import-"));
  await mkdir(join(home, ".claude"), { recursive: true });
  await mkdir(join(home, ".cc-switch"), { recursive: true });
  await writeFile(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      env: {
        ANTHROPIC_API_KEY: "sk-cc",
        ANTHROPIC_BASE_URL: "https://cc.example/v1",
      },
      model: "claude-sonnet",
    }),
  );
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(home, ".cc-switch", "cc-switch.db"));
  db.exec(
    "CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT)",
  );
  db.prepare("INSERT INTO providers VALUES (?, ?, ?, ?)").run(
    "packy",
    "claude",
    "Packy",
    JSON.stringify({
      env: {
        ANTHROPIC_API_KEY: "sk-cc",
        ANTHROPIC_BASE_URL: "https://cc.example/v1",
        ANTHROPIC_MODEL: "claude-sonnet",
      },
    }),
  );
  db.prepare("INSERT INTO providers VALUES (?, ?, ?, ?)").run(
    "other",
    "claude",
    "Other",
    JSON.stringify({
      env: {
        ANTHROPIC_API_KEY: "sk-other",
        ANTHROPIC_BASE_URL: "https://cc.example/v1",
        ANTHROPIC_MODEL: "claude-haiku",
      },
    }),
  );
  db.close();

  const drafts = await scanModelConfigs({ homeDir: home, env: {} });
  assert.deepEqual(
    drafts.map((d) => `${d.source}:${d.externalId}`).sort(),
    ["cc-switch:claude:other", "cc-switch:claude:packy"].sort(),
  );
  assert.equal(drafts.find((d) => d.externalId === "claude:packy")?.name, "Packy");
  assert.equal(drafts.find((d) => d.externalId === "claude:packy")?.secretValue, "sk-cc");
  assert.equal(drafts.find((d) => d.externalId === "claude:other")?.secretValue, "sk-other");
});

test("CC Switch and the Gemini CLI share one native discovery endpoint", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "pi-cc-gemini-"));
  await mkdir(join(homeDir, ".cc-switch"));
  await mkdir(join(homeDir, ".gemini"));
  const env = {
    GEMINI_API_KEY: "fixture-local",
    GOOGLE_GEMINI_BASE_URL: "https://gateway.example/google",
    GEMINI_MODEL: "gemini-primary",
  };
  await writeFile(join(homeDir, ".gemini", ".env"),
    Object.entries(env).map(([key, value]) => key + "=" + value).join("\n"));
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(homeDir, ".cc-switch", "cc-switch.db"));
  db.exec("CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT)");
  db.prepare("INSERT INTO providers VALUES (?, ?, ?, ?)").run(
    "gateway", "gemini", "Gateway", JSON.stringify({ env }),
  );
  db.close();
  const drafts = await scanModelConfigs({ homeDir, env: {} });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].source, "cc-switch");
  assert.equal(drafts[0].baseUrl, "https://gateway.example/google/v1beta");
  assert.equal(drafts[0].apiStyle, "google_generative_ai");
  assert.deepEqual(drafts[0].modelIds, ["gemini-primary"]);
});

// Regression: issue #588. Reproduces the reporter's scenario — a stale
// cc-switch v18 pi snapshot missing one model, plus a newer ~/.pi/agent/models.json
// that lists all ten. The old code returned the snapshot under the "cc-switch"
// source and silently dropped the tenth model. The fix routes pi rows through
// the "pi" scanner so the authoritative file wins.
test("scanModelConfigs keeps the pi native config authoritative when a cc-switch snapshot exists", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-cc-switch-pi-"));
  await mkdir(join(home, ".pi", "agent"), { recursive: true });
  await mkdir(join(home, ".cc-switch"), { recursive: true });

  // Newer, authoritative pi config with ten models.
  await writeFile(
    join(home, ".pi", "agent", "models.json"),
    JSON.stringify({
      providers: {
        "opencode-go": {
          name: "opencode-go",
          baseUrl: "https://api.oj.ink/v1",
          api: "openai-completions",
          apiKey: "sk-pi",
          models: Array.from({ length: 10 }, (_, i) => ({ id: `m${i + 1}` })),
        },
      },
    }),
  );

  // Stale cc-switch snapshot: same endpoint + key, only nine models, and a
  // renamed label that used to leak into the UI.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(home, ".cc-switch", "cc-switch.db"));
  db.exec(
    "CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT)",
  );
  db.prepare("INSERT INTO providers VALUES (?, ?, ?, ?)").run(
    "opencode-go",
    "pi",
    "OpenCode Zen Go",
    JSON.stringify({
      baseUrl: "https://api.oj.ink/v1",
      api: "openai-completions",
      apiKey: "sk-pi",
      models: Array.from({ length: 9 }, (_, i) => ({ id: `m${i + 1}` })),
    }),
  );
  db.close();

  const drafts = await scanModelConfigs({ homeDir: home, env: {} });
  const piDrafts = drafts.filter((d) => d.source === "pi");
  const ccDrafts = drafts.filter((d) => d.source === "cc-switch");
  assert.equal(ccDrafts.length, 0, "no pi rows should surface under the cc-switch source");
  assert.equal(piDrafts.length, 1);
  assert.equal(piDrafts[0].externalId, "opencode-go");
  assert.equal(piDrafts[0].name, "opencode-go");
  assert.equal(piDrafts[0].modelIds.length, 10);
  assert.ok(piDrafts[0].modelIds.includes("m10"));
});

// Regression: Settings → Models only read models.json, so providers connected
// through `pi /login` (auth.json only) never appeared in the Pi group. The scan
// now pairs auth.json API keys with Pi's cached catalog and fills keys that
// models.json references through an unresolved environment variable.
test("scanModelConfigs imports Pi auth-only providers and fills unresolved model keys", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-agent-auth-import-"));
  const agentDir = join(home, ".pi", "agent");
  await mkdir(agentDir, { recursive: true });

  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        custom: {
          baseUrl: "https://custom.example/v1",
          api: "openai-completions",
          apiKey: "env:CUSTOM_KEY",
          models: [{ id: "custom-model" }],
        },
      },
    }),
  );
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({
      custom: { type: "api_key", key: "sk-custom-auth" },
      deepseek: { type: "api_key", key: "sk-deepseek" },
      command: { type: "api_key", key: "!security find-generic-password" },
      codex: { type: "oauth", access: "oauth-access" },
    }),
  );
  await writeFile(
    join(agentDir, "models-store.json"),
    JSON.stringify({
      deepseek: {
        models: [
          {
            id: "deepseek-flash",
            api: "openai-completions",
            baseUrl: "https://api.deepseek.com",
            reasoning: true,
            contextWindow: 1000000,
            maxTokens: 384000,
          },
        ],
      },
      codex: {
        models: [
          {
            id: "gpt-6-sol",
            api: "openai-codex-responses",
            baseUrl: "https://chatgpt.com/backend-api",
          },
        ],
      },
    }),
  );

  const drafts = await scanModelConfigs({ homeDir: home, env: {} });
  const piDrafts = drafts.filter((draft) => draft.source === "pi");
  assert.deepEqual(
    piDrafts.map((draft) => draft.externalId).sort(),
    ["custom", "deepseek"],
  );
  assert.equal(piDrafts.find((draft) => draft.externalId === "custom")?.secretValue, "sk-custom-auth");
  assert.equal(piDrafts.find((draft) => draft.externalId === "deepseek")?.secretValue, "sk-deepseek");
  assert.ok(!piDrafts.some((draft) => draft.externalId === "codex"));
  assert.ok(!piDrafts.some((draft) => draft.externalId === "command"));
  assert.ok(
    !JSON.stringify(piDrafts.map((draft) => publicModelConfigCandidate(draft))).includes(
      "sk-custom-auth",
    ),
  );
  assert.ok(
    !JSON.stringify(piDrafts.map((draft) => publicModelConfigCandidate(draft))).includes(
      "sk-deepseek",
    ),
  );
});

// Regression: readPi originally used `promise ?? fallbackPromise`, which never
// awaited the left side and therefore never read the documented ~/.pi fallback.
test("scanModelConfigs reads Pi fallback files directly under ~/.pi", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-fallback-import-"));
  const configDir = join(home, ".pi");
  await mkdir(configDir, { recursive: true });

  await writeFile(
    join(configDir, "models.json"),
    JSON.stringify({
      providers: {
        legacy: {
          baseUrl: "https://legacy.example/v1",
          api: "openai-completions",
          apiKey: "env:LEGACY_KEY",
          models: [{ id: "legacy-model" }],
        },
      },
    }),
  );
  await writeFile(
    join(configDir, "auth.json"),
    JSON.stringify({
      legacy: { type: "api_key", key: "sk-legacy" },
      "auth-only": { type: "api_key", key: "sk-auth-only" },
    }),
  );
  await writeFile(
    join(configDir, "models-store.json"),
    JSON.stringify({
      "auth-only": {
        models: [
          {
            id: "auth-model",
            api: "openai-completions",
            baseUrl: "https://auth.example/v1",
          },
        ],
      },
    }),
  );

  const drafts = (await scanModelConfigs({ homeDir: home, env: {} })).filter(
    (draft) => draft.source === "pi",
  );
  assert.deepEqual(
    drafts.map((draft) => draft.externalId).sort(),
    ["auth-only", "legacy"],
  );
  assert.equal(
    drafts.find((draft) => draft.externalId === "legacy")?.secretValue,
    "sk-legacy",
  );
  assert.equal(
    drafts.find((draft) => draft.externalId === "auth-only")?.secretValue,
    "sk-auth-only",
  );
});
