import {
  ErrorCodes, MIXAI_INFERENCE_BASE_URL,
  type IagentLoginResult, type IagentStatus, type IagentUpdate, type MixaiLoginError,
  type IagentImageSelection, type MixaiModelLimits,
} from "@pi-desktop/shared";
import type { IagentIntegration } from "../iagent/integration.ts";
import { parseModelLimits, project, providerId, withModelLimits, type Snapshot } from "./catalog.ts";
import { createMixaiAccount } from "./account.ts";
import { createMixaiClient, type HostCall, MixaiError, object, positiveId } from "./client.ts";
import { createMixaiTokens, type SessionKey, type TokenTarget } from "./tokens.ts";

const refreshInterval = 60_000;
const chatGroups = ["oai", "ccmax", "gemini", "claude pro", "kiro", "oai-pro"] as const;
const inferenceModelsPath = new URL(`${MIXAI_INFERENCE_BASE_URL}/models`).pathname;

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
  const failedGroups = new Set<string>();
  let retryAt = 0;
  let attemptedAt = -Infinity;
  let groupsFailed = false;
  let catalogVersion = "";
  let pendingRefresh: Promise<IagentStatus> | undefined;

  const secretRef = "mixai:catalog-preview:v1";
  let loadedFor: number | undefined;
  let limits: MixaiModelLimits[] = [];
  const limitsRef = (userId: number) => "mixai:model-limits:v1:" + userId;

  async function restorePreview(userId: number) {
    if (loadedFor === userId) return;
    clearCatalog();
    // Keep private account preferences separate from the expiring catalog preview.
    const stored = await options.call<{ value?: string }>("secrets.getForRuntime", { secretRef: limitsRef(userId) });
    if (stored.value) {
      try {
        const rows: unknown = JSON.parse(stored.value);
        if (!Array.isArray(rows)) throw new MixaiError("protocol");
        limits = rows.map(parseModelLimits);
      } catch {
        // Invalid local preferences must not prevent loading the account's live catalog.
        options.onBackgroundError?.("catalog");
      }
    }
    loadedFor = userId;
    try {
      const { value } = await options.call<{ value?: string }>("secrets.getForRuntime", { secretRef });
      if (!value) return;
      const saved = JSON.parse(value);
      if (saved.userId !== userId || !Array.isArray(saved.groups)) return;
      for (const { group, id, label, tokenId, models, syncedAt } of saved.groups) {
        if (typeof group !== "string" || (id !== undefined && (!positiveId(id) || typeof label !== "string"))) continue;
        if (!Number.isFinite(syncedAt) || syncedAt > now() || now() - syncedAt > 7 * 86400000) continue;
        const preview = project(models, userId, { group, id, label }, { tokenId: positiveId(tokenId) ? tokenId : id ?? 0, key: "" }, syncedAt);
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
    const syncedGroups = catalog();
    const imageModels = syncedGroups.flatMap(({ tokenId, provider, images }) =>
      images.map(model => ({ groupId: -tokenId, group: provider.name, model })));
    const syncFailed = groupsFailed || failedGroups.size > 0;
    const hasModels = imageModels.length > 0 || syncedGroups.some(({ choices }) => choices.length > 0);
    return {
      account: user,
      sync: expired ? "expired" : syncFailed ? "stale" : hasModels ? "ready" : attemptedAt !== -Infinity ? "empty" : "idle",
      syncedAt: syncedGroups.length ? Math.max(...syncedGroups.map(({ syncedAt }) => syncedAt)) : undefined,
      groups: syncedGroups.map(({ target, provider, choices }) => ({
        id: provider.id, name: target.label || target.group || provider.name, models: choices.length,
      })),
      imageModels, image: imageModels.find(row => /^gpt-image/i.test(row.model)) ?? imageModels[0],
    };
  }

  async function publish() {
    const current = await status();
    if (current.account && current.sync !== "expired") {
      // Store only public catalog metadata. Session keys stay in memory and are revalidated before use.
      const groups = catalog().map(({ target, tokenId, choices, syncedAt }) => ({
        ...target, tokenId, syncedAt, models: choices.map(({ modelId }) => ({ id: modelId })),
      }));
      const value = JSON.stringify({ userId: current.account.id, groups });
      await options.call("secrets.set", { secretRef, value }).catch(() => undefined);
    }
    const version = JSON.stringify([...snapshots.values()].map(({ provider, choices }) => [provider.id, provider.name, choices.map(({ modelId }) => modelId)]));
    const catalogChanged = version !== catalogVersion;
    catalogVersion = version;
    options.onChange?.({ status: current, catalogChanged });
    return current;
  }

  async function authorizedTargets(userId: number) {
    try {
      const available = object(await account.authenticated("/api/user/self/groups"));
      const groups = chatGroups.filter(group => Object.hasOwn(available, group));
      const { targets, hasPersonal } = await token.inventory(userId, available, groups.length ? groups : [""]);
      const allowed = new Set(targets.map(target => providerId(userId, target)));
      groupsFailed = false;
      for (const id of snapshots.keys()) if (!allowed.has(id)) snapshots.delete(id);
      for (const id of failedGroups) if (!allowed.has(id)) failedGroups.delete(id);
      return { targets, hasPersonal, available };
    } catch (error) {
      if (!temporarySyncError(error)) snapshots.clear();
      if (error instanceof MixaiError && error.retryAt) retryAt = Math.max(retryAt, error.retryAt);
      groupsFailed = true;
      options.onBackgroundError?.("groups", error instanceof MixaiError ? error.status : undefined);
      return undefined;
    }
  }

  async function syncTarget(userId: number, target: TokenTarget, allowCreate: boolean, revealed?: SessionKey) {
    const id = providerId(userId, target);
    let area: "token" | "catalog" = "token";
    try {
      const previous = revealed ?? snapshots.get(id);
      const session = await token.resolve(userId, target, allowCreate, previous);
      area = "catalog";
      const result = await request(inferenceModelsPath, { access: session.key, relay: true });
      const snapshot = project(result.data, userId, target, session, now());
      snapshots.set(id, snapshot);
      failedGroups.delete(id);
      return snapshot;
    } catch (error) {
      if (!temporarySyncError(error)) snapshots.delete(id);
      if (error instanceof MixaiError && error.retryAt) retryAt = Math.max(retryAt, error.retryAt);
      failedGroups.add(id);
      options.onBackgroundError?.(area, error instanceof MixaiError ? error.status : undefined);
      return undefined;
    }
  }

  // Only an approved tool request may resolve a media credential. Explicit
  // selections never fall through to a different key or model.
  function media(source: string | undefined, kind: "image" | "video", choice?: IagentImageSelection | null) {
    return exclusive(async () => {
      const { user, expired } = await account.status();
      if (!user || expired || (choice && choice.accountId !== user.id)) return;
      await restorePreview(user.id);
      if (source && !snapshots.has(source)) return;
      if (!source && !choice && !catalog().some(entry => entry.images.length)) return;
      const inventory = await authorizedTargets(user.id);
      if (!inventory || (source && !snapshots.has(source))) return;
      const { targets, available, hasPersonal } = inventory;
      const candidates = targets.filter(target => {
        const id = providerId(user.id, target);
        const entry = snapshots.get(id);
        if (choice) return (target.id ?? entry?.tokenId) === -choice.groupId;
        return id === source || (kind === "image" ? entry?.images.length : entry?.videos.length);
      });
      candidates.sort((a, b) => Number(providerId(user.id, b) === source) - Number(providerId(user.id, a) === source));
      if (!choice && !hasPersonal) {
        const dedicated = kind === "video" ? /video|seedance|veo|sora|kling/i : /image|gptimg|banana|imagen/i;
        for (const group of Object.keys(available)) {
          if (dedicated.test(group) && !targets.some(target => target.group === group)) candidates.push({ group });
        }
      }
      for (const target of candidates) {
        const entry = await syncTarget(user.id, target, !hasPersonal && !choice && !targets.includes(target));
        if (!entry) {
          if (choice || providerId(user.id, target) === source || retryAt || (await account.status()).expired) break;
          continue;
        }
        const models = kind === "image" ? entry.images : entry.videos;
        const modelId = choice ? choice.model : models.find(model => /^gpt-image/i.test(model)) ?? models[0];
        if (!modelId || !models.includes(modelId) || (choice && -entry.tokenId !== choice.groupId)) continue;
        const assertCurrent = () => {
          const live = snapshots.get(entry.provider.id);
          if (loadedFor !== user.id || failedGroups.has(entry.provider.id) || (source && !snapshots.has(source)) ||
              !live || live.key !== entry.key || !(kind === "image" ? live.images : live.videos).includes(modelId)) {
            throw unavailable();
          }
        };
        assertCurrent();
        return {
          endpoint: {
            providerId: entry.provider.id, baseUrl: MIXAI_INFERENCE_BASE_URL,
            modelId, apiKey: entry.key, authKind: "api_key" as const,
          },
          assertCurrent,
        };
      }
      if (choice) throw unavailable();
      return undefined;
    });
  }

  async function sync(force: boolean) {
    const { user, expired } = await account.status();
    if (!user || expired || now() < retryAt) return status();
    if (!force && !retryAt && now() - attemptedAt < (groupsFailed || failedGroups.size ? 10_000 : refreshInterval)) return status();
    retryAt = 0;
    await restorePreview(user.id);
    attemptedAt = now();
    const inventory = await authorizedTargets(user.id);
    if (!inventory) return publish();
    const { targets, hasPersonal } = inventory;
    for (let start = 0; start < targets.length; start += 100) {
      const page = targets.slice(start, start + 100);
      const ids = page.flatMap(target =>
        target.id && !snapshots.get(providerId(user.id, target))?.key ? [target.id] : []);
      let batch: Map<number, SessionKey>;
      try {
        batch = await token.revealBatch(ids);
      } catch (error) {
        if (error instanceof MixaiError && error.retryAt) retryAt = error.retryAt;
        groupsFailed = true;
        options.onBackgroundError?.("token", error instanceof MixaiError ? error.status : undefined);
        break;
      }
      for (const target of page) {
        const revealed = target.id ? batch.get(target.id) : undefined;
        if (target.id && ids.length > 1 && ids.includes(target.id) && !revealed) {
          const id = providerId(user.id, target);
          snapshots.delete(id);
          failedGroups.add(id);
          continue;
        }
        await syncTarget(user.id, target, !hasPersonal, revealed);
        if (retryAt || (await account.status()).expired) return publish();
      }
    }
    return publish();
  }

  function clearCatalog() {
    loadedFor = undefined;
    limits = [];
    retryAt = 0;
    snapshots.clear();
    failedGroups.clear();
    groupsFailed = false;
    attemptedAt = -Infinity;
  }

  function catalog() {
    return [...snapshots.values()];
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
      try {
        const settings = await options.call<{ iagentImageGeneration?: IagentImageSelection }>("settings.get", {});
        if (settings.iagentImageGeneration && settings.iagentImageGeneration.groupId < 0) {
          await options.call("settings.set", { iagentImageGeneration: null });
        }
      } catch {
        options.onBackgroundError?.("logout");
      }
      return publish();
    }),
    providers: () => catalog()
      .filter(({ choices }) => choices.length > 0)
      .map(({ provider }) => withModelLimits(provider, limits)),
    modelChoices: (id) => {
      const snapshot = snapshots.get(id);
      if (!snapshot) return [];
      if (!limits.length) return snapshot.choices;
      const { models } = withModelLimits(snapshot.provider, limits);
      const byId = new Map(models.map(model => [model.id, model]));
      return snapshot.choices.map(choice => {
        const binding = byId.get(choice.modelId);
        return binding ? {
          ...choice, contextWindow: binding.contextWindow, maxTokens: binding.maxTokens,
        } : choice;
      });
    },
    setModelLimits: input => exclusive(async () => {
      const row = parseModelLimits(input);
      const { user, expired } = await account.status();
      if (!user || expired || user.id !== loadedFor ||
          !snapshots.get(row.providerId)?.choices.some(choice => choice.modelId === row.modelId)) throw unavailable();
      const next = limits.filter(item => item.providerId !== row.providerId || item.modelId !== row.modelId);
      if (row.contextWindow || row.maxTokens) next.push(row);
      await options.call("secrets.set", { secretRef: limitsRef(user.id), value: JSON.stringify(next) });
      limits = next;
    }),
    resolveChat: (id, modelId) => exclusive(async () => {
      const previous = snapshots.get(id);
      const { user, expired } = await account.status();
      if (!previous || !user || expired) throw unavailable();
      const inventory = await authorizedTargets(user.id);
      const target = inventory?.targets.find(candidate => providerId(user.id, candidate) === id);
      const snapshot = target && await syncTarget(user.id, target, false);
      await publish();
      if (!snapshot || !snapshots.has(id) || !snapshot.choices.some(choice => choice.modelId === modelId)) throw unavailable();
      const provider = snapshot.responses.has(modelId)
        ? { ...snapshot.provider, vendorKey: "openai", apiStyle: "responses", protocol: "responses" }
        : snapshot.provider;
      return { provider: withModelLimits(provider, limits), modelId, value: snapshot.key };
    }),
    resolveMedia: media,
    async imageEndpoint(_edit, choice) {
      if (!choice || choice.groupId >= 0) return undefined;
      return media(undefined, "image", choice);
    },
    setImageModel: input => exclusive(async () => {
      const current = await status();
      if (!current.account || current.sync === "expired" || input?.accountId !== current.account.id) throw unavailable();
      let selection: IagentImageSelection | null = null;
      if (input.choice !== null) {
        const choice = object(input.choice);
        const image = current.imageModels?.find(row => row.groupId === choice.groupId && row.model === choice.model);
        if (!image) throw unavailable();
        // Negative IDs distinguish MixAI keys from legacy positive iAgent group IDs.
        selection = { accountId: current.account.id, groupId: image.groupId, model: image.model };
      }
      await options.call("settings.set", { imageGeneration: null, iagentImageGeneration: selection });
      return selection;
    }),
  };
}
