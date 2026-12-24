import { app } from "electron";
import electronUpdater from "electron-updater";
import type { AppUpdater, UpdateInfo } from "electron-updater";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider";
import type { ResolvedUpdateFileInfo } from "electron-updater/out/types";
import { DESKTOP_RELEASE_REPO } from "@pi-desktop/shared";
import { raceWithTimeout } from "./update-timeout";

const { Provider } = electronUpdater;
const LATEST_RELEASE = new URL(`https://api.github.com/repos/${DESKTOP_RELEASE_REPO}/releases/latest`);
const MIXAI_RELEASE = new URL("https://imixai.xyz/downloads/pi-latest.json");
const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/;
type InstallerTarget = "win32" | "arm64" | "x64";

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function installerUpdate(
  payload: unknown,
  target: InstallerTarget,
  currentVersion: AppUpdater["currentVersion"],
): UpdateInfo {
  const release = object(payload);
  const tag = release?.tag_name;
  if (typeof tag !== "string" || !STABLE_TAG.test(tag) ||
      release?.draft !== false || release.prerelease !== false ||
      typeof release.published_at !== "string") {
    throw new Error("Received an invalid stable desktop release");
  }

  const version = tag.slice(1);
  const releaseDate = release.published_at;
  if (currentVersion.compare(version) >= 0) {
    return { version, releaseDate, files: [], path: "", sha512: "" };
  }

  const preferredName = target === "win32"
    ? `PI-Desktop-Setup-${version}.exe`
    : `PI-Desktop-${version}-${target}.dmg`;
  const assets: unknown[] = Array.isArray(release.assets) ? release.assets : [];
  const uploaded = assets.map(object).filter((asset) => asset?.state === "uploaded");
  const installer = uploaded.find((asset) => asset?.name === preferredName) ??
    (target === "win32" ? undefined : uploaded.find((asset) =>
      asset?.name === `PI-Desktop-${version}-universal.dmg`,
    ));
  const filename = installer?.name;
  const size = installer?.size;
  if (typeof filename !== "string" || typeof size !== "number" ||
      !Number.isSafeInteger(size) || size <= 0) {
    throw new Error("The latest desktop release is missing the installer for this platform");
  }

  const metadata = typeof release.body === "string"
    ? /^<!-- pi-desktop-installers: (\{[^\r\n]*\}) -->$/m.exec(release.body)?.[1]
    : undefined;
  const hashes = metadata ? object(JSON.parse(metadata)) : undefined;
  const sha512 = hashes?.[filename];
  if (typeof sha512 !== "string" || !SHA512_BASE64.test(sha512)) {
    throw new Error("The latest desktop release is missing a valid installer checksum");
  }

  return { version, releaseDate, files: [{ url: filename, size, sha512 }], path: filename, sha512 };
}

/** Discover the installer for this device without separate updater assets. */
export class ReleaseInstallerProvider extends Provider<UpdateInfo> {
  private readonly target: InstallerTarget;
  private readonly updater: AppUpdater;

  constructor(_options: unknown, updater: AppUpdater, options: ProviderRuntimeOptions) {
    super(options);
    if (options.platform !== "win32" && options.platform !== "darwin") {
      throw new Error("The desktop installer provider requires Windows or macOS");
    }
    const macArch = process.arch === "arm64" || app.runningUnderARM64Translation ? "arm64" : "x64";
    this.target = options.platform === "win32" ? "win32" : macArch;
    this.updater = updater;
  }

  private async checkFeed(url: URL): Promise<UpdateInfo> {
    const response = await raceWithTimeout(
      this.httpRequest(url, { Accept: url === MIXAI_RELEASE ? "application/json" : "application/vnd.github+json" }),
      5500, "desktop release feed",
    );
    const payload: unknown = JSON.parse(response ?? "null");
    const info = installerUpdate(payload, this.target, this.updater.currentVersion);
    if (url === MIXAI_RELEASE) {
      for (const file of info.files) file.url = new URL(file.url, MIXAI_RELEASE).href;
    }
    return info;
  }

  async getLatestVersion(): Promise<UpdateInfo> {
    const [github, mixai] = await Promise.allSettled([
      this.checkFeed(LATEST_RELEASE), this.checkFeed(MIXAI_RELEASE),
    ]);
    if (github.status === "rejected") {
      if (mixai.status === "rejected") throw github.reason;
      return mixai.value;
    }
    if (mixai.status === "rejected") return github.value;
    const a = github.value;
    const b = mixai.value;
    const left = a.version.split(".").map(Number);
    const right = b.version.split(".").map(Number);
    for (let i = 0; i < 3; i++) {
      if (left[i] !== right[i]) return left[i]! > right[i]! ? a : b;
    }
    if (a.sha512 !== b.sha512 || a.files[0]?.size !== b.files[0]?.size) {
      throw new Error("Desktop installer checksums or sizes disagree between release feeds");
    }
    return b;
  }

  resolveFiles(update: UpdateInfo): ResolvedUpdateFileInfo[] {
    const base = new URL(`https://github.com/${DESKTOP_RELEASE_REPO}/releases/download/v${update.version}/`);
    return update.files.map((info) => ({ url: new URL(info.url, base), info }));
  }
}
