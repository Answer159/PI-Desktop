import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createRequire } from "node:module";
import { toUnpackedAsarPath } from "../transcribe-native-library.ts";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { MAX_GENERATED_IMAGES, type AgentHealth, type BoardEngine } from "@pi-desktop/shared";
import { delimiter, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import type { Ask, ToolAction } from "./approvals";
import type { BoardTask } from "@pi-desktop/shared";

export type Run = Pick<BoardTask, "engine" | "prompt" | "project" | "editable"> & {
  dataDir?: string;
  model?: string;
  images?: { mimeType: string; data: string }[];
  /** Present only for a supervised chat, never for autonomous board tasks. */
  ask?: Ask;
  access?: import("@pi-desktop/shared").ExternalOptions["access"];
  onImage?: (thread: string, item: import("./codex-images").CodexImage) => Promise<void>;
  onSteer?: (steer: (text: string, images: Run["images"]) => Promise<void>) => void;
  delegate?: ReturnType<typeof import("./conversation").delegateTool> & { execute(input: unknown): Promise<string> };
  controller: AbortController;
  publish(text: string): void;
};

export function managedRoot(dataDir: string, engine: BoardEngine) {
  return join(dataDir, "agent-tools", engine);
}

function packageBinary(modules: string, engine: BoardEngine) {
  const platform = process.platform;
  const suffix = platform + "-" + process.arch;
  if (engine === "claude") return join(modules, "@anthropic-ai", "claude-code-" + suffix,
    platform === "win32" ? "claude.exe" : "claude");
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const target = platform === "win32" ? "pc-windows-msvc" : platform === "darwin" ? "apple-darwin" : "unknown-linux-musl";
  const root = join(modules, "@openai", "codex-" + suffix, "vendor", arch + "-" + target);
  const name = platform === "win32" ? "codex.exe" : "codex";
  const current = join(root, "bin", name);
  return installed(current) ? current : join(root, "codex", name);
}

function installed(file: string) {
  try { const info = statSync(file); return info.size > 0 && info.isFile(); } catch { return false; }
}

export function locateEngine(engine: BoardEngine, dataDir?: string): {
  file: string; source: Exclude<AgentHealth["source"], "absent">;
} | undefined {
  const name = engine + (process.platform === "win32" ? ".exe" : "");
  if (dataDir) {
    const root = managedRoot(dataDir, engine);
    const file = packageBinary(join(root, "node_modules"), engine);
    if (!existsSync(join(root, ".installing")) && installed(file)) return { file, source: "managed" };
  }
  // Only absolute user/system locations. Never look in the chat workspace or launch shell shims.
  const directories = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin")].filter(isAbsolute);
  // Prefer a native executable on PATH over an npm package inferred from a shim directory.
  for (const dir of directories) {
    const file = join(dir, name);
    if (installed(file)) return { file, source: "local" };
  }
  for (const dir of directories) {
    const modules = join(dir, "node_modules");
    const nested = engine === "claude" ? join(modules, "@anthropic-ai", "claude-code") : join(modules, "@openai", "codex");
    for (const file of [packageBinary(modules, engine),
      packageBinary(join(nested, "node_modules"), engine), join(nested, "bin", name)]) {
      if (installed(file)) return { file, source: "local" };
    }
  }
  if (engine === "claude") {
    try {
      const binary = createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk-" +
        process.platform + "-" + process.arch + "/" + name);
      const file = toUnpackedAsarPath(binary) ?? binary;
      if (installed(file)) return { file, source: "bundled" };
    } catch { /* No optional SDK binary for this platform. */ }
  }
}

export async function claudePermission(ask: Ask, tool: string, input: Record<string, unknown>) {
  let action: ToolAction | undefined;
  if ((tool === "Bash" || tool === "PowerShell") && typeof input.command === "string" && !input.run_in_background && !input.dangerouslyDisableSandbox) {
    action = { kind: "command", description: input.command };
  } else if ((tool === "Edit" || tool === "Write") && typeof input.file_path === "string") {
    const preview = tool === "Edit"
      ? "- " + String(input.old_string) + "\n+ " + String(input.new_string)
      : String(input.content);
    action = { kind: "edit", files: [input.file_path], destructive: !!input.replace_all || (tool === "Edit" && !input.new_string), description: tool + (input.replace_all ? " (all)" : "") + " " + input.file_path, preview };
  }
  const allowed = action && await ask(action);
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse" as const,
      permissionDecision: allowed ? "allow" as const : "deny" as const,
      permissionDecisionReason: allowed ? "Approved once in PI" : "Not approved. Do not retry via a different tool.",
    },
  };
}

