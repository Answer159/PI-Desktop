import {
  configuredChatModels,
  imageGenerationBindings,
  isChatProviderReady,
  trustedExtensionAgentKeyFromProviderId,
  type AppSettings,
  type LanModelOption,
  type ModelInfo,
  type ProviderPublic,
} from "@pi-desktop/shared";
import { isManagedRelayProvider } from "../iagent/catalog.ts";
import type { IagentIntegration } from "../iagent/integration.ts";
import type { LanHost } from "./workspace";

export type ReadCachedModels = (providerId: string) => Promise<readonly ModelInfo[]>;
export type ManagedModelSnapshot = Pick<IagentIntegration, "providers" | "modelChoices">;
type CatalogProvider = Pick<ProviderPublic, "id" | "name" | "enabled" | "hasSecret" | "authKind" | "models" | "defaultModelId">;

/** Resolve inherited settings like the agent launcher, without discovery or secret access. */
export async function inheritedChatModel(
  host: LanHost, managed: ManagedModelSnapshot | undefined, providerId?: string | null,
) {
  const [settings, saved] = await Promise.all([
    host.call<Pick<AppSettings, "defaultProviderId" | "defaultModelId">>("settings.get"),
    host.call<{ providers: CatalogProvider[] }>("providers.list", { includeDisabled: false }),
  ]);
  const catalog = [...(managed?.providers() ?? []), ...saved.providers.filter(p => !isManagedRelayProvider(p.id))];
  const preferred = providerId || settings.defaultProviderId;
  const provider = catalog.find(p => p.id === preferred) ?? (!providerId ? catalog.find(isChatProviderReady) : undefined);
  if (!provider || !isChatProviderReady(provider) || trustedExtensionAgentKeyFromProviderId(provider.id)) return;
  const configured = provider.id === settings.defaultProviderId &&
    (!isManagedRelayProvider(provider.id) || provider.models?.some(m => m.id === settings.defaultModelId));
  const modelId = (configured && settings.defaultModelId) || provider.models?.[0]?.id || provider.defaultModelId;
  if (modelId) return { providerId: provider.id, modelId };
}

/** Project saved bindings and Desktop's current account channels without initiating discovery. */
export async function readLanModelOptions(
  host: LanHost,
  readCachedModels: ReadCachedModels,
  managed?: ManagedModelSnapshot,
  providerId?: string,
): Promise<LanModelOption[]> {
  const [{ providers }, settings] = await Promise.all([
    host.call<{ providers: CatalogProvider[] }>("providers.list", { includeDisabled: false }),
    host.call<Pick<AppSettings, "imageGenerationModels" | "imageGeneration">>("settings.get"),
  ]);
  const imageGeneration = imageGenerationBindings(settings.imageGenerationModels, settings.imageGeneration);
  const items: LanModelOption[] = [];
  // Account channels are virtual: they never appear in the Rust Host provider table.
  const catalog = [...(managed?.providers() ?? []), ...providers.filter(({ id }) => !isManagedRelayProvider(id))];
  for (const provider of catalog) {
    if ((providerId !== undefined && provider.id !== providerId) ||
      !isChatProviderReady(provider) || trustedExtensionAgentKeyFromProviderId(provider.id)) continue;
    const cache = isManagedRelayProvider(provider.id) ? managed!.modelChoices(provider.id) : await readCachedModels(provider.id);
    for (const { modelId, binding } of configuredChatModels(provider, cache, imageGeneration)) {
      items.push({
        providerId: provider.id,
        modelId,
        label: binding?.alias?.trim() || modelId,
        providerLabel: provider.name,
      });
    }
  }
  return items;
}
