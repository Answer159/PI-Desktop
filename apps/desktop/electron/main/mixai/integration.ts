import {
  CATALOG_DEFAULT_CONTEXT_WINDOW, CATALOG_DEFAULT_MAX_TOKENS, ErrorCodes, MIXAI_INFERENCE_BASE_URL,
  type IagentLoginResult, type IagentStatus, type IagentUpdate, type MixaiLoginError,
  type ModelInfo, type ProviderPublic,
} from "@pi-desktop/shared";
import type { IagentIntegration } from "../iagent/integration.ts";
import { createMixaiAccount } from "./account.ts";
import { createMixaiClient, type HostCall, MixaiError, mixaiScope, object } from "./client.ts";
import { createMixaiTokens, type SessionKey } from "./tokens.ts";

const refreshInterval = 60_000;
const chatGroups = ["oai", "ccmax", "gemini", "claude pro", "kiro", "oai-pro"] as const;
type ChatGroup = typeof chatGroups[number] | "";
const inferenceModelsPath = new URL(`${MIXAI_INFERENCE_BASE_URL}/models`).pathname;
const nonChat = /(?:embed(?:ding)?|rerank|moderation|whisper|transcri|\btts\b|\bspeech\b|gpt[-_. ]?image|dall[-_. ]?e|imagen|midjourney|grok[-_. ]?imagine|\bsora\b|\bveo\b)/i;

type Snapshot = SessionKey & { group: ChatGroup; provider: ProviderPublic; choices: ModelInfo[]; syncedAt: number };

function project(data: unknown, userId: number, group: ChatGroup, session: SessionKey, now: number): Snapshot {
  if (!Array.isArray(data)) throw new MixaiError("protocol");
  const id = `${mixaiScope}:${userId}:${encodeURIComponent(group || "default")}`;
  const ids = new Set<string>();
  for (const value of data) {
    const row = object(value);
    if (typeof row.id !== "string" || !row.id.trim() || row.id.length > 300) throw new MixaiError("protocol");
    const endpoints = row.supported_endpoint_types;
    if (Array.isArray(endpoints) && endpoints.length && !endpoints.includes("openai")) continue;
    if (!nonChat.test(row.id)) ids.add(row.id);
  }
  const date = new Date(now).toISOString();
  const choices: ModelInfo[] = [...ids].map((modelId) => ({
    modelId, displayName: modelId, providerId: id, capabilities: ["text"], source: "discovered",
    contextWindow: CATALOG_DEFAULT_CONTEXT_WINDOW, maxTokens: CATALOG_DEFAULT_MAX_TOKENS, discoveryState: "published",
  }));
  const provider: ProviderPublic = {
    id, name: group ? `MixAI · ${group}` : "MixAI", type: "openai_compatible", vendorKey: "custom", authKind: "api_key",
    apiStyle: "chat_completions", protocol: "chat_completions", baseUrl: MIXAI_INFERENCE_BASE_URL,
    managedBy: "iagent", hasSecret: true, enabled: true, createdAt: date, updatedAt: date,
    supportsReasoning: false, supportedThinkingLevels: [],
    models: choices.map(({ modelId }) => ({
      id: modelId, thinkingLevels: [], defaultThinkingLevel: null,
      contextWindow: CATALOG_DEFAULT_CONTEXT_WINDOW, contextWindowSource: "catalog",
      maxTokens: CATALOG_DEFAULT_MAX_TOKENS, maxTokensSource: "catalog",
    })),
  };
  return { group, provider, choices, syncedAt: now, ...session };
}

function loginError(error: unknown, confirming = false): MixaiLoginError {
  if (!(error instanceof MixaiError)) return "protocol";
  if (error.kind === "network" || error.status === 429) return "network";
  if (error.kind === "challenge") return "challenge";
  if (error.kind === "rejected") return confirming ? "verification" : "credentials";
  return "protocol";
}

function temporarySyncError(error: unknown) {
  return error instanceof MixaiError && (error.kind === "network" || error.status === 429 || error.status === 408);
}

function unavailable() {
  return Object.assign(new Error("This relay model is unavailable. Select an active model."), {
    errorCode: ErrorCodes.MODEL_NOT_CONFIGURED,
  });
}

