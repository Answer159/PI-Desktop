import { promises as fs } from "node:fs";
import os from "node:os";
import { parseEnv } from "node:util";
import path from "node:path";
import {
  bindingFromModelInfo,
  type ModelInfo,
  type ModelBinding,
  draftMatchesExisting,
  parseCcSwitchConfigJson,
  parseCcSwitchProviders,
  parseClaudeCodeModelConfig,
  parseCodexModelConfig,
  parseGeminiModelConfig,
  parseJsonDocument,
  parseOpenCodeModelConfig,
  parsePiAuthModelConfig,
  parsePiModelConfig,
  type CcSwitchProviderRow,
  type ModelConfigImportDraft,
  type ModelConfigImportEnv,
  type QuickModelConfigSource,
} from "@pi-desktop/shared";

/** Re-import is additive. Preserve the user's order, aliases and capability overrides. */
export function importedModelBindings(current: readonly ModelBinding[], discovered: readonly ModelInfo[]) {
  const models = [...current];
  const ids = new Set(current.map(({ id }) => id.trim().toLowerCase()));
  for (const row of discovered) {
    const id = row.modelId.trim();
    if (!id || row.discoveryState !== "published" || ids.has(id.toLowerCase())) continue;
    models.push(bindingFromModelInfo({ ...row, modelId: id }));
    ids.add(id.toLowerCase());
  }
  return models;
}

export type ModelConfigScanOptions = {
  homeDir?: string;
  source?: QuickModelConfigSource;
  env?: ModelConfigImportEnv;
};

