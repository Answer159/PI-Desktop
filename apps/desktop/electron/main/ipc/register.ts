import { join } from "node:path";
import { dialog, shell, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent } from "electron";
import { err, ErrorCodes, IPC, ok, type LifecycleDialogChoice, type ModelInfo, type ProviderPublic, type Result } from "@pi-desktop/shared";
import type { AgentHostBridge } from "../agent-host-bridge";
import type { AgentSidecar } from "../agent-sidecar";
import type { HostProcess } from "../host-process";
import { ROUTE_LOCAL, type BackendRouter } from "../remote/backend-router";
import { registerAgentExtensionIpc } from "../agent-extensions-ipc";
import { readNpmPath, writeNpmPath } from "../npm-preferences";
import { registerAgentIpc } from "./agent-ipc";
import { registerReadOnlyIpc } from "./read-only-ipc";
import { registerAppIpc } from "./app-ipc";
import { registerDiagnosticsIpc } from "./diagnostics-ipc";
import { registerStartupAnimationIpc } from "./startup-animation-ipc";
import { registerMarketIpc } from "./market-ipc";
import { registerMcpIpc } from "./mcp-ipc";
import type { McpOAuthManager } from "../mcp-oauth";
import { searchMcpMarket } from "../mcp-registry-catalog";
import { registerNotificationIpc } from "./notification-ipc";
import { registerPluginIpc } from "./plugin-ipc";
import { registerPluginUiIpc } from "./plugin-ui-ipc";
import { registerPluginLauncherIpc } from "./plugin-launcher-ipc";
import { registerComputerIpc } from "./computer-ipc";
import { registerJevIpc } from "./jev-ipc";
import { registerModesIpc } from "./modes-ipc";
import type { ModeServices } from "../runtime/mode-services";
import { enabledModeSkills } from "../runtime/mode-skills";
import { registerProviderIpc } from "./provider-ipc";
import { registerIagentIpc } from "../iagent/ipc";
import type { IagentIntegration } from "../iagent/integration";
import { registerScheduledIpc } from "./scheduled-ipc";
import { importedModelBindings } from "../importers/model-config";
import { registerSessionIpc } from "./session-ipc";
import { registerSettingsIpc } from "./settings-ipc";
import { registerStorageIpc } from "../storage/ipc";
import { registerConfigSyncIpc } from "./config-sync-ipc";
import { registerBackgroundTasksIpc } from "./background-tasks-ipc";
import { registerSkillsIpc } from "./skills-ipc";
import { registerAgentImportIpc } from "./agent-import-ipc";
import { registerRemoteHostIpc } from "./remote-host-ipc";
import { fetchSkillMarketDocument, searchSkillMarket } from "../skill-market-catalog";
import { registerWindowIpc } from "./window-ipc";
import { registerProjectAction } from "./project-action";
import { registerSessionGitIpc } from "./session-git-ipc";
import { registerWorktreeIpc } from "./worktree-ipc";
import { createComposerTemplateLoader, registerWorkspaceIpc } from "./workspace-ipc";
import { registerComposerIpc } from "./composer-ipc";
import { registerSpeechIpc } from "./speech-ipc";
import { registerVoiceIpc } from "./voice-ipc";
import { registerLiveVoiceIpc } from "./live-voice-ipc";
import type { LiveCallService } from "../live-voice/call-service";
import type { ComposerSuggestionAnswer } from "../services/composer-suggestion";
import type { LiveVoiceWidget } from "../live-voice/widget-window";
import type { IpcRegistrar } from "./types";
import type { createTraySessions } from "../tray-sessions";
import type { createTaskbarUnreadBadge } from "../taskbar-unread-badge";

import { availableAgents } from "../agent-board/conversation";
import { createChildSessions } from "../agent-board/children";
import { TRUSTED_CHAT_AGENT } from "@pi-desktop/agent-host";
import type { SessionSummary, UiMessage } from "@pi-desktop/shared";
import { registerAgentBoard } from "../agent-board/ipc";
import { registerLanWebUiIpc } from "../lan-webui/ipc";