export function createMixaiIntegration(options: {
  call: HostCall;
  fetchImpl?: typeof fetch;
  language?: () => string;
  now?: () => number;
  onChange?: (update: IagentUpdate) => void;
  onBackgroundError?: (area: "groups" | "token" | "catalog" | "logout", status?: number) => void;
}): IagentIntegration {
  const now = options.now ?? Date.now;
  const request = createMixaiClient(options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init)), options.language ?? (() => "en"), now);
  const account = createMixaiAccount(options.call, request, now);
  const token = createMixaiTokens(account, options.call, now);
  let queue: Promise<unknown> = Promise.resolve();
  const snapshots = new Map<string, Snapshot>();
  const failedGroups = new Set<ChatGroup>();
  let retryAt = 0;
  let attemptedAt = -Infinity;
  let groupsFailed = false;
  let catalogVersion = "";
  let pendingRefresh: Promise<IagentStatus> | undefined;

  const secretRef = "mixai:catalog-preview:v1";
  let loadedFor: number | undefined;

  async function restorePreview(userId: number) {
    if (loadedFor === userId) return;
    clearCatalog();
    loadedFor = userId;
    try {
      const { value } = await options.call<{ value?: string }>("secrets.getForRuntime", { secretRef });
      if (!value) return;
      const saved = JSON.parse(value);
      if (saved.userId !== userId || !Array.isArray(saved.groups)) return;
      for (const { group, models, syncedAt } of saved.groups) {
        if (group !== "" && !chatGroups.includes(group)) continue;
        if (!Number.isFinite(syncedAt) || syncedAt > now() || now() - syncedAt > 7 * 86400000) continue;
        const preview = project(models, userId, group, { tokenId: 0, key: "" }, syncedAt);
        snapshots.set(preview.provider.id, preview);
      }
      groupsFailed = snapshots.size > 0;
    } catch {
      snapshots.clear();
    }
  }

  function exclusive<T>(fn: () => Promise<T>) {
    const result = queue.then(fn);
    queue = result.catch(() => undefined);
    return result;
  }

  async function status(): Promise<IagentStatus> {
    const { user, expired } = await account.status();
    if (user && !expired) await restorePreview(user.id);
    else if (loadedFor !== undefined) {
      clearCatalog();
      await options.call("secrets.delete", { secretRef }).catch(() => undefined);
    }
    const syncedGroups = [...snapshots.values()];
    const syncFailed = groupsFailed || failedGroups.size > 0;
    const hasModels = syncedGroups.some(({ choices }) => choices.length > 0);
    return {
      account: user,
      sync: expired ? "expired" : syncFailed ? "stale" : hasModels ? "ready" : syncedGroups.length ? "empty" : "idle",
      syncedAt: syncedGroups.length ? Math.max(...syncedGroups.map(({ syncedAt }) => syncedAt)) : undefined,
      groups: syncedGroups.map(({ group, provider, choices }) => ({ id: provider.id, name: group || provider.name, models: choices.length })),
    };
  }

  async function publish() {
    const current = await status();
    if (current.account && current.sync !== "expired") {
      // Store only public IDs. Session keys stay in memory and are revalidated before use.
      const groups = catalog().map(({ group, choices, syncedAt }) => ({
        group, syncedAt, models: choices.map(({ modelId }) => ({ id: modelId })),
      }));
      const value = JSON.stringify({ userId: current.account.id, groups });
      await options.call("secrets.set", { secretRef, value }).catch(() => undefined);
    }
    const version = JSON.stringify([...snapshots.values()].map(({ provider, choices }) => [provider.id, choices.map(({ modelId }) => modelId)]));
    const catalogChanged = version !== catalogVersion;
    catalogVersion = version;
    options.onChange?.({ status: current, catalogChanged });
    return current;
  }

  // Media groups are queried only for an approved generation request. Never
  // advertise them as chat providers or reuse another account's group token.
  function resolveMedia(providerId: string, kind: "image" | "video") {
    return exclusive(async () => {
      const { user, expired } = await account.status();
      if (!user || expired || !providerId.startsWith(mixaiScope + ":" + user.id + ":")) return;
      await restorePreview(user.id);
      const current = snapshots.get(providerId);
      if (!current) return;
      const available = object(await account.authenticated("/api/user/self/groups"));
      const dedicated = kind === "video" ? /video|seedance|veo|sora|kling/i : /image|gptimg|banana|imagen/i;
      const groups = new Set([current.group, ...Object.keys(available).filter(name => dedicated.test(name)),
        ...catalog().map(entry => entry.group)]);
      const capability = kind === "video" ? "openai-video" : "image-generation";
      for (const group of groups) {
        if (group && !Object.hasOwn(available, group)) continue;
        const previous = catalog().find(entry => entry.group === group);
        const { key } = await token(user.id, group, group !== current.group && dedicated.test(group), previous);
        const { data } = await request(inferenceModelsPath, { access: key, relay: true });
        if (!Array.isArray(data)) throw new MixaiError("protocol");
        const models = data.map(object).filter(row => typeof row.id === "string" && row.id.trim() &&
          row.id.length <= 300 && Array.isArray(row.supported_endpoint_types) &&
          row.supported_endpoint_types.includes(capability));
        const match = models.find(row => kind === "image" && /^gpt-image/i.test(String(row.id))) ?? models[0];
        if (!match) continue;
        const assertCurrent = () => {
          if (loadedFor !== user.id || !snapshots.has(providerId)) throw unavailable();
        };
        assertCurrent();
        return {
          endpoint: {
            providerId: mixaiScope + ":" + user.id + ":" + encodeURIComponent(group || "default"),
            baseUrl: MIXAI_INFERENCE_BASE_URL, modelId: String(match.id), apiKey: key, authKind: "api_key",
          },
          assertCurrent,
        };
      }
    });
  }

  async function authorizedGroups(): Promise<ChatGroup[] | undefined> {
    try {
      const available = object(await account.authenticated("/api/user/self/groups"));
      const groups = chatGroups.filter((group) => Object.hasOwn(available, group));
      const selected: ChatGroup[] = groups.length ? groups : [""];
      groupsFailed = false;
      for (const [id, snapshot] of snapshots) {
        if (!selected.includes(snapshot.group)) snapshots.delete(id);
      }
      for (const group of failedGroups) {
        if (!selected.includes(group)) failedGroups.delete(group);
      }
      return selected;
    } catch (error) {
      if (!temporarySyncError(error)) snapshots.clear();
      if (error instanceof MixaiError && error.retryAt) retryAt = Math.max(retryAt, error.retryAt);
      groupsFailed = true;
      options.onBackgroundError?.("groups", error instanceof MixaiError ? error.status : undefined);
      return undefined;
    }
  }

  async function syncGroup(userId: number, group: ChatGroup, allowCreate: boolean) {
    let area: "token" | "catalog" = "token";
    try {
      const previous = loadedFor === userId ? catalog().find(entry => entry.group === group) : undefined;
      const session = await token(userId, group, allowCreate, previous);
      area = "catalog";
      const result = await request(inferenceModelsPath, { access: session.key, relay: true });
      const snapshot = project(result.data, userId, group, session, now());
      snapshots.set(snapshot.provider.id, snapshot);
      failedGroups.delete(group);
    } catch (error) {
      for (const [id, snapshot] of snapshots) {
        if (snapshot.group === group && !temporarySyncError(error)) snapshots.delete(id);
      }
      if (error instanceof MixaiError && error.retryAt) retryAt = Math.max(retryAt, error.retryAt);
      failedGroups.add(group);
      options.onBackgroundError?.(area, error instanceof MixaiError ? error.status : undefined);
    }
  }

  async function sync(force: boolean) {
    const { user, expired } = await account.status();
    if (!user || expired || now() < retryAt) return status();
    if (!force && !retryAt && now() - attemptedAt < (groupsFailed || failedGroups.size ? 10_000 : refreshInterval)) return status();
    retryAt = 0;
    await restorePreview(user.id);
    attemptedAt = now();
    const groups = await authorizedGroups();
    for (const group of groups ?? []) {
      await syncGroup(user.id, group, true);
      if (retryAt || (await account.status()).expired) break;
    }
    return publish();
  }

  function clearCatalog() {
    loadedFor = undefined;
    retryAt = 0;
    snapshots.clear();
    failedGroups.clear();
    groupsFailed = false;
    attemptedAt = -Infinity;
  }

  function catalog() {
    return [...snapshots.values()].sort((left, right) => chatGroups.indexOf(left.group as typeof chatGroups[number]) - chatGroups.indexOf(right.group as typeof chatGroups[number]));
  }

  function refresh(force = false) {
    if (pendingRefresh) return pendingRefresh;
    pendingRefresh = exclusive(() => sync(force)).finally(() => { pendingRefresh = undefined; });
    return pendingRefresh;
  }

  return {
    status: () => exclusive(status),
    refresh,
    async reapplyMetadata() { /* MixAI publishes its own model IDs through the relay API. */ },
    login: (input): Promise<IagentLoginResult> => exclusive(async () => {
      let challengeId: string | undefined;
      try { challengeId = await account.login(input?.email, input?.password); }
      catch (error) { return { requiresTwoFactor: false, status: { ...await status(), loginError: loginError(error) } }; }
      if (challengeId) return { requiresTwoFactor: true, challengeId };
      clearCatalog();
      return { requiresTwoFactor: false, status: await sync(true) };
    }),
    confirm: (input) => exclusive(async () => {
      try { await account.confirm(input?.challengeId, input?.code); }
      catch (error) { return { ...await status(), loginError: loginError(error, true) }; }
      clearCatalog();
      return sync(true);
    }),
    logout: () => exclusive(async () => {
      const previous = await account.logout();
      await options.call("secrets.delete", { secretRef }).catch(() => undefined);
      clearCatalog();
      if (previous) void request("/api/user/auth/logout", { method: "POST", access: previous.access, refresh: previous })
        .catch(() => options.onBackgroundError?.("logout"));
      return publish();
    }),
    providers: () => catalog().filter(({ choices }) => choices.length > 0).map(({ provider }) => provider),
    modelChoices: (id) => snapshots.get(id)?.choices ?? [],
    resolveChat: (id, modelId) => exclusive(async () => {
      const previous = snapshots.get(id);
      const { user, expired } = await account.status();
      if (!previous || !user || expired) throw unavailable();
      const groups = await authorizedGroups();
      if (groups?.includes(previous.group)) await syncGroup(user.id, previous.group, false);
      await publish();
      const snapshot = snapshots.get(id);
      if (!groups || !snapshot?.key || failedGroups.has(previous.group) || !snapshot?.choices.some((choice) => choice.modelId === modelId)) throw unavailable();
      return { provider: snapshot.provider, modelId, value: snapshot.key };
    }),
    resolveMedia,
    // The legacy iAgent resolver lacks the session account identity.
    async imageEndpoint() { return undefined; },
    async setImageModel() { throw unavailable(); },
  };
}
