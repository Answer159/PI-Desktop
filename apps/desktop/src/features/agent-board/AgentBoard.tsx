import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BoardAction, BoardEngine, BoardTask } from "@pi-desktop/shared";
import { Badge, Button, Checkbox, Input, OverlayBackdrop, TooltipButton, portalOverlay } from "../../components/ui";
import { SettingsMenuSelect } from "../../components/settings/SettingsMenuSelect";
import { IconActivity, IconBot, IconClose } from "../../components/icons";
import { api } from "../../lib/api";
import { useModalDialog } from "../../lib/use-modal-dialog";
import { sessionAwaitsDecision } from "../../lib/host-safety-layer";
import { listableSessions } from "../../lib/session-origin";
import { sessionArchived } from "../../lib/sidebar-session-groups";
import { sidebarSessionStatus } from "../../lib/sidebar-session-status";
import { useAppStore } from "../../stores/app-store";
import { AgentSetupPanel } from "./AgentControls";
import "./board.css";

const engines = { codex: "Codex", claude: "Claude Code" };
const lanes = ["permission", "running", "history"] as const;

export default function AgentBoard({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("board");
  const dialog = useRef<HTMLDivElement>(null);
  useModalDialog(dialog, { onClose });
  const sessions = useAppStore(s => s.sessions);
  const meta = useAppStore(s => s.sessionMeta);
  const running = useAppStore(s => s.runningSessions);
  const agents = useAppStore(s => s.agentStatuses);
  const outcomes = useAppStore(s => s.sessionOutcomes);
  const permissions = useAppStore(s => s.pendingPermissions);
  const asks = useAppStore(s => s.pendingAsks);
  const plans = useAppStore(s => s.planCheckpoints);
  const [tasks, setTasks] = useState<BoardTask[]>([]);
  const [engine, setEngine] = useState<BoardEngine>("codex");
  const [prompt, setPrompt] = useState("");
  const [editable, setEditable] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const live = tasks.filter(task => task.status === "running").length;
  const atLimit = live >= 4 || tasks.length >= 24;

  useEffect(() => {
    if (busy) return;
    const ticket = ++generation.current;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await api.agentBoard({ kind: "list" });
        if (ticket !== generation.current) return;
        setTasks(next);
        if (next.some(task => task.status === "running")) timer = setTimeout(refresh, 1000);
      } catch {
        if (ticket === generation.current) setError(true);
      }
    }
    void refresh();
    return () => { generation.current++; clearTimeout(timer); };
  }, [busy]);

  async function act(action: BoardAction) {
    if (busy) return;
    generation.current++;
    setBusy(true);
    setError(false);
    try {
      const next = await api.agentBoard(action);
      setTasks(next);
      if (action.kind === "start" && next.length > tasks.length) {
        setPrompt("");
        setEditable(false);
        setSearch("");
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const delegated = new Map<string, { count: number; waiting: boolean; busy: boolean }>();
  for (const session of sessions) {
    const link = session.assistantLink;
    if (!link) continue;
    const group = delegated.get(link.parentId) ?? { count: 0, waiting: false, busy: false };
    group.count++;
    group.waiting ||= !!permissions[session.id]?.length || !!asks[session.id]?.length;
    group.busy ||= !!running[session.id];
    delegated.set(link.parentId, group);
  }

  const cards: {
    id: string; title: string; engine: string; project: string; status: string; task?: BoardTask;
    children?: string;
  }[] = listableSessions(sessions).filter(s => !sessionArchived(s, meta[s.id])).map(s => {
    const activity = agents[s.id]?.activity;
    const children = delegated.get(s.id);
    return {
      children: activity?.phase === "waiting-subagents"
        ? [t("children", { count: activity.subagentCount }), ...(activity.agents ?? []).map(a => a.name)].join(" · ")
        : children ? t("children", { count: children.count }) : undefined,
      id: s.id, project: s.remoteWorkspaceLabel || s.projectPath || s.remoteHostLabel || "",
      title: s.title, engine: s.modelId ? "PI · " + s.modelId : "PI",
      status: sidebarSessionStatus({
        running: !!running[s.id] || !!children?.busy, selected: false, outcome: outcomes[s.id],
        hasPendingPermission: children?.waiting || sessionAwaitsDecision({
          activeSessionId: s.id, pendingPermissions: permissions, pendingAsks: asks, planCheckpoints: plans,
        }),
      }) ?? "idle",
    };
  });
  cards.unshift(...tasks.map(task => ({
    id: task.id, project: task.project, title: task.prompt, engine: engines[task.engine],
    status: task.status, task,
  })));
  const filter = search.trim().toLowerCase();
  const visible = cards.filter(c => [c.title, c.engine, c.project].some(value => value.toLowerCase().includes(filter)));

  return portalOverlay(
    <OverlayBackdrop className="overlay" onClick={onClose}>
      <div className="dialog agent-board" role="dialog" aria-modal="true" ref={dialog} tabIndex={-1} aria-labelledby="board-title">
        <header>
          <IconActivity size={18} aria-hidden />
          <h2 id="board-title">{t("title")}</h2>
          <Input aria-label={t("search")} placeholder={t("search")} value={search} onChange={e => setSearch(e.target.value)} />
          <TooltipButton type="button" className="icon-btn" tooltip={t("close")} ariaLabel={t("close")} onClick={onClose}>
            <IconClose size={16} />
          </TooltipButton>
        </header>
        <AgentSetupPanel />
        <p>{t("intro")}</p>
        <form onSubmit={event => {
          event.preventDefault();
          if (prompt.trim() && !atLimit) void act({ kind: "start", engine, prompt, editable });
        }}>
          <SettingsMenuSelect
            value={engine} label={t("engine")} disabled={busy}
            leading={<IconBot size={15} aria-hidden />}
            options={Object.entries(engines).map(([id, label]) => ({ id, label }))}
            onChange={id => { if (id === "codex" || id === "claude") setEngine(id); }}
          />
          <Input placeholder={t("prompt")} aria-label={t("prompt")} maxLength={16000} value={prompt}
            disabled={busy} onChange={e => setPrompt(e.target.value)} />
          <Checkbox label={t("editable")} checked={editable} disabled={busy} onChange={e => setEditable(e.target.checked)} />
          <Button variant="primary" type="submit" disabled={!prompt.trim() || busy || atLimit}>{t("start")}</Button>
        </form>
        {editable && <p role="status">{t("warning")}</p>}
        {atLimit && <p role="status">{t("limit")}</p>}
        {error && <p role="alert">{t("error")}</p>}
        <div className="board-lanes">
          {lanes.map(lane => {
            const group = visible.filter(({ status }) =>
              (status === "running" || status === "permission" ? status : "history") === lane);
            return <section key={lane} aria-label={t(lane)}>
              <h3>{t(lane)} <Badge>{group.length}</Badge></h3>
              {!group.length && <p>{t("empty")}</p>}
              {group.map(({ id, task, title, project, engine, status, children }) => (
                <article key={id}>
                  <div><strong>{engine}</strong><Badge tone={status === "permission" ? "warning" : status === "failed" ? "error" : status === "completed" ? "success" : "neutral"}>{t(status)}</Badge></div>
                  <small title={project}>{project}</small>
                  {children && <small title={children}>{children}</small>}
                  {task ? (
                    <>
                      <details>
                        <summary>{title}</summary>
                        <pre>{task.output || (status === "running" ? t("waiting") : "")}</pre>
                      </details>
                      {task.error && <p role="alert">{t(task.error)}</p>}
                      <div>
                        <small>{t(task.editable ? "editable" : "readOnly")}</small>
                        <Button size="sm" disabled={busy} onClick={() => void act({ kind: status === "running" ? "stop" : "remove", id })}>
                          {t(status === "running" ? "stop" : "remove")}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <Button variant="ghost" onClick={() => {
                      void useAppStore.getState().selectSession(id).then(onClose, () => setError(true));
                    }}>{title || id}</Button>
                  )}
                </article>
              ))}
            </section>;
          })}
        </div>
      </div>
    </OverlayBackdrop>
  );
}