export type RegisterIpcDependencies = {
  iagent?: IagentIntegration;
  isQuitting: () => boolean;
  ipcMain: IpcMain;
  getMainWindow: () => BrowserWindow | null;
  getHost: () => HostProcess | null;
  /** Push the live computer-use grant to the renderer's indicator. */
  publishComputerGrant: (grant: import("@pi-desktop/shared").ComputerGrantView | null) => void;
  traySessions: ReturnType<typeof createTraySessions>;
  taskbarUnreadBadge: ReturnType<typeof createTaskbarUnreadBadge>;
  getSidecar: () => AgentSidecar | null;
  getAgentHostBridge: () => AgentHostBridge | null;
  /**
   * Resolves the remote backend router once it exists. Renderer IPC calls whose
   * session is owned by a paired remote host are forwarded through it; every
   * other call — including all internal invokes — runs the local handler
   * unchanged. Null until the router is wired (and in tests).
   */
  getBackendRouter?: () => BackendRouter | null;
  getNotificationViewingSessionId: () => string | null;
  setNotificationViewingSessionId: (sessionId: string | null) => void;
  /** The session on screen, as the shell reported it (plugin `session:activated`). */
  setActivePluginSession: (
    next: { sessionId: string; projectPath: string | null } | null,
  ) => void;
  /** The shell's answer to a composer suggestion it was offered (ADR 0333). */
  settleComposerSuggestion: (answer: ComposerSuggestionAnswer) => boolean;
  dropPluginFile: (payload: unknown) => Promise<import("@pi-desktop/shared").ComposerPastedFile | null>;
  activeUserSubagentDocuments: (...args: any[]) => Promise<any>;
  disabledBuiltinSubagents: () => Promise<string[]>;
  disabledBuiltinSkills: () => Promise<string[]>;
  /** Host activation plus the inline-visualization switch, for runtime consumers. */
  runtimeDisabledBuiltinSkills: () => Promise<string[]>;
  completionNoticeTurns: Set<string>;
  /** Mode definition catalog and staged run coordination (ADR mode-definitions). */
  modeServices: ModeServices;
  liveCallService?: LiveCallService;
  liveVoiceWidget?: LiveVoiceWidget;
  restartForStorage: () => void;
  mcpOAuth?: McpOAuthManager;
  markLifecycleDialogRendererReady: (window: BrowserWindow) => boolean;
  respondLifecycleDialog: (senderWindowId: number, requestId: unknown, choice: LifecycleDialogChoice) => boolean;
  [name: string]: any;
};

function wrap<T>(fn: () => Promise<T>): Promise<Result<T>> {
  return fn()
    .then((data) => ok(data))
    .catch((e: any) =>
      err(
        e?.data?.errorCode || e?.errorCode || ErrorCodes.INTERNAL,
        e instanceof Error ? e.message : String(e),
        { retriable: e?.data?.retriable === true, details: e?.data },
      ),
    );
}

