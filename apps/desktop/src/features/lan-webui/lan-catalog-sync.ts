import type { LanCatalogChangedEvent, LanOrganizationPatch } from "@pi-desktop/shared";
import { api } from "../../lib/api";
import { normalizeProjectPath } from "../../lib/sidebar-session-groups";
import { projectWorkspaceFromPath, saveSidebarPreferences } from "../../lib/sidebar-preferences";
import { preferencesFromState, upsertWorkspace, withProjectDisplayName } from "../../stores/helpers/store-helpers";
import { useAppStore } from "../../stores/app-store";

/**
 * Apply one organization edit made from a paired browser through the same
 * store actions the sidebar uses. Never selects or navigates.
 */
export function applyLanOrganizationPatch(entry: LanOrganizationPatch): void {
  const store = useAppStore.getState();
  if (entry.kind === "project") {
    const { name, pinned, archived } = entry.patch;
    if (name !== undefined) store.renameProject(entry.key, name);
    if (pinned !== undefined) store.toggleProjectPinned(entry.key, pinned);
    if (archived === true) store.archiveProject(entry.key);
    if (archived === false) store.restoreProject(entry.key);
    return;
  }
  const { pinned, archived, manualTitle } = entry.patch;
  if (pinned !== undefined && (store.sessionMeta[entry.key]?.pinned === true) !== pinned) {
    store.toggleSessionPinned(entry.key);
  }
  if (archived === true) store.archiveSession(entry.key);
  if (archived === false) store.restoreSession(entry.key);
  if (manualTitle !== undefined) {
    useAppStore.setState((state) => ({
      sessionMeta: {
        ...state.sessionMeta,
        [entry.key]: { ...(state.sessionMeta[entry.key] ?? {}), manualTitle },
      },
    }));
    saveSidebarPreferences(preferencesFromState(useAppStore.getState()));
  }
}

/** Retain just the newly created local tab. Refreshes must never reopen closed tabs or switch the active draft. */
export function retainBrowserProject(sessionId: string): void {
  const state = useAppStore.getState();
  const session = state.sessions.find(item => item.id === sessionId);
  const path = normalizeProjectPath(session?.projectPath);
  if (!path || !session || session.source === "remote" || state.sessionMeta[session.id]?.archived ||
      state.projectMeta[path]?.archived || state.openProjectPaths.some(p => normalizeProjectPath(p) === path)) return;
  const workspace = withProjectDisplayName(projectWorkspaceFromPath(path), state.projectMeta);
  useAppStore.setState({
    openProjectPaths: [...state.openProjectPaths, path],
    openProjects: upsertWorkspace(state.openProjects, workspace),
  });
  saveSidebarPreferences(preferencesFromState(useAppStore.getState()));
}

/** Subscribe the Desktop shell to browser organization edits. */
export function subscribeLanCatalogSync(): () => void {
  return api.onLanWebUiCatalogChanged((event: LanCatalogChangedEvent) => {
    for (const entry of event.patches ?? []) {
      try {
        applyLanOrganizationPatch(entry);
      } catch {
        // A malformed edit must not break the shell; Main keeps it pending.
      }
    }
    // The sidebar writes above are ordered before this acknowledgement.
    void api.lanWebUiAdmin({ kind: "ack", seq: event.seq }).catch(() => undefined);
    void useAppStore.getState().refreshSessions().catch(() => undefined);
  });
}
