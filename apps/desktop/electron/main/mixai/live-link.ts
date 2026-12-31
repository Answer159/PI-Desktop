import { createECDH, createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { LanError } from "../lan-webui/ports.ts";
import type { LanWorkspace } from "../lan-webui/workspace";
import type { createDirectPeer } from "./desktop-rtc";

type Options = {
  url: URL;
  secret: string;
  workspace: Pick<LanWorkspace, "subscribe" | "livePreview" | "mayReveal">;
  authorized(): Promise<boolean>;
  dispatch(id: string, command: unknown, requireActive: () => void): Promise<unknown>;
  direct: typeof createDirectPeer;
  onClose(): void;
  onWake?(): void;
  lanOrigin?(): string | undefined;
};

function createPeer(options: Options, relay: (value: string) => void, disconnect: () => void) {
  let closed = false;
  let session = "";
  let key: Buffer | undefined;
  let sent = 0, highest = 0, pending = 0;
  let queue = Promise.resolve();
  const seen = new Set<number>();
  const stun = process.env.PI_DESKTOP_STUN_URL ?? "stun:stun.cloudflare.com:3478";
  const server = /^stun:[a-z0-9.-]+(:[0-9]+)?$/i.test(stun) ? stun : "";
  let direct: Awaited<ReturnType<typeof createDirectPeer>> | undefined;
  let generation = 0;
  let candidateGeneration = 0;
  let lastOffer = -Infinity;
  let revision = 0;
  const handshake = setTimeout(disconnect, 10000);
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = options.workspace.subscribe(({ sessionId, activity }) => {
    if (!sessionId || closed || !key) return;
    // One content-free hint across sessions. The board always reads a fresh,
    // permission-filtered snapshot, even when the phone has no open chat.
    if (activity && !activityTimer) {
      activityTimer = setTimeout(async () => {
        activityTimer = undefined;
        try {
          if (closed || !await options.workspace.mayReveal(sessionId)) return;
          if (!await options.authorized()) return disconnect();
          if (!closed) send({ activity: true });
        } catch {
          disconnect();
        }
      }, 300);
    }
    if (sessionId !== session) return;
    const current = ++revision;
    void Promise.all([options.authorized(), options.workspace.livePreview(sessionId)]).then(([allowed, text]) => {
      if (!allowed) return disconnect();
      if (current === revision && sessionId === session) {
        send({ event: text === undefined ? "refresh" : "live", session, text, revision });
      }
    }).catch(disconnect);
  });

  function requireActive() {
    if (closed) throw new LanError(403, "FORBIDDEN");
  }

  function send(value: unknown, signaling = false) {
    if (closed || !key) return;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from("pi"));
    const content = cipher.update(JSON.stringify([++sent, value]));
    const frame = Buffer.concat([iv, content, cipher.final(), cipher.getAuthTag()]).toString("base64");
    if (signaling || !direct?.send(frame)) relay(frame);
  }

  async function handle(frame: string, viaDirect: boolean) {
    requireActive();
    if (frame.length > 768 * 1024) throw new Error("Oversize");
    if (!key) {
      if (viaDirect || frame.length !== 90 || !frame.startsWith("K:")) throw new Error("Handshake");
      const curve = createECDH("prime256v1");
      const pub = curve.generateKeys();
      key = createHash("sha256").update(curve.computeSecret(Buffer.from(frame.slice(2), "base64"))).digest();
      clearTimeout(handshake);
      relay("K:" + pub.toString("base64"));
      send({ ready: true, stun: server, recover: true }, true);
      return;
    }
    const data = Buffer.from(frame, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from("web"));
    cipher.setAuthTag(data.subarray(-16));
    const [seq, message] = JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString());
    if (!Number.isSafeInteger(seq) || seq <= 0 || seq <= highest - 128 || seen.has(seq)) throw new Error("Replay");
    highest = Math.max(highest, seq);
    seen.add(seq);
    for (const n of seen) if (n <= highest - 128) seen.delete(n);
    if (Number.isSafeInteger(message.probe) && message.probe > 0) {
      if (!await options.authorized()) throw new Error("Forbidden");
      send({ echo: message.probe, lan: options.lanOrigin?.() });
      return;
    }
    if (message.signal && !viaDirect) {
      // Older dashboards send a single unnumbered offer.
      const next = message.signal.generation ?? 1;
      if (!Number.isSafeInteger(next) || next < 1 || next < generation) return;
      if (message.signal.description?.type === "offer") {
        if (next === generation) return;
        generation = next;
        direct?.close();
        direct = undefined;
        if (candidateGeneration !== next) candidates.length = 0;
        candidateGeneration = next;
        if (performance.now() - lastOffer < 1000) {
          send({ noDirect: true, generation }, true);
          return;
        }
        lastOffer = performance.now();
        void options.direct(server, packet => {
          if (closed || generation !== next) return;
          if (packet.signal) send({ signal: { ...packet.signal, generation } }, true);
          if (packet.data) receive(packet.data, true);
        }).then(peer => {
          if (closed || generation !== next) return peer.close();
          direct = peer;
          peer.signal(message.signal);
          for (const candidate of candidates.splice(0)) peer.signal(candidate);
        }).catch(() => {
          if (generation === next) send({ noDirect: true, generation }, true);
        });
      } else if (message.signal.candidate) {
        if (direct && next === generation) direct.signal(message.signal);
        else if (next >= candidateGeneration) {
          if (next !== candidateGeneration) candidates.length = 0;
          candidateGeneration = next;
          if (candidates.length < 64) candidates.push(message.signal);
        }
      }
      return;
    }
    const { id, command } = message;
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) || !command || !(await options.authorized())) throw new Error("Forbidden");
    requireActive();
    try {
      if (data.length > (command.op === "video_upload" ? 541 : 97) * 1024) throw new LanError(413, "PAYLOAD_TOO_LARGE");
      const result = await options.dispatch(id, command, requireActive);
      if (command.op === "conversation") session = command.session;
      if (Buffer.byteLength(JSON.stringify(result ?? null)) > 3 * 1024 * 1024) throw new LanError(413, "PAYLOAD_TOO_LARGE");
      send({ id, result });
    } catch (error) {
      send({ id, error: error instanceof LanError ? error.code : "FAILED" });
    }
  }
  const candidates: unknown[] = [];
  function receive(frame: string, viaDirect = false) {
    if (closed) return;
    if (++pending > 64) return disconnect();
    queue = queue.then(() => handle(frame, viaDirect)).catch(disconnect).finally(() => { pending--; });
  }
  return {
    receive,
    close() {
      closed = true;
      clearTimeout(handshake);
      clearTimeout(activityTimer);
      unsubscribe();
      direct?.close();
    },
  };
}

