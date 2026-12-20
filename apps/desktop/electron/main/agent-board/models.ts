import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { validExternalModel, type ExternalAgent, type ExternalModel } from "@pi-desktop/shared";
import { locateEngine } from "./engines.ts";

async function codexModels(file: string, cwd: string, signal: AbortSignal) {
  const child = spawn(file, ["app-server", "--listen", "stdio://"], {
    cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"], signal,
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const close = () => lines.close();
  child.on("error", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  const send = (request: object) => child.stdin.write(JSON.stringify(request) + "\n");
  try {
    const result: ExternalModel[] = [];
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "pi_desktop", version: "1.0" } } });
    let id = 2;
    for await (const line of lines) {
      const msg = JSON.parse(line);
      if (msg.method || !msg.id) continue;
      if (msg.error) break;
      if (msg.id === 1) {
        send({ method: "initialized" });
        send({ id, method: "model/list", params: {} });
      } else if (msg.id === id) {
        for (const entry of msg.result.data) {
          if (!entry.hidden) result.push({ id: entry.model, label: entry.displayName || entry.model });
        }
        if (!msg.result.nextCursor || id >= 10) return result;
        send({ id: ++id, method: "model/list", params: { cursor: msg.result.nextCursor } });
      }
    }
    throw new Error("Codex model list unavailable");
  } finally {
    lines.close();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}

export async function listAgentModels(engine: ExternalAgent, dataDir: string): Promise<ExternalModel[]> {
  const found = locateEngine(engine, dataDir);
  if (!found) throw new Error("Agent not installed");
  const cwd = join(dataDir, "agent-tools");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    let models: ExternalModel[];
    if (engine === "codex") {
      models = await codexModels(found.file, cwd, controller.signal);
    } else {
      const { query } = await import("@anthropic-ai/claude-agent-sdk");
      // Initialize the control channel without submitting a user turn.
      const client = query({ prompt: (async function* () {})(), options: {
        pathToClaudeCodeExecutable: found.file, cwd, abortController: controller, persistSession: false,
        tools: [], settingSources: [], strictMcpConfig: true, mcpServers: {},
      } });
      try {
        models = (await client.supportedModels()).map(row => ({ id: row.value, label: row.displayName }));
      } finally { client.close(); }
    }
    return models.filter(row => row.id !== "default" && validExternalModel(row.id) && typeof row.label === "string");
  } catch {
    throw new Error("Model list unavailable");
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}
