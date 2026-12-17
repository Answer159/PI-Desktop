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
import { mediaModel } from "./media-model.ts";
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
    let responsesImageTool = false;
    let automaticKey: string | undefined;
    let currentProviderId: string | undefined;
    const mixaiSelection = settings.iagentImageGeneration && settings.iagentImageGeneration.groupId < 0
      ? settings.iagentImageGeneration : undefined;
    if (!binding && !mixaiSelection && (!settings.iagentImageGeneration || options.resolveMedia)) {
      ({ session } = await host.call<{ session?: typeof session }>("session.get", { id: sessionId, messageLimit: 1 }));
      if (!session) return failure("SESSION_NOT_FOUND", "The image session no longer exists.");
      const providerId = session.providerId || settings.defaultProviderId || options.defaultProvider?.();
      currentProviderId = providerId;
      if (providerId && !isManagedRelayProvider(providerId)) {
        const { provider } = await host.call<{ provider?: ProviderPublic }>("providers.get", { id: providerId });
        if (provider?.enabled && provider.id === providerId && provider.baseUrl) {
          const chat = session.modelId || (providerId === settings.defaultProviderId && settings.defaultModelId)
            || provider.models?.[0]?.id || provider.defaultModelId;
          responsesImageTool = provider.authKind === "oauth" && provider.hasOauth === true &&
            provider.vendorKey === "openai" && provider.baseUrl.replace(/\/+$/, "") === "https://api.openai.com/v1";
          if (provider.authKind !== "oauth" && provider.authKind !== "none") {
            automaticKey = (await host.call<{ value?: string }>("providers.getSecret", { id: provider.id })).value;
          }
          const image = provider.authKind === "oauth"
            ? vendorAccountImageModelIds(provider)[0]
            : await mediaModel(provider, "image", automaticKey, signal);
          const modelId = responsesImageTool ? chat : image;
          if (modelId) {
            automatic = provider;
            binding = { providerId, modelId };
          }
        }
      }
    }
    const downloadOptions = { allowFakeIp: options.allowFakeIp?.() === true };
    let endpoint: ImageEndpoint;
    let assertCurrent: (() => void) | undefined;
    if (binding) {
      const provider = automatic ?? (await host.call<{ provider?: ProviderPublic }>("providers.get", { id: binding.providerId })).provider;
      if (!provider?.enabled || !provider.baseUrl || (!automatic && !imageModelOfferedByProvider(provider, binding.modelId))) {
        return failure("IMAGE_MODEL_UNAVAILABLE", "The configured image model is unavailable. Update Settings > Models > Image generation model.");
      }
      const { value } = automatic ? { value: automaticKey } : provider.authKind === "oauth" || provider.authKind === "none"
        ? { value: undefined }
        : await host.call<{ value?: string }>("providers.getSecret", { id: provider.id });
      if (provider.authKind !== "none" && provider.authKind !== "oauth" && !value)
        return failure("IMAGE_AUTH_FAILED", "The image provider needs an API key.");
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
      const providerId = currentProviderId;
      const selected = options.resolveMedia && providerId && isMixaiProvider(providerId)
        ? await options.resolveMedia(providerId, "image")
        : await options.resolveDefault?.(
            items.some((item) => Boolean(item.images?.length)),
            settings.iagentImageGeneration,
          );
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
