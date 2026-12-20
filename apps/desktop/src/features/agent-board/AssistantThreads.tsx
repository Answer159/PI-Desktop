import { useTranslation } from "react-i18next";
import { memberNames } from "@pi-desktop/shared";
import { Button } from "../../components/ui";
import { useAppStore } from "../../stores/app-store";

export function AssistantThreads({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation("board");
  const sessions = useAppStore(s => s.sessions);
  const running = useAppStore(s => s.runningSessions);
  const permissions = useAppStore(s => s.pendingPermissions);
  const asks = useAppStore(s => s.pendingAsks);
  const select = useAppStore(s => s.selectSession);
  const parent = sessions.find(s => s.id === sessionId)?.assistantLink;
  if (parent) {
    return <div className="assistant-return">
      <Button type="button" variant="ghost" size="sm" onClick={() => void select(parent.parentId)}>
        ← {t("parent")}
      </Button>
      <strong>{memberNames[parent.agent]}</strong>
    </div>;
  }
  const rows = sessions.flatMap(session => {
    const link = session.assistantLink;
    if (!link || link.parentId !== sessionId) return [];
    const waiting = permissions[session.id]?.length || asks[session.id]?.length;
    const status = waiting ? "permission" : running[session.id] ? "running" : link.status;
    return [{ session, link, status }];
  });
  if (!rows.length) return null;
  const waiting = rows.some(row => row.status === "permission");
  const active = rows.filter(row => row.status === "running").length;
  return <details className="assistant-threads">
    <summary>
      {t("children", { count: rows.length })}
      <span role="status">{waiting ? t("permission") : active ? t("working", { count: active }) : ""}</span>
    </summary>
    <div>
      {rows.map(({ session, link, status }) =>
        <Button key={session.id} type="button" size="sm" variant="ghost" onClick={() => void select(session.id)}>
          <strong>{memberNames[link.agent]}</strong>
          <span>{session.title.replace(memberNames[link.agent] + " · ", "")}</span>
          <small>{t(status)}</small>
        </Button>)}
    </div>
  </details>;
}
