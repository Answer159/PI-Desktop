import { ensureAttachmentBlob } from "../prompt-attachments";

type Media = { kind: "image" | "file"; name: string; mimeType: string; size: number; ref: string };
// Only the generator can register bytes. Never interpret a tool transcript or
// model-authored Markdown as permission to read a local path.
const outputs = new Map<string, Media[]>();

export function generatedMedia(root: string, session: string, call: string) {
  return outputs.get(JSON.stringify([root, session, call]));
}

export function rememberMedia(root: string, session: string, call: string, kind: Media["kind"], bytes: Buffer) {
  if (!call || !session || bytes.length > (kind === "image" ? 180000 : 32 * 1024 * 1024)) return;
  const key = JSON.stringify([root, session, call]);
  const files = outputs.get(key) ?? [];
  if (files.length >= 10) return;
  files.push({
    kind, name: kind === "image" ? "generated.jpg" : "generated.mp4",
    mimeType: kind === "image" ? "image/jpeg" : "video/mp4",
    size: bytes.length, ref: ensureAttachmentBlob(root, bytes),
  });
  outputs.set(key, files);
  if (outputs.size > 512) outputs.delete(outputs.keys().next().value!);
}
