import {
  CATALOG_DEFAULT_CONTEXT_WINDOW, CATALOG_DEFAULT_MAX_TOKENS, MIXAI_INFERENCE_BASE_URL,
  type ModelInfo, type ProviderPublic, type MixaiModelLimits,
} from "@pi-desktop/shared";
import { MixaiError, mixaiScope, object, positiveId } from "./client.ts";
import type { SessionKey, TokenTarget } from "./tokens.ts";

const nonChat = /(?:embed(?:ding)?|rerank|moderation|whisper|transcri|\btts\b|\bspeech\b|gpt[-_. ]?image|dall[-_. ]?e|imagen|(?:qwen|z|wan[\d.]+)[-_. ]?(?:image|t2i)|\bflux[-.]|midjourney|grok[-_. ]?imagine|\bsora\b|\bveo\b)/i;

export function providerId(userId: number, target: TokenTarget) {
  const slot = target.id ? "key:" + target.id : encodeURIComponent(target.group || "default");
  return `${mixaiScope}:${userId}:${slot}`;
}

export function parseModelLimits(input: unknown): MixaiModelLimits {
  const { providerId, modelId, contextWindow, maxTokens } = object(input);
  if (typeof providerId !== "string" || typeof modelId !== "string" ||
      (contextWindow !== undefined && !positiveId(contextWindow)) ||
      (maxTokens !== undefined && !positiveId(maxTokens))) throw new MixaiError("protocol");
  return { providerId, modelId, contextWindow, maxTokens };
}

export function withModelLimits(provider: ProviderPublic, limits: MixaiModelLimits[]) {
  if (!limits.length) return provider;
  const byId = new Map(limits.filter(row => row.providerId === provider.id).map(row => [row.modelId, row]));
  if (!byId.size) return provider;
  const models = provider.models.map(binding => {
    const row = byId.get(binding.id);
    if (!row) return binding;
    return {
      ...binding,
      ...(row.contextWindow ? { contextWindow: row.contextWindow, contextWindowSource: "user" as const } : {}),
      ...(row.maxTokens ? { maxTokens: row.maxTokens, maxTokensSource: "user" as const } : {}),
    };
  });
  return { ...provider, models };
}

export function project(data: unknown, userId: number, target: TokenTarget, session: SessionKey, now: number) {
  if (!Array.isArray(data)) throw new MixaiError("protocol");
  const id = providerId(userId, target);
  const ids = new Set<string>();
  const responses = new Set<string>();
  const images = new Set<string>();
  const videos = new Set<string>();
  for (const value of data) {
    const row = object(value);
    if (typeof row.id !== "string" || !row.id.trim() || row.id.length > 300) throw new MixaiError("protocol");
    const endpoints = row.supported_endpoint_types;
    if (Array.isArray(endpoints) && endpoints.length) {
      if (endpoints.includes("image-generation")) images.add(row.id);
      if (endpoints.includes("openai-video")) videos.add(row.id);
      if (!endpoints.includes("openai")) {
        if (!endpoints.includes("openai-response")) continue;
        responses.add(row.id);
      }
    }
    if (!nonChat.test(row.id)) ids.add(row.id);
  }
  const group = target.label || target.group;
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
  return { target, provider, choices, responses, images: [...images], videos: [...videos], syncedAt: now, ...session };
}

export type Snapshot = ReturnType<typeof project>;
