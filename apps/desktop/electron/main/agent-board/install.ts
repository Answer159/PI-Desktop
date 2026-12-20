import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { BoardEngine } from "@pi-desktop/shared";

// Official platform packages. Update versions together with the registry's dist.integrity.
const integrity: Record<BoardEngine, Record<string, string>> = {
  "codex": {
    "win32-x64": "+5PWoSzczP4pq5IiBTSSyQme0kbpYBRYqKbpZ8lxkH3InEa93WlHhYEAJ/yWem1zE2/YboHeF4hgoSC8Aj+mdg==",
    "darwin-arm64": "JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg==",
    "linux-x64": "4+3scHuHLyLkwveuIEifTvBeNJq+P66Y1S/e/b6DhJ07egobs0yjfLqDt4eLgrKHqGjjZOZGPC7D6ExlGWBMqA==",
    "linux-arm64": "lC8ru79BqsM45MgS5GD7oRYKucRp7KrKrSPkk9WMecOZPJ2M9HQc/RAHn7kujvevS5UDQG1d+eBAExAvL9jTzg==",
    "win32-arm64": "qD1noukqopmXQG7PXztLkEGFQGVZGck+AsR5wOgyzHL3nmSHzTkD58IEh1eFwHCOuj4fYcTdLDno6lqc1d51hQ==",
    "darwin-x64": "k0UcN5+YNcOD7MsRSP8mhhKRid82/rRrsIRgEmxRv2rm6pek7rOQVFe7uwWyCLpQPQt+H2xpKC+u1oYSHaNSkQ=="
  },
  "claude": {
    "darwin-arm64": "o5vzf9VKgwPGl5M3l9OFogz26AI/xo+bL+jjc4WxizIz2wy/gGIojT3ea1nX3UaGDK9ay5Ul1G0pKhJ781eE1g==",
    "linux-x64": "LLVrbo5J4D4//6I7dIgjByiWa11cKTS4Urj61LyE454PR8oa4jnp9xmDXqTihZ9qd6tvGhVaxwHvUBsM2htqcg==",
    "linux-arm64": "iMeS4NTdjNypoqMUR+m/trI72QFVaFtNxKO6WsOHksDU3K+YLNBc759A3dxiz5qfIAxsplElfzlqMQc+GU7qnQ==",
    "darwin-x64": "x95twWZLgZD3JbnD4ZCreusZGjB6X3PPU20j9LM5AFPeezBOcp5Mv1JBSj+RlrJkgisvnyhDsM63KE0mIMhzJw==",
    "win32-x64": "vEibuwX/lH9VOGT/A4mOSTAlNSKeduY9o0vIQSnFCKbc38Gcrs6hbIuuUKfdAllH8Me6nfO2/s/+dxrBfCM8Sg==",
    "win32-arm64": "0nNB1xO8VHed/BcOF1XerGyp8LvafWySE4HthCl0Kr4lVnbRuxDvxjhobbS5p50796hQxEdQEDrbfe9QlZf/bg=="
  }
};

export async function installAgent(root: string, engine: BoardEngine, signal: AbortSignal) {
  const tag = process.platform + "-" + process.arch;
  const digest = integrity[engine][tag];
  if (!digest) throw new Error("Unsupported platform");
  const pkg = engine === "codex" ? "@openai/codex" : "@anthropic-ai/claude-code-" + tag;
  const archive = engine === "codex" ? "codex-0.179.0-" + tag : "claude-code-" + tag + "-2.1.353";
  const url = "https://registry.npmjs.org/" + pkg + "/-/" + archive + ".tgz";
  const temp = await mkdtemp(join(root, "download-"));
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(600_000)]) });
    if (!response.ok || !response.body) throw new Error("Download failed");
    const path = join(temp, "package.tgz");
    const hash = createHash("sha512");
    const handle = await open(path, "wx", 0o600);
    let size = 0;
    try {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 512 * 1024 * 1024) {
          await reader.cancel();
          throw new Error("Package too large");
        }
        hash.update(value);
        await handle.writeFile(value);
      }
    } finally { await handle.close(); }
    if (hash.digest("base64") !== digest) throw new Error("Package integrity check failed");
    signal.throwIfAborted();
    const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe") : "/usr/bin/tar";
    // Extract only an authenticated archive. No npm, shell shims or package scripts.
    await promisify(execFile)(tar, ["-xzf", path, "-C", temp], {
      windowsHide: true, timeout: 120_000, signal, env: { SystemRoot: process.env.SystemRoot, PATH: "/usr/bin:/bin" },
    });
    const modules = join(root, "node_modules", engine === "codex" ? "@openai" : "@anthropic-ai");
    await mkdir(modules, { recursive: true, mode: 0o700 });
    const target = join(modules, (engine === "codex" ? "codex-" : "claude-code-") + tag);
    try { await rename(target, join(temp, "previous")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    await rename(join(temp, "package"), target);
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}