export function registerIpcHandlers(dependencies: RegisterIpcDependencies) {
  const {
    ipcMain,
    getMainWindow,
    getHost,
    publishComputerGrant,
    getSidecar,
    getAgentHostBridge,
    getBackendRouter,
    getNotificationViewingSessionId,
    setNotificationViewingSessionId,
    setActivePluginSession,
    settleComposerSuggestion,
    dropPluginFile,
    getPluginLauncherWindow,
    togglePluginLauncher,
    openPluginMarket,
    safeOpenExternal,
    updater,
    dataDir,
    activeTurns,
    completionNoticeTurns,
    isTurnDispatchable,
    sessionProjects,
    persistenceOutbox,
    logger,
    plugins,
    localApps,
    speech,
    sessionCapabilityContext,
    enrichSession,
    acquireSessionOperation,
    beginTranscriptRewrite,
    forgetTranscriptRewriteHistory,
    recordTurnStart,
    stripWinLongPrefix,
    normalizeSettings,
    validateSettingsWrite,
    testNetworkProxy,
    applyNetworkProxyFromAppSettings,
    currentNetworkProxy,
    applyApplicationMenuSettings,
    applyDeveloperMode,
    applyPreventScreenSleep,
    applyKeepAwakeWhileRunning,
    resolveEffectiveCommandShell,
    modelsDevCatalog,
    vendorOAuth,
    enrichProvider,
    listRuntimeProviders,
    enrichProviderList,
    bindingForModel,
    agentExtensions,
    activeUserSkills,
    activeUserSubagentDocuments,
    disabledBuiltinSubagents,
    disabledBuiltinSkills,
    runtimeDisabledBuiltinSkills,
    pluginActiveInProject,
    getWorkPanelReservationWidth,
    setWorkPanelReservationWidth,
    setWorkPanelReservation,
    getWorkPanelChatWidthSetter,
    applyCloseBehavior,
    getCloseBehavior,
    isMacosWindowTranslucent,
    markMenuRendererReady,
    markLifecycleDialogRendererReady,
    respondLifecycleDialog,
    traySessions,
    taskbarUnreadBadge,
    executeNativeMenuAction,
    scheduledRunsBySession,
    isDevelopmentBuild,
    browserHost,
    clipboardHistory,
    recordPastedClipboardFiles,
    currentWorkspacePath,
    setCurrentWorkspacePath,
    withGitBranch,
    activeTurnUsages,
    approvedExecutionIdsBySession,
    claimedExecutionSessions,
    resolveAgentRuntimeLaunch,
    finishTurn,
    lockAbortReason,
    finishApprovedExecution,
    dispatchApprovedPlan,
    dispatchExecutionForProposal,
    emitAgentEvent,
    userMcp,
    mcpOAuth,
    refreshUserMcp,
    describeError,
    pluginViews,
    pluginScopes,
    rememberPluginScopes,
    pluginPanels,
    getUpdaterLocale,
    getPluginPanelTheme,
    isDeveloperMode,
    sendToRenderer,
    voiceService,
    liveCallService,
    liveVoiceWidget,
  } = dependencies;


  const ipcHandlers = new Map<string, (...args: any[]) => Promise<any>>();
  const handle = (channel: string, fn: (...args: any[]) => Promise<any>) => {
    const handler = async (...args: any[]) => {
      const result = await fn(...args);
      if (channel === IPC.invoke.sessionDelete) childSessions.remove(args[0]);
      traySessions.observeInvoke(channel);
      taskbarUnreadBadge.observeInvoke(channel);
      return result;
    };
    ipcHandlers.set(channel, handler);
    // The interception seam for remote-host routing: a renderer call whose
    // session is owned by a paired remote host is served over RACP-WS; every
    // other call (and every internal invoke, which never reaches this wrapper)
    // runs the existing local handler byte-for-byte unchanged.
    ipcMain.handle(channel, async (_event, ...args) =>
      wrap(async () => {
        const router = getBackendRouter?.();
        if (router) {
          const outcome = await router.route(channel, args);
          if (outcome !== ROUTE_LOCAL) return outcome.value;
        }
        return handler(...args);
      }),
    );
  };
  const handleWithEvent = (
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: any[]) => Promise<any>,
  ) => {
    ipcMain.handle(channel, async (event, ...args) =>
      wrap(() => fn(event, ...args)),
    );
  };
  const assertMainWindowSender = (event: IpcMainInvokeEvent): void => {
    if (event.sender.id !== getMainWindow()?.webContents.id) {
      throw Object.assign(new Error("renderer is not the main window"), {
        errorCode: "PERMISSION_DENIED",
      });
    }
  };

  const optionalWorkspaceRoot = async (): Promise<string | null> => {
    const currentHost = getHost();
    if (!currentHost) return null;
    try {
      const result = (await currentHost.call("workspace.get")) as {
        workspace: { path?: string } | null;
      };
      return result.workspace?.path ?? null;
    } catch {
      return null;
    }
  };

  const registrar: IpcRegistrar = {
    ipcMain,
    handle,
    handleWithEvent,
    assertMainWindowSender,
  };

  registerReadOnlyIpc(registrar, getHost, dependencies.resolveSessionModel, vendorOAuth);
  const childSessions = createChildSessions(dataDir, {
    activeTurns,
    async session(id) {
      const host = getHost();
      if (!host) throw new Error("Host unavailable");
      const result = await host.call<{ session?: SessionSummary & { messages?: UiMessage[] } }>(
        "session.get", { id, messageLimit: 64 });
      return result.session;
    },
    async create(input) {
      const result = await invokeInternal(IPC.invoke.sessionCreate, [input]);
      return result.session?.id;
    },
    async prompt(sessionId, agent, content) {
      const result = await invokeInternal(IPC.invoke.agentPrompt, [{
        sessionId, content,
        ...(agent === "pi" ? {} : { [TRUSTED_CHAT_AGENT]: agent }),
      }]);
      if (!result.accepted) throw new Error("Child turn refused");
      return result.turnId;
    },
    abort: (sessionId, turnId) => invokeInternal(IPC.invoke.agentAbort, [{ sessionId, turnId }]),
    changed: () => sendToRenderer(IPC.event.sessionsChanged, { reason: "session.collaboration" }),
  });
  registerAgentBoard(registrar, dataDir, (request) => invokeInternal(IPC.invoke.agentPrompt, [request]),
    completedBoardEngine => sendToRenderer(IPC.event.toast, { completedBoardEngine }));
  registerAppIpc({
    registrar,
    getHost,
    getPluginLauncherWindow,
    togglePluginLauncher,
    safeOpenExternal,
    updater,
    hasManagedProvider: () => (dependencies.iagent?.providers().length ?? 0) > 0,
  });
  registerStorageIpc({ registrar, getMainWindow, restart: dependencies.restartForStorage });
  registerNotificationIpc({
    registrar,
    getHost,
    getMainWindow,
    getViewingSessionId: getNotificationViewingSessionId,
    setViewingSessionId: setNotificationViewingSessionId,
    sendToRenderer,
  });
  registerSessionIpc({
    refreshImportedModels: async (providerId) => {
      const result: { source: string; models: ModelInfo[] } = await invokeInternal(
        IPC.invoke.providersListModels, [{ providerId, source: "refresh" }],
      );
      if (result.source !== "remote" || !result.models.length) return result;
      const currentHost = getHost();
      if (!currentHost) throw new Error("host unavailable");
      const { provider } = await currentHost.call<{ provider?: ProviderPublic }>("providers.get", { id: providerId });
      if (!provider) throw new Error("Imported provider unavailable");
      const current = provider.models ?? [];
      const models = importedModelBindings(current, result.models);
      if (models.length > current.length) {
        await invokeInternal(IPC.invoke.providersUpdate, [{
          id: providerId, models, defaultModelId: provider.defaultModelId,
        }]);
      }
      return result;
    },
    registrar,
    getHost,
    getSidecar,
    dataDir,
    activeTurns,
    sessionProjects,
    persistenceOutbox,
    logger,
    plugins,
    sessionCapabilityContext,
    enrichSession: (session, providers, defaults) => {
      const enriched = enrichSession(session, providers, defaults);
      const assistantLink = childSessions.link(session.id);
      return assistantLink ? { ...enriched, assistantLink } : enriched;
    },
    acquireSessionOperation,
    beginTranscriptRewrite,
    forgetTranscriptRewriteHistory,
    stripWinLongPrefix,
    modeCatalog: dependencies.modeServices.catalog,
  });
  registerSettingsIpc({
    registrar,
    sendToRenderer,
    getHost,
    getSidecar,
    dataDir,
    normalizeSettings,
    validateSettingsWrite,
    testNetworkProxy,
    applyNetworkProxyFromAppSettings,
    currentNetworkProxy,
    applyApplicationMenuSettings,
    applyDeveloperMode,
    applyPreventScreenSleep,
    applyKeepAwakeWhileRunning,
    applyUpdatePreference: (preference) => updater.setPreference(preference),
    resolveEffectiveCommandShell,
    liveCallService,
  });
  registerConfigSyncIpc({
    registrar,
    getHost,
    sendToRenderer,
  });
  registerBackgroundTasksIpc({
    registrar,
    getHost,
  });
  registerProviderIpc({
    registrar,
    getHost,
    modelsDevCatalog,
    vendorOAuth,
    iagent: dependencies.iagent,
    logger,
    enrichProvider,
    listRuntimeProviders,
    enrichProviderList,
    bindingForModel,
    onProviderInvalidated: (providerId) => liveCallService?.invalidateProvider(providerId),
  });
  if (dependencies.iagent) registerIagentIpc(registrar, dependencies.iagent);
  registerJevIpc({ registrar, logger });
  registerModesIpc({
    registrar,
    catalog: dependencies.modeServices.catalog,
    runs: dependencies.modeServices.runs,
    // Opening a mode's `skills/` folder is the only path this feature hands to
    // the OS, and the path is the one the catalog derived for that mode id.
    openPath: (path) => shell.openPath(stripWinLongPrefix(path)),
  });
  registerComputerIpc({ registrar, getHost, publishGrant: publishComputerGrant });
  registerProjectAction(registrar, getHost, acquireSessionOperation);
  registerSessionGitIpc({ registrar, getHost, getSidecar, activeTurns, acquireSessionOperation });
  registerWorktreeIpc({
    getSidecar,
    activeTurns,
    acquireSessionOperation,
    registrar,
    getHost,
    logger,
    openPath: (path) => shell.openPath(path),
    stripWinLongPrefix,
  });
  const loadComposerTemplatesCached = createComposerTemplateLoader(logger);
  const composerCommandService = registerComposerIpc({
    registrar,
    userMcp,
    refreshUserMcp,
    plugins,
    agentExtensions,
    optionalWorkspaceRoot,
    activeUserSkills,
    disabledBuiltinSkills: runtimeDisabledBuiltinSkills,
    modeSkills: (mode) => enabledModeSkills(dependencies.modeServices.catalog, mode).catch(() => []),
    pluginActiveInProject,
    loadComposerTemplatesCached,
  });
  registerWindowIpc({
    setTraySessionPreferences: traySessions.setPreferences,
    registrar,
    getMainWindow,
    getWorkPanelReservationWidth,
    setWorkPanelReservationWidth,
    setWorkPanelReservation,
    getWorkPanelChatWidthSetter,
    applyCloseBehavior,
    getCloseBehavior,
    isMacosWindowTranslucent,
    markMenuRendererReady,
    markLifecycleDialogRendererReady,
    respondLifecycleDialog,
    executeNativeMenuAction,
  });
  registerScheduledIpc({
    registrar,
    getHost,
    scheduledRunsBySession,
    isQuitting: dependencies.isQuitting,
    invoke: async (channel, args) => {
      const handler = ipcHandlers.get(channel);
      if (!handler) throw new Error("scheduled prompt handler unavailable");
      return handler(...args);
    },
  });
  registerWorkspaceIpc({
    registrar,
    getMainWindow,
    getHost,
    getSidecar,
    dataDir,
    isDevelopmentBuild,
    plugins,
    browserHost,
    clipboardHistory,
    recordPastedClipboardFiles,
    currentWorkspacePath,
    setCurrentWorkspacePath,
    withGitBranch,
    stripWinLongPrefix,
  });

  registerAgentExtensionIpc({
    handle,
    bridge: agentExtensions,
    window: getMainWindow,
    dialogs: dialog,
    getLocale: getUpdaterLocale,
    getNpmPath: () => readNpmPath(dataDir),
    setNpmPath: (path) => writeNpmPath(dataDir, path),
    importRoot: join(dataDir, "plugins", "imported"),
    loadDevPlugin: async (path) => {
      const currentHost = getHost();
      if (!currentHost) throw new Error("host unavailable");
      const loaded = await currentHost.call<{ plugin: any }>("plugins.loadDev", { path });
      await plugins.loadFromPath(path, loaded.plugin?.permissions ?? [], { development: true });
      if (loaded.plugin?.id) plugins.watchDevPlugin(loaded.plugin.id);
      sendToRenderer(IPC.event.pluginChanged, { reason: "importExtension", pluginId: loaded.plugin?.id });
      return loaded;
    },
    runCommand: async (input) => {
      const currentSidecar = getSidecar();
      if (!currentSidecar) throw new Error("agent sidecar unavailable");
      return currentSidecar.call<{ handled: boolean }>("extensions.command.run", input);
    },
  });
  registerAgentIpc({
    registrar,
    getHost,
    getSidecar,
    getAgentHostBridge,
    cancelSessionTools: (sessionId: string, reason?: string) => {
      plugins.cancelSessionTools(sessionId, reason);
      userMcp.cancelSessionCalls(sessionId);
    },
    logger,
    agentExtensions,
    persistenceOutbox,
    dataDir,
    activeTurns,
    completionNoticeTurns,
    recordTurnStart,
    observePersistedUserMessage: dependencies.observePersistedUserMessage,
    scheduledRunsBySession,
    isTurnDispatchable,
    activeTurnUsages,
    approvedExecutionIdsBySession,
    claimedExecutionSessions,
    resolveAgentRuntimeLaunch,
    childSessions,
    acquireSessionOperation,
    finishTurn,
    lockAbortReason,
    finishApprovedExecution,
    dispatchApprovedPlan,
    dispatchExecutionForProposal,
    emitAgentEvent,
    setNotificationViewingSessionId,
    optionalWorkspaceRoot,
    composerCommandService,
    loadComposerTemplatesCached,
    modeRuns: dependencies.modeServices.runs,
  });

  registerPluginIpc({
    registrar,
    getHost,
    plugins,
    agentExtensions,
    browserHost,
    pluginViews,
    pluginScopes,
    rememberPluginScopes,
    sendToRenderer,
    logger,
  });


  registerMcpIpc({
    registrar,
    getHost,
    userMcp,
    oauth: mcpOAuth,
    currentWorkspacePath,
    refreshUserMcp,
    describeError,
    sendToRenderer,
    searchMcpMarket,
  });


  registerSkillsIpc({
    modeCatalog: dependencies.modeServices.catalog,
    registrar,
    getHost,
    searchSkillMarket,
    fetchSkillMarketDocument,
    optionalWorkspaceRoot,
    activeUserSubagentDocuments,
    disabledBuiltinSubagents,
    disabledBuiltinSkills,
    stripWinLongPrefix,
    sendToRenderer,
    logger,
  });


  registerAgentImportIpc({
    registrar,
    getHost,
    sendToRenderer,
    refreshUserMcp,
    currentWorkspacePath,
  });

  registerPluginUiIpc({
    registrar,
    plugins,
    browserHost,
    pluginViews,
    pluginPanels,
    pluginActiveInProject,
    currentWorkspacePath,
    getUpdaterLocale,
    getPluginPanelTheme,
    setActivePluginSession,
    settleComposerSuggestion,
    dropPluginFile,
  });
  registerPluginLauncherIpc({
    registrar,
    getHost,
    getPluginLauncherWindow,
    plugins,
    localApps,
    getLocale: getUpdaterLocale,
    openPluginMarket,
  });
  registerSpeechIpc({ registrar, speech });

  if (voiceService) {
    registerVoiceIpc({ registrar, voiceService });
  }
  if (liveCallService && liveVoiceWidget) {
    registerLiveVoiceIpc({ registrar, service: liveCallService, getMainWindow, widget: liveVoiceWidget });
  }

  registerRemoteHostIpc({ registrar });

  registerMarketIpc({
    registrar,
    getHost,
    plugins,
    agentExtensions,
    optionalWorkspaceRoot,
    pluginActiveInProject,
    sendToRenderer,
  });


  registerDiagnosticsIpc({
    registrar,
    dataDir,
    stripWinLongPrefix,
    isDeveloperMode,
    getMainWindow,
  });

  registerStartupAnimationIpc({ registrar, dataDir, stripWinLongPrefix });
  const invokeInternal = async (channel: string, args: readonly unknown[] = []) => {
    const handler = ipcHandlers.get(channel);
    if (!handler) {
      throw Object.assign(new Error(`IPC channel is not available to external agents: ${channel}`), {
        errorCode: ErrorCodes.NOT_FOUND,
      });
    }
    return handler(...args);
  };

  // Non-loopback connections require the bundled Windows HTTPS edge.
  registerLanWebUiIpc({
    allowLan: process.platform === "win32" && process.arch === "x64" ? true : "loopback",
    registrar,
    dataDir,
    sendToRenderer,
    log: (level, message, data) => logger.app("runtime", level, message, data === undefined ? undefined : { data }),
    workspace: {
      availableAgents: () => availableAgents(dataDir),
      assistantLink: childSessions.link,
      childProject: childSessions.childProject,
      getHost,
      getBridge: () => getAgentHostBridge(),
      invoke: (channel, args) => invokeInternal(channel, args),
      pluginLoaded: id => Boolean(plugins.getLoaded(id)),
      skillReadable: async path => {
        try {
          const { stat, readFile } = await import("node:fs/promises");
          const info = await stat(path);
          return info.isFile() && info.size <= 1024 * 1024 && Boolean((await readFile(path, "utf8")).trim());
        } catch { return false; }
      },
      acquireSessionOperation,
      managedModels: dependencies.iagent && {
        providers: dependencies.iagent.providers,
        modelChoices: dependencies.iagent.modelChoices,
      },
      readCachedModels: async (providerId) => {
        const result: { models: ModelInfo[] } = await invokeInternal(IPC.invoke.providersListModels, [{ providerId, source: "cache" }]);
        return result.models;
      },
      channels: {
        sessionCreate: IPC.invoke.sessionCreate,
        sessionConfigure: IPC.invoke.sessionConfigure,
        sessionRename: IPC.invoke.sessionRename,
        projectGroupRename: IPC.invoke.projectGroupRename,
        agentAbort: IPC.invoke.agentAbort,
      },
      activeTurns,
    },
  });

  return invokeInternal;
}
