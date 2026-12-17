import { BrowserWindow } from "electron";
import { IPC, MIXAI_ORIGIN } from "@pi-desktop/shared";
import { onConfirmedQuit } from "../bootstrap/confirmed-quit";
import type { IpcRegistrar } from "../ipc/types";

const destination = `${MIXAI_ORIGIN}/remote-computers`;

// Keep the remote dashboard outside the agent-controlled work browser. Its
// web login is independent of both local model credentials and host binding.
export function registerRemoteComputersWindow(
  registrar: Pick<IpcRegistrar, "handleWithEvent" | "assertMainWindowSender">,
) {
  let current: BrowserWindow | undefined;
  let closing = false;
  onConfirmedQuit(() => {
    closing = true;
    if (current && !current.isDestroyed()) current.destroy();
  });
  registrar.handleWithEvent(IPC.invoke.remoteComputersOpen, async (event) => {
    registrar.assertMainWindowSender(event);
    if (closing) return;
    if (current && !current.isDestroyed()) {
      if (current.isMinimized()) current.restore();
      current.show();
      current.focus();
      return;
    }

    const win = new BrowserWindow({
      width: 1200, height: 820, minWidth: 540, minHeight: 480,
      autoHideMenuBar: true, show: false,
      webPreferences: {
        partition: "pi-remote-computers",
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        webviewTag: false,
      },
    });
    current = win;
    win.once("closed", () => {
      if (current === win) current = undefined;
    });
    const contents = win.webContents;
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setPermissionRequestHandler((_sender, _permission, reply) => reply(false));
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    const restrict = (event: Electron.Event, url: string) => {
      const target = URL.parse(url);
      if (!target || target.origin !== MIXAI_ORIGIN || target.protocol !== "https:" ||
          target.username || target.password) event.preventDefault();
    };
    contents.on("will-navigate", restrict);
    contents.on("will-redirect", restrict);
    try {
      await win.loadURL(destination);
      if (!win.isDestroyed()) win.show();
    } catch {
      if (win.isDestroyed()) return;
      win.destroy();
      throw new Error("Could not open MixAI remote computers");
    }
  });
}
