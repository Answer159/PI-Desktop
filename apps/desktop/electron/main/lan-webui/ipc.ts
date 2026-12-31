import { writeFile } from "node:fs/promises";
import { app, dialog } from "electron";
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
      const zh = app.getLocale().startsWith("zh");
      const { response } = await dialog.showMessageBox({
        type: "question", defaultId: 0, cancelId: 3,
        buttons: zh ? ["标准访问", "移动控制", "完整控制（含全自动）", "取消"] : ["Standard access", "Mobile controls", "Full control (includes Auto)", "Cancel"],
        message: zh ? (lan ? "允许配对设备做什么？" : "允许 MixAI 账号远程做什么？")
          : (lan ? "What can the paired device do?" : "What can your MixAI account do remotely?"),
        detail: zh
          ? "标准访问不能远程审批。移动控制可查看目录、单次审批工具操作" +
            (lan ? "。" : "、回答问题、管理队列、检查扩展和下载更新。") +
            "\n完整控制还可切换全自动模式（无需逐次确认）、向 Codex 和 Claude Code 分享近期对话、使用其账号额度并审批命令和编辑" +
            (lan ? "。" : "、批准计划、查看 Git 差异、安装更新并重启 PI。")
          : "Standard access excludes remote approvals. Mobile controls allow folder browsing and one-time tool approvals" +
            (lan ? "." : ", answers, queue management, extension checks and update downloads.") +
            "\nFull control also allows Auto without further prompts, sharing recent chat with Codex and Claude Code, using their credentials and quota, and approving commands and edits" +
            (lan ? "." : ", reviewing plans and Git diffs, and installing updates that restart PI."),
      });
      if (response === 3) return "cancel";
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
