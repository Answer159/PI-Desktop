import { TRUSTED_CHAT_AGENT } from "@pi-desktop/agent-host";
import { memberNames as agentLabels, restoreAgent, type AssistantLink, type AssistantThread, type ExternalAgent } from "@pi-desktop/shared";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { diagnostics, remoteUpdater, reviewGit } from "./remote-tools";
import { generatedMedia } from "./generated-media";
import { redactValue } from "../logger";
import { createRemoteVideos } from "./videos";
import { ensureAttachmentBlob } from "../prompt-attachments";
import { createHash, randomUUID } from "node:crypto";
import {
  LAN_TEMPORARY_PROJECT,
  modelWireIdsEqual,
  trustedExtensionAgentKeyFromProviderId,
  probeImageDimensions, type AgentPromptAttachment,
  type AgentEventEnvelope,
  type LanConversation,
  type LanMessage,
  type LanModelCatalog,
  type LanPage,
  type LanProject,
  type LanSession,
  type LanSessionUsage,
  type ProjectGroupRecord,
  type RacpApprovalRequest, type RacpApprovalResponse, type RacpApprovalResult,
  type RacpInputRequest, type RacpInputResponse, type PlanProposal, type PendingInteractiveRequests,
  type SessionUsageCost,
} from "@pi-desktop/shared";
import { PERMISSION_CEILING_UNAVAILABLE } from "@pi-desktop/host-runtime";
import { inheritedChatModel, readLanModelOptions, type ManagedModelSnapshot, type ReadCachedModels } from "./models";
import { desktopFolders } from "../mixai/desktop-link";
import { readMixaiSessionBilling } from "../mixai/session-billing";
import type { LanMeta, LanOrganization } from "./organization";
import { normalizeProjectKey } from "./organization";
import { LAN_SESSION_CREATE, LanError, type LanChange, type LanRequest } from "./ports";

export type LanHost = { call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> };
type Principal = { subject: string; roles: Array<"viewer" | "controller" | "approver">; pairedDevice: boolean; approverOverride?: boolean };
export type LanBridge = {
  agentHost: {
    pendingApprovals(sessionId: string): RacpApprovalRequest[];
    pendingInputRequests(sessionId: string): Array<{ input: RacpInputRequest }>;
    respondInput(principal: Principal, input: RacpInputResponse): Promise<{ status: "resolved"; inputId: string }>;
    respondApproval(principal: Principal, input: RacpApprovalResponse): Promise<RacpApprovalResult>;
    startTurn(principal: Principal, params: {
      sessionId: string;
      [TRUSTED_CHAT_AGENT]?: ExternalAgent;
      admission: "queue" | "reject_if_busy";
      idempotencyKey?: string;
      input: { text: string; attachments?: AgentPromptAttachment[] };
      context: { requestId: string };
    }): Promise<{ turn: { id: string } }>;
  };
  queue: {
    list(sessionId: string): Array<{ id: string; content: string; attachments?: unknown[]; sessionMessageId?: string; startGoal?: boolean; voiceOrigin?: unknown }>;
    remove(turnId: string): Promise<void>;
  };
  pendingInteractiveRequests(sessionId: string): Promise<PendingInteractiveRequests>;
};
export type LanWorkspaceDeps = {
  availableAgents?(): ExternalAgent[];
  assistantLink?(id: string): AssistantLink | undefined;
  childProject?(id: string, path?: string): string | null | undefined;
  dataDir?: string;
  pluginLoaded?(id: string): boolean;
  skillReadable?(path: string): Promise<boolean>;
  getHost(): LanHost | null;
  getBridge(): LanBridge | null;
  invoke(channel: string, args: unknown[]): Promise<unknown>;
  channels: { sessionCreate: string; sessionConfigure: string; sessionRename: string; projectGroupRename: string; agentAbort: string };
  acquireSessionOperation(sessionId: string): Promise<() => void>;
  readCachedModels: ReadCachedModels;
  managedModels?: ManagedModelSnapshot;
  activeTurns: ReadonlyMap<string, string>;
  organization: Pick<LanOrganization, "read" | "patch">;
  /** Ask Desktop to refresh its catalog (and an idle open transcript); never navigates. */
  notifyDesktop(sessionId?: string, created?: boolean): void;
};

type HostSession = {
  id: string;
  title?: string;
  projectPath?: string | null;
  mode?: string;
  source?: string;
  providerId?: string | null;
  modelId?: string | null;
  scheduledRun?: boolean;
  permissionMode?: string;
  remoteWorkspace?: unknown;
  updatedAt?: string;
};
type HostMessage = { attachments?: Array<{kind: string; ref: string; name: string; mimeType?: string; size?: number}>; id: string; role: string; content?: unknown; toolCallId?: string; toolName?: string; parentToolCallId?: string };
type HostDetail = HostSession & { messages?: HostMessage[]; messageStart?: number; hasMoreBefore?: boolean };

const PAGE = 50;
const HISTORY_PAGE = 50;
const MAX_TEXT = 64 * 1024;
const MAX_TOOL_TEXT = 600;
const MAX_PROMPT = 256 * 1024;
const MAX_NAME = 120;

const revision = (...parts: unknown[]) =>
  createHash("sha1").update(JSON.stringify(parts)).digest("base64url").slice(0, 12);
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}

function oneOrganizeField(body: Record<string, unknown>): ["name", string] | ["pinned" | "archived", boolean] {
  const fields = (["name", "pinned", "archived"] as const).filter((key) => body[key] !== undefined);
  if (fields.length !== 1) throw new LanError(400, "INVALID_ARGUMENT");
  const field = fields[0]!;
  const value = body[field];
  if (field === "name") {
    const name = typeof value === "string" ? value.trim() : "";
    if (!name || name.length > MAX_NAME) throw new LanError(400, "INVALID_ARGUMENT");
    return ["name", name];
  }
  if (typeof value !== "boolean") throw new LanError(400, "INVALID_ARGUMENT");
  return [field, value];
}

