import { createHash, createHmac } from "node:crypto";
import { access, constants, readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { hostname } from "node:os";
import { MIXAI_ORIGIN } from "@pi-desktop/shared";
import { createMixaiAccount } from "./account";
import { createMixaiClient, object, positiveId } from "./client";
import { LanError, type LanRequest } from "../lan-webui/ports";
import type { LanHost, LanWorkspace } from "../lan-webui/workspace";

const secretRef = "mixai:desktop-link:v1";
type Binding = { id: string; secret: string; owner: number; browse?: boolean; workbench?: boolean; mobileControl?: boolean | "modes" };
type Reply = { id: string; result?: unknown; error?: string };
type Receipt = {
  session: string;
  fingerprint: string;
  state: "received" | "accepted" | "unknown";
  result?: unknown;
};

// Handles are authenticated by the local binding, so a browser cannot supply
// arbitrary paths (including UNC/device names) instead of enumerated entries.
function folderId(path: string, binding: Pick<Binding, "secret">) {
  const encoded = Buffer.from(path).toString("base64url");
  const tag = createHmac("sha256", binding.secret).update("folder:" + encoded).digest("base64url");
  return encoded + "." + tag;
}
export async function desktopFolders(host: LanHost, binding: Pick<Binding, "browse" | "secret">, op: unknown, project: unknown, cursor: unknown, requireActive?: () => void) {
  if (!binding.browse) throw new LanError(403, "REBIND_REQUIRED");
  let parent: string | undefined;
  if (project !== undefined) {
    if (typeof project !== "string" || project.length > 65536) throw new LanError(400, "INVALID_PROJECT");
    const path = Buffer.from(project.split(".", 1)[0], "base64url").toString();
    if (folderId(path, binding) !== project || relative(path, await realpath(path)) !== "" || !(await stat(path)).isDirectory()) {
      throw new LanError(400, "INVALID_PROJECT");
    }
    await access(path, constants.R_OK | constants.X_OK);
    parent = path;
  }
  if (op === "open_project") {
    if (!parent) throw new LanError(400, "INVALID_PROJECT");
    const { groups } = await host.call<{ groups: { id: string; primaryPath: string; remote?: unknown }[] }>("project.groups.list");
    const existing = groups.find(g => !g.remote && relative(g.primaryPath, parent!) === "");
    requireActive?.();
    if (existing) return { id: existing.id };
    const { group } = await host.call<{ group: { id: string } }>("project.group.create", { name: basename(parent) || parent, folders: [parent] });
    return { id: group.id };
  }
  if (cursor !== undefined && (typeof cursor !== "string" || !/^\d{1,9}$/.test(cursor))) throw new LanError(400, "INVALID_ARGUMENT");
  let paths: string[];
  if (parent) {
    const entries = await readdir(parent, { withFileTypes: true });
    paths = entries.filter(e => e.isDirectory()).map(e => join(parent!, e.name)).sort();
  } else if (process.platform === "win32") {
    const drives = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", c => c + ":/" );
    const accessible = await Promise.all(drives.map(async d => {
      try { await access(d, constants.R_OK); return await realpath(d); } catch { return null; }
    }));
    paths = accessible.filter((d): d is string => d !== null);
  } else paths = ["/"];
  const start = Number(cursor ?? 0), end = start + 100;
  return { items: paths.slice(start, end).map(path => ({ id: folderId(path, binding), title: basename(path) || path })), nextCursor: end < paths.length ? String(end) : null };
}

async function dispatch(host: LanHost, workspace: LanWorkspace, binding: Binding, receipts: Map<string, Receipt>, id: string, raw: unknown, requireActive: () => void) {
  const cmd = object(raw);
  const query = new URLSearchParams();
  query.set("usage", "0");
  if (typeof cmd.cursor === "string" && /^\d{1,9}$/.test(cmd.cursor)) query.set("cursor", cmd.cursor);
  let path: string;
  let method: "GET" | "POST" = "GET";
  let body: Record<string, unknown> = {};
  // Existing links never inherit the new desktop-wide permissions.
  if (["diagnostics", "git_review", "check_update", "download_update", "install_update", "queue", "withdraw", "enqueue"].includes(String(cmd.op)) && binding.workbench !== true) {
    throw new LanError(403, "REBIND_REQUIRED");
  }
  switch (cmd.op) {
    case "directories":
    case "open_project": return desktopFolders(host, binding, cmd.op, cmd.project, cmd.cursor, requireActive);
    case "activity": case "diagnostics": case "updates": case "check_update": case "download_update": case "install_update":
      path = "/v1/workbench";
      method = "POST";
      body = { action: cmd.op, version: object(cmd.input ?? {}).version };
      break;
    case "queue": case "withdraw": case "enqueue": case "git_review":
      if (typeof cmd.session !== "string" || !/^[\w-]{1,100}$/.test(cmd.session)) throw new LanError(400, "INVALID_SESSION");
      path = "/v1/sessions/" + cmd.session + "/workbench";
      method = "POST";
      body = { action: cmd.op, text: cmd.text, turnId: object(cmd.input ?? {}).turnId };
      break;
    case "projects": path = "/v1/projects"; break;
    case "sessions":
    case "create":
      if (typeof cmd.project !== "string" || !cmd.project) throw new LanError(400, "INVALID_PROJECT");
      path = "/v1/sessions";
      query.set("projectId", cmd.project);
      if (cmd.op === "create") { method = "POST"; body = { projectId: cmd.project }; }
      break;
    case "models": case "set_model": case "permissions": case "set_permission":
    case "approvals": case "decide": case "usage": {
      if (typeof cmd.session !== "string" || !/^[\w-]{1,100}$/.test(cmd.session)) throw new LanError(400, "INVALID_SESSION");
      const write = cmd.op === "set_model" || cmd.op === "set_permission" || cmd.op === "decide";
      if ((write || cmd.input !== undefined) && (!cmd.input || Array.isArray(cmd.input) || typeof cmd.input !== "object")) throw new LanError(400, "INVALID_ARGUMENT");
      const resource = cmd.op === "set_model" ? "model" : cmd.op === "set_permission" ? "permissions" : cmd.op === "decide" ? "approvals" : cmd.op;
      path = `/v1/sessions/${cmd.session}/${resource}`;
      if (write) { method = "POST"; body = object(cmd.input); }
      break;
    }
    case "video_upload": case "video_download":
      if (typeof cmd.session !== "string" || !/^[\w-]{1,100}$/.test(cmd.session)) throw new LanError(400, "INVALID_SESSION");
      path = `/v1/sessions/${cmd.session}/${cmd.op}`;
      method = "POST";
      body = object(cmd.input);
      break;
    case "interrupt": {
      const turn = object(cmd.input).turnId;
      if (typeof cmd.session !== "string" || !/^[\w-]{1,100}$/.test(cmd.session) ||
          typeof turn !== "string" || !/^[\w-]{1,128}$/.test(turn)) throw new LanError(400, "INVALID_ARGUMENT");
      path = "/v1/turns/" + turn + ":interrupt";
      method = "POST";
      body = { sessionId: cmd.session };
      break;
    }
    case "conversation":
    case "send":
      if (typeof cmd.session !== "string" || !/^[\w-]{1,100}$/.test(cmd.session)) throw new LanError(400, "INVALID_SESSION");
      path = "/v1/sessions/" + cmd.session;
      if (cmd.op === "send") {
        if (typeof cmd.text !== "string") throw new LanError(400, "INVALID_ARGUMENT");
        path += "/turns"; method = "POST"; body = { text: cmd.text, images: cmd.input == null ? undefined : object(cmd.input).images, video: cmd.input == null ? undefined : object(cmd.input).video };
      }
      break;
    default: throw new LanError(400, "INVALID_OPERATION");
  }
  const messageId = (cmd.op === "send" || cmd.op === "conversation" || cmd.op === "enqueue") && cmd.input != null
    ? object(cmd.input).clientMessageId : undefined;
  if (messageId !== undefined && (typeof messageId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(messageId))) {
    throw new LanError(400, "INVALID_ARGUMENT");
  }
  const request: LanRequest = { path, method, query, body, deviceId: binding.id, mobileControl: binding.mobileControl === true || binding.mobileControl === "modes", modeControl: binding.mobileControl === "modes", desktopLink: true, requireActive };
  if (typeof messageId === "string" && cmd.op !== "conversation") {
    requireActive();
    const fingerprint = createHash("sha256").update(JSON.stringify([cmd.op, cmd.session, body])).digest("hex");
    const prior = receipts.get(messageId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new LanError(409, "CONFLICT");
      if (prior.state !== "accepted") throw new LanError(409, "CHECK_DELIVERY");
      return prior.result;
    }
    // Keep only admission metadata. An ambiguous submission is never replayed.
    if (receipts.size >= 256) {
      const oldest = Array.from(receipts).find(([, item]) => item.state !== "received");
      if (!oldest) throw new LanError(409, "BUSY");
      receipts.delete(oldest[0]);
    }
    const receipt: Receipt = { session: String(cmd.session), fingerprint, state: "received" };
    receipts.set(messageId, receipt);
    try {
      receipt.result = await workspace.handle(request, messageId);
      receipt.state = "accepted";
      return receipt.result;
    } catch (error) {
      receipt.state = "unknown";
      throw error;
    }
  }
  const result = await workspace.handle(request, id);
  if (cmd.op !== "conversation") return result;
  const receipt = typeof messageId === "string" ? receipts.get(messageId) : undefined;
  const chat = object(result), messages = object(chat.messages);
  const items = Array.isArray(messages.items) ? messages.items.filter(item =>
    item && (item.role === "user" || item.role === "assistant") && typeof item.text === "string" && (item.text.trim() || item.images?.length || item.video)
  ) : [];
  return {
    supportsReceipts: true,
    ...(messageId ? { delivery: receipt && receipt.session === cmd.session ? receipt.state : "unknown" } : {}),
    ...(chat.review ? { review: chat.review } : {}),
    ...(chat.parentId ? { parentId: chat.parentId } : {}),
    ...(chat.children ? { children: chat.children } : {}),
    session: chat.session, activeTurnId: chat.activeTurnId, modelLabel: chat.modelLabel, canSelectModel: chat.canSelectModel,
    supportsImages: !chat.textOnly, supportsVideo: !chat.textOnly,
    ...(chat.textOnly ? { supportsQueue: false } : {}), liveText: chat.liveText, waiting: chat.waiting, messages: { items, nextCursor: messages.nextCursor ?? null } };
}

export function createDesktopLink(getHost: () => LanHost | null, workspace: LanWorkspace, changed: () => void, lanOrigin?: () => string | undefined) {
  let binding: Binding | undefined;
  const receipts = new Map<string, Receipt>();
  let initialized = false;
  let stopped = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Reply | undefined;
  let online = false;
  let stopWire: (() => void) | undefined;
  let nextWire = 0;
  let canWake = false;
  let wakePending = false;
  let wireHost: LanHost | undefined;
  function disconnect() {
    canWake = false;
    wakePending = false;
    stopWire?.();
    stopWire = undefined;
    wireHost = undefined;
    nextWire = 0;
  }
  let activeUntil = 0;
  let active: AbortController | undefined;

  function account(host: LanHost) {
    return createMixaiAccount(host.call.bind(host), createMixaiClient(fetch, () => "en"), Date.now);
  }
  function status(next: boolean) {
    if (online !== next) { online = next; changed(); }
  }
  async function tick() {
    const version = generation;
    timer = undefined;
    wakePending = false;
    let delay = Date.now() < activeUntil ? 250 : canWake ? 8000 : 1800;
    try {
      const host = getHost();
      if (wireHost && wireHost !== host) disconnect();
      if (!host) return;
      if (!initialized) {
        const { value } = await host.call<{ value?: string }>("secrets.getForRuntime", { secretRef });
        if (version !== generation || stopped) return;
        const saved = value ? JSON.parse(value) : null;
        if (saved && positiveId(saved.owner) && typeof saved.secret === "string" && /^[a-f0-9]{64}$/.test(saved.secret)) binding = saved;
        initialized = true;
        changed();
      }
      const current = binding;
      if (!current) return;
      const owner = await account(host).status();
      if (version !== generation || stopped) return;
      if (owner.user?.id !== current.owner) { disconnect(); status(false); return; }
      active = new AbortController();
      const response = await fetch(new URL("/api/desktop/exchange", MIXAI_ORIGIN), {
        method: "POST", redirect: "error", cache: "no-store",
        headers: { Authorization: "Bearer " + current.secret, "Content-Type": "application/json" },
        body: JSON.stringify(pending ?? {}), signal: AbortSignal.any([active.signal, AbortSignal.timeout(10000)]),
      });
      if (version !== generation || stopped) return;
      if (response.status === 401) {
        disconnect();
        await host.call("secrets.delete", { secretRef });
        receipts.clear();
        binding = undefined; pending = undefined; status(false); changed(); return;
      }
      if (!response.ok) throw new Error("exchange unavailable");
      const { data, success } = object(await response.json());
      if (version !== generation || stopped || success !== true) return;
      pending = undefined; status(true);
      if (!stopWire && process.versions.electron && Date.now() >= nextWire) {
        nextWire = Date.now() + 15000;
        const [{ openLiveLink }, { createDirectPeer }] = await Promise.all([import("./live-link"), import("./desktop-rtc")]);
        const valid = () => version === generation && !stopped && current === binding && host === getHost();
        if (!valid()) return;
        const url = new URL("/api/desktop/wire", MIXAI_ORIGIN);
        url.protocol = "wss:";
        const stop = openLiveLink({
          url, secret: current.secret, workspace, direct: createDirectPeer,
          authorized: async () => (await account(host).status()).user?.id === current.owner && valid(),
          dispatch: (id, command, requireActive) => dispatch(host, workspace, current, receipts, id, command, () => {
            requireActive();
            if (!valid()) throw new LanError(403, "FORBIDDEN");
          }),
          lanOrigin,
          onWake: () => {
            if (stopWire !== stop || !valid()) return;
            const notify = canWake;
            canWake = true;
            if (!notify) return;
            if (!timer) { wakePending = true; return; }
            clearTimeout(timer);
            timer = setTimeout(() => void tick(), 0);
          },
          onClose: () => {
            if (stopWire !== stop) return;
            stopWire = undefined;
            canWake = false;
            if (timer) {
              clearTimeout(timer);
              timer = setTimeout(() => void tick(), 250);
            }
          },
        });
        wireHost = host;
        stopWire = stop;
      }
      if (!data) return;
      const job = object(data);
      if (typeof job.id !== "string") return;
      if ((await account(host).status()).user?.id !== current.owner || version !== generation || stopped) return;
      let reply: Reply;
      try { reply = { id: job.id, result: await dispatch(host, workspace, current, receipts, job.id, job.command, () => {
        if (version !== generation || stopped || binding !== current) throw new LanError(403, "FORBIDDEN");
      }) }; }
      catch (error) { reply = { id: job.id, error: error instanceof LanError ? error.code : "FAILED" }; }
      if (Buffer.byteLength(JSON.stringify(reply)) > 3 * 1024 * 1024) reply = { id: job.id, error: "PAYLOAD_TOO_LARGE" };
      if (version === generation && !stopped) pending = reply;
      activeUntil = Date.now() + 1500;
      delay = 0;
    } catch {
      if (version === generation && !stopped) status(false);
      delay = 5000;
    }
    finally {
      if (!stopped && version === generation && (!initialized || binding)) timer = setTimeout(() => void tick(), wakePending ? 0 : delay);
    }
  }
  function reset() {
    receipts.clear();
    disconnect();
    generation++; clearTimeout(timer); active?.abort(); pending = undefined; status(false);
  }
  timer = setTimeout(() => void tick(), 1000);
  return {
    view: () => ({
      ready: initialized, bound: !!binding, online,
      // This is a selection hint only. The phone must authenticate as the owner.
      mobileUrl: binding ? MIXAI_ORIGIN + "/remote-computers?device=" + encodeURIComponent(binding.id) : undefined,
    }),
    async set(enabled: boolean, mobileControl: boolean | "modes" = false) {
      const host = getHost();
      if (!host) throw new LanError(503, "DESKTOP_UNAVAILABLE");
      const auth = account(host);
      if (enabled) {
        if (binding) return;
        const { user } = await auth.status();
        if (!user) throw new LanError(401, "LOGIN_REQUIRED");
        const saved = object(await auth.authenticated("/api/user/desktops", { method: "POST", body: { name: hostname().slice(0, 90) || "Desktop" } }));
        if (typeof saved.id !== "string" || typeof saved.secret !== "string" || !/^[a-f0-9]{64}$/.test(saved.secret)) throw new Error("Invalid device binding");
        const next = { id: saved.id, secret: saved.secret, owner: user.id, browse: true, workbench: Boolean(mobileControl), mobileControl };
        try {
          await host.call("secrets.set", { secretRef, value: JSON.stringify(next) });
        } catch (error) {
          await auth.authenticated("/api/user/desktops/" + next.id, { method: "DELETE" }).catch(() => undefined);
          throw error;
        }
        reset(); initialized = true; binding = next; void tick();
      } else {
        const previous = binding;
        reset(); binding = undefined; initialized = true;
        await host.call("secrets.delete", { secretRef });
        if (previous && (await auth.status()).user?.id === previous.owner) {
          await auth.authenticated("/api/user/desktops/" + previous.id, { method: "DELETE" }).catch(() => undefined);
        }
      }
      changed();
    },
    dispose() { stopped = true; reset(); },
  };
}
