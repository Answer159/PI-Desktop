import { mediaModel } from "./media-model.ts";
import { rememberMedia } from "../lan-webui/generated-media";
import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isMixaiProvider, type AppSettings, type ProviderPublic } from "@pi-desktop/shared";
import type { IagentIntegration } from "../iagent/integration";
import type { HostProcess } from "../host-process";
import type { LocalToolHandler } from "../agent-sidecar";

function failure(errorCode: string, message: string) {
  return { ok: false, isError: true, errorCode, content: { errorCode, message } };
}

async function boundedBody(response: Response, limit: number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Video request failed");
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > limit) throw new Error("Media response too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function createVideoGenerationTool(options: {
  dataDir: string;
  getHost: () => Pick<HostProcess, "call"> | null;
  defaultProvider?: () => string | undefined;
  resolveMedia?: IagentIntegration["resolveMedia"];
  fetchImpl?: typeof fetch;
}): LocalToolHandler {
  return async ({ sessionId, toolCallId, args, signal }) => {
    const prompt = (args as { prompt?: unknown } | null)?.prompt;
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 32000)
      return failure("INVALID_ARGUMENT", "Provide one video prompt.");
    const host = options.getHost();
    if (!host) return failure("HOST_UNAVAILABLE", "Host unavailable.");
    const unsupported = failure("VIDEO_UNAVAILABLE", "The current account has no supported video endpoint. Do not switch accounts or retry.");
    let submitted = false;
    try {
      const { session } = await host.call<{ session?: { providerId?: string } }>("session.get", { id: sessionId, messageLimit: 1 });
      if (!session) return failure("SESSION_NOT_FOUND", "The video session no longer exists.");
      const providerId = session.providerId || (await host.call<AppSettings>("settings.get")).defaultProviderId || options.defaultProvider?.();
      if (!providerId) return unsupported;
      let baseUrl: string, modelId: string;
      let assertCurrent: (() => void) | undefined;
      let headers = new Headers();
      if (isMixaiProvider(providerId)) {
        const selected = await options.resolveMedia?.(providerId, "video");
        if (!selected) return unsupported;
        ({ baseUrl, modelId } = selected.endpoint);
        assertCurrent = selected.assertCurrent;
        headers.set("Authorization", "Bearer " + selected.endpoint.apiKey);
      } else {
        const { provider } = await host.call<{ provider?: ProviderPublic }>("providers.get", { id: providerId });
        if (!provider?.enabled || provider.id !== providerId || !provider.baseUrl || provider.authKind === "oauth") return unsupported;
        baseUrl = provider.baseUrl;
        let apiKey: string | undefined;
        headers = new Headers(provider.headers);
        if (provider.authKind !== "none") {
          const { value } = await host.call<{ value?: string }>("providers.getSecret", { id: provider.id });
          if (!value) return unsupported;
          apiKey = value;
          headers.set("Authorization", "Bearer " + value);
        }
        const selected = await mediaModel(provider, "video", apiKey, signal);
        if (!selected) return unsupported;
        modelId = selected;
      }
      const url = new URL(baseUrl);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return unsupported;
      url.pathname = (url.pathname.replace(/\/+$/, "") || "/v1") + "/videos";
      const { path } = await host.call<{ path: string }>("session.getScratchPath", { sessionId });
      const root = resolve(options.dataDir, "scratch");
      const within = (base: string, target: string) => {
        const rel = relative(base, target);
        return rel && !isAbsolute(rel) && !rel.startsWith("..");
      };
      if (!within(root, resolve(path))) return failure("INVALID_ARGUMENT", "Invalid session directory.");
      await mkdir(path, { recursive: true });
      const dir = await realpath(path);
      if (!within(await realpath(root), dir)) return failure("INVALID_ARGUMENT", "Invalid session directory.");
      const request = async (suffix: string, body?: string) => {
        signal.throwIfAborted();
        assertCurrent?.();
        const requestHeaders = new Headers(headers);
        if (body) requestHeaders.set("Content-Type", "application/json");
        return (options.fetchImpl ?? fetch)(url.href + suffix, {
          method: body ? "POST" : "GET", body, headers: requestHeaders, redirect: "error", signal,
        });
      };
      // Exactly one billable POST. Never follow a server-supplied download URL with provider credentials.
      submitted = true;
      const created = await request("", JSON.stringify({ model: modelId, prompt }));
      let job = JSON.parse((await boundedBody(created, 1048576)).toString("utf8"));
      const id = job?.id;
      if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(id)) throw new Error("Invalid video job");
      while (["queued", "pending", "in_progress", "processing", "running"].includes(job.status)) {
        await delay(3000, undefined, { signal });
        job = JSON.parse((await boundedBody(await request("/" + id), 1048576)).toString("utf8"));
        if (job?.id !== id) throw new Error("Video job mismatch");
      }
      if (!["completed", "succeeded"].includes(job.status)) throw new Error("Video job did not complete");
      const bytes = await boundedBody(await request("/" + id + "/content"), 128 * 1024 * 1024);
      if (bytes.length < 16 || bytes.toString("ascii", 4, 8) !== "ftyp") throw new Error("Invalid MP4");
      assertCurrent?.();
      signal.throwIfAborted();
      const file = join(dir, randomUUID() + ".mp4");
      await writeFile(file, bytes, { flag: "wx", signal });
      try { rememberMedia(options.dataDir, sessionId, toolCallId, "file", bytes); }
      catch { /* The original MP4 is still available locally. */ }
      return { ok: true, content: { kind: "generated-video", modelId, path: file } };
    } catch {
      if (signal.aborted) return failure("VIDEO_CANCELLED", "Stopped waiting for video. A submitted job may still run.");
      return failure("VIDEO_REQUEST_FAILED", submitted
        ? "Video generation or retrieval failed. A job may have been submitted. Do not retry automatically."
        : "Could not resolve video generation for this account.");
    }
  };
}
