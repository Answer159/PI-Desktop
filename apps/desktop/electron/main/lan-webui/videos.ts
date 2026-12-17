import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { probeImageDimensions, type AgentPromptAttachment } from "@pi-desktop/shared";
import { ensureAttachmentBlob } from "../prompt-attachments";
import { LanError } from "./ports";

const maxVideo = 32 * 1024 * 1024;
type Upload = {
  id: string; owner: string; session: string; size: number; chunks: Buffer[];
  offset: number; timer: ReturnType<typeof setTimeout>;
};
type VideoRef = { ref?: string; kind?: string; mimeType?: string; size?: number; name?: string };

function invalid(): never { throw new LanError(400, "INVALID_ARGUMENT"); }
function decode(value: unknown, max: number) {
  if (typeof value !== "string" || !value.length || value.length > max) invalid();
  const data = Buffer.from(value, "base64");
  if (data.toString("base64") !== value) invalid();
  return data;
}

// The browser never names a file on disk. Download handles are issued only
// for videos projected from persisted user messages in an authorized session.
export function createRemoteVideos(root: string) {
  const secret = randomBytes(32);
  const pending = new Map<string, Upload>();
  const previews = join(root, "video-previews");
  function handle(session: string, hash: string) {
    return hash + "." + createHmac("sha256", secret).update(JSON.stringify([session, hash])).digest("base64url");
  }
  function discard(id: string) {
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  }
  function expire(id: string) {
    return setTimeout(() => discard(id), 120000).unref();
  }
  return {
    append(owner: string, session: string, input: Record<string, unknown>) {
      const { id, offset, size } = input;
      const data = decode(input.data, 512 * 1024);
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 12 || size > maxVideo) invalid();
      let file = typeof id === "string" ? pending.get(id) : undefined;
      if (id === undefined && offset === 0) {
        for (const previous of pending.values()) {
          if (previous.session === session && previous.owner === owner) discard(previous.id);
        }
        if (pending.size >= 2) throw new LanError(409, "BUSY");
        const key = randomUUID();
        file = { id: key, session, owner, size, offset: 0, chunks: [], timer: expire(key) };
        pending.set(key, file);
      }
      if (!file || file.owner !== owner || file.session !== session || file.size !== size ||
          offset !== file.offset || offset + data.length > size ||
          (data.length < 65536 && offset + data.length !== size)) invalid();
      file.chunks.push(data);
      file.offset += data.length;
      clearTimeout(file.timer);
      file.timer = expire(file.id);
      return { id: file.id, offset: file.offset };
    },
    finish(owner: string, session: string, input: unknown): AgentPromptAttachment {
      const { id, name, preview } = (input ?? {}) as Record<string, unknown>;
      const file = typeof id === "string" ? pending.get(id) : undefined;
      if (!file || file.owner !== owner || file.session !== session || file.offset !== file.size) invalid();
      discard(file.id);
      const frame = decode(preview, 16000);
      const dims = probeImageDimensions(frame);
      if (frame.length < 4 || frame.readUInt16BE(0) !== 0xffd8 || frame.readUInt16BE(frame.length - 2) !== 0xffd9 ||
          !dims?.width || !dims.height || Math.max(dims.width, dims.height) > 512) invalid();
      const bytes = Buffer.concat(file.chunks);
      const webm = bytes.readUInt32BE(0) === 0x1a45dfa3 && bytes.subarray(0, 128).includes("webm");
      if (!webm && bytes.toString("ascii", 4, 8) !== "ftyp") invalid();
      const mov = !webm && bytes.toString("ascii", 8, 12) === "qt  ";
      const ext = webm ? "webm" : mov ? "mov" : "mp4";
      const title = typeof name === "string" ? name.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N} _-]/gu, "_").slice(0, 80).trim() : "";
      const path = ensureAttachmentBlob(root, bytes);
      const hash = path.slice("attachments/".length);
      mkdirSync(previews, { recursive: true });
      try { writeFileSync(join(previews, hash), frame, { flag: "wx", mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      return { path, kind: "file", name: (title || "video") + "." + ext, mimeType: mov ? "video/quicktime" : "video/" + ext, size: bytes.length };
    },
    project(session: string, files?: VideoRef[], generated = false) {
      const item = files?.find(f => f.kind === "file" && /^video\/(mp4|webm|quicktime)$/.test(f.mimeType ?? ""));
      const hash = item?.ref?.match(/^attachments\/([a-f0-9]{64})$/)?.[1];
      if (!hash || !item?.size || item.size > maxVideo || !item.name || !/\.(mp4|mov|webm)$/.test(item.name)) return;
      try {
        if (generated) return { id: handle(session, hash), name: item.name, size: item.size, preview: "" };
        const path = join(previews, hash);
        const info = lstatSync(path);
        if (!info.isFile() || info.size > 12000) return;
        return { id: handle(session, hash), name: item.name, size: item.size, preview: readFileSync(path, "base64") };
      } catch { return; }
    },
    async read(session: string, input: Record<string, unknown>) {
      const { id, offset } = input;
      if (typeof id !== "string" || !/^[a-f0-9]{64}\.[\w-]{43}$/.test(id) || typeof offset !== "number" ||
          !Number.isSafeInteger(offset) || offset < 0 || offset >= maxVideo) invalid();
      const hash = id.slice(0, 64);
      if (id !== handle(session, hash)) throw new LanError(403, "FORBIDDEN");
      const path = join(root, "attachments", hash);
      const info = lstatSync(path);
      if (!info.isFile() || info.size > maxVideo || offset >= info.size) invalid();
      const file = await open(path, "r");
      try {
        const buf = Buffer.alloc(Math.min(768 * 1024, info.size - offset));
        const { bytesRead } = await file.read(buf, 0, buf.length, offset);
        return { data: buf.subarray(0, bytesRead).toString("base64") };
      } finally { await file.close(); }
    },
    dispose() { for (const id of pending.keys()) discard(id); },
  };
}
