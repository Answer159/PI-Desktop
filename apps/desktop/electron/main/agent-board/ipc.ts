import { app, dialog } from "electron";
import { join } from "node:path";
import { TRUSTED_CHAT_AGENT } from "@pi-desktop/agent-host";
import { resolveExternalPermission } from "./approvals";
import { createSetup } from "./setup";
import { stopExternalChats } from "./conversation";
import { listAgentModels } from "./models";
import { IPC, isExternalAgent, validExternalModel, type BoardEngine } from "@pi-desktop/shared";
import { onConfirmedQuit } from "../bootstrap/confirmed-quit";
import type { IpcRegistrar } from "../ipc/types";
import { runEngine } from "./engines";
import { createBoard } from "./tasks";

export function registerAgentBoard(
  registrar: IpcRegistrar, dataDir: string, prompt: (req: object) => Promise<unknown>,
  onCompleted: (engine: BoardEngine) => void,
) {
  const setup = createSetup(dataDir);
  registrar.handleWithEvent(IPC.invoke.agentApprove, async (event, resolution) => {
    registrar.assertMainWindowSender(event);
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("Main frame required");
    resolveExternalPermission(resolution.requestId, resolution.decision);
    return { ok: true };
  });
  registrar.handleWithEvent(IPC.invoke.agentSetup, async (event, action) => {
    registrar.assertMainWindowSender(event);
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("Main frame required");
    try { return await setup.handle(action); } catch { throw new Error("Agent setup failed"); }
  });
  registrar.handleWithEvent(IPC.invoke.agentModels, async (event, engine) => {
    registrar.assertMainWindowSender(event);
    if (event.senderFrame !== event.sender.mainFrame || !isExternalAgent(engine)) throw new Error("Invalid agent");
    return listAgentModels(engine, dataDir);
  });
  registrar.handleWithEvent(IPC.invoke.agentChat, async (event, engine, req) => {
    registrar.assertMainWindowSender(event);
    if (event.senderFrame !== event.sender.mainFrame ||
        !isExternalAgent(engine)) throw new Error("Invalid agent");
    const options = req.externalOptions;
    if (options !== undefined && (!options || !["ask", "read-only", "auto", "accept-edits"].includes(options.access) ||
        (options.model !== undefined && !validExternalModel(options.model)))) throw new Error("Invalid agent options");
    return prompt({ [TRUSTED_CHAT_AGENT]: engine, sessionId: req.sessionId, content: req.content,
      externalOptions: options,
      messageId: req.messageId, attachments: req.attachments, viewingSessionId: req.viewingSessionId });
  });
  const board = createBoard(async (engine, editable) => {
    const zh = app.getLocale().startsWith("zh");
    const label = engine === "codex" ? "Codex" : "Claude Code";
    const mode = editable ? (zh ? "允许修改项目" : "Allow project changes") : (zh ? "只读" : "Read only");
    // Only the native picker can supply a working directory. Never accept one from IPC.
    const selection = await dialog.showOpenDialog({
      title: label + " · " + mode,
      buttonLabel: zh ? "运行 · " + mode : "Run · " + mode,
      properties: ["openDirectory"],
    });
    if (!selection.canceled) return selection.filePaths[0];
  }, run => runEngine({ ...run, dataDir }), join(dataDir, "agent-board.json"), onCompleted);
  registrar.handleWithEvent(IPC.invoke.agentBoard, async (event, action) => {
    registrar.assertMainWindowSender(event);
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("Main frame required");
    return board.handle(action);
  });
  onConfirmedQuit(() => { setup.dispose(); board.dispose(); stopExternalChats(); });
}
