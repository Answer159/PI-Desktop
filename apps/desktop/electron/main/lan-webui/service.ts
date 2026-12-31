import { discoverLan } from "./discovery";
import { createDesktopLink } from "../mixai/desktop-link";
import { networkInterfaces } from "node:os";
import {
  IPC,
  type LanAdminAction,
  type LanAdminView,
  type LanInterface,
} from "@pi-desktop/shared";
import { directoryLink, startHttpsEdge } from "./https-edge";
import { onLanAgentEvent } from "./agent-tap";
import { getLanOrganization } from "./organization";
import { LanError } from "./ports";
import { createLanServer, type LanAsset } from "./server";
import { createLanStateStore, type LanBinding, type LanSavedState } from "./state";
import { createLanWorkspace, type LanWorkspaceDeps } from "./workspace";

const DEFAULT_PORT = 37180;

function actionError(error: unknown): string {
  if (error instanceof LanError) return error.code;
  return (error as NodeJS.ErrnoException)?.code === "EADDRINUSE" ? "PORT_IN_USE" : "FAILED";
}

/** IPv4 private LAN addresses plus loopback, in that order. */
export function listLanInterfaces(source = networkInterfaces()): LanInterface[] {
  const result: LanInterface[] = [];
  for (const [name, entries] of Object.entries(source)) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      const [a, b] = entry.address.split(".").map(Number);
      const isPrivate = a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168);
      if (isPrivate) result.push({ address: entry.address, name });
    }
  }
  // Prefer a physical interface for first-time setup. Never migrate a saved binding.
  const rank = ({name}: LanInterface) => /virtual|vmware|vbox|docker|vpn|wsl|hyper-v|vethernet/i.test(name) ? 2
    : /wi-?fi|wlan|wireless|ethernet|无线|以太/i.test(name) ? 0 : 1;
  result.sort((a,b) => rank(a) - rank(b));
  result.push({ address: "127.0.0.1", name: "loopback" });
  return result;
}