// One stdio app-server per isolated task. Never expose its RPC endpoint to the renderer.
export async function codexTurn(run: Run, child: ChildProcessWithoutNullStreams) {
  const { signal } = run.controller;
  const delegate = run.ask && run.delegate;
  const assisted = run.access === "accept-edits";
  const policy = assisted || run.access === "auto" ? "on-request" : "untrusted";
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let failed: Error | undefined;
  const stop = () => {
    lines.close();
    if (child.exitCode === null && !child.killed) child.kill();
  };
  const fail = (error: Error) => { failed = error; stop(); };
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stderr.resume();
  signal.addEventListener("abort", stop, { once: true });
  const send = (value: object) => child.stdin.write(JSON.stringify(value) + "\n");
  let thread = "";
  let activeTurn = "";
  let requestId = 3;
  let pending: { id: number; turn: string; resolve(): void; reject(error: Error): void } | undefined;
  const input = (text: string, images: Run["images"]) => [
    { type: "text", text, text_elements: [] },
    ...(images ?? []).map(image => ({ type: "image", url: "data:" + image.mimeType + ";base64," + image.data })),
  ];
  let closed = false;
  run.onSteer?.(async (text, images) => {
    signal.throwIfAborted();
    if (!thread || !activeTurn || closed || pending) throw new Error("Codex is not ready for steering");
    return new Promise<void>((resolve, reject) => {
      pending = { id: ++requestId, turn: activeTurn, resolve, reject };
      send({ id: requestId, method: "turn/steer", params: {
        threadId: thread, expectedTurnId: activeTurn, input: input(text, images),
      } });
    });
  });
  const edits = new Map<string, ToolAction>();
  const images = new Set<string>();
  const imageReads = new Set<number>();
  const receiveImage = async (item: unknown) => {
    if (!run.onImage || !item || typeof item !== "object" || !("type" in item) || item.type !== "imageGeneration" ||
        !("status" in item) || !("id" in item) || typeof item.id !== "string" || !item.id ||
        images.has(item.id) || images.size >= MAX_GENERATED_IMAGES) return;
    images.add(item.id);
    if (item.status === "completed" && "fileId" in item && item.fileId && !("savedPath" in item && item.savedPath)) {
      imageReads.add(++requestId);
      send({ id: requestId, method: "thread/images/read", params: {
        threadId: thread, turnId: activeTurn, itemId: item.id, index: 0,
      } });
      return;
    }
    await run.onImage(thread, item);
  };
  let imageTimeout: ReturnType<typeof setTimeout> | undefined;
  let output = "";
  try {
    signal.throwIfAborted();
    const replies = lines[Symbol.asyncIterator]();
    send({ id: 1, method: "initialize", params: {
      ...(delegate ? { capabilities: { experimentalApi: true } } : {}),
      clientInfo: { name: "pi_desktop", version: "1.0" } } });
    for await (const line of replies) {
      signal.throwIfAborted();
      const msg = JSON.parse(line);
      if (closed && (msg.method || !imageReads.has(msg.id))) continue;
      if (msg.method && msg.id != null) {
        const args = msg.params;
        if (delegate && msg.method === "item/tool/call" && thread && activeTurn &&
            args?.threadId === thread && args.turnId === activeTurn && args.tool === delegate.name && !args.namespace) {
          const text = await delegate.execute(args.arguments);
          signal.throwIfAborted();
          send({ id: msg.id, result: { success: true, contentItems: [{ type: "inputText", text }] } });
          continue;
        }
        const command = msg.method === "item/commandExecution/requestApproval";
        if (run.ask && (command || msg.method === "item/fileChange/requestApproval")) {
          let action: ToolAction | undefined;
          if (thread && activeTurn && args?.threadId === thread && args.turnId === activeTurn &&
              typeof args.itemId === "string" && !args.grantRoot && !args.additionalPermissions) {
            if (command && typeof args.command === "string") {
              action = { kind: "command", description: (args.cwd ? String(args.cwd) + "\n" : "") + args.command };
            } else if (!command) {
              action = edits.get(args.itemId);
              edits.delete(args.itemId);
            }
          }
          const approved = action && await run.ask(action);
          signal.throwIfAborted();
          send({ id: msg.id, result: { decision: approved ? "accept" : "decline" } });
          continue;
        }
        // Unknown escalations (including broader permissions) fail closed.
        send({ id: msg.id, error: { code: -32601, message: "Unsupported request" } });
        continue;
      }
      if (pending && msg.id === pending.id) {
        if (!msg.error && msg.result?.turnId === pending.turn) pending.resolve();
        else pending.reject(new Error("Codex rejected steering input"));
        pending = undefined;
        continue;
      }
      if (imageReads.delete(msg.id)) {
        const result = msg.result?.result ?? msg.result?.url;
        await run.onImage?.(thread, { status: "completed", result });
        if (closed && !imageReads.size) return;
        continue;
      }
      if (msg.error) throw new Error("Codex rejected request");
      if (msg.id === 1) {
        send({ method: "initialized" });
        send({ id: 2, method: "thread/start", params: {
          ...(delegate ? { dynamicTools: [{
            name: delegate.name, description: delegate.description, inputSchema: delegate.parameters,
          }] } : {}),
          ...(run.model ? { model: run.model } : {}),
          cwd: run.project, ephemeral: true,
          approvalPolicy: run.ask ? policy : "never",
          ...(run.ask ? { approvalsReviewer: assisted ? "auto_review" : "user" } : {}),
          sandbox: !run.ask && run.editable ? "workspace-write" : "read-only",
        } });
      } else if (msg.id === 2) {
        thread = msg.result?.thread?.id;
        if (typeof thread !== "string" || !thread) throw new Error("Invalid Codex thread");
        send({ id: 3, method: "turn/start", params: {
          threadId: thread, input: input(run.prompt, run.images),
        } });
      } else if (msg.id === 3 && typeof msg.result?.turn?.id === "string") {
        activeTurn = msg.result.turn.id;
      } else if (thread && msg.params?.threadId === thread) {
        const { item, delta, turn } = msg.params;
        if (msg.method === "turn/started" && typeof turn?.id === "string") activeTurn = turn.id;
        if (msg.method === "item/started" && msg.params.turnId === activeTurn && item?.type === "fileChange" &&
            Array.isArray(item.changes) && item.changes.length && item.changes.every((change: any) => typeof change?.path === "string")) {
          edits.set(item.id, {
            kind: "edit",
            files: item.changes.flatMap((c: any) => [c.path, ...[c.kind?.move_path, c.kind?.movePath].filter(Boolean)]),
            destructive: item.changes.some((c: any) => !["add", "update"].includes(c.kind?.type) || c.kind.move_path || c.kind.movePath),
            description: item.changes.map((change: any) => (change.kind?.type ?? "edit") + " " + change.path +
              (change.kind?.move_path ? " → " + change.kind.move_path : "")).join("\n"),
            preview: item.changes.map((change: any) => change.diff).join("\n"),
          });
        }
        if (msg.method === "item/completed" && activeTurn && msg.params.turnId === activeTurn && item?.type === "imageGeneration") {
          await receiveImage(item);
        } else if (msg.method === "item/agentMessage/delta" && typeof delta === "string") {
          output = (output + delta).slice(-64000);
          run.publish(output);
        } else if (msg.method === "item/completed" && item?.type === "agentMessage") {
          output = item.text.slice(-64000);
          run.publish(output);
        } else if (msg.method === "turn/completed") {
          if (turn?.id && turn.id !== activeTurn) continue;
          if (activeTurn && turn?.id === activeTurn && Array.isArray(turn.items)) {
            for (const entry of turn.items) await receiveImage(entry);
          }
          if (turn?.status !== "completed") throw new Error("Codex turn failed");
          if (!imageReads.size) return;
          // The turn is over. Only outstanding image responses may still arrive.
          closed = true;
          imageTimeout = setTimeout(() => lines.close(), 10000);
        }
      }
    }
    if (closed && !signal.aborted) {
      for (const _id of imageReads) await run.onImage?.(thread, { status: "completed" });
      return;
    }
    throw failed ?? new Error("Codex disconnected");
  } finally {
    clearTimeout(imageTimeout);
    closed = true;
    pending?.reject(new Error("Codex turn ended"));
    signal.removeEventListener("abort", stop);
    stop();
  }
}

