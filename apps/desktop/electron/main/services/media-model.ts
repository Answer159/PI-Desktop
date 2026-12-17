import { knownImageModel, isVideoGenerationModel, type ProviderPublic } from "@pi-desktop/shared";
import { probeModelList } from "../model-discovery.ts";

/** Prefer saved models. Older imports may only have saved a single chat id. */
export async function mediaModel(provider: ProviderPublic, kind: "image" | "video",
  apiKey: string | undefined, signal: AbortSignal) {
  if (provider.authKind === "oauth" || !provider.baseUrl) return;
  const matches = kind === "video" ? isVideoGenerationModel : knownImageModel;
  const configured = provider.models?.find(m => matches(m.id));
  if (configured) return configured.id;
  return (await publishedMediaModels(provider, kind, apiKey, signal))[0];
}

export async function publishedMediaModels(provider: ProviderPublic, kind: "image" | "video",
  apiKey: string | undefined, signal: AbortSignal): Promise<string[]> {
  if (provider.authKind === "oauth" || !provider.baseUrl || (provider.authKind !== "none" && !apiKey)) return [];
  const matches = kind === "video" ? isVideoGenerationModel : knownImageModel;
  try {
    const { models } = await probeModelList({
      baseUrl: provider.baseUrl, apiStyle: provider.apiStyle, apiKey, headers: provider.headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    const capability = kind === "video" ? "openai-video" : "image-generation";
    const advertised = models.filter(row => row.mediaEndpoints?.includes(capability));
    const recognized = models.filter(row => !row.mediaEndpoints?.length && matches(row.modelId));
    return [...new Set([...advertised, ...recognized].map(row => row.modelId)
      .filter(id => id.trim() && id.length <= 256))];
  } catch {
    signal.throwIfAborted();
    return [];
  }
}