export function createLanWorkspace(deps: LanWorkspaceDeps) {
  const agentProvider = "pi-desktop:agent";
  // Never let one controller change another device's agent or the Desktop default.
  const preferenceFile = deps.dataDir && join(deps.dataDir, "mobile-agents.json");
  const choices = new Map<string, ExternalAgent>();
  if (preferenceFile && existsSync(preferenceFile)) {
    try {
      for (const [key, value] of Object.entries(JSON.parse(readFileSync(preferenceFile, "utf8")))) {
        const agent = restoreAgent(value);
        if (agent !== "pi") choices.set(key, agent);
      }
    } catch { /* Ignore damaged preferences. */ }
  }
  function agentKey(request: LanRequest, sessionId: string) {
    return createHash("sha256").update(JSON.stringify([!!request.desktopLink, request.deviceId, sessionId])).digest("hex");
  }
  function selectedAgent(request: LanRequest, sessionId: string) {
    if (!request.mobileControl || !request.modeControl) return;
    const link = deps.assistantLink?.(sessionId);
    if (link) return link.agent === "pi" ? undefined : link.agent;
    return choices.get(agentKey(request, sessionId));
  }
  function saveChoice(request: LanRequest, sessionId: string, agent?: ExternalAgent) {
    const key = agentKey(request, sessionId);
    if (choices.get(key) === agent) return;
    if (preferenceFile) {
      const next = Object.fromEntries(choices);
      if (agent) next[key] = agent;
      else delete next[key];
      writeFileSync(preferenceFile + ".tmp", JSON.stringify(next), { mode: 0o600 });
      renameSync(preferenceFile + ".tmp", preferenceFile);
    }
    if (agent) choices.set(key, agent);
    else choices.delete(key);
  }
  const videos = deps.dataDir ? createRemoteVideos(deps.dataDir) : undefined;
  const failed = new Set<string>();
  const update = remoteUpdater(deps);
  const live = new Map<string, string>();
  /** Sends past their archive check whose turn the Agent Host has not yet admitted. */
  const admitting = new Map<string, number>();
  const listeners = new Set<(change: LanChange) => void>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const activityChanges = new Set<string>();

  const emit = (change: LanChange) => {
    for (const listener of listeners) listener(change);
  };
  const emitSoon = (sessionId: string, activity = true) => {
    if (activity) activityChanges.add(sessionId);
    if (timers.has(sessionId)) return;
    timers.set(sessionId, setTimeout(() => {
      timers.delete(sessionId);
      emit({ sessionId, activity: activityChanges.delete(sessionId) });
    }, 200));
  };

  const host = (): LanHost => {
    const value = deps.getHost();
    if (!value) throw new LanError(503, "DESKTOP_UNAVAILABLE");
    return value;
  };
  const bridge = (): LanBridge => {
    const value = deps.getBridge();
    if (!value) throw new LanError(503, "DESKTOP_UNAVAILABLE");
    return value;
  };

  async function groups(): Promise<ProjectGroupRecord[]> {
    const result = await host().call<{ groups?: ProjectGroupRecord[] }>("project.groups.list");
    return (result.groups ?? []).filter((group) => !group.remote);
  }

  function projectView(group: ProjectGroupRecord, meta: LanMeta): LanProject {
    const own = meta.projectMeta[normalizeProjectKey(group.primaryPath)] ?? {};
    const label = own.name ?? group.name;
    const pinned = own.pinned ?? group.pinned;
    const archived = own.archived === true;
    return { id: group.id, label, pinned, archived, revision: revision(label, pinned, archived) };
  }

  /**
   * Folder-named legacy projects often share a name (several `apps`). Add the
   * parent folder name to repeated labels; never the absolute path.
   */
  function distinctViews(list: ProjectGroupRecord[], meta: LanMeta) {
    const entries = list.map((group) => ({ group, view: projectView(group, meta) }));
    const counts = new Map<string, number>();
    for (const { view } of entries) counts.set(view.label, (counts.get(view.label) ?? 0) + 1);
    for (const entry of entries) {
      if ((counts.get(entry.view.label) ?? 0) < 2) continue;
      const parts = normalizeProjectKey(entry.group.primaryPath).split("/").filter(Boolean);
      const parent = parts.length > 1 ? parts[parts.length - 2] : "";
      if (parent) entry.view = { ...entry.view, label: `${entry.view.label} · ${parent}` };
    }
    return entries;
  }

  /** Root path → group id, so a session can be attributed to one project. */
  function rootIndex(list: ProjectGroupRecord[]): Map<string, ProjectGroupRecord> {
    const index = new Map<string, ProjectGroupRecord>();
    for (const group of list) {
      index.set(normalizeProjectKey(group.primaryPath), group);
      for (const root of group.roots ?? []) index.set(normalizeProjectKey(root.path), group);
    }
    return index;
  }

  /** `undefined` = not attributable (hidden); `null` = temporary. */
  function projectOf(session: HostSession, index: Map<string, ProjectGroupRecord>): string | null | undefined {
    const parentProject = deps.childProject?.(session.id, session.projectPath ?? undefined);
    const path = parentProject === undefined ? session.projectPath?.trim() : parentProject;
    if (!path) return null;
    return index.get(normalizeProjectKey(path))?.id;
  }

  function sessionView(
    session: HostSession,
    projectId: string | null,
    meta: LanMeta,
    projectLabel: string | null = null,
    projectArchived = false,
  ): LanSession {
    const own = meta.sessionMeta[session.id] ?? {};
    const title = session.title?.trim() || "";
    const pinned = own.pinned === true;
    const archived = own.archived === true;
    const running = deps.activeTurns.has(session.id);
    return {
      id: session.id,
      projectId,
      title,
      pinned,
      archived,
      revision: revision(title, pinned, archived),
      readOnly: (session.mode ?? "agent") !== "agent" || (session.source !== undefined && session.source !== "desktop"),
      status: running ? "running" : "idle",
      updatedAt: session.updatedAt ?? "",
      projectLabel,
      // The parent's flag, never folded into the session's own archive state.
      projectArchived,
    };
  }

  const isLocalDesktopSession = (session: HostSession) =>
    !session.remoteWorkspace && !session.id.startsWith("remote:") && !session.id.startsWith("native-pi:");

  async function hostSessions(): Promise<HostSession[]> {
    const result = await host().call<{ sessions?: HostSession[] }>("session.list");
    return (result.sessions ?? []).filter(isLocalDesktopSession);
  }

  /** Resolve only sessions in the current local catalog or temporary workspace. */
  async function requireLocalSession(sessionId: string) {
    if (!sessionId || sessionId.startsWith("remote:") || sessionId.startsWith("native-pi:")) {
      throw new LanError(404, "NOT_FOUND");
    }
    const [list, sessions] = await Promise.all([groups(), hostSessions()]);
    const session = sessions.find((candidate) => candidate.id === sessionId);
    if (!session) throw new LanError(404, "NOT_FOUND");
    const projectId = projectOf(session, rootIndex(list));
    if (projectId === undefined) throw new LanError(404, "NOT_FOUND");
    const meta = deps.organization.read();
    const label = projectId === null ? null : projectLabels(list, meta).get(projectId) ?? null;
    const group = projectId === null ? undefined : list.find((candidate) => candidate.id === projectId);
    const projectArchived = group !== undefined && projectView(group, meta).archived;
    return { session, view: sessionView(session, projectId, meta, label, projectArchived), projectArchived, group, sessions, list };
  }

  function projectLabels(list: ProjectGroupRecord[], meta: LanMeta): Map<string, string> {
    return new Map(distinctViews(list, meta).map(({ group, view }) => [group.id, view.label]));
  }

  async function requireLocalProject(projectId: string) {
    const group = (await groups()).find((candidate) => candidate.id === projectId);
    if (!group) throw new LanError(404, "NOT_FOUND");
    const meta = deps.organization.read();
    return { group, meta, view: projectView(group, meta) };
  }

  function page<T>(items: T[], cursor: string | null): LanPage<T> {
    const start = Math.max(0, Number.parseInt(cursor ?? "0", 10) || 0);
    const slice = items.slice(start, start + PAGE);
    return { items: slice, nextCursor: start + PAGE < items.length ? String(start + PAGE) : null };
  }

  const matches = (text: string, query: string) => !query || text.toLowerCase().includes(query.toLowerCase());

  async function listProjects(query: URLSearchParams): Promise<LanPage<LanProject>> {
    const meta = deps.organization.read();
    const archivedOnly = query.get("archived") === "1";
    const q = (query.get("q") ?? "").trim();
    const list = distinctViews(await groups(), meta)
      .filter(({ view }) => view.archived === archivedOnly && matches(view.label, q))
      .sort((a, b) => Number(b.view.pinned) - Number(a.view.pinned) || b.group.lastOpenedAt - a.group.lastOpenedAt)
      .map(({ view }) => view);
    return page(list, query.get("cursor"));
  }

  /**
   * Sessions of one project, of the Temporary scope, or — without a
   * `projectId` — of every visible scope, most recent first with running work
   * lifted to the top. The all-scope list leaves out sessions of archived
   * projects unless archived items are requested.
   */
  async function listSessions(query: URLSearchParams, activity = false) {
    const everywhere = !query.has("projectId");
    const requested = query.get("projectId") ?? "";
    const wantTemporary = requested === LAN_TEMPORARY_PROJECT;
    const [list, sessions] = await Promise.all([groups(), hostSessions()]);
    if (!everywhere && !wantTemporary && !list.some((group) => group.id === requested)) throw new LanError(404, "NOT_FOUND");
    const index = rootIndex(list);
    const meta = deps.organization.read();
    const labels = projectLabels(list, meta);
    const archivedOnly = query.get("archived") === "1";
    const archivedProjects = new Set(list.filter((group) => projectView(group, meta).archived).map((group) => group.id));
    const q = (query.get("q") ?? "").trim();
    const items: LanSession[] = [];
    for (const session of sessions) {
      if (deps.assistantLink?.(session.id) && !q && !archivedOnly && !activity) continue;
      const projectId = projectOf(session, index);
      if (projectId === undefined) continue;
      if (!everywhere && projectId !== (wantTemporary ? null : requested)) continue;
      if (everywhere && !archivedOnly && projectId !== null && archivedProjects.has(projectId)) continue;
      const view = sessionView(
        session, projectId, meta, projectId === null ? null : labels.get(projectId) ?? null,
        projectId !== null && archivedProjects.has(projectId),
      );
      if (view.archived === archivedOnly && matches(view.title, q)) items.push(view);
    }
    if (activity) {
      const agent = bridge();
      const tasks = items.flatMap(item => {
        const reason = agent.agentHost.pendingApprovals(item.id).some(a => a.sessionId === item.id) ? "approval"
          : agent.agentHost.pendingInputRequests(item.id).some(q => q.input.sessionId === item.id) ? "input" : undefined;
        const status = reason ? "waiting"
          : item.status === "running" ? "running" : agent.queue.list(item.id).length ? "queued"
          : failed.has(item.id) ? "failed" : undefined;
        if (!status) return [];
        const assistant = deps.assistantLink?.(item.id);
        return [{ id: item.id, title: item.title, projectLabel: item.projectLabel, updatedAt: item.updatedAt, status,
          ...(reason ? { reason } : {}), ...(assistant ? { agent: assistant.agent } : {}),
          projectId: item.projectId ?? LAN_TEMPORARY_PROJECT }];
      });
      tasks.sort((a, b) => Number(a.status === "failed") - Number(b.status === "failed") || b.updatedAt.localeCompare(a.updatedAt));
      return page(tasks, query.get("cursor"));
    }
    items.sort(everywhere
      ? (a, b) => Number(b.status === "running") - Number(a.status === "running") || b.updatedAt.localeCompare(a.updatedAt)
      : (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
    const result = page(items, query.get("cursor"));
    if (query.get("usage") === "0") return result;
    const visible: LanSession[] = [];
    for (let start = 0; start < result.items.length; start += 5) {
      const batch = result.items.slice(start, start + 5);
      visible.push(...await Promise.all(batch.map(async (session) => ({
        ...session,
        usage: await sessionUsage(session.id),
      }))));
    }
    return { ...result, items: visible };
  }

  function projectMessage(message: HostMessage, session: string): LanMessage | null {
    if (message.parentToolCallId) return null;
    const text = typeof message.content === "string" ? message.content : "";
    if (message.role === "user" || message.role === "assistant") {
      const video = message.role === "user" ? videos?.project(session, message.attachments) : undefined;
      return { id: message.id, role: message.role, text: clip(text, MAX_TEXT), ...(video ? { video } : {}) };
    }
    if (message.role === "tool") {
      const label = message.toolName ? `${message.toolName}` : "";
      return { id: message.id, role: "tool", text: clip(label, MAX_TOOL_TEXT) };
    }
    return null;
  }

  // Project only small content-addressed JPEGs from the authorized transcript.
  // Never resolve local paths or send the host's attachment metadata.
  async function projectPhotos(message: HostMessage, remaining: number) {
    const images: string[] = [];
    if (!deps.dataDir) return images;
    for (const file of message.attachments ?? []) {
      if (images.length >= 3 || remaining <= 0) break;
      if (file.kind !== "image" || file.mimeType !== "image/jpeg") continue;
      const hash = file.ref?.match(/^attachments\/([a-f0-9]{64})$/)?.[1];
      if (!hash) continue;
      const path = join(deps.dataDir, "attachments", hash);
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.size < 4 || info.size > 180000 || Math.ceil(info.size / 3) * 4 > remaining) continue;
        const handle = await open(path, "r");
        const bytes = Buffer.alloc(info.size);
        try {
          const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
          if (bytesRead !== info.size) continue;
        } finally {
          await handle.close();
        }
        if (createHash("sha256").update(bytes).digest("hex") !== hash ||
            bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) continue;
        const size = probeImageDimensions(bytes);
        if (!size?.width || !size.height || Math.max(size.width, size.height) > 2048) continue;
        const data = bytes.toString("base64");
        remaining -= data.length;
        images.push(data);
      } catch {
        // A removed attachment must not make the conversation unreadable.
      }
    }
    return images;
  }

  async function history(sessionId: string, cursor: string | null): Promise<LanPage<LanMessage>> {
    const before = cursor === null ? undefined : Number.parseInt(cursor, 10);
    if (before !== undefined && (!Number.isInteger(before) || before < 0)) throw new LanError(400, "INVALID_ARGUMENT");
    const result = await host().call<{ session?: HostDetail | null }>("session.get", {
      id: sessionId,
      messageLimit: HISTORY_PAGE,
      contentLimit: MAX_TEXT,
      ...(before !== undefined ? { messageBefore: before } : {}),
    });
    const detail = result.session;
    if (!detail) throw new LanError(404, "NOT_FOUND");
    const items: LanMessage[] = [];
    const sources = new Map<string, HostMessage>();
    for (const message of detail.messages ?? []) {
      const item = projectMessage(message, sessionId);
      if (!item) continue;
      if (deps.dataDir && item.role === "tool" && message.toolCallId &&
          (message.toolName === "GenerateImages" || message.toolName === "GenerateVideo")) {
        const files = generatedMedia(deps.dataDir, sessionId, message.toolCallId);
        if (files?.length) {
          const video = videos?.project(sessionId, files, true);
          for (let i = 0; i < files.length; i += 3) {
            const id = item.id + "-media-" + i;
            items.push({ id, role: "assistant", text: "", ...(video ? { video } : {}) });
            sources.set(id, { ...message, attachments: files.slice(i, i + 3) });
          }
          continue;
        }
      }
      items.push(item);
      if (item.role === "user" && message.attachments?.length) sources.set(item.id, message);
    }
    // Reserve space for the rest of the 3 MiB relay response. Prefer recent photos.
    let remaining = 2800000 - Buffer.byteLength(JSON.stringify(items));
    for (let i = items.length - 1; i >= 0 && remaining > 0 && sources.size; --i) {
      const source = sources.get(items[i].id);
      if (!source) continue;
      const images = await projectPhotos(source, remaining);
      if (images.length) {
        items[i].images = images;
        remaining -= JSON.stringify(images).length + 12;
      }
    }
    const start = detail.messageStart ?? 0;
    return { items, nextCursor: detail.hasMoreBefore && start > 0 ? String(start) : null };
  }

  async function conversation(sessionId: string, includeUsage: boolean, cursor: string | null, request: LanRequest): Promise<LanConversation> {
    const local = await requireLocalSession(sessionId);
    const { session, view } = local;
    const [messages, pending, usage, inherited] = await Promise.all([
      history(sessionId, cursor),
      deps.getBridge()?.pendingInteractiveRequests(sessionId).catch(() => ({ asks: [], permissions: [] })) ??
        Promise.resolve({ asks: [], permissions: [] }),
      includeUsage ? sessionUsage(sessionId) : undefined,
      !session.modelId && !view.readOnly
        ? inheritedChatModel(host(), deps.managedModels, session.providerId).catch(() => undefined)
        : undefined,
    ]);
    const agent = request.desktopLink ? deps.getBridge()?.agentHost : undefined;
    const approvals = agent?.pendingApprovals(sessionId) ?? [];
    const inputs = agent?.pendingInputRequests(sessionId) ?? [];
    const waiting = pending.permissions.length || approvals.length ? "approval"
      : pending.asks.length || inputs.length ? "input" : null;
    const review = waiting && request.desktopLink && request.mobileControl && !modelRestriction(local, request)
      && (!deps.assistantLink?.(sessionId) || request.modeControl)
      ? revision(approvals.map(a => a.id), inputs.map(q => q.input.id)) : undefined;
    const queue = (deps.getBridge()?.queue.list(sessionId) ?? []).map((entry) => ({
      id: entry.id,
      text: clip(entry.content, 2000),
    }));
    const chatAgent = selectedAgent(request, sessionId);
    const link = deps.assistantLink?.(sessionId);
    const children: AssistantThread[] = [];
    const index = rootIndex(local.list);
    for (const item of local.sessions) {
      const child = deps.assistantLink?.(item.id);
      if (!child || child.parentId !== sessionId || projectOf(item, index) !== view.projectId) continue;
      const running = deps.activeTurns.has(item.id);
      const waiting = running && (deps.getBridge()?.agentHost.pendingApprovals(item.id).some(a => a.sessionId === item.id)
        || (agent && agent.pendingInputRequests(item.id).length));
      children.push({ id: item.id, title: item.title ?? "", agent: child.agent,
        status: waiting ? "waiting" : running ? "running" : child.status });
    }
    if (link && !(request.mobileControl && request.modeControl)) view.readOnly = true;
    return {
      ...(review ? { review } : {}),
      ...(chatAgent || (link && link.agent !== "pi") ? { textOnly: true } : {}),
      ...(children.length ? { children } : {}),
      ...(link ? { parentId: link.parentId } : {}),
      session: { ...view, status: waiting ? "waiting" : view.status },
      usage,
      messages,
      liveText: live.get(sessionId) ?? null,
      activeTurnId: deps.activeTurns.get(sessionId) ?? null,
      waiting,
      queue,
      modelLabel: link ? agentLabels[link.agent] : chatAgent ? agentLabels[chatAgent] : session.modelId || inherited?.modelId || null,
      canSelectModel: !link && !modelRestriction(local),
    };
  }

  async function sessionUsage(sessionId: string, cloudBilling = false): Promise<LanSessionUsage> {
    const ledger = await host().call<SessionUsageCost>("session.usageCost", { sessionId }).catch(() => null);
    const providers = ledger?.providers ?? [];
    if (cloudBilling && providers.some(({ providerId }) => providerId?.startsWith("mixai:"))) {
      const bill = await readMixaiSessionBilling((method, params) => host().call(method, params as Record<string, unknown> | undefined), sessionId)
        .catch(() => undefined);
      if (bill) return { ...bill, status: "reported" };
    }
    const priced = providers.reduce((total, entry) => total + entry.pricedRequests, 0);
    return {
      totalTokens: ledger?.totalTokens ?? null,
      usd: priced ? providers.reduce((total, entry) => total + entry.total, 0) : null,
      status: !priced ? "unknown"
        : providers.some((entry) => entry.unpricedRequests > 0) ? "partial"
        : providers.some((entry) => entry.reportedRequests < entry.pricedRequests) ? "estimated"
        : "reported",
    };
  }

  type LocalSession = Awaited<ReturnType<typeof requireLocalSession>>;

  /** The session or its parent project is archived in the current record. */
  function archivedNow({ session, group }: LocalSession): boolean {
    const meta = deps.organization.read();
    if (meta.sessionMeta[session.id]?.archived === true) return true;
    return group !== undefined && projectView(group, meta).archived;
  }

  /** Running, waiting, queued, or a send still being admitted. */
  function sessionBusy(sessionId: string): boolean {
    return deps.activeTurns.has(sessionId) || (admitting.get(sessionId) ?? 0) > 0 ||
      (deps.getBridge()?.queue.list(sessionId).length ?? 0) > 0;
  }
  function modelRestriction({ session, view, projectArchived }: LocalSession, review?: LanRequest) {
    // A plan can be reviewed without making its conversation writable.
    const planReview = review?.desktopLink && review.mobileControl && review.modeControl &&
      (session.mode === "plan" || session.mode === "goal") && (!session.source || session.source === "desktop");
    if ((view.readOnly && !planReview) || session.remoteWorkspace || session.scheduledRun ||
      (session.providerId && trustedExtensionAgentKeyFromProviderId(session.providerId))) return "READ_ONLY";
    if (view.archived || projectArchived) return "ARCHIVED";
    return null;
  }

  function modelPrecondition({ session }: LocalSession) {
    return {
      projectPath: session.projectPath ?? null,
      providerId: session.providerId ?? null,
      modelId: session.modelId ?? null,
    };
  }

  async function requireModelSession(sessionId: string, request?: LanRequest) {
    const local = await requireLocalSession(sessionId);
    const denied = modelRestriction(local);
    if (denied) throw new LanError(409, denied);
    return { ...local, modelRevision: revision(sessionId, local.view.projectId, modelPrecondition(local), request && selectedAgent(request, sessionId)) };
  }

  async function listSessionModels(sessionId: string, request: LanRequest): Promise<LanModelCatalog> {
    const local = await requireModelSession(sessionId, request);
    if (deps.assistantLink?.(sessionId)) throw new LanError(409, "READ_ONLY");
    const items = await readLanModelOptions(host(), deps.readCachedModels, deps.managedModels);
    if (request.mobileControl && request.modeControl) {
      const current = selectedAgent(request, sessionId);
      const agents = [...(deps.availableAgents?.() ?? [])];
      if (current && !agents.includes(current)) agents.push(current);
      for (const modelId of agents) {
        items.push({ providerId: agentProvider, providerLabel: "Agent", modelId, label: agentLabels[modelId] });
      }
      if (current) {
        items.unshift({ providerId: agentProvider, providerLabel: "Agent", modelId: "pi", label: "PI" });
        return { items, selected: { providerId: agentProvider, modelId: current }, revision: local.modelRevision };
      }
    }
    const active = local.session.modelId ? local.session
      : await inheritedChatModel(host(), deps.managedModels, local.session.providerId).catch(() => undefined);
    const selected = items.find(({ providerId, modelId }) =>
      providerId === active?.providerId && !!active.modelId && modelWireIdsEqual(modelId, active.modelId));
    return { items, selected: selected ? { providerId: selected.providerId, modelId: selected.modelId } : null, revision: local.modelRevision };
  }

  async function setSessionModel(sessionId: string, request: LanRequest) {
    if (deps.assistantLink?.(sessionId)) throw new LanError(409, "READ_ONLY");
    const { body } = request;
    const { providerId, modelId, revision: expectedRevision } = body;
    if (Object.keys(body).length !== 3 || typeof providerId !== "string" || !providerId ||
      typeof modelId !== "string" || !modelId || typeof expectedRevision !== "string" ||
      !/^[A-Za-z0-9_-]{12}$/.test(expectedRevision)) throw new LanError(400, "INVALID_ARGUMENT");

    const release = await deps.acquireSessionOperation(sessionId);
    try {
      const before = await requireModelSession(sessionId, request);
      if (expectedRevision !== before.modelRevision) throw new LanError(409, "CONFLICT");
      if (providerId === agentProvider) {
        if (!request.mobileControl || !request.modeControl) throw new LanError(403, "FORBIDDEN");
        if (modelId !== "pi" && !deps.availableAgents?.().some(agent => agent === modelId)) throw new LanError(409, "MODEL_UNAVAILABLE");
      } else {
        const options = await readLanModelOptions(host(), deps.readCachedModels, deps.managedModels, providerId);
        if (!options.some((option) => option.modelId === modelId)) throw new LanError(409, "MODEL_UNAVAILABLE");
      }
      const runtime = bridge();
      const pending = await runtime.pendingInteractiveRequests(sessionId);
      const local = await requireModelSession(sessionId, request);
      if (expectedRevision !== local.modelRevision) throw new LanError(409, "CONFLICT");
      if (pending.asks.length || pending.permissions.length || sessionBusy(sessionId)) throw new LanError(409, "MODEL_BUSY");
      request.requireActive?.();
      if (providerId === agentProvider) {
        saveChoice(request, sessionId, modelId === "pi" ? undefined : modelId as ExternalAgent);
        emit({ sessionId });
        return { ok: true };
      }
      // The Host repeats the scope/model comparison under its write lock.
      await deps.invoke(deps.channels.sessionConfigure, [sessionId, {
        mode: "agent", providerId, modelId, expectedAgentModel: modelPrecondition(local),
      }]);
      saveChoice(request, sessionId);
      deps.notifyDesktop();
      emit({ sessionId });
      return { ok: true };
    } catch (error) {
      const code = (error as { errorCode?: unknown })?.errorCode;
      if (code === "CONFLICT") throw new LanError(409, "CONFLICT");
      if (code === "NOT_FOUND") throw new LanError(404, "NOT_FOUND");
      if (code === "PLAN_CONFIGURATION_BLOCKED") throw new LanError(409, "MODEL_BUSY");
      throw error;
    } finally {
      release();
    }
  }

  async function createSession(request: LanRequest) {
    const { body } = request;
    const elevated = request.mobileControl === true && request.modeControl === true;
    const permissionMode = body.permissionMode === undefined ? "ask" : body.permissionMode;
    const allowedModes = elevated ? ["inherit", "ask", "accept-edits", "auto", "read-only"] : ["ask"];
    if (!request.desktopLink && (typeof permissionMode !== "string" || !allowedModes.includes(permissionMode))) {
      throw new LanError(403, "FORBIDDEN");
    }
    const projectId = body.projectId === null ? null : stringField(body, "projectId");
    if (projectId === undefined) throw new LanError(400, "INVALID_ARGUMENT");
    let projectPath: string | undefined;
    if (projectId !== null) {
      const { group, view } = await requireLocalProject(projectId);
      if (view.archived) throw new LanError(409, "ARCHIVED");
      projectPath = group.primaryPath;
    }
    request.requireActive?.();
    const options = projectPath ? { projectPath } : {};
    const args = request.desktopLink ? [options] : [{ ...options, lanPermissionMode: permissionMode }, LAN_SESSION_CREATE, request.requireActive];
    const created = (await deps.invoke(deps.channels.sessionCreate, args)) as {
      session?: { id?: string } | null;
    };
    const id = created?.session?.id;
    if (!id) throw new LanError(500, "FAILED");
    deps.notifyDesktop(id, true);
    emit({});
    return { id };
  }

  async function organizeProject(projectId: string, body: Record<string, unknown>) {
    const [field, value] = oneOrganizeField(body);
    const { group, view } = await requireLocalProject(projectId);
    if (body.revision !== view.revision) throw new LanError(409, "CONFLICT");
    if (field === "archived" && value === true) {
      const index = rootIndex([group]);
      const busy = (await hostSessions()).some(
        (session) => projectOf(session, index) === group.id && sessionBusy(session.id),
      );
      // Checked and written without an intervening await, so a send either
      // sees this archive or is already counted as busy here.
      if (busy) throw new LanError(409, "BUSY");
    }
    if (field === "name") {
      await deps.invoke(deps.channels.projectGroupRename, [{ groupId: group.id, name: value }]);
    }
    deps.organization.patch({ kind: "project", key: group.primaryPath, patch: { [field]: value } });
    deps.notifyDesktop();
    emit({});
    return { ok: true };
  }

  async function organizeSession(sessionId: string, body: Record<string, unknown>) {
    const [field, value] = oneOrganizeField(body);
    const { view } = await requireLocalSession(sessionId);
    if (body.revision !== view.revision) throw new LanError(409, "CONFLICT");
    if (field === "archived" && value === true && sessionBusy(sessionId)) throw new LanError(409, "BUSY");
    if (field === "name") {
      await deps.invoke(deps.channels.sessionRename, [sessionId, value]);
      deps.organization.patch({ kind: "session", key: sessionId, patch: { manualTitle: true } });
    } else {
      deps.organization.patch({ kind: "session", key: sessionId, patch: { [field]: value } });
    }
    deps.notifyDesktop(sessionId);
    emit({ sessionId });
    return { ok: true };
  }

  async function sendTurn(request: LanRequest, sessionId: string, body: Record<string, unknown>, key: string | null) {
    const text = stringField(body, "text")?.trim() ?? "";
    if (!text) throw new LanError(400, "INVALID_ARGUMENT");
    if (Buffer.byteLength(text) > MAX_PROMPT) throw new LanError(413, "PAYLOAD_TOO_LARGE");
    const local = await requireLocalSession(sessionId);
    if (local.view.readOnly) throw new LanError(409, "READ_ONLY");
    // Re-read the organization record in the same synchronous step that
    // counts this send as admitting: a concurrent web archive then either
    // wins (and is seen here) or finds this session busy.
    if (archivedNow(local)) throw new LanError(409, "ARCHIVED");
    request.requireActive?.();
    if (deps.assistantLink?.(sessionId) && !(request.mobileControl && request.modeControl)) throw new LanError(403, "FORBIDDEN");
    const chatAgent = selectedAgent(request, sessionId);
    if (chatAgent) {
      if (modelRestriction(local) || !deps.availableAgents?.().includes(chatAgent)) throw new LanError(409, "MODEL_UNAVAILABLE");
      if (body.images !== undefined || body.video !== undefined) throw new LanError(400, "INVALID_ARGUMENT");
    }
    let attachments: AgentPromptAttachment[] | undefined;
    if (body.video !== undefined) {
      if (!videos || body.images !== undefined) throw new LanError(400, "INVALID_ARGUMENT");
      attachments = [videos.finish(request.deviceId, sessionId, body.video)];
    }
    if (body.images !== undefined) {
      const root = deps.dataDir;
      if (!root || !Array.isArray(body.images) || !body.images.length || body.images.length > 3) {
        throw new LanError(400, "INVALID_ARGUMENT");
      }
      let remaining = request.desktopLink ? 56000 : 240000;
      const frames = body.images.map((value: unknown) => {
        if (typeof value !== "string" || value.length > remaining || !value.startsWith("/9j/")) {
          throw new LanError(400, "INVALID_ARGUMENT");
        }
        remaining -= value.length;
        const bytes = Buffer.from(value, "base64");
        const size = probeImageDimensions(bytes);
        if (bytes.toString("base64") !== value || bytes.at(-2) !== 255 || bytes.at(-1) !== 217 ||
            !size || !size.width || !size.height || size.width > 2048 || size.height > 2048) {
          throw new LanError(400, "INVALID_ARGUMENT");
        }
        return bytes;
      });
      // The browser supplies only JPEG bytes. Never resolve a remote path.
      attachments = frames.map((bytes, i) => ({
        path: ensureAttachmentBlob(root, bytes), name: `photo-${i + 1}.jpg`,
        kind: "image", mimeType: "image/jpeg", size: bytes.length,
      }));
    }
    const deviceId = request.deviceId;
    const modeGrant = request.mobileControl === true && request.modeControl === true;
    const principal: Principal = { subject: `${request.desktopLink ? "desktop-link" : "lan"}:${deviceId}`, roles: modeGrant ? ["viewer", "controller", "approver"] : ["viewer", "controller"], pairedDevice: false,
      ...(modeGrant ? { approverOverride: true } : {}),
    };
    admitting.set(sessionId, (admitting.get(sessionId) ?? 0) + 1);
    try {
      const result = await bridge().agentHost.startTurn(principal, {
        sessionId,
        ...(chatAgent ? { [TRUSTED_CHAT_AGENT]: chatAgent } : {}),
        admission: !chatAgent && body.queue === true ? "queue" : "reject_if_busy",
        ...(key ? { idempotencyKey: `lan:${deviceId}:${key}` } : {}),
        input: { text, ...(attachments ? { attachments } : {}) },
        context: { requestId: `lan-${Date.now().toString(36)}` },
      });
      deps.notifyDesktop(sessionId);
      emitSoon(sessionId);
      return { id: result.turn.id };
    } catch (error) {
      const failure = error as { code?: unknown; errorCode?: unknown } | null;
      const code = failure?.code ?? failure?.errorCode;
      if (code === "AGENT_BUSY") throw new LanError(409, "BUSY");
      if (code === "FORBIDDEN") throw new LanError(403, "FORBIDDEN");
      if (code === "AGENT_UNAVAILABLE") throw new LanError(503, "DESKTOP_UNAVAILABLE");
      // The Host could not hold this turn to the phone's permission ceiling,
      // so it did not run under the broader session setting either.
      if (code === PERMISSION_CEILING_UNAVAILABLE) throw new LanError(503, "PERMISSION_CEILING_UNAVAILABLE");
      throw new LanError(500, "FAILED");
    } finally {
      const pending = (admitting.get(sessionId) ?? 1) - 1;
      if (pending > 0) admitting.set(sessionId, pending);
      else admitting.delete(sessionId);
    }
  }

  async function interrupt(turnId: string, request: LanRequest) {
    const sessionId = stringField(request.body, "sessionId") ?? "";
    const local = await requireLocalSession(sessionId);
    if (local.view.readOnly || archivedNow(local)) throw new LanError(403, "FORBIDDEN");
    request.requireActive?.();
    if (deps.activeTurns.get(sessionId) !== turnId) return { ok: true, stopped: false };
    await deps.invoke(deps.channels.agentAbort, [{ sessionId, turnId }]);
    emitSoon(sessionId);
    return { ok: true, stopped: true };
  }

  async function cancel(turnId: string, body: Record<string, unknown>) {
    const sessionId = stringField(body, "sessionId") ?? "";
    await requireLocalSession(sessionId);
    const queue = bridge().queue;
    if (!queue.list(sessionId).some((entry) => entry.id === turnId)) return { ok: true, canceled: false };
    await queue.remove(turnId);
    emitSoon(sessionId);
    return { ok: true, canceled: true };
  }

  function permissionView(session: HostSession, modeControl: boolean) {
    const mode = session.permissionMode ?? "inherit";
    const allowedModes = modeControl ? ["inherit", "ask", "accept-edits", "auto", "read-only"] : mode === "read-only" ? [] : ["ask"];
    return { mode, allowedModes };
  }

  async function control(request: LanRequest, id: string, resource: string) {
    if (request.mobileControl !== true) throw new LanError(403, "FORBIDDEN");
    const release = await deps.acquireSessionOperation(id);
    try {
      const local = await requireLocalSession(id);
      const denied = modelRestriction(local, resource === "approvals" ? request : undefined);
      if (denied) throw new LanError(409, denied);
      if (deps.assistantLink?.(id) && !request.modeControl) throw new LanError(403, "FORBIDDEN");
      const { body, method } = request;
      if (resource === "permissions") {
        const view = permissionView(local.session, request.modeControl === true);
        if (method === "GET") return view;
        if (Object.keys(body).length !== 1 || typeof body.mode !== "string" || !view.allowedModes.includes(body.mode)) throw new LanError(403, "FORBIDDEN");
        if (sessionBusy(id)) throw new LanError(409, "BUSY");
        const pending = await bridge().pendingInteractiveRequests(id);
        if (pending.permissions.length || pending.asks.length) throw new LanError(409, "BUSY");
        // The Host repeats the scope and stored-mode comparison under its write lock.
        if (view.mode !== body.mode) {
          request.requireActive?.();
          await deps.invoke(deps.channels.sessionConfigure, [id, { mode: "agent", permissionMode: body.mode, expectedPermissionScope: { ...modelPrecondition(local), permissionMode: view.mode } }]);
          deps.notifyDesktop(id); emit({ sessionId: id });
        }
        return { ok: true };
      }
      const agent = bridge().agentHost;
      const pending = agent.pendingApprovals(id).filter(a => a.sessionId === id && (a.kind === "tool"
        ? !a.id.startsWith("external:") || request.modeControl === true
        : request.desktopLink && request.modeControl));
      const inputs = request.desktopLink ? agent.pendingInputRequests(id)
        .filter(({ input }) => input.sessionId === id).map(({ input }) => ({ id: input.id, questions: input.questions })) : [];
      if (method === "GET") {
        const plans = pending.some(a => a.kind !== "tool")
          ? (await host().call<{ plans: PlanProposal[] }>("plans.pending", { sessionId: id })).plans : [];
        const previews = pending.some(a => a.kind === "tool")
          ? (await bridge().pendingInteractiveRequests(id)).permissions : [];
        request.requireActive?.();
        const items = pending.map(a => {
          if (a.kind === "tool") {
            const args = previews.find(p => p.requestId === a.id && p.sessionId === id && p.toolName === a.toolName)?.argsPreview;
            let target: unknown;
            if (args && typeof args === "object") {
              if (a.toolName === "Bash" && "command" in args) target = args.command;
              else if ("path" in args) target = args.path;
              else if ("file_path" in args) target = args.file_path;
            }
            const detail = typeof target === "string" ? target.trim() : "";
            const summary = redactValue([a.summary, detail].filter(Boolean).join("\n"), {
              maxStringChars: 12000,
              roots: local.session.projectPath ? [{ path: local.session.projectPath, label: "." }] : undefined,
            });
            return { id: a.id, turnId: a.turnId, summary, toolName: a.toolName,
              allowedDecisions: a.allowedDecisions.filter(d => d === "allow-once" || d === "deny") };
          }
          const plan = plans.find(p => p.sessionId === id && p.id === a.id && p.status === "pending");
          return { id: a.id, toolName: a.kind, summary: [a.summary, plan?.markdown, a.question].filter(Boolean).join("\n"),
            allowedDecisions: a.allowedDecisions.filter(d => d === "reject" ||
              (d === "approve" && plan?.markdown?.trim() && a.allowedPermissionModes?.includes("ask"))) };
        });
        if (request.desktopLink && !request.modeControl && !items.length && !inputs.length &&
            agent.pendingApprovals(id).some(a => a.sessionId === id)) throw new LanError(403, "FORBIDDEN");
        return request.desktopLink ? { items, inputs } : { items };
      }
      const principal: Principal = { subject: `${request.desktopLink ? "desktop-link" : "lan"}:${request.deviceId}`, roles: ["controller", "approver"], pairedDevice: false };
      const { approvalId, decision, inputId, answers } = body;
      const context = { requestId: randomUUID() };
      if (inputId !== undefined) {
        const input = inputs.find(q => q.id === inputId);
        if (!input) throw new LanError(404, "NOT_FOUND");
        if (Object.keys(body).length !== 2 || !Array.isArray(answers) || answers.length !== input.questions.length ||
          answers.some((values, i) => values !== null && (!Array.isArray(values) || !values.length ||
            (!input.questions[i].multiSelect && values.length !== 1) ||
            values.some(v => typeof v !== "string" || !v.trim())))) throw new LanError(400, "INVALID_ARGUMENT");
        request.requireActive?.();
        await agent.respondInput(principal, { inputId: input.id, answers, context });
        emit({ sessionId: id, activity: true });
        return { ok: true };
      }
      if (typeof approvalId !== "string" || Object.keys(body).length !== (decision === "approve" ? 3 : 2) ||
          (decision !== "allow-once" && decision !== "deny" && decision !== "approve" && decision !== "reject")) throw new LanError(400, "INVALID_ARGUMENT");
      if (decision === "approve" && (body.permissionMode !== "ask" || !request.modeControl)) throw new LanError(403, "FORBIDDEN");
      const target = pending.find(a => a.id === approvalId);
      if (!target) throw new LanError(404, "NOT_FOUND");
      if (!target.allowedDecisions.includes(decision) || (decision === "allow-once" && !target.summary.trim())) throw new LanError(403, "FORBIDDEN");
      if (decision === "approve") {
        const { plans } = await host().call<{ plans: PlanProposal[] }>("plans.pending", { sessionId: id });
        if (!target.allowedPermissionModes?.includes("ask") || !plans.some(p => p.sessionId === id && p.id === approvalId && p.status === "pending" && p.markdown?.trim())) throw new LanError(409, "CONFLICT");
      }
      request.requireActive?.();
      const result = await agent.respondApproval(principal, { approvalId, decision, context, ...(decision === "approve" ? { permissionMode: "ask" } : {}) });
      if (result.alreadyResolved || result.status !== "resolved") throw new LanError(409, "CONFLICT");
      emit({ sessionId: id, activity: true });
      return { ok: true };
    } finally { release(); }
  }

  return {
    async handle(request: LanRequest, key: string | null): Promise<unknown> {
      const { method, path, query, body } = request;
      const parts = path.split("/").filter(Boolean).map(decodeURIComponent); // ["v1", ...]
      const [, resource, id, sub] = parts;
      if (method === "POST" && (path === "/v1/workbench" || (resource === "sessions" && id && sub === "workbench"))) {
        if (!request.desktopLink || (!request.mobileControl && body.action !== "activity" && body.action !== "updates")) throw new LanError(403, "FORBIDDEN");
        request.requireActive?.();
        const action = body.action;
        if (!id) {
          if (action === "activity") return listSessions(query, true);
          if (action === "diagnostics") return diagnostics(deps);
          if (action === "install_update") {
            if (!request.modeControl) throw new LanError(403, "FORBIDDEN");
            if ((await hostSessions()).some(s => sessionBusy(s.id))) throw new LanError(409, "BUSY");
          }
          return update(action, body.version, request.requireActive);
        }
        if (action === "enqueue") return sendTurn(request, id, { text: body.text, queue: true }, key);
        const local = await requireLocalSession(id);
        request.requireActive?.();
        if (local.view.readOnly || local.session.remoteWorkspace || archivedNow(local)) throw new LanError(409, "READ_ONLY");
        if (action === "git_review") {
          if (!request.modeControl || !local.group || !local.session.projectPath) throw new LanError(403, "FORBIDDEN");
          return reviewGit(local.session.projectPath);
        }
        const queue = bridge().queue;
        const entries = queue.list(id).filter(e => !e.attachments?.length && !e.sessionMessageId && !e.startGoal && !e.voiceOrigin);
        if (action === "queue") return page(entries.map(({ id, content }) => ({ id, content })), query.get("cursor"));
        if (action !== "withdraw") throw new LanError(400, "INVALID_ARGUMENT");
        const entry = entries.find(e => e.id === body.turnId);
        if (!entry) throw new LanError(409, "BUSY");
        await queue.remove(entry.id);
        emitSoon(id);
        return { ok: true };
      }
      if ((path === "/v1/directories" && method === "GET") || (path === "/v1/projects/open" && method === "POST")) {
        if (!request.directoryKey || !request.mobileControl) throw new LanError(403, "FORBIDDEN");
        return desktopFolders(host(), { secret: request.directoryKey, browse: true }, method === "POST" ? "open_project" : "directories",
          method === "POST" ? body.project : query.get("project") ?? undefined, query.get("cursor") ?? undefined, request.requireActive);
      }
      if (resource === "sessions" && id && parts.length === 4) {
        if (videos && method === "POST" && (sub === "video_upload" || sub === "video_download")) {
          const local = await requireLocalSession(id);
          request.requireActive?.();
          if (sub === "video_download") {
            const result = await videos.read(id, body);
            request.requireActive?.();
            return result;
          }
          if (local.view.readOnly || archivedNow(local)) throw new LanError(403, "FORBIDDEN");
          return videos.append(request.deviceId, id, body);
        }
        if (sub === "usage" && method === "GET") {
          await requireLocalSession(id);
          return sessionUsage(id, request.desktopLink === true);
        }
        if (sub === "permissions" || sub === "approvals") return control(request, id, sub);
      }
      if (method === "GET") {
        if (resource === "projects" && !id) return listProjects(query);
        if (resource === "sessions" && !id) return listSessions(query);
        if (resource === "sessions" && id && !sub) return conversation(id, query.get("usage") !== "0", request.desktopLink ? query.get("cursor") : null, request);
        if (resource === "sessions" && id && sub === "models" && parts.length === 4) return listSessionModels(id, request);
        if (resource === "sessions" && id && sub === "history") {
          await requireLocalSession(id);
          return history(id, query.get("cursor"));
        }
      } else {
        if (resource === "sessions" && !id) return createSession(request);
        if (resource === "projects" && id && sub === "organize") return organizeProject(id, body);
        if (resource === "sessions" && id && sub === "organize") return organizeSession(id, body);
        if (resource === "sessions" && id && sub === "turns") return sendTurn(request, id, body, key);
        if (resource === "sessions" && id && sub === "model" && parts.length === 4) return setSessionModel(id, request);
        if (resource === "turns" && id?.endsWith(":interrupt")) return interrupt(id.slice(0, -10), request);
        if (resource === "turns" && id?.endsWith(":cancel")) return cancel(id.slice(0, -7), body);
      }
      throw new LanError(404, "NOT_FOUND");
    },

    /** Session-scoped change notifications; the listener filters out non-local ids. */
    subscribe(listener: (change: LanChange) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async livePreview(sessionId: string) {
      await requireLocalSession(sessionId);
      return live.get(sessionId);
    },

    /** Whether a change for `sessionId` belongs to a visible local session. */
    async mayReveal(sessionId: string): Promise<boolean> {
      try {
        await requireLocalSession(sessionId);
        return true;
      } catch {
        return false;
      }
    },

    /** Catalog changes made on Desktop (or by another device). */
    catalogChanged(): void {
      emit({});
    },

    ingest(envelope: AgentEventEnvelope): void {
      if (envelope.parentToolCallId) return;
      const { sessionId, event } = envelope;
      switch (event.type) {
        case "message_start":
          if (event.message.role === "assistant") live.set(sessionId, "");
          break;
        case "message_update": {
          if (event.message.role !== "assistant") break;
          if (event.stream === "delta") {
            const base = event.resetText ? "" : live.get(sessionId) ?? "";
            live.set(sessionId, clip(base + (event.deltaText ?? ""), MAX_TEXT));
          } else {
            live.set(sessionId, clip(event.message.content ?? "", MAX_TEXT));
          }
          break;
        }
        case "message_end":
          live.delete(sessionId);
          break;
        case "agent_end":
          live.delete(sessionId);
          deps.notifyDesktop(sessionId);
          break;
        case "tool_start":
        case "tool_end":
        case "tool_permission_request":
        case "asktool_request":
          break;
        case "error":
          failed.add(sessionId);
          break;
        case "agent_start":
          failed.delete(sessionId);
          break;
        case "status":
        case "user_message_persisted":
          break;
        default:
          return;
      }
      const activity = event.type === "agent_start" || event.type === "agent_end" || event.type === "error"
        || event.type === "tool_permission_request" || event.type === "asktool_request" || event.type === "status";
      emitSoon(sessionId, activity);
      const link = deps.assistantLink?.(sessionId);
      if (link) emitSoon(link.parentId, false);
    },

    dispose(): void {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      activityChanges.clear();
      listeners.clear();
      videos?.dispose();
      live.clear();
    },
  };
}

export type LanWorkspace = ReturnType<typeof createLanWorkspace>;