async function* claudeInput(text: string, images: NonNullable<Run["images"]>):
  AsyncGenerator<import("@anthropic-ai/claude-agent-sdk").SDKUserMessage> {
  yield {
    type: "user", parent_tool_use_id: null,
    message: { role: "user", content: [
      { type: "text", text },
      ...images.map(({ mimeType, data }) => ({
        type: "image" as const,
        source: { type: "base64" as const, media_type: mimeType as "image/png" | "image/jpeg" | "image/webp" | "image/gif", data },
      })),
    ] },
  };
}

export async function runEngine(run: Run) {
  run.controller.signal.throwIfAborted();
  const executable = locateEngine(run.engine, run.dataDir)?.file;
  if (!executable) throw Object.assign(new Error("Agent unavailable"), { code: "ENOENT" });
  if (run.engine === "codex") {
    return codexTurn(run, spawn(executable, ["app-server", "--listen", "stdio://"], {
      cwd: run.project, windowsHide: true, stdio: "pipe",
    }));
  }
  const { query, createSdkMcpServer, tool } = await import("@anthropic-ai/claude-agent-sdk");
  const delegate = run.ask && run.delegate;
  let server: ReturnType<typeof createSdkMcpServer> | undefined;
  if (delegate) {
    const { z } = await import("zod");
    server = createSdkMcpServer({ name: "pi", tools: [
      tool(delegate.name, delegate.description, {
        tasks: z.array(z.object({ agent: z.string(), task: z.string().max(2000) })).min(1).max(2),
      }, async args => ({ content: [{ type: "text", text: await delegate.execute(args) }] })),
    ] });
  }
  run.controller.signal.throwIfAborted();
  const tools = ["Read", "Glob", "Grep"];
  const ask = run.ask;
  if (ask) tools.push("Edit", "Write", "Bash", ...(process.platform === "win32" ? ["PowerShell"] : []));
  else if (run.editable) tools.push("Edit", "Write");
  const stream = query({
    prompt: run.images?.length ? claudeInput(run.prompt, run.images) : run.prompt,
    options: {
      ...(run.model ? { model: run.model } : {}),
      pathToClaudeCodeExecutable: executable,
      cwd: run.project, abortController: run.controller, persistSession: false,
      settingSources: [], strictMcpConfig: true, mcpServers: server ? { pi: server } : {},
      permissionMode: ask ? "default" : run.editable ? "acceptEdits" : "dontAsk",
      ...(ask ? {
        hooks: { PreToolUse: [{
          matcher: "^(Edit|Write|Bash|PowerShell)$",
          hooks: [async (event) => {
            if (event.hook_event_name !== "PreToolUse") return {};
            return claudePermission(ask, event.tool_name, event.tool_input as Record<string, unknown>);
          }],
        }] },
        // Any additional permission beyond the reviewed action is refused.
        canUseTool: async (name, input) => server && name === "mcp__pi__delegate_task"
          ? { behavior: "allow" as const, updatedInput: input } // delegateTasks asks before sharing any task.
          : { behavior: "deny" as const, message: "Additional access is not granted" },
      } : {}),
      tools, includePartialMessages: true,
    },
  });
  let output = "";
  for await (const msg of stream) {
    if (msg.type === "stream_event" && msg.event.type === "content_block_delta"
      && msg.event.delta.type === "text_delta") {
      output = (output + msg.event.delta.text).slice(-64000);
      run.publish(output);
    }
    if (msg.type === "result") {
      if (msg.subtype !== "success" || msg.is_error) throw new Error("Claude turn failed");
      run.publish(msg.result || output);
      return;
    }
  }
  throw new Error("Claude disconnected");
}
