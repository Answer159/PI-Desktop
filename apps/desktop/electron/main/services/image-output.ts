import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { HostProcess } from "../host-process";

export async function imageOutputDirectory(host: Pick<HostProcess, "call">, dataDir: string, sessionId: string) {
  const { path } = await host.call<{ path: string }>("session.getScratchPath", { sessionId });
  const root = resolve(dataDir, "scratch");
  const within = (base: string, target: string) => {
    const rel = relative(base, target);
    return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
  };
  if (typeof path !== "string" || !within(root, resolve(path))) return;
  await mkdir(path, { recursive: true });
  const realDir = await realpath(path);
  if (within(await realpath(root), realDir)) return realDir;
}

export async function saveGeneratedImage(dir: string, image: { bytes: Uint8Array; extension: string }) {
  const target = join(dir, `generated-${randomUUID()}.${image.extension}`);
  await writeFile(target, image.bytes, { flag: "wx" });
  return target;
}