export function createLanWebUiService(deps: {
  allowLan?: boolean | "loopback";
  exportCa?(der: Buffer): Promise<void>;
  confirmMobileControl?(lan: boolean): Promise<boolean | "modes" | "cancel">;
  workspace: Omit<LanWorkspaceDeps, "organization" | "notifyDesktop">;
  dataDir: string;
  assets: () => ReadonlyMap<string, LanAsset>;
  sendToRenderer(channel: string, payload: unknown): void;
  log(level: "info" | "warn", message: string, data?: unknown): void;
}) {
  const organization = getLanOrganization(deps.dataDir);
  organization.setNotifier((event) => deps.sendToRenderer(IPC.event.lanWebUiCatalogChanged, event));
  const workspace = createLanWorkspace({
    ...deps.workspace,
    dataDir: deps.dataDir,
    organization,
    notifyDesktop: (sessionId, created) =>
      deps.sendToRenderer(IPC.event.sessionsChanged, { reason: created ? "lan.webui.created" : "lan.webui", ...(sessionId ? { sessionId } : {}) }),
  });
  const offAgent = onLanAgentEvent((envelope) => workspace.ingest(envelope));
  const offWrites = organization.onRendererWrite(() => workspace.catalogChanged());
  let server: ReturnType<typeof createLanServer> | null = null;
  let edge: Awaited<ReturnType<typeof startHttpsEdge>> | null = null;
  let contactLink: string | null = null;
  const store = createLanStateStore(deps.dataDir);
  let saved: LanSavedState = { enabled: false, binding: null, devices: [] };
  let restoreError: string | null = null;
  let disposal: Promise<void> | null = null;
  const notifyAdmin = () => deps.sendToRenderer(IPC.event.lanWebUiChanged, null);

  let discovery: ReturnType<typeof discoverLan> | undefined;
  const cloud = createDesktopLink(deps.workspace.getHost, workspace, notifyAdmin,
    () => discovery && edge ? server?.origin() ?? undefined : undefined);

  function save(state: LanSavedState) {
    try {
      store.write(state);
    } catch {
      deps.log("warn", "lan webui could not save local state");
      throw new LanError(500, "SAVE_FAILED");
    }
    saved = state;
  }

  const availableInterfaces = (): LanInterface[] => deps.allowLan === "loopback"
    ? [{ address: "127.0.0.1", name: "loopback" }]
    : listLanInterfaces();

  async function open(binding: LanBinding, remember: boolean) {
    if (server) throw new LanError(409, "ALREADY_RUNNING");
    if (!availableInterfaces().some(({ address }) => address === binding.address)) {
      throw new LanError(400, "INVALID_ADDRESS");
    }
    // HTTP is a foreground, temporary session. Never reuse a TLS verifier or
    // restart an unencrypted listener after the user changes networks.
    const local = binding.address === "127.0.0.1";
    const http = !local && binding.transport === "http";
    const nic = http ? Object.values(networkInterfaces()).flat().find(ip => ip?.address === binding.address && !ip.internal) : undefined;
    if (http && !nic?.netmask) throw new LanError(400, "INVALID_ADDRESS");
    const sameBinding = saved.binding?.address === binding.address && saved.binding.port === binding.port;
    const devices = !http && saved.enabled && sameBinding ? saved.devices : [];
    const secure = !local && !http;
    const next = createLanServer({
      ...(secure ? { publicOrigin: new URL(`https://${binding.address}:${binding.port}`).origin } : {}),
      handler: workspace, assets: deps.assets(), onChange: notifyAdmin,
      temporaryLan: nic ? { address: binding.address, mask: nic.netmask } : undefined,
      pairings: http ? undefined : { devices, save: (devices) => save({ ...saved, devices }) },
    });
    try {
      const backend = await next.start(secure ? "127.0.0.1" : binding.address, secure ? 0 : binding.port);
      const bound = local ? backend : binding;
      if (secure) {
        contactLink = directoryLink(deps.dataDir, binding);
        edge = await startHttpsEdge(binding, backend.port, () => {
          void enqueue(async () => {
            if (server !== next) return;
            await close();
            restoreError = "HTTPS_UNAVAILABLE";
            notifyAdmin();
          });
        }).catch(() => { throw new LanError(503, "HTTPS_UNAVAILABLE"); });
      }
      if (disposal) throw new LanError(409, "NOT_RUNNING");
      if (remember) save({ enabled: !http, binding: bound, devices });
      server = next;
      restoreError = null;
      deps.log("info", "lan webui started", { port: bound.port });
      notifyAdmin();
    } catch (error) {
      await edge?.stop();
      edge = null;
      contactLink = null;
      await next.stop();
      throw error;
    }
  }

  async function close() {
    discovery?.stop();
    discovery = undefined;
    const current = server;
    server = null;
    await edge?.stop();
    edge = null;
    contactLink = null;
    await current?.stop();
  }

  async function restore() {
    try {
      saved = store.read();
      if (saved.enabled && saved.binding) await open(saved.binding, false);
    } catch (error) {
      restoreError = actionError(error);
      deps.log("warn", "lan webui restore failed", { code: restoreError });
    }
  }

  // State reads and start/stop actions wait for restore and for each other.
  let pending = deps.allowLan === false ? Promise.resolve() : restore();
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = pending.then(work);
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  function view(error = restoreError): LanAdminView {
    return {
      nearby: discovery?.peers(),
      directoryLink: contactLink,
      cloud: cloud.view(),
      caFingerprint: edge?.certificate.fingerprint256,
      transport: saved.binding ? saved.binding.transport ?? "https" : "http",
      enabled: saved.enabled || server !== null,
      running: server !== null,
      origin: server?.origin() ?? null,
      address: saved.binding?.address ?? null,
      port: saved.binding?.port ?? null,
      code: server?.code() ?? null,
      devices: server?.devices() ?? [],
      interfaces: availableInterfaces(),
      error,
    };
  }

  async function admin(action: LanAdminAction): Promise<LanAdminView> {
    try {
      if (disposal) throw new LanError(409, "NOT_RUNNING");
      if (deps.allowLan === false && action?.kind !== "state" && action?.kind !== "cloud") {
        throw new LanError(403, "FORBIDDEN");
      }
      switch (action?.kind) {
        case "cloud": {
          const enabled = action.enabled === true;
          const grant = enabled && !cloud.view().bound && (await deps.confirmMobileControl?.(false) ?? false);
          if (grant !== "cancel") await cloud.set(enabled, grant);
          break;
        }
        case "state":
          break;
        case "discovery":
          if (!server || !edge || !saved.binding) throw new LanError(409, "NOT_RUNNING");
          discovery?.stop();
          discovery = undefined;
          if (action.enabled === true) {
            discovery = discoverLan(saved.binding, notifyAdmin, () => {
              discovery = undefined;
              restoreError = "DISCOVERY_FAILED";
              notifyAdmin();
            });
          }
          restoreError = null;
          notifyAdmin();
          break;
        case "exportCa":
          if (!edge || !deps.exportCa) throw new LanError(409, "NOT_RUNNING");
          await deps.exportCa(edge.certificate.raw);
          break;
        case "start": {
          const port = Number.isInteger(action.port) && action.port > 0 && action.port < 65_536 ? action.port : DEFAULT_PORT;
          const transport = action.transport === "http" ? "http" : "https";
          await open({ address: action.address, port, transport }, true);
          break;
        }
        case "stop":
          try {
            if (saved.enabled) save({ ...saved, enabled: false, devices: [] });
            restoreError = null;
          } catch (error) {
            restoreError = actionError(error);
            throw error;
          } finally {
            // Always stop serving, even when the setting could not be saved.
            await close();
            deps.log("info", "lan webui stopped");
            notifyAdmin();
          }
          break;
        case "issueCode":
          if (!server) throw new LanError(409, "NOT_RUNNING");
          server.issueCode(action.grant === "modes" ? "modes" : action.grant === "controls");
          break;
        case "revoke":
          server?.revoke(String(action.id));
          break;
        case "ack":
          if (Number.isInteger(action.seq)) organization.ack(action.seq);
          break;
        default:
          throw new LanError(400, "INVALID_ARGUMENT");
      }
    } catch (error) {
      const code = actionError(error);
      if (!(error instanceof LanError)) deps.log("warn", "lan webui action failed", { kind: action?.kind, code });
      return view(code);
    }
    return view();
  }

  return {
    admin: (action: LanAdminAction) => enqueue(() => admin(action)),
    dispose(): Promise<void> {
      if (disposal) return disposal;
      cloud.dispose();
      offAgent();
      offWrites();
      disposal = enqueue(async () => {
        try {
          await close();
        } finally {
          workspace.dispose();
        }
      });
      return disposal;
    },
  };
}

export type LanWebUiService = ReturnType<typeof createLanWebUiService>;
