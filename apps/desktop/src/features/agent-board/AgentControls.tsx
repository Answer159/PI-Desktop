import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { create } from "zustand";
import { useTranslation } from "react-i18next";
import { memberNames as labels, type AgentSetup, type AgentSetupAction, type ChatAgent } from "@pi-desktop/shared";
import { Button, OverlayBackdrop, portalOverlay } from "../../components/ui";
import { IconBot, IconCheck, IconChevronDown } from "../../components/icons";
import { useModalDialog } from "../../lib/use-modal-dialog";
import { useAppStore } from "../../stores/app-store";
import { sessionAllows } from "../../lib/remote-session-safety";
import { draftChoice, rememberAgent, savedAgent, selectDraftAgent, subscribeAgent } from "./preference";
import { api } from "../../lib/api";
import "./board.css";

const engines = ["codex", "claude"] as const;

const useSetup = create<{
  status?: AgentSetup; pending?: AgentSetupAction; failed?: AgentSetupAction["kind"]; checked?: number;
  perform(action: AgentSetupAction): Promise<void>;
}>((set, get) => ({
  async perform(action) {
    if (get().pending) return;
    set({ pending: action, failed: undefined });
    try {
      const status = await api.agentSetup(action);
      set({ status, checked: Date.now(), pending: undefined });
    } catch {
      set({ failed: action.kind, pending: undefined,
        ...(action.kind === "detect" ? { status: undefined, checked: undefined } : {}) });
    }
  },
}));

function useDetection() {
  const setup = useSetup();
  useEffect(() => {
    const refresh = () => {
      const { checked, perform } = useSetup.getState();
      if (!checked || Date.now() - checked > 60_000) void perform({ kind: "detect" });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  return setup;
}

export function useAssistantHints(current?: ChatAgent) {
  const { t } = useTranslation("board");
  const { status } = useDetection();
  return useMemo(() => {
    if (!current) return [];
    return (["pi", ...engines] as const)
      .filter(id => id !== current && (id === "pi" ||
        (status && !status[id].unavailable && status[id].source !== "absent" && status[id].auth !== "signedOut")))
      .map(name => ({ name, description: labels[name] + " · " + t("askForHelp"), helper: true }));
  }, [current, status, t]);
}

export function AgentSetupPanel() {
  const { t } = useTranslation("board");
  const { status, perform, pending, failed } = useDetection();
  return <section className="agent-setup" aria-label={t("manage")}>
    {engines.map(engine => {
      const state = status?.[engine];
      const absent = state?.source === "absent";
      return <div key={engine}>
        <strong>{labels[engine]}</strong>
        <span>{state ? t(state.source) : t(failed ? "unavailable" : "detect")}
          {state && !absent && " · " + t(state.unavailable ? "unavailable" : state.auth)}</span>
        {(absent || state?.unavailable || state?.source === "bundled") &&
          <Button type="button" disabled={!!pending} onClick={() => void perform({ kind: "install", engine })}>
            {t(state?.unavailable ? "repair" : "install")}
          </Button>}
        {state && !absent && !state.unavailable && <Button type="button" disabled={!!pending} onClick={() => void perform({ kind: "login", engine })}>
          {t(state.auth === "ready" ? "relogin" : "login")}
        </Button>}
      </div>;
    })}
    <Button type="button" variant="ghost" disabled={!!pending} onClick={() => void perform({ kind: "detect" })}>{t("refresh")}</Button>
    <small role="status">{pending ? t(pending.kind === "login" ? "authorize" : pending.kind === "install" ? "installing" : "detect")
      : failed ? t(failed === "detect" ? "detectFailed" : failed === "install" ? "installFailed" : "error") : t("setupHint")}</small>
  </section>;
}

function AssistantDialog({ agent, change, close }: {
  agent: ChatAgent; change(value: ChatAgent): void; close(): void;
}) {
  const { t } = useTranslation("board");
  const dialog = useRef<HTMLDivElement>(null);
  useModalDialog(dialog, { onClose: close });
  const { status, perform, pending, failed } = useDetection();
  return portalOverlay(
    <OverlayBackdrop className="overlay" onClick={close}>
      <div className="dialog assistant-dialog" ref={dialog} role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="assistant-title">
        <h2 id="assistant-title">{t("assistant")}</h2>
        {(["pi", ...engines] as const).map(id => {
          const health = id === "pi" ? undefined : status?.[id];
          const needsInstall = health?.source === "absent" || health?.unavailable;
          const login = health?.auth === "signedOut";
          return <div key={id} className="assistant-option" data-assistant={id}>
            <Button type="button" variant="ghost" aria-pressed={id === agent} disabled={id !== "pi" && (!health || needsInstall || login || !!pending)}
              onClick={() => { change(id); close(); }}>
              {labels[id]}
              {agent === id && <IconCheck size={15} aria-hidden />}
            </Button>
            {id === "pi" ? <small>{t("default")}</small> : needsInstall || login ?
              <Button type="button" size="sm" disabled={!!pending}
                onClick={() => void perform({ kind: needsInstall ? "install" : "login", engine: id })}>
                {t(health?.unavailable ? "repair" : needsInstall ? "install" : "login")}
              </Button> : <small>{health ? t(health.auth) : t(failed ? "unavailable" : "detect")}</small>}
          </div>;
        })}
        <p role="status">{pending ? t(pending.kind === "login" ? "authorize" : pending.kind === "install" ? "installing" : "detect")
          : failed ? t(failed === "detect" ? "detectFailed" : failed === "install" ? "installFailed" : "error") : t("delegateHint")}</p>
        {(failed || engines.some(id => status?.[id].unavailable)) &&
          <Button type="button" disabled={!!pending} onClick={() => void perform({ kind: "detect" })}>{t("refresh")}</Button>}
        <Button type="button" variant="ghost" onClick={close}>{t("close")}</Button>
      </div>
    </OverlayBackdrop>
  );
}

export function SessionAgents() {
  const { t } = useTranslation("board");
  const [open, setOpen] = useState(false);
  const id = useAppStore(state => state.activeSessionId);
  const session = useAppStore(state => state.sessions.find(item => item.id === id));
  const workspace = useAppStore(state => state.workspace?.path ?? "");
  const defaultMode = useAppStore(state => state.draftConfiguration?.mode ?? state.settings?.defaultMode ?? "agent");
  const busy = useAppStore(state => state.isRunning);
  const agent = useSyncExternalStore(subscribeAgent, () => id ? savedAgent(id) : draftChoice(workspace), () => "pi" as const);
  if (session?.assistantLink) return null;
  if ((session?.mode ?? defaultMode) !== "agent" || !sessionAllows(session, "canUseLocalTools") ||
      !sessionAllows(session, "canConfigureModel")) return null;
  return <>
    <Button type="button" size="sm" variant="ghost" className="session-assistant" aria-haspopup="dialog"
      aria-label={t("switchAssistant", { name: labels[agent] })} disabled={busy} onClick={() => setOpen(true)}>
      <IconBot size={15} aria-hidden />{labels[agent]}<IconChevronDown size={12} aria-hidden />
    </Button>
    {open && !busy && <AssistantDialog agent={agent} close={() => setOpen(false)}
      change={value => id ? rememberAgent(id, value) : selectDraftAgent(workspace, value)} />}
  </>;
}
