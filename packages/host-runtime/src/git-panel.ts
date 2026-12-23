import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { GitPanelFile, GitPanelRequest, GitPanelState, GitReviewTarget } from "@pi-desktop/shared";
import { createPullRequest, repositoryGit, type GitRun } from "./git-panel-runner.js";
import { MAX_DIFF_FILES, MAX_PATCH_BYTES } from "./workspace-diff.js";

const active = new Set<string>();
const diffFlags = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--full-index",
  "--src-prefix=a/", "--dst-prefix=b/", "--unified=3"];
const safeRef = (ref: unknown): ref is string => typeof ref === "string" && ref.length <= 240 &&
  ref.split("/").every(part => /^[a-z0-9_][a-z0-9_.-]*$/i.test(part) && !part.includes("..") && !/[.]$|\.lock$/.test(part));
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const unsupported = () => new Error("Unsupported Git change or size limit exceeded");

function checkPath(path: string): void {
  if (/[\\:\x00-\x1f\ufffd]/.test(path) || path.split("/").some(part =>
    !part || part === "." || part === ".." || /[ .]$/.test(part) ||
    /^(?:\.git|\.ssh|\.aws|\.gnupg|\.gpg|\.npmrc|\.git-credentials|[._]netrc|node_modules|\.env(?:\..*)?)$|^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|key|p12|pfx|keystore|jks)$/i.test(part)
  )) throw unsupported();
}

async function checkFile(root: string, path: string): Promise<void> {
  checkPath(path);
  let cursor = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    cursor = join(cursor, part);
    const stat = await lstat(cursor).catch(error => {
      if (error.code === "ENOENT") return null;
      throw unsupported();
    });
    if (!stat) return;
    if (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink > 1) throw unsupported();
  }
}

function parseFile(path: string, staged: boolean, untracked: boolean, patch: string): GitPanelFile {
  checkPath(path);
  if (!patch.startsWith("diff --git ") || patch.includes("\ufffd") || Buffer.byteLength(patch) > MAX_PATCH_BYTES) throw unsupported();
  const [header, ...hunks] = patch.split(/(?=^@@ -)/m);
  return { path, staged, untracked, header, hunks };
}

async function diff(git: GitRun, revisions: string[], staged = false): Promise<GitPanelFile[]> {
  // Raw NUL records preserve literal filenames; patch text is never supplied by the renderer.
  const output = await git(["diff", "--raw", "-z", "-p", ...diffFlags, ...revisions, "--"]);
  if (!output) return [];
  const separator = output.indexOf("\0\0");
  if (separator < 0) throw unsupported();
  const records = output.slice(0, separator).split("\0");
  const patches = output.slice(separator + 2).split(/(?=^diff --git )/m);
  if (records.length !== 2 * patches.length || patches.length > MAX_DIFF_FILES) throw unsupported();
  return patches.map((patch, i) => {
    if (!/^:(?:000000|100644|100755) (?:000000|100644|100755) [0-9a-f]+ [0-9a-f]+ [AMD]$/.test(records[i * 2])) throw unsupported();
    return parseFile(records[i * 2 + 1], staged, false, patch);
  });
}

