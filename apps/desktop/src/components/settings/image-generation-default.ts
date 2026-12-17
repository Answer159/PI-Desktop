/** Image candidates and the explicit generation route have separate lifecycles.
 * Discovery and provider edits must never pin a different billing account.
 */
import {
  MAX_IMAGE_GENERATION_MODELS,
  knownImageModel,
  imageGenerationBindings,
  imageModelOfferedByProvider,
  vendorAccountImageCandidates,
  type ImageGenerationBinding,
  type ImageProviderFacts,
  type ProviderPublic,
  modelWireIdsEqual as sameComposerModelId,
} from "@pi-desktop/shared";

/**
 * True when `provider` can actually run `modelId` for image generation now.
 *
 * The single source of truth for image availability: stricter than
 * `providerOffersModel`, which answers "does this row *name* the model" for the
 * display pairing and ignores whether the row is enabled or credentialed.
 */
export function imageGenerationBindingAvailable(
  provider: ProviderPublic | undefined,
  modelId: string,
): boolean {
  if (!provider || !provider.enabled) return false;
  return (
    !!provider.baseUrl &&
    (provider.hasSecret || provider.hasOauth === true || provider.authKind === "none") &&
    // Mirror image-generation-service's availability guard exactly: the same
    // model offer, so a choice the row shows can never fail at send time.
    imageModelOfferedByProvider(provider, modelId)
  );
}

/** True when the binding can be run by the enabled provider it names. */
export function resolvesImageGenerationDefault(
  binding: ImageGenerationBinding | null | undefined,
  providers: readonly ProviderPublic[],
): boolean {
  if (!binding) return false;
  const provider = providers.find((candidate) => candidate.id === binding.providerId);
  return imageGenerationBindingAvailable(provider, binding.modelId);
}

/**
 * Every binding the image-model picker offers, in the order it shows them: a
 * stored candidate list is the user's own selection, the single stored default
 * is the legacy fallback only while no list was ever saved, and a signed-in
 * vendor account contributes the image model it answers with — which its chat
 * model list does not carry.
 *
 * The row that renders these options and the settings page that accepts the
 * user's choice must read this one list. When they composed it separately, the
 * page validated against the narrower one, so picking the image model of a
 * signed-in ChatGPT (Codex) account saved nothing at all.
 */
export function imageGenerationPickerCandidates(
  stored: readonly ImageGenerationBinding[] | null | undefined,
  active: ImageGenerationBinding | null | undefined,
  providers: readonly ImageProviderFacts[],
  discovered: readonly ImageGenerationBinding[] = [],
): ImageGenerationBinding[] {
  const configured = Array.isArray(stored)
    ? imageGenerationBindings(stored, null)
    : imageGenerationBindings(undefined, active);
  const local = providers.flatMap(provider => {
    const providerId = provider.id;
    if (!providerId || provider.authKind === "oauth" || provider.managedBy === "iagent") return [];
    return (provider.models ?? []).filter(model => knownImageModel(model.id))
      .map(model => ({ providerId, modelId: model.id }));
  });
  return imageGenerationBindings(
    [...configured, ...vendorAccountImageCandidates(providers), ...local, ...discovered],
    null,
  );
}

/** Whether `(providerId, modelId)` is one of the candidates a picker offered. */
export function isImageGenerationPickerCandidate(
  candidates: readonly ImageGenerationBinding[],
  providerId: string,
  modelId: string,
): boolean {
  return candidates.some((entry) =>
    entry.providerId === providerId && sameComposerModelId(entry.modelId, modelId),
  );
}

export type ImageGenerationDefaultDraft = {
  imageGenerationModels?: readonly ImageGenerationBinding[] | null;
  imageGeneration?: ImageGenerationBinding | null;
};

export type ImageGenerationDefaultPlan = {
  imageGenerationModels: ImageGenerationBinding[];
  imageGeneration: ImageGenerationBinding | null;
};

/**
 * Trim the candidate list to the host's cap without dropping the active
 * binding: the settings channel rejects a longer list outright, and losing the
 * default's own row would leave the picker unable to show what runs.
 */
function cappedImageGenerationCandidates(
  candidates: readonly ImageGenerationBinding[],
  active: ImageGenerationBinding | null,
): ImageGenerationBinding[] {
  if (candidates.length <= MAX_IMAGE_GENERATION_MODELS) return [...candidates];
  const activeIndex = active
    ? candidates.findIndex((candidate) =>
        candidate.providerId === active.providerId &&
        sameComposerModelId(candidate.modelId, active.modelId),
      )
    : -1;
  if (activeIndex < MAX_IMAGE_GENERATION_MODELS - 1) {
    return candidates.slice(0, MAX_IMAGE_GENERATION_MODELS);
  }
  const head = candidates
    .filter((_, index) => index !== activeIndex)
    .slice(0, MAX_IMAGE_GENERATION_MODELS - 1);
  return [...head, candidates[activeIndex]];
}

/** A provider save updates its candidates without changing an unrelated pin.
 * A live endpoint may publish an image model absent from its saved chat list.
 */
export function planImageGenerationDefaults(
  current: ImageGenerationDefaultDraft,
  savedProviderId: string,
  selectedModelIds: readonly string[],
  providers: readonly ProviderPublic[],
  removedDefaultModel = false,
): ImageGenerationDefaultPlan {
  const existing = imageGenerationBindings(current.imageGenerationModels,
    current.imageGenerationModels == null ? current.imageGeneration : null);
  const selected = [...new Set(selectedModelIds)].map((modelId) => ({
    providerId: savedProviderId,
    modelId,
  }));
  const previous = current.imageGeneration ?? null;
  const owner = previous && providers.find(provider => provider.id === previous.providerId);
  const unmarked = previous && owner && previous.providerId === savedProviderId &&
    (imageModelOfferedByProvider(owner, previous.modelId) || current.imageGenerationModels?.some(row =>
      row.providerId === savedProviderId && sameComposerModelId(row.modelId, previous.modelId))) &&
    !selected.some(row => sameComposerModelId(row.modelId, previous.modelId));
  const active = owner && !removedDefaultModel && !unmarked ? previous : null;
  const imageGenerationModels = cappedImageGenerationCandidates(
    [...existing.filter((binding) => binding.providerId !== savedProviderId), ...selected]
      .filter((binding) =>
        providers.some((provider) => provider.id === binding.providerId),
      ),
    active,
  );
  return { imageGenerationModels, imageGeneration: active };
}
