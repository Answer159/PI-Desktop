import { writeFile } from "node:fs/promises";
import { dialog } from "electron";
import { IPC, type LanAdminAction } from "@pi-desktop/shared";
import { onConfirmedQuit } from "../bootstrap/confirmed-quit";
import type { IpcRegistrar } from "../ipc/types";
import { registerRemoteComputersWindow } from "../mixai/remote-computers-window";
import { lanWebUiAssets } from "./assets";
import { createLanWebUiService } from "./service";
import type { LanWorkspaceDeps } from "./workspace";

/** Desktop-only administration of the LAN WebUI (Settings → System). */
export function registerLanWebUiIpc(options: {
  allowLan: boolean | "loopback";
  registrar: Pick<IpcRegistrar, "handleWithEvent" | "assertMainWindowSender">;
  dataDir: string;
  workspace: Omit<LanWorkspaceDeps, "organization" | "notifyDesktop">;
  sendToRenderer(channel: string, payload: unknown): void;
  log(level: "info" | "warn", message: string, data?: unknown): void;
}): void {
  registerRemoteComputersWindow(options.registrar);
  const service = createLanWebUiService({
    allowLan: options.allowLan,
    async exportCa(der) {
      const choice = await dialog.showSaveDialog({
        defaultPath: "PI-Desktop-LAN.cer",
        filters: [{ name: "X.509", extensions: ["cer"] }],
      });
      if (!choice.canceled && choice.filePath) await writeFile(choice.filePath, der, { flag: "wx" });
    },
    async confirmMobileControl(lan) {
      const { response } = await dialog.showMessageBox({
        type: "question", buttons: ["Standard access", "Grant mobile controls", "Grant including Auto"], defaultId: 0, cancelId: 0,
        message: lan ? "Grant additional access to the device paired with this code?" : "Grant additional session controls to your linked account?",
        detail: (lan ? "This device will be able to browse and open readable folders on this computer. " : "Mobile controls include managing queued text, checking extensions and downloading updates. Grant including Auto also permits reading project Git diffs and installing updates that restart PI. ") +
          "It can also restrict session permissions and allow or deny a pending tool request once. Grant including Auto also lets it change the stored session mode, including Auto, and run turns using that mode without the usual remote ask ceiling. It also allows sharing recent chat text with Codex and Claude Code, using their own credentials and quota, and approving their edits and commands. Choose standard access to keep these controls on this computer.",
      });
      return response === 2 ? "modes" : response === 1;
    },
    workspace: options.workspace,
    dataDir: options.dataDir,
    assets: lanWebUiAssets,
    sendToRenderer: options.sendToRenderer,
    log: options.log,
  });
  options.registrar.handleWithEvent(IPC.invoke.lanWebUiAdmin, async (event, action: LanAdminAction) => {
    options.registrar.assertMainWindowSender(event);
    return service.admin(action);
  });
  onConfirmedQuit(() => {
    void service.dispose().catch(() => options.log("warn", "lan webui disposal failed"));
  });
}
