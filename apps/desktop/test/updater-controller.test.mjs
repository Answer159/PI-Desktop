import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { dirname, join } from "node:path";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
register(pathToFileURL(join(here, "helpers/updater-module-stubs.mjs")));

const { AppUpdaterController } = await import("../electron/main/updater.ts");

class FakeUpdater extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowPrerelease = false;
  logger = null;
  nextVersion = "0.16.1";
  downloadStarts = [];
  cancellations = [];

  setFeedURL(feed) {
    this.feed = feed;
  }

  async checkForUpdates() {
    this.emit("checking-for-update");
    const info = {
      version: this.nextVersion,
      files: [],
      path: "",
      sha512: "",
      releaseDate: "2026-10-03T00:00:00.000Z",
    };
    this.emit("update-available", info);
    const cancellationToken = {
      cancel: () => {
        this.cancellations.push(info.version);
        this.emit("update-cancelled", info);
      },
    };
    const downloadPromise = this.autoDownload
      ? (this.downloadStarts.push(info.version), Promise.resolve([]))
      : null;
    return { updateInfo: info, cancellationToken, downloadPromise };
  }

  async downloadUpdate() {
    return [];
  }

  quitAndInstall() {}
}

function createController({ updater, settings = {}, persist = async () => {}, ...installation }) {
  const logger = { app: () => {} };
  const sent = [];
  const controller = new AppUpdaterController({
    logger,
    send: (channel, payload) => sent.push({ channel, payload }),
    currentVersion: "0.16.0",
    platform: "darwin",
    isPackaged: true,
    autoUpdater: updater,
    readUpdateSettings: async () => settings,
    persistDismissedVersion: persist,
    ...installation,
  });
  return { controller, sent };
}

test("manual macOS discovers the release without installing, even with automatic saved", async () => {
  const updater = new FakeUpdater();
  const { controller } = createController({
    updater, macUpdatesCapable: false, settings: { updatePreference: "automatic" },
  });
  await controller.check();
  assert.equal(controller.getState().mode, "manual");
  assert.equal(controller.getState().releasesUrl, "https://github.com/Answer159/PI-Desktop/releases/latest");
  assert.equal(updater.feed.provider, "custom");
  assert.equal(updater.allowDowngrade, false);
  assert.deepEqual(updater.downloadStarts, []);
  controller.dispose();
});

test("Windows uses the installer release and can download in-app", async () => {
  const updater = new FakeUpdater();
  const { controller } = createController({
    updater, platform: "win32", distribution: "installed",
  });
  await controller.check();
  assert.equal(controller.getState().mode, "in-app");
  assert.equal(updater.feed.provider, "custom");
  assert.equal(updater.disableDifferentialDownload, true);
  assert.equal(updater.allowDowngrade, false);
  assert.deepEqual(updater.downloadStarts, ["0.16.1"]);
  controller.dispose();
});

test("dismissing an in-app update cancels its download and disables install on quit", async () => {
  const updater = new FakeUpdater();
  const persisted = [];
  const { controller } = createController({
    updater,
    persist: async (version) => persisted.push(version),
  });

  await controller.check();
  assert.deepEqual(updater.downloadStarts, ["0.16.1"]);
  assert.equal(controller.getState().status, "downloading");

  await controller.dismiss();

  assert.deepEqual(updater.cancellations, ["0.16.1"]);
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(controller.getState().status, "available");
  assert.equal(controller.getState().dismissed, true);
  assert.deepEqual(persisted, ["0.16.1"]);
  controller.dispose();
});

test("a restored dismissal blocks that release and a newer release resumes automatic delivery", async () => {
  const updater = new FakeUpdater();
  const persisted = [];
  let clearDismissal;
  const cleared = new Promise((resolve) => {
    clearDismissal = resolve;
  });
  const { controller } = createController({
    updater,
    settings: { updatePreference: "automatic", updateDismissedVersion: "0.16.1" },
    persist: async (version) => {
      persisted.push(version);
      if (version === null) clearDismissal();
    },
  });

  await controller.check();
  assert.deepEqual(updater.downloadStarts, []);
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(controller.getState().dismissed, true);

  updater.nextVersion = "0.16.2";
  await controller.check();
  await cleared;
  assert.deepEqual(updater.downloadStarts, ["0.16.2"]);
  assert.equal(updater.autoDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(controller.getState().dismissed, false);
  assert.deepEqual(persisted, [null]);
  controller.dispose();
});

test("startup checks once and waits for approval, even in automatic mode", { timeout: 5000 }, async t => {
  const updater = new FakeUpdater();
  const { controller } = createController({ updater, platform: "win32", distribution: "installed" });
  t.after(() => controller.dispose());
  const check = t.mock.method(updater, "checkForUpdates");
  const download = t.mock.method(updater, "downloadUpdate");
  const available = new Promise(resolve => updater.once("update-available", resolve));
  controller.startAutoCheck();
  controller.startAutoCheck();
  await available;
  assert.equal(check.mock.callCount(), 1);
  assert.equal(controller.getState().startupPrompt, true);
  assert.equal(controller.getState().status, "available");
  assert.deepEqual(updater.downloadStarts, []);
  assert.equal(updater.autoInstallOnAppQuit, false);
  await controller.check();
  assert.equal(controller.getState().startupPrompt, false);
  assert.deepEqual(updater.downloadStarts, []);
  await controller.download();
  assert.equal(download.mock.callCount(), 1);
  updater.emit("update-downloaded", { version: updater.nextVersion });
  assert.equal(controller.getState().status, "downloaded");
  assert.equal(updater.autoInstallOnAppQuit, false);
});

test("startup never prompts for ignored releases, the current version or an offline feed", async t => {
  for (const scenario of ["ignored", "current", "offline"]) {
    const updater = new FakeUpdater();
    if (scenario !== "ignored") updater.checkForUpdates = async () => {
      updater.emit("checking-for-update");
      if (scenario === "current") updater.emit("update-not-available");
      else updater.emit("error", new Error("offline"));
    };
    const { controller } = createController({ updater, settings: { updateDismissedVersion: updater.nextVersion } });
    t.after(() => controller.dispose());
    await controller.check({ startup: true });
    assert.equal(controller.getState().startupPrompt, false);
    assert.equal(controller.getState().manual, false);
    assert.deepEqual(updater.downloadStarts, []);
  }
});
