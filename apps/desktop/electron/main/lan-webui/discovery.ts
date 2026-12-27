import { createSocket } from "node:dgram";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import type { LanBinding } from "./state";

const group = "239.255.71.80";
const port = 37181;
const prefix = "PI-LAN/1 ";

export function samePrivateSubnet(source: string, address: string, mask: string) {
  if (!isIPv4(source) || !isIPv4(address) || !isIPv4(mask) || mask === "0.0.0.0" ||
      !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(source)) return false;
  const bits = mask.split(".").map(Number);
  const own = address.split(".").map(Number);
  return source.split(".").every((part, i) => ((Number(part) ^ own[i]!) & bits[i]!) === 0);
}

// Announcements are untrusted hints. Never accept a supplied host name,
// path, credential or redirect, and never fetch the address automatically.
export function nearbyOrigin(packet: string, source: string, address: string, mask: string) {
  if (source === address || !samePrivateSubnet(source, address, mask)) return;
  const service = Number(packet.slice(prefix.length));
  if (!Number.isInteger(service) || service < 1 || service > 65535 || packet !== prefix + service) return;
  return new URL("https://" + source + ":" + service).origin;
}

export function discoverLan(binding: LanBinding, changed: () => void, failed: () => void) {
  const { address } = binding;
  const nic = Object.values(networkInterfaces()).flat().find(entry => entry?.address === address && !entry.internal);
  if (!nic) throw new Error("LAN interface unavailable");
  const socket = createSocket({ type: "udp4", reuseAddr: true });
  const seen = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    socket.close();
  }
  function fail() {
    if (stopped) return;
    stop();
    failed();
  }
  function announce() {
    if (stopped) return;
    const before = seen.size;
    for (const [url, time] of seen) if (Date.now() - time >= 15000) seen.delete(url);
    if (seen.size !== before) changed();
    socket.send(prefix + binding.port, port, group);
  }
  socket.on("error", fail);
  socket.on("message", (data, from) => {
    if (stopped || data.length > 14) return;
    const origin = nearbyOrigin(data.toString(), from.address, address, nic.netmask);
    if (!origin || (!seen.has(origin) && seen.size >= 32)) return;
    const first = !seen.has(origin);
    seen.set(origin, Date.now());
    if (first) changed();
  });
  socket.bind(port, () => {
    if (stopped) return;
    try {
      socket.setMulticastInterface(address);
      socket.setMulticastTTL(1);
      socket.addMembership(group, address);
      timer = setInterval(announce, 5000);
      announce();
    } catch { fail(); }
  });
  return { stop, peers: () => [...seen.keys()].sort() };
}
