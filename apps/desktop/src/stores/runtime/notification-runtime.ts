import i18n from "i18next";
import { memberNames } from "@pi-desktop/shared";
import { api, type HostToast } from "../../lib/api";
import { playNotificationChime } from "../../lib/notification-sound";
import type { StoreGet } from "../slices/types";

export function showHostToast(get: StoreGet, toast: HostToast) {
  if ("message" in toast) return get().showToast(toast.message);
  if ("completedBoardEngine" in toast) {
    const sessionTitle = memberNames[toast.completedBoardEngine];
    const title = i18n.t("notifications.completedTitle", { sessionTitle });
    playNotificationChime();
    void api.showNativeNotification({
      id: crypto.randomUUID(), kind: "board", sessionId: "", title, body: i18n.t("board:title"),
    }).catch(() => ({ shown: false })).then(({ shown }) => {
      if (!shown) get().showToast(title, { variant: "success", corner: true, sound: false });
    });
    return;
  }
  const sessionId = toast.completedSessionId;
  const sessionTitle = get().sessions.find(session => session.id === sessionId)?.title || i18n.t("chat.untitledTask");
  get().showToast(i18n.t("notifications.completedTitle", { sessionTitle }), { sessionId, variant: "success" });
}

export type InteractivePromptNotifier = (
  sessionId: string,
  kind: "ask" | "permission" | "plan",
  payload?: { question?: string; toolName?: string },
) => void;

export function createInteractivePromptNotifier(
  get: StoreGet,
): InteractivePromptNotifier {
  return (sessionId, kind, payload) => {
    const session = get().sessions.find((item) => item.id === sessionId);
    const sessionTitle = session?.title || i18n.t("chat.untitledTask");
    let title = "";
    let body = "";
    if (kind === "ask") {
      // Session titles can contain generated/tool-call text; keep the native
      // banner title stable and let its body carry the actual question.
      title = i18n.t("notifications.askTitle");
      body = payload?.question?.trim() || i18n.t("notifications.askBodyFallback");
    } else if (kind === "permission") {
      title = i18n.t("notifications.permissionTitle", { sessionTitle });
      body = i18n.t("notifications.permissionBody", {
        toolName: payload?.toolName || "tool",
      });
    } else {
      title = i18n.t("notifications.planApprovalTitle", { sessionTitle });
      body = i18n.t("notifications.planApprovalBody");
    }
    playNotificationChime();
    const showPrompt = () => {
      get().showToast([title, body].join("\n"), {
        variant: kind === "ask" ? "info" : "warning",
        duration: 8_000,
        sound: false,
        sessionId,
      });
    };
    if (kind === "ask") showPrompt();
    void api
      .showNativeNotification({
        id: crypto.randomUUID(),
        sessionId,
        kind: "interactive",
        title,
        body,
      })
      .catch(() => ({ shown: false }))
      .then(({ shown }) => { if (!shown && kind !== "ask") showPrompt(); });
  };
}