async function untracked(git: GitRun, root: string): Promise<GitPanelFile[]> {
  const paths = (await git(["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);
  if (paths.length > MAX_DIFF_FILES) throw unsupported();
  const files: GitPanelFile[] = [];
  let size = 0;
  for (const path of paths) {
    await checkFile(root, path);
    const patch = await git(["diff", ...diffFlags, "--no-index", "--", "/dev/null", path], { allow: [1] });
    if ((size += Buffer.byteLength(patch)) > 2 * 1024 * 1024) throw unsupported();
    files.push(parseFile(path, false, true, patch));
  }
  return files;
}

async function resolveCommit(git: GitRun, ref: string): Promise<string> {
  const sha = (await git(["rev-parse", "--verify", "--quiet", "--end-of-options", ref + "^{commit}"], { allow: [1] })).trim();
  if (sha && !oid.test(sha)) throw unsupported();
  return sha;
}

export async function gitReviewDiff(root: string, target: GitReviewTarget, ref?: string): Promise<string> {
  const git = await repositoryGit(root);
  let files: GitPanelFile[];
  if (target === "uncommitted") {
    const head = await resolveCommit(git, "HEAD");
    files = head ? await diff(git, [head]) : [...await diff(git, ["--cached"]), ...await diff(git, [])];
    files.push(...await untracked(git, root));
  } else {
    if (!safeRef(ref) || (target !== "base" && target !== "commit")) throw unsupported();
    const sha = await resolveCommit(git, ref);
    if (!sha) throw unsupported();
    if (target === "base") {
      files = await diff(git, [sha + "...HEAD"]);
    } else {
      const parent = await resolveCommit(git, sha + "^1");
      const empty = parent || (await git(["hash-object", "-t", "tree", "--stdin"])).trim();
      files = await diff(git, [empty, sha]);
    }
  }
  const patch = files.map(f => f.header + f.hunks.join("")).join("");
  if (Buffer.byteLength(patch) > MAX_PATCH_BYTES) throw unsupported();
  return patch;
}

async function snapshot(git: GitRun, root: string): Promise<GitPanelState> {
  const [branch, head, urls, staged, unstaged, added] = await Promise.all([
    git(["symbolic-ref", "--quiet", "--short", "HEAD"], { allow: [1] }),
    resolveCommit(git, "HEAD"),
    git(["remote", "get-url", "--push", "--all", "origin"], { allow: [2] }),
    diff(git, ["--cached"], true), diff(git, []), untracked(git, root),
  ]);
  const url = urls.trim();
  const origin = /^(?:https:\/\/|git@|ssh:\/\/git@)[\w][\w.-]*[/:][\w-][\w.-]*(?:\/[\w-][\w.-]*)+$/.test(url) ? url : "";
  const state = { branch: branch.trim(), head, origin, files: [...staged, ...unstaged, ...added] };
  const version = createHash("sha256").update(JSON.stringify([root, state])).digest("hex");
  return { ...state, version };
}

async function publish(git: GitRun, state: GitPanelState, action: Extract<NonNullable<GitPanelRequest["action"]>, { kind: "push" | "pr" }>) {
  const { branch, head, origin } = state;
  if (!head || !safeRef(branch) || !origin) throw unsupported();
  const ref = "refs/heads/" + branch;
  if (action.kind === "push") {
    // Only exclude history the destination actually advertises, never stale tracking refs.
    const remote = await git(["ls-remote", "--refs", "--heads", "--", origin], { network: true });
    const advertised = new Set(remote.split("\n").map(row => row.split("\t")[0]).filter(id => oid.test(id)));
    const known = await git(["for-each-ref", "--format=%(objectname)", "refs/remotes/origin/"]);
    const exclude = known.trim().split(/\r?\n/).filter(id => advertised.has(id)).slice(0, 128);
    const history = await git(["log", "--format=", "--raw", "-z", "-m", "--root", "--no-renames",
      "--no-ext-diff", "--no-textconv", head, ...exclude.map(id => "^" + id), "--"]);
    const rows = history.split("\0");
    for (let i = 0; i < rows.length - 1; i += 2) {
      if (!/^:(?:000000|100644|100755) (?:000000|100644|100755) [0-9a-f]+ [0-9a-f]+ [AMD]$/.test(rows[i].trimStart())) throw unsupported();
      checkPath(rows[i + 1]);
    }
    await git(["push", "--no-follow-tags", "--recurse-submodules=no", "--", origin, head + ":" + ref], { network: true });
    return;
  }
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin);
  if (!match || !safeRef(action.base) || action.base === branch || typeof action.title !== "string" ||
    !action.title.trim() || action.title.length > 256 || /[\x00-\x1f]/.test(action.title)) throw unsupported();
  const remote = await git(["ls-remote", "--refs", "--", origin, ref], { network: true });
  if (remote.trim() !== head + "\t" + ref) throw new Error("Push this branch first");
  await createPullRequest(match[1], branch, action.base, action.title.trim());
}

export async function gitPanel(root: string, request: GitPanelRequest, checkSession: () => Promise<void>): Promise<GitPanelState> {
  const action = request.action;
  if (active.has(root)) throw new Error("Git operation in progress");
  if (action) active.add(root);
  try {
    const git = await repositoryGit(root);
    const state = await snapshot(git, root);
    await checkSession();
    if (!action) return state;
    if (state.version !== request.version) throw new Error("Git changes are stale");
    switch (action.kind) {
      case "stage":
      case "unstage":
      case "revert": {
        if (!Number.isSafeInteger(action.file)) throw unsupported();
        const file = state.files[action.file];
        if (!file || file.staged !== (action.kind === "unstage") ||
          (file.untracked && action.kind === "revert") || /^Binary files /m.test(file.header)) throw unsupported();
        await checkFile(root, file.path);
        const hunk = action.hunk;
        if (hunk !== undefined && (!Number.isSafeInteger(hunk) || !file.hunks[hunk] ||
          /^(?:old|new) mode /m.test(file.header))) throw unsupported();
        const input = file.header + (hunk === undefined ? file.hunks.join("") : file.hunks[hunk]);
        await git(["apply", "--whitespace=nowarn", ...(action.kind === "revert" ? [] : ["--cached"]),
          ...(action.kind === "stage" ? [] : ["--reverse"]), "-"], { input });
        break;
      }
      case "commit": {
        if (!state.files.some(file => file.staged) || typeof action.message !== "string" ||
          !action.message.trim() || action.message.length > 10000 || action.message.includes("\0")) throw unsupported();
        const staged = await diff(git, ["--cached"], true);
        if (staged.some(file => /^Binary files /m.test(file.header))) throw unsupported();
        if (JSON.stringify(staged) !== JSON.stringify(state.files.filter(file => file.staged)) ||
          await resolveCommit(git, "HEAD") !== state.head) throw new Error("Git changes are stale");
        await git(["commit", "--file=-"], { input: action.message.trim() });
        break;
      }
      case "push":
      case "pr":
        await publish(git, state, action);
        break;
      default:
        throw unsupported();
    }
    return await snapshot(git, root);
  } finally {
    if (action) active.delete(root);
  }
}
