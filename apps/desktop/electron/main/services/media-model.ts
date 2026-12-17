import { isVideoGenerationModel, type ProviderPublic } from "@pi-desktop/shared";
import { probeModelList } from "../model-discovery.ts";

/** Prefer saved models. Older imports may only have saved a single chat id. */
export async function mediaModel(provider: ProviderPublic, kind: "image" | "video",
  apiKey: string | undefined, signal: AbortSignal) {
  if (provider.authKind === "oauth" || !provider.baseUrl) return;
  const matches = kind === "video" ? isVideoGenerationModel
    : (id: string) => /(?:^|\/)(?:gpt-image|dall-e|grok-imagine-image)(?:-[\w.-]+)?$/i.test(id);
  const configured = provider.models?.find(m => matches(m.id));
  if (configured) return configured.id;
  if (provider.authKind !== "none" && !apiKey) return;
  try {
    const { models } = await probeModelList({
      baseUrl: provider.baseUrl, apiStyle: provider.apiStyle, apiKey, headers: provider.headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    const capability = kind === "video" ? "openai-video" : "image-generation";
    return (models.find(row => row.mediaEndpoints?.includes(capability)) ??
      models.find(row => matches(row.modelId)))?.modelId;
  } catch {
    signal.throwIfAborted();
    return;
  }
}
