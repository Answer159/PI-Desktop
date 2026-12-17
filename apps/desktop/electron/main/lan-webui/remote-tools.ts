import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { promisify } from "node:util";
import { IPC, type UpdateState, type McpServerRecord, type McpServerStatus, type UserSkillRecord, type BuiltinSkillRecord } from "@pi-desktop/shared";
import { LanError } from "./ports";
import type { LanWorkspaceDeps } from "./workspace";

const run = promisify(execFile);

export async function reviewGit(root: string) {
  // Never resolve git from the selected repository's working directory.
  const git = async (...args: string[]) => (await run("git", [
    "--no-pager", "-C", root, "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args,
  ], { windowsHide: true, timeout: 6000, maxBuffer: 128 * 1024 })).stdout;
  try {
    const top = (await git("rev-parse", "--show-toplevel")).trimEnd();
    if (relative(await realpath(root), await realpath(top))) throw new Error("outside project");
    const diff = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--", ".",
      ":(exclude,glob,icase)**/.env*", ":(exclude,glob,icase)**/*.pem", ":(exclude,glob,icase)**/*.key"];
    const [staged, working, other] = await Promise.all([
      git("diff", "--cached", ...diff), git("diff", ...diff), git("ls-files", "--others", "--exclude-standard", "-z"),
    ]);
    return { staged, working, untracked: other.split("\0").filter(Boolean) };
  } catch {
    throw new LanError(409, "GIT_UNAVAILABLE");
  }
}

type Health = { kind: string; name: string; state: string };
export async function diagnostics(deps: LanWorkspaceDeps) {
  const invoke = IPC.invoke;
  const results = await Promise.allSettled([
    deps.invoke(invoke.mcpList, []).then(raw => {
      const { servers, statuses } = raw as { servers: McpServerRecord[]; statuses: McpServerStatus[] };
      return servers.map(server => {
        const status = statuses.find(s => s.serverId === server.id);
        return { kind: "MCP", name: server.label, state: !server.enabled ? "disabled" :
          status?.state === "ready" && status.toolCount > 0 ? "ready" : "unavailable" };
      });
    }),
    deps.invoke(invoke.skillList, []).then(async raw => Promise.all((raw as { skills: UserSkillRecord[] }).skills.map(async skill => {
      const usable = skill.enabled && await deps.skillReadable?.(skill.path);
      return { kind: "Skill", name: skill.name, state: !skill.enabled ? "disabled" : usable ? "ready" : "unavailable" };
    }))),
    deps.invoke(invoke.skillBuiltinList, []).then(raw => (raw as { builtins: BuiltinSkillRecord[] }).builtins.map(skill =>
      ({ kind: "Skill", name: skill.name, state: skill.enabled ? "enabled" : "disabled" }))),
    deps.getHost()!.call<{ plugins: { id: string; name?: string; enabled: boolean }[] }>("plugins.list").then(({ plugins }) =>
      plugins.map(p => ({ kind: "Plugin", name: p.name || p.id, state: !p.enabled ? "disabled" : deps.pluginLoaded?.(p.id) ? "ready" : "unavailable" }))),
  ]);
  const items: Health[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") items.push(...result.value);
    else items.push({ kind: ["MCP", "Skill", "Skill", "Plugin"][index]!, name: "—", state: "unavailable" });
  });
  return { items: items.map((item, i) => ({ ...item, id: String(i), name: item.name.slice(0, 120) })) };
}

export function remoteUpdater(deps: LanWorkspaceDeps) {
  let pending = false;
  return async (op: unknown, version: unknown, active?: () => void) => {
    const { updatesGetState, updatesCheck, updatesDownload, updatesInstall } = IPC.invoke;
    const state = await deps.invoke(updatesGetState, []) as UpdateState;
    const { mode, status, currentVersion, availableVersion, progressPercent } = state;
    if (op === "updates") return { mode, status, currentVersion, availableVersion, progressPercent, pending };
    if (pending || mode === "disabled" || status === "checking" || status === "downloading") throw new LanError(409, "BUSY");
    active?.();
    if (op === "check_update" && status !== "downloaded" || op === "download_update" && status === "available" && mode === "in-app") {
      pending = true;
      void deps.invoke(op === "check_update" ? updatesCheck : updatesDownload, []).catch(() => {}).finally(() => { pending = false; });
      return { ok: true };
    }
    if (op === "install_update" && mode === "in-app" && status === "downloaded" && availableVersion && version === availableVersion && !deps.activeTurns.size) {
      return deps.invoke(updatesInstall, []);
    }
    throw new LanError(409, "BUSY");
  };
}
