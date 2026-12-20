import { spawn } from "node:child_process";
import { randomUUID, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { get } from "node:https";
import { isIPv4 } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MIXAI_ORIGIN } from "@pi-desktop/shared";
import type { LanBinding } from "./state";

function privateOrigin({ address, port }: LanBinding): string {
  if (!isIPv4(address) || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address)
    || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid LAN binding");
  return new URL(`https://${address}:${port}`).origin;
}

export function directoryLink(dataDir: string, binding: LanBinding): string {
  const url = privateOrigin(binding) + "/";
  const path = join(dataDir, "lan-contact-id");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try { writeFileSync(path, randomUUID(), { flag: "wx", mode: 0o600, flush: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const id = readFileSync(path, "utf8");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) || id.length !== 36) throw new Error("Invalid LAN contact ID");
  const name = [...hostname().replace(/[\p{Cc}\p{Cf}]/gu, "").trim()].slice(0, 100).join("") || "Desktop";
  return `${MIXAI_ORIGIN}/remote-computers#lan=${encodeURIComponent(JSON.stringify({ v: 1, id, name, url }))}`;
}

// The guardian holds Windows process handles, not names or ports. It also
// closes Caddy if Desktop is forcibly terminated and cannot run exit handlers.
const supervise = `
$ErrorActionPreference = 'Stop'
$owner = [Diagnostics.Process]::GetProcessById([int]$env:PI_LAN_OWNER)
$signal = [Console]::OpenStandardInput()
$done = $signal.ReadAsync((New-Object byte[] 1), 0, 1)
$proxy = New-Object Diagnostics.Process
$proxy.StartInfo.FileName = $env:PI_LAN_CADDY
$proxy.StartInfo.Arguments = 'run --adapter caddyfile --config -'
$proxy.StartInfo.UseShellExecute = $false
$proxy.StartInfo.CreateNoWindow = $true
$proxy.StartInfo.RedirectStandardInput = $true
try {
  if ($owner.HasExited -or $done.IsCompleted) { exit 1 }
  if (-not $proxy.Start()) { exit 1 }
  $proxy.StandardInput.Write($env:PI_LAN_CONFIG)
  $proxy.StandardInput.Close()
  while (-not $proxy.WaitForExit(150) -and -not $owner.HasExited -and -not $done.IsCompleted) {}
} finally {
  if (-not $proxy.HasExited) { $proxy.Kill(); $proxy.WaitForExit() }
  $proxy.Dispose(); $owner.Dispose(); $signal.Dispose()
}`;

/** Use only bundled Caddy; do not search PATH, install trust, or change firewall rules. */
export async function startHttpsEdge(binding: LanBinding, upstream: number, onLost: () => void) {
  const origin = privateOrigin(binding);
  if (!Number.isInteger(upstream) || upstream < 1 || upstream > 65535) throw new Error("Invalid backend port");
  const exe = join(process.resourcesPath, "caddy.exe");
  if (!existsSync(exe)) throw new Error("Bundled HTTPS proxy not found");
  const marker = randomUUID();
  const config = `{
    admin off
    persist_config off
    auto_https disable_redirects
    default_sni ${binding.address}
    skip_install_trust
    servers {\n protocols h1 h2\n }
  }
  ${origin} {
    bind ${binding.address}
    tls internal
    route {
      respond /.well-known/pi-desktop-ready ${marker}
      reverse_proxy 127.0.0.1:${upstream}
    }
  }`;
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(supervise, "utf16le").toString("base64")], {
    windowsHide: true, stdio: ["pipe", "ignore", "ignore"],
    env: { ...process.env, PI_LAN_CADDY: exe, PI_LAN_CONFIG: config, PI_LAN_OWNER: String(process.pid) },
  });
  let ended = false, ready = false, stopping = false;
  const kill = () => { if (!ended) child.stdin.end(); };
  process.once("exit", kill);
  const closed = new Promise<void>((resolve) => {
    child.once("error", () => {}); // close follows spawn failure as well as exit
    child.once("close", () => {
      ended = true;
      process.removeListener("exit", kill);
      resolve();
      if (ready && !stopping) onLost();
    });
  });
  child.stdin.on("error", () => {});
  const stop = async () => { stopping = true; kill(); await closed; };
  try {
    const root = join(process.env.APPDATA ?? "", "Caddy", "pki", "authorities", "local", "root.crt");
    if (!process.env.APPDATA) throw new Error("Local Caddy CA storage unavailable");
    const deadline = performance.now() + 10000;
    // Validate the certificate against Caddy's own CA, never the system trust
    // store. The marker distinguishes this launch from another local listener.
    while (!ended && performance.now() < deadline) {
      let ca: Buffer;
      try { ca = readFileSync(root); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await delay(100);
        continue;
      }
      const matches = await new Promise<boolean>((resolve) => {
        const request = get(`${origin}/.well-known/pi-desktop-ready`, { ca, agent: false }, (res) => {
          let body = "";
          res.on("data", (part: Buffer) => { body += part.toString(); if (body.length > marker.length) request.destroy(); });
          res.on("error", () => resolve(false));
          res.on("end", () => resolve(res.statusCode === 200 && body === marker));
        });
        const timer = setTimeout(() => request.destroy(), 500);
        request.on("close", () => { clearTimeout(timer); resolve(false); });
        request.on("error", () => resolve(false));
      });
      if (matches && !ended) {
        // Capture only the public certificate that verified this launch.
        const certificate = new X509Certificate(ca);
        if (!certificate.ca) throw new Error("Invalid local CA");
        ready = true;
        return { origin, stop, certificate };
      }
      await delay(100);
    }
    throw new Error("HTTPS proxy unavailable");
  } catch (error) { await stop(); throw error; }
}
