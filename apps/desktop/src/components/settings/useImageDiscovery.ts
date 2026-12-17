import { useEffect, useMemo, useState } from "react";
import type { ImageGenerationBinding, ModelInfo, ProviderPublic } from "@pi-desktop/shared";
import { api } from "../../lib/api";

export function useImageDiscovery(providers: ProviderPublic[], records: Record<string, ModelInfo[]>) {
  const [published, setPublished] = useState<ImageGenerationBinding[]>([]);
  const local = useMemo(() => providers.filter(provider =>
    provider.managedBy !== "iagent" && provider.enabled && provider.baseUrl &&
    provider.authKind !== "oauth" && (provider.authKind === "none" || provider.hasSecret)
  ), [providers]);

  useEffect(() => {
    let cancelled = false;
    setPublished([]);
    const queue = local.values();
    async function discover() {
      for (const provider of queue) {
        if (cancelled) return;
        const models = await api.listImageModels(provider.id).catch(() => []);
        if (!cancelled && models.length) {
          setPublished(rows => [...rows, ...models.map(modelId => ({ providerId: provider.id, modelId }))]);
        }
      }
    }
    for (let i = 0; i < Math.min(3, local.length); i++) void discover();
    return () => { cancelled = true; };
  }, [local]);

  return useMemo(() => [
    ...local.flatMap(provider => (records[provider.id] ?? [])
      .filter(model => model.modalities?.output?.includes("image") &&
        provider.models?.some(binding => binding.id === model.modelId))
      .map(model => ({ providerId: provider.id, modelId: model.modelId }))),
    ...published,
  ], [local, records, published]);
}
