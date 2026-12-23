import { execFile } from "node:child_process";
import { lstat, realpath, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

type Options = { input?: string; allow?: number[]; network?: boolean };
export type GitRun = (args: string[], options?: Options) => Promise<string>;

function run(binary: "git" | "gh", args: string[], opts: Options = {}): Promise<string> {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(GIT_|GH_DEBUG|GH_HOST|SSH_ASKPASS)/i.test(key)) delete env[key];
  Object.assign(env, {
    GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never",
    GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_ALLOW_PROTOCOL: opts.network ? "ssh:https" : "",
    GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", SSH_ASKPASS_REQUIRE: "never",
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ConnectTimeout=10",
    NoDefaultCurrentDirectoryInExePath: "1", LC_ALL: "C",
  });
  // Never look up executables in the checkout, or forward raw Git diagnostics.
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, {
      cwd: dirname(process.execPath), env, windowsHide: true, encoding: "utf8",
      timeout: opts.network ? 45000 : 8000, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024,
    }, (error, stdout) => {
      if (error && !(typeof error.code === "number" && opts.allow?.includes(error.code))) {
        reject(new Error(opts.network ? "Git publication failed" : "Git operation failed"));
      } else resolve(stdout);
    });
    child.stdin?.on("error", () => reject(new Error("Git input failed")));
    child.stdin?.end(opts.input);
  });
}

export async function createPullRequest(repo: string, head: string, base: string, title: string): Promise<void> {
  await run("gh", ["api", "--hostname", "github.com", "--method", "POST", "repos/" + repo + "/pulls",
    "--input", "-", "--silent"], { network: true, input: JSON.stringify({ head, base, title }) });
}

export async function repositoryGit(root: string): Promise<GitRun> {
  if (!isAbsolute(root)) throw new Error("Repository root required");
  const cwd = await realpath(root);
  const metadata = join(cwd, ".git");
  const entry = await lstat(metadata);
  if (!entry.isDirectory() && !entry.isFile()) throw new Error("Repository root required");
  const flags = [
    "core.hooksPath=/dev/null", "core.fsmonitor=false", "safe.bareRepository=explicit",
    "gc.auto=0", "maintenance.auto=false", "submodule.recurse=false", "http.followRedirects=false",
    "diff.noprefix=false", "diff.mnemonicPrefix=false", "core.quotePath=false",
  ].flatMap(value => ["-c", value]);
  const git: GitRun = (args, options) => run("git", ["-C", cwd, "--literal-pathspecs", ...flags, ...args], options);
  const [top, dir] = (await git(["rev-parse", "--show-toplevel", "--absolute-git-dir"])).trimEnd().split(/\r?\n/);
  if (!top || !dir || relative(cwd, await realpath(top))) throw new Error("Repository root required");
  if (entry.isDirectory()) {
    if (relative(metadata, await realpath(dir))) throw new Error("Unexpected Git directory");
  } else {
    // Linked worktree: require the reciprocal pointer maintained by Git.
    const pointer = (await readFile(join(dir, "gitdir"), "utf8")).trimEnd();
    if (!isAbsolute(pointer) || relative(metadata, await realpath(pointer))) throw new Error("Invalid worktree");
  }
  // Repository-local config is untrusted. Exclude executable helpers, URL
  // rewrites, filters, includes, alternate worktrees and custom transports.
  const keys = await git(["config", "--local", "--no-includes", "--name-only", "--null", "--list"]);
  for (const key of keys.split("\0").filter(Boolean)) {
    if (!/^(?:core\.(?:repositoryformatversion|bare|filemode|logallrefupdates|symlinks|ignorecase|precomposeunicode|autocrlf|eol|safecrlf|hooksPath|fsmonitor)|user\.(?:name|email)|branch\..+\.(?:remote|merge|rebase|pushremote|vscode-merge-base)|remote\.[\w.-]+\.(?:url|fetch|pushurl)|remote\.pushdefault|extensions\.objectformat)$/i.test(key)) {
      throw new Error("Unsupported repository configuration");
    }
  }
  return git;
}
