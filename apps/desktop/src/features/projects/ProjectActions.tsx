import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Field, Input, Select, TooltipButton } from "../../components/ui";
import { IconPlay } from "../../components/icons";
import { api } from "../../lib/api";
import { useAppStore } from "../../stores/app-store";
import { WorktreeDialogFrame } from "../worktree/WorktreeDialogFrame";

const slots = ["start", "test", "build"] as const;
type Slot = typeof slots[number];

export function ProjectActions({ sessionId, project }: { sessionId: string; project: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<Slot>("start");
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const showToast = useAppStore(state => state.showToast);
  const close = useCallback(() => setOpen(false), []);
  const key = (action: Slot) => "pi.desktop.action." + action + ":" + project;
  function select(action: Slot) {
    setSlot(action);
    try {
      setCommand(localStorage.getItem(key(action)) ?? "");
    } catch {
      setCommand("");
      showToast(t("desk.storageFailed"), { variant: "error" });
    }
  }
  async function run() {
    setBusy(true);
    close();
    try {
      await api.runProjectAction(sessionId, command);
      showToast(t("desk.started"), { variant: "success" });
    } catch {
      showToast(t("desk.failed"), { variant: "error" });
    } finally {
      setBusy(false);
    }
  }
  return <>
    <TooltipButton className="ct-icon-btn" tooltip={t("desk.actions")} disabled={busy}
      onClick={() => { select(slot); setOpen(true); }}><IconPlay size={15} /></TooltipButton>
    {open && <WorktreeDialogFrame id="project-actions" title={t("desk.actions")} subtitle={project}
      onClose={close} actions={<>
        <Button onClick={() => {
          try {
            if (command.trim()) localStorage.setItem(key(slot), command);
            else localStorage.removeItem(key(slot));
            close();
          } catch { showToast(t("desk.storageFailed"), { variant: "error" }); }
        }}>{t(command.trim() ? "desk.save" : "desk.remove")}</Button>
        <Button variant="primary" onClick={() => void run()} disabled={!command.trim() || busy}>{t("desk.run")}</Button>
      </>}>
      <Select value={slot} aria-label={t("desk.actions")} onChange={e => select(e.target.value as Slot)}>
        {slots.map(action => <option key={action} value={action}>{t(`desk.${action}`)}</option>)}
      </Select>
      <Field label={t("desk.command")}>
        <Input value={command} maxLength={1024} onChange={e => setCommand(e.target.value)} />
      </Field>
      <p>{t("desk.actionHint")}</p>
    </WorktreeDialogFrame>}
  </>;
}