export function openLiveLink(options: Options) {
  const peers = new Map<string, ReturnType<typeof createPeer>>();
  const socket = new WebSocket(options.url, {
    headers: { Authorization: "Bearer " + options.secret },
    maxPayload: 800 * 1024, perMessageDeflate: false, handshakeTimeout: 10000,
  });
  let heartbeat: ReturnType<typeof setTimeout>;
  function renew() {
    clearTimeout(heartbeat);
    heartbeat = setTimeout(() => socket.terminate(), 30000);
  }
  function drop(id: string) {
    peers.get(id)?.close();
    peers.delete(id);
  }
  function send(id: string, frame: string) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 12 * 1024 * 1024) return socket.terminate();
    socket.send(id + ":" + frame);
  }
  socket.on("open", renew);
  socket.on("ping", renew);
  socket.on("error", () => socket.terminate());
  socket.on("message", raw => {
    const frame = raw.toString();
    if (frame === "!") return options.onWake?.();
    if (frame.length === 37 && frame[0] === "-") return drop(frame.slice(1));
    if (frame.length === 37 && frame[0] === "+") {
      const id = frame.slice(1);
      if (peers.size >= 8 || peers.has(id)) return socket.terminate();
      peers.set(id, createPeer(options, data => send(id, data), () => { drop(id); send(id, ""); }));
    } else if (frame[36] === ":") peers.get(frame.slice(0, 36))?.receive(frame.slice(37));
  });
  socket.on("close", () => {
    clearTimeout(heartbeat);
    for (const id of peers.keys()) drop(id);
    options.onClose();
  });
  return () => {
    for (const id of peers.keys()) drop(id);
    socket.terminate();
  };
}
