import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as runner from "./git-panel-runner.js";
import type { GitPanelAction } from "@pi-desktop/shared";
import { gitPanel, gitReviewDiff } from "./git-panel.js";

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const path of dirs.splice(0)) await rm(path, { recursive: true, force: true });
});

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "pi-panel-"));
  dirs.push(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "Panel test");
  git("config", "user.email", "panel@example.invalid");
  git("config", "core.autocrlf", "false");
  const path = join(cwd, "one space.txt");
  const text = "first\n1\n2\n3\n4\n5\n6\n7\n8\nlast\n";
  await writeFile(path, text);
  git("add", ".");
  git("commit", "--quiet", "-m", "initial");
  git("switch", "--quiet", "-c", "topic");
  const panel = (version?: string, action?: GitPanelAction) => gitPanel(cwd, { sessionId: "s", version, action }, async () => {});
  return { cwd, git, path, panel, text };
}

it("stages, unstages, discards and commits only the selected changes, then reviews committed content", async () => {
  const { cwd, path, git, panel, text } = await fixture();
  const first = text.replace("first", "FIRST");
  await writeFile(path, first.replace("last", "LAST"));
  let state = await panel();
  expect(state.files[0].hunks).toHaveLength(2);
  state = await panel(state.version, { kind: "stage", file: 0, hunk: 0 });
  expect(state.files.map(f => f.staged)).toEqual([true, false]);
  expect(git("show", ":one space.txt")).toBe(first);
  state = await panel(state.version, { kind: "unstage", file: 0, hunk: 0 });
  expect(git("diff", "--cached")).toBe("");
  state = await panel(state.version, { kind: "revert", file: 0, hunk: 1 });
  expect(await readFile(path, "utf8")).toBe(first);
  state = await panel(state.version, { kind: "stage", file: 0 });
  state = await panel(state.version, { kind: "commit", message: "select first" });
  expect(state.files).toEqual([]);
  expect(git("log", "-1", "--format=%s").trim()).toBe("select first");
  expect(await gitReviewDiff(cwd, "base", "main")).toContain("+FIRST");
  expect(await gitReviewDiff(cwd, "commit", state.head)).toContain("+FIRST");
  expect(await gitReviewDiff(cwd, "uncommitted")).toBe("");
}, 120000);

it("blocks stale changes, session changes, untracked discard and unsupported references", async () => {
  const { cwd, path, panel, git } = await fixture();
  const file = join(cwd, "-new.txt");
  await writeFile(file, "new file\n");
  const original = await panel();
  expect(await gitReviewDiff(cwd, "uncommitted")).toContain("+new file");
  await expect(panel(original.version, { kind: "revert", file: 0 })).rejects.toThrow();
  await expect(gitPanel(cwd, { sessionId: "s", version: original.version, action: { kind: "stage", file: 0 } },
    async () => { throw new Error("changed session"); })).rejects.toThrow("changed session");
  await writeFile(file, "changed\n");
  await expect(panel(original.version, { kind: "stage", file: 0 })).rejects.toThrow("stale");
  const current = await panel();
  await panel(current.version, { kind: "stage", file: 0 });
  expect(git("show", ":-new.txt")).toBe("changed\n");
  await writeFile(path, "keep\n");
  await expect(panel(current.version, { kind: "revert", file: 0 })).rejects.toThrow("stale");
  expect(await readFile(path, "utf8")).toBe("keep\n");
  await expect(gitReviewDiff(cwd, "commit", "--help")).rejects.toThrow();
  git("config", "filter.test.clean", "false");
  await expect(panel()).rejects.toThrow("configuration");
}, 120000);

it("pins push to the reviewed tip and only creates PRs for a matching published branch", async () => {
  const { cwd, git, panel } = await fixture();
  const url = "https://github.com/example/project.git";
  git("remote", "add", "origin", url);
  const head = git("rev-parse", "HEAD").trim();
  const local = await runner.repositoryGit(cwd);
  const pushes: string[][] = [];
  const pr = vi.spyOn(runner, "createPullRequest").mockResolvedValue();
  vi.spyOn(runner, "repositoryGit").mockResolvedValue(async (args, opts) => {
    if (args[0] === "ls-remote") return pushes.length ? head + "\trefs/heads/topic\n" : "";
    if (args[0] === "push") { pushes.push(args); return ""; }
    if (opts?.network) throw new Error("Unexpected network operation");
    return local(args, opts);
  });
  const state = await panel();
  const action = { kind: "pr", base: "main", title: "test" } as const;
  await expect(panel(state.version, action)).rejects.toThrow("Push this branch first");
  expect(pr).not.toHaveBeenCalled();
  await panel(state.version, { kind: "push" });
  expect(pushes).toEqual([["push", "--no-follow-tags", "--recurse-submodules=no", "--", url, head + ":refs/heads/topic"]]);
  await panel(state.version, action);
  expect(pr).toHaveBeenCalledWith("example/project", "topic", "main", "test");
}, 120000);

it("never publishes to a local path and fails closed on protected content", async () => {
  const { cwd, git, panel } = await fixture();
  git("remote", "add", "origin", cwd);
  const state = await panel();
  expect(state.origin).toBe("");
  await expect(panel(state.version, { kind: "push" })).rejects.toThrow();
  await expect(panel(state.version, { kind: "pr", base: "main", title: "test" })).rejects.toThrow();
  await writeFile(join(cwd, ".env"), "protected");
  await expect(gitReviewDiff(cwd, "uncommitted")).rejects.toThrow();
}, 120000);
