import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createImageBinding, generateImageBatch, type ImageEndpoint, type ImageOperationMetadata } from "@pi-desktop/agent-runtime";
import type { ImageApi, ImageModel } from "@earendil-works/pi-ai";
import type { VendorOAuth } from "../oauth";
import {
  CODEX_IMAGE_VENDOR_KEY,
  imageGenerationItems,
  vendorAccountImageModelIds,
  usesResponsesImages,
  isMixaiProvider,
  imageModelOfferedByProvider,
  parseImageGenerationBinding,
  type AppSettings,
  type IagentImageSelection,
  type ProviderPublic,
} from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { LocalToolHandler } from "../agent-sidecar";
import type { IagentIntegration } from "../iagent/integration";
import { isManagedRelayProvider } from "../iagent/catalog.ts";
import { mediaModel, publishedMediaModels } from "./media-model.ts";
import { imageInputLoader } from "./image-inputs";

function failure(errorCode: string, content: string) {
  return {
    ok: false,
    isError: true,
    errorCode,
    content: { kind: "image-generation-error", errorCode, message: content },
  };
}

export function createImageGenerationTool(options: {
  dataDir: string;
  getHost: () => Pick<HostProcess, "call"> | null;
  fetchImpl?: typeof fetch;
  allowFakeIp?: () => boolean;
  preview?: (sessionId: string, call: string, bytes: Uint8Array) => void;
  resolveAuth?: VendorOAuth["resolveAuth"];
  resolveImageModel?: (provider: ProviderPublic, modelId: string) => Promise<ImageModel<ImageApi> | undefined>;
  listImageProviders?: () => Promise<ProviderPublic[]>;
  defaultProvider?: () => string | undefined;
  resolveMedia?: IagentIntegration["resolveMedia"];
  resolveDefault?: (
    edit: boolean, selection?: IagentImageSelection | null,
  ) => Promise<{ endpoint: ImageEndpoint; assertCurrent: () => void } | undefined>;
  onIagentTaskAccepted?: (task: { sessionId: string; toolCallId: string; modelId: string; taskId: string }) => void;
}): LocalToolHandler {
  return async ({ sessionId, toolCallId, args, signal }) => {
    const items = imageGenerationItems(args);
    const host = options.getHost();
    if (!host) return failure("HOST_UNAVAILABLE", "Host unavailable.");
    const settings = await host.call<AppSettings>("settings.get");
    let binding = parseImageGenerationBinding(settings.imageGeneration);
    let session: { providerId?: string; modelId?: string; projectPath?: string } | undefined;
    let automatic: ProviderPublic | undefined;
    let automaticKey: string | undefined;
    let selected: Awaited<ReturnType<NonNullable<typeof options.resolveDefault>>>;
    const pin = settings.iagentImageGeneration;
    const explicit = pin && (!options.resolveMedia || pin.groupId < 0) ? pin : undefined;
    if (!binding && !explicit) {
      ({ session } = await host.call<{ session?: typeof session }>("session.get", { id: sessionId, messageLimit: 1 }));
      if (!session) return failure("SESSION_NOT_FOUND", "The image session no longer exists.");
      const id = session.providerId || settings.defaultProviderId || options.defaultProvider?.();
      if (id && isMixaiProvider(id)) {
        selected = await options.resolveMedia?.(id, "image");
      }
      const current = id && !isManagedRelayProvider(id)
        ? (await host.call<{ provider?: ProviderPublic }>("providers.get", { id })).provider : undefined;
      const providers = selected ? [] : [
        ...(current && current.id === id ? [current] : []),
        ...((await options.listImageProviders?.()) ?? []).filter(row => row.id !== id && !isManagedRelayProvider(row.id)),
      ];
      // Only discover routes here. Never retry generation against another account.
      for (const provider of providers) {
        signal.throwIfAborted();
        if (!provider.enabled || !provider.baseUrl) continue;
        const key = provider.authKind === "oauth" || provider.authKind === "none" ? undefined
          : (await host.call<{ value?: string }>("providers.getSecret", { id: provider.id })).value;
        if (!key && provider.authKind !== "oauth" && provider.authKind !== "none") continue;
        const marked = settings.imageGenerationModels?.find(row =>
          row.providerId === provider.id && imageModelOfferedByProvider(provider, row.modelId));
        const modelId = usesResponsesImages(provider)
          ? (provider.id === id && session.modelId) || (provider.id === settings.defaultProviderId && settings.defaultModelId)
            || vendorAccountImageModelIds(provider)[0]
          : provider.authKind === "oauth" ? vendorAccountImageModelIds(provider)[0]
          : marked?.modelId ?? await mediaModel(provider, "image", key, signal);
        if (!modelId) continue;
        automatic = provider;
        automaticKey = key;
        binding = { providerId: provider.id, modelId };
        break;
      }
      if (!binding && !selected && options.resolveMedia && !(id && isMixaiProvider(id))) {
        selected = await options.resolveMedia(undefined, "image");
      }
    }
    const downloadOptions = { allowFakeIp: options.allowFakeIp?.() === true };
    let endpoint: ImageEndpoint;
    let assertCurrent: (() => void) | undefined;
    if (binding) {
      const provider = automatic ?? (await host.call<{ provider?: ProviderPublic }>("providers.get", { id: binding.providerId })).provider;
      if (!provider?.enabled || provider.id !== binding.providerId || !provider.baseUrl) {
        return failure("IMAGE_MODEL_UNAVAILABLE", "The configured image model is unavailable. Update Settings > Models > Image generation model.");
      }
      const { value } = automatic ? { value: automaticKey } : provider.authKind === "oauth" || provider.authKind === "none"
        ? { value: undefined }
        : await host.call<{ value?: string }>("providers.getSecret", { id: provider.id });
      if (provider.authKind !== "none" && provider.authKind !== "oauth" && !value)
        return failure("IMAGE_AUTH_FAILED", "The image provider needs an API key.");
      if (!automatic && !imageModelOfferedByProvider(provider, binding.modelId)) {
        const published = await publishedMediaModels(provider, "image", value, signal);
        if (!published.includes(binding.modelId)) {
          return failure("IMAGE_MODEL_UNAVAILABLE", "The configured image model is unavailable. Update Settings > Models > Image generation model.");
        }
      }
      const responsesImageTool = usesResponsesImages(provider);
      const codexImages = provider.authKind === "oauth" && provider.vendorKey === CODEX_IMAGE_VENDOR_KEY;
      endpoint = {
        responsesImageTool,
        nativeModel: responsesImageTool ? undefined : await options.resolveImageModel?.(provider, binding.modelId),
        providerId: provider.id, vendorKey: provider.vendorKey, authKind: provider.authKind,
        baseUrl: provider.baseUrl, modelId: binding.modelId, apiKey: value,
        headers: codexImages ? { originator: "pi", ...provider.headers } : provider.headers,
        ...(provider.authKind === "oauth" && options.resolveAuth
          ? { resolveAuth: () => options.resolveAuth!(provider.id) } : {}),
      };
    } else {
      signal.throwIfAborted();
      if (explicit || !options.resolveMedia) {
        selected = await options.resolveDefault?.(
          items.some(item => Boolean(item.images?.length)), explicit,
        );
      }
      if (!selected) {
        return failure("IMAGE_NOT_CONFIGURED", "Select a model in Settings > Models > Image generation model, or call an MCP image tool directly.");
      }
      endpoint = selected.endpoint;
      assertCurrent = selected.assertCurrent;
    }
    let imageBinding;
    try {
      imageBinding = createImageBinding(endpoint, downloadOptions);
    } catch (error) {
      if (error && typeof error === "object" && "errorCode" in error && error.errorCode === "IMAGE_AUTH_UNSUPPORTED")
        return failure("IMAGE_AUTH_UNSUPPORTED", "The selected account has no supported image operation.");
      throw error;
    }
    const { path } = await host.call<{ path: string }>("session.getScratchPath", { sessionId });
    const root = resolve(options.dataDir, "scratch");
    const within = (base: string, target: string) => {
      const rel = relative(base, target);
      return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
    };
    if (typeof path !== "string" || !within(root, resolve(path)))
      return failure("INVALID_ARGUMENT", "Invalid image output directory.");
    await mkdir(path, { recursive: true });
    const realRoot = await realpath(root);
    const realDir = await realpath(path);
    if (!within(realRoot, realDir))
      return failure("INVALID_ARGUMENT", "Invalid image output directory.");
    signal.throwIfAborted();
    session ??= (await host.call<{ session?: { projectPath?: string } }>("session.get", {
      id: sessionId,
      messageLimit: 1,
    })).session;
    if (!session) return failure("SESSION_NOT_FOUND", "The image session no longer exists.");
    const operations: ImageOperationMetadata[] = [];
    const results = await generateImageBatch({
      input: args,
      binding: imageBinding,
      onOperation: operation => { operations.push(operation); },
      onIagentTaskAccepted: ({ taskId }) => {
        if (!signal.aborted) options.onIagentTaskAccepted?.({ sessionId, toolCallId, modelId: endpoint.modelId, taskId });
      },
      signal,
      fetchImpl: assertCurrent ? async (input, init) => {
        assertCurrent?.();
        return (options.fetchImpl ?? fetch)(input, init);
      } : options.fetchImpl,
      downloadOptions: { allowFakeIp: options.allowFakeIp?.() === true },
      loadImages: imageInputLoader({
        dataDir: options.dataDir,
        scratchPath: realDir,
        projectPath: session?.projectPath,
      }),
      save: async (image) => {
        const target = join(realDir, `generated-${randomUUID()}.${image.extension}`);
        await writeFile(target, image.bytes, { flag: "wx" });
        try { options.preview?.(sessionId, toolCallId, image.bytes); }
        catch { /* A preview failure must not retry a paid generation. */ }
        return target;
      },
    });
    const ok = results.some((result) => result.status === "succeeded");
    return {
      ok,
      isError: !ok,
      content: {
        kind: "generated-images",
        providerId: endpoint.providerId,
        modelId: endpoint.modelId,
        results,
        operations: operations.sort((a, b) => a.index - b.index),
      },
    };
  };
}
