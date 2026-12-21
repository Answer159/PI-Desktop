import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { generatedImageType, MAX_IMAGE_BYTES } from "@pi-desktop/agent-runtime";
import type { GeneratedImageResult } from "@pi-desktop/shared";
import { imageInputLoader } from "../services/image-inputs.ts";
import { imageOutputDirectory, saveGeneratedImage } from "../services/image-output.ts";

export type CodexImage = { status: unknown; result?: unknown; savedPath?: unknown; failure?: { type?: unknown } };

async function readCodexImage(thread: string, item: CodexImage) {
  if (typeof item.result === "string" && item.result) {
    const data = item.result.replace(/^data:image\/(?:png|jpeg|webp);base64,/i, "");
    if (data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || data.length % 4 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(data))
      throw new Error("Invalid image data");
    const bytes = Buffer.from(data, "base64");
    return { bytes, ...generatedImageType(bytes) };
  }

  // Only import files from this native thread. Never follow arbitrary transcript paths.
  const path = item.savedPath;
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  if (!/^[a-zA-Z0-9_-]+$/.test(thread) || typeof path !== "string") throw new Error("Invalid image reference");
  const root = resolve(home, "generated_images", thread);
  if (dirname(path) !== root ||
      !/^[\w-]+\.(png|jpe?g|webp)$/i.test(basename(path)) ||
      await realpath(root) !== join(await realpath(home), "generated_images", thread))
    throw new Error("Unexpected image location");
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unexpected image file");
  const [image] = await imageInputLoader({ scratchPath: root, dataDir: root })([path]);
  return image;
}

export async function importCodexImage(
  thread: string, item: CodexImage, output: Parameters<typeof imageOutputDirectory>, signal: AbortSignal,
): Promise<GeneratedImageResult> {
  if (item.status !== "completed" || item.failure) {
    return { index: 0, status: "failed", errorCode: item.failure?.type === "usageLimitExceeded"
      ? "CODEX_IMAGE_LIMIT" : "CODEX_IMAGE_FAILED" };
  }
  try {
    const image = await readCodexImage(thread, item);
    const dir = await imageOutputDirectory(...output);
    signal.throwIfAborted();
    if (!dir) throw new Error("Invalid image output directory");
    const path = await saveGeneratedImage(dir, image);
    return { index: 0, status: "succeeded", path, mimeType: image.mimeType };
  } catch {
    signal.throwIfAborted();
    return { index: 0, status: "failed", errorCode: "CODEX_IMAGE_UNAVAILABLE" };
  }
}
