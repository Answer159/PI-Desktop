import { spawn } from "node:child_process";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentHealth, AgentSetupAction, AgentSetup, BoardEngine } from "@pi-desktop/shared";
import { locateEngine, managedRoot } from "./engines.ts";
import { installAgent } from "./install.ts";

async function cli(file: string, args: string[], cwd: string, signal: AbortSignal) {
  // The vendor opens the browser, validates the redirect and stores its credentials.
  // Never send stdout, stderr, callback URLs or tokens into logs or IPC.
  return new Promise<number | null>((resolve) => {
    const child = spawn(file, args, {
      cwd, windowsHide: true, shell: false, stdio: "ignore", signal,
      timeout: args.includes("status") ? 12_000 : 300_000,
    });
    child.once("error", () => resolve(null));
    child.once("close", code => resolve(code));
  });
}

export function createSetup(
  dataDir: string, install = installAgent,
  run = cli, locate = locateEngine,
) {
  const cwd = join(dataDir, "agent-tools");
  const shutdown = new AbortController();
  let busy = false;
  let probing: Promise<AgentSetup> | undefined;
  async function probe(engine: BoardEngine): Promise<AgentHealth> {
    const found = locate(engine, dataDir);
    if (!found) return { source: "absent", auth: "unknown" };
    const args = engine === "codex" ? ["login", "status"] : ["auth", "status", "--json"];
    // Invalid executables can make spawn throw before it emits any events.
    // Keep that failure local to this agent and allow a private repair.
    let code: number | null;
    try {
      code = await run(found.file, args, cwd, shutdown.signal);
    } catch {
      code = null;
    }
    shutdown.signal.throwIfAborted();
    if (code === null) return { source: found.source, auth: "unknown", unavailable: true };
    return { source: found.source, auth: code === 0 ? "ready" : code === 1 ? "signedOut" : "unknown" };
  }

  return {
    async handle(action: AgentSetupAction): Promise<AgentSetup> {
      shutdown.signal.throwIfAborted();
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      if (action?.kind === "detect") {
        probing ??= Promise.all([probe("codex"), probe("claude")])
          .then(([codex, claude]) => ({ codex, claude })).finally(() => { probing = undefined; });
        return probing;
      }
      if (action?.kind !== "install" && action?.kind !== "login") throw new Error("Unknown action");
      const { engine } = action;
      if (busy || (engine !== "codex" && engine !== "claude")) throw new Error("Invalid or busy agent");
      busy = true;
      try {
        const found = locate(engine, dataDir);
        if (action.kind === "install") {
          if (!found || found.source === "bundled" || (await probe(engine)).unavailable) {
            const root = managedRoot(dataDir, engine);
            mkdirSync(root, { recursive: true, mode: 0o700 });
            // Ignore a partially installed package after an interrupted update.
            const pending = join(root, ".installing");
            writeFileSync(pending, "", { mode: 0o600 });
            await install(root, engine, shutdown.signal);
            unlinkSync(pending);
            if (locate(engine, dataDir)?.source !== "managed") throw new Error("Install failed");
          }
        } else {
          if (!found) throw new Error("Agent not installed");
          const args = engine === "codex" ? ["login"] : ["auth", "login"];
          if (await run(found.file, args, cwd, shutdown.signal) !== 0) throw new Error("Login failed");
        }
        const [codex, claude] = await Promise.all([probe("codex"), probe("claude")]);
        return { codex, claude };
      } finally { busy = false; }
    },
    dispose() { shutdown.abort(); },
  };
}
