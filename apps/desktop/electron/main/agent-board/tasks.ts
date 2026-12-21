import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { BoardAction, BoardTask } from "@pi-desktop/shared";
import type { Run } from "./engines";

export function createBoard(
  choose: (engine: string, editable: boolean) => Promise<string | undefined>,
  execute: (run: Run) => Promise<void>,
  file?: string,
  onCompleted?: (engine: BoardTask["engine"]) => void,
) {
  const tasks = new Map<string, BoardTask>();
  const active = new Map<string, AbortController>();
  let disposed = false;
  let choosing = false;
  if (file) {
    try {
      const rows: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(rows)) for (const task of rows.slice(-24)) {
        if (!task || !["codex", "claude"].includes(task.engine) ||
            !["project", "id", "prompt", "output"].every(key => typeof task[key] === "string")) continue;
        if (!["completed", "failed", "stopped"].includes(task.status)) task.status = "stopped";
        tasks.set(task.id, task);
      }
    } catch { /* First launch or unreadable history. Never replay tasks. */ }
  }
  function save() {
    if (!file || disposed) return;
    try {
      writeFileSync(file + ".tmp", JSON.stringify([...tasks.values()]), { mode: 0o600 });
      renameSync(file + ".tmp", file);
    } catch { console.warn("Agent board history could not be saved"); }
  }

  function launch(task: BoardTask) {
    const controller = new AbortController();
    active.set(task.id, controller);
    tasks.set(task.id, task);
    const timer = setTimeout(() => {
      task.error = "timeout";
      task.status = "failed";
      controller.abort();
    }, 30 * 60_000);
    const publish = (text: string) => {
      if (!controller.signal.aborted) task.output = text.slice(-64000);
    };
    void execute({ ...task, controller, publish }).then(() => {
      if (!controller.signal.aborted) task.status = "completed";
    }).catch((err) => {
      if (controller.signal.aborted) return;
      task.status = "failed";
      task.error = err?.code === "ENOENT" ? "missing" : "provider";
    }).finally(() => {
      clearTimeout(timer);
      active.delete(task.id);
      save();
      if (!disposed && task.status === "completed") onCompleted?.(task.engine);
    });
  }

  return {
    async handle(action: BoardAction) {
      if (disposed) throw new Error("Board closed");
      switch (action?.kind) {
        case "list": break;
        case "start": {
          const { prompt, editable, engine } = action;
          if ((engine !== "claude" && engine !== "codex") || typeof editable !== "boolean"
            || typeof prompt !== "string" || !prompt.trim() || prompt.length > 16000) {
            throw new Error("Invalid agent task");
          }
          if (choosing || active.size >= 4 || tasks.size >= 24) throw new Error("Board busy");
          choosing = true;
          try {
            const project = await choose(engine, editable);
            if (!project || disposed) break;
            launch({ id: randomUUID(), engine, project, prompt, editable, status: "running", output: "" });
          } finally {
            choosing = false;
          }
          break;
        }
        case "stop": {
          const task = tasks.get(action.id);
          if (task?.status === "running") {
            task.status = "stopped";
            active.get(task.id)?.abort();
          }
          break;
        }
        case "remove":
          if (tasks.get(action.id)?.status !== "running") tasks.delete(action.id);
          break;
        default: throw new Error("Unknown board action");
      }
      if (action.kind !== "list") save();
      return Array.from(tasks.values()).reverse();
    },
    dispose() {
      for (const task of tasks.values()) if (task.status === "running") task.status = "stopped";
      save();
      disposed = true;
      for (const controller of active.values()) controller.abort();
      tasks.clear();
    },
  };
}