async function readText(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function readJson(filePath: string): Promise<unknown | null> {
  const text = await readText(filePath);
  if (text == null) return null;
  return parseJsonDocument(text);
}

async function readFirstJson(...filePaths: string[]): Promise<unknown | null> {
  for (const filePath of filePaths) {
    const value = await readJson(filePath);
    if (value != null) return value;
  }
  return null;
}

export async function scanModelConfigs(
  options: ModelConfigScanOptions = {},
): Promise<ModelConfigImportDraft[]> {
  const home = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  if (options.source === "claude-code") return scanClaude(home, env);
  if (options.source === "codex") return scanCodex(home, env);
  if (options.source === "gemini" || options.source === "antigravity") {
    return scanGemini(home, env, options.source);
  }
  const [ccSwitch, claude, opencode, codex, pi, gemini, antigravity] = await Promise.all([
    scanCcSwitch(home, env),
    scanClaude(home, env),
    scanOpenCode(home, env),
    scanCodex(home, env),
    scanPi(home, env),
    scanGemini(home, env, "gemini"),
    scanGemini(home, env, "antigravity"),
  ]);
  const extra = [...claude, ...opencode, ...codex, ...pi].filter(
    (draft) => !ccSwitch.some((candidate) => draftMatchesExisting(draft, [candidate])),
  );
  const drafts = [...ccSwitch, ...extra];
  for (const candidate of [...antigravity, ...gemini]) {
    if (!draftMatchesExisting(candidate, drafts)) drafts.push(candidate);
  }
  return drafts;
}

async function scanGemini(
  home: string,
  env: ModelConfigImportEnv,
  source: "gemini" | "antigravity",
): Promise<ModelConfigImportDraft[]> {
  const root = source === "gemini" ? env.GEMINI_CLI_HOME?.trim() || home : home;
  if (!path.isAbsolute(root)) return [];
  const dir = source === "gemini"
    ? path.join(root, ".gemini")
    : path.join(root, ".gemini", "antigravity-cli");
  const [config, dotenv] = await Promise.all([
    readText(path.join(dir, "settings.json")),
    readText(path.join(dir, ".env")),
  ]);
  // Treat a key and its endpoint as a pair. Never redirect a process key
  // through a URL from a separate dotenv file, or vice versa.
  let fileEnv: ModelConfigImportEnv;
  try {
    fileEnv = parseEnv(dotenv ?? "");
  } catch {
    return [];
  }
  const credentials = env.GEMINI_API_KEY?.trim() ? env : fileEnv;
  const alternate = credentials === env ? fileEnv : env;
  if (alternate.GOOGLE_GEMINI_BASE_URL?.trim() &&
      alternate.GOOGLE_GEMINI_BASE_URL.trim() !== credentials.GOOGLE_GEMINI_BASE_URL?.trim()) return [];
  return parseGeminiModelConfig(source, config === null ? {} : parseJsonDocument(config), {
    GEMINI_API_KEY: credentials.GEMINI_API_KEY,
    GOOGLE_GEMINI_BASE_URL: credentials.GOOGLE_GEMINI_BASE_URL,
    GEMINI_MODEL: env.GEMINI_MODEL || fileEnv.GEMINI_MODEL,
    GOOGLE_GENAI_USE_VERTEXAI: env.GOOGLE_GENAI_USE_VERTEXAI || fileEnv.GOOGLE_GENAI_USE_VERTEXAI,
  });
}

async function scanClaude(home: string, env: ModelConfigImportEnv): Promise<ModelConfigImportDraft[]> {
  const dir = env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude");
  if (!path.isAbsolute(dir)) return [];
  const settings = await readJson(path.join(dir, "settings.json"));
  const local = await readJson(path.join(dir, "settings.local.json"));
  return parseClaudeCodeModelConfig(settings, local);
}

async function scanOpenCode(
  home: string,
  env: ModelConfigImportEnv,
): Promise<ModelConfigImportDraft[]> {
  const configDir = path.join(home, ".config", "opencode");
  const config =
    (await readJson(path.join(configDir, "opencode.json"))) ??
    (await readJson(path.join(configDir, "opencode.jsonc")));
  const auth =
    (await readJson(path.join(home, ".local", "share", "opencode", "auth.json"))) ??
    (await readJson(path.join(configDir, "auth.json")));
  return parseOpenCodeModelConfig(config, auth, env);
}

async function scanCodex(
  home: string,
  env: ModelConfigImportEnv,
): Promise<ModelConfigImportDraft[]> {
  const dir = env.CODEX_HOME?.trim() || path.join(home, ".codex");
  if (!path.isAbsolute(dir)) return [];
  const text = await readText(path.join(dir, "config.toml"));
  if (text == null) return [];
  const profiles = parseCodexModelConfig(text, env);
  if (profiles.length || /^\s*\[model_providers[.\]]/m.test(text)) return profiles;
  // Only the built-in OpenAI endpoint may inherit the default credential.
  // An arbitrary custom endpoint must declare its own API key or env_key.
  if (/^\s*(?:openai_base_url|profile)\s*=/m.test(text) ||
      /^\s*model_provider\s*=(?![ \t]*["']openai["'][ \t]*(?:#.*)?$)/m.test(text)) return [];
  const key = env.OPENAI_API_KEY?.trim() || (await readJson(path.join(dir, "auth.json")) as
    { OPENAI_API_KEY?: unknown } | null)?.OPENAI_API_KEY;
  if (typeof key !== "string" || !key.trim()) return [];
  return parseCodexModelConfig(text + `
[model_providers.openai]
name = "OpenAI"
base_url = "https://api.openai.com/v1"
wire_api = "responses"
env_key = "OPENAI_API_KEY"
`, { OPENAI_API_KEY: key });
}

async function scanPi(
  home: string,
  env: ModelConfigImportEnv,
): Promise<ModelConfigImportDraft[]> {
  const agentDir = path.join(home, ".pi", "agent");
  const fallbackDir = path.join(home, ".pi");
  const [models, auth, modelsStore] = await Promise.all([
    readFirstJson(
      path.join(agentDir, "models.json"),
      path.join(fallbackDir, "models.json"),
    ),
    readFirstJson(
      path.join(agentDir, "auth.json"),
      path.join(fallbackDir, "auth.json"),
    ),
    // Pi caches the resolved catalog (including built-in providers) beside
    // models.json. It is the only place an auth-only provider's base URL and
    // model limits are available.
    readFirstJson(
      path.join(agentDir, "models-store.json"),
      path.join(fallbackDir, "models-store.json"),
    ),
  ]);
  const drafts = parsePiModelConfig(models, env);
  const authConfig = parsePiAuthModelConfig(auth, modelsStore, env);
  const byProvider = new Map(drafts.map((draft) => [draft.externalId, draft]));
  for (const draft of authConfig.drafts) {
    // models.json stays authoritative when it already describes the provider.
    if (byProvider.has(draft.externalId)) continue;
    drafts.push(draft);
    byProvider.set(draft.externalId, draft);
  }
  return drafts.map((draft) => {
    if (draft.hasSecret) return draft;
    const secret = authConfig.apiKeys[draft.externalId];
    // A models.json `env:`/`$VAR` reference can resolve to nothing in the
    // Desktop process; auth.json still holds the key Pi actually uses.
    return secret ? { ...draft, secretValue: secret, hasSecret: true } : draft;
  });
}

async function scanCcSwitch(
  home: string,
  env: ModelConfigImportEnv,
): Promise<ModelConfigImportDraft[]> {
  const dir = path.join(home, ".cc-switch");
  const dbRows = await readCcSwitchSqlite(path.join(dir, "cc-switch.db"));
  if (dbRows.length > 0) return parseCcSwitchProviders(dbRows, env);
  const json = await readJson(path.join(dir, "config.json"));
  return parseCcSwitchProviders(parseCcSwitchConfigJson(json), env);
}

async function readCcSwitchSqlite(filePath: string): Promise<CcSwitchProviderRow[]> {
  try {
    await fs.access(filePath);
  } catch {
    return [];
  }
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(filePath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          "SELECT id, app_type AS appType, name, settings_config AS settingsConfig FROM providers",
        )
        .all() as Array<{
        id: string;
        appType: string;
        name: string;
        settingsConfig: string;
      }>;
      return rows.map((row) => ({
        id: String(row.id ?? ""),
        appType: String(row.appType ?? ""),
        name: String(row.name || row.id || ""),
        settingsConfig: parseJsonDocument(String(row.settingsConfig ?? "{}")),
      }));
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}
