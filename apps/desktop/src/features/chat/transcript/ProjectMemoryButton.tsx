import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SessionSummary } from "@pi-desktop/shared";
import { IconSparkles } from "../../../components/icons";
import { WorktreeDialogFrame } from "../../worktree/WorktreeDialogFrame";
import { Button, Checkbox, TooltipButton } from "../../../components/ui";
import { addMessageToProjectMemory, suggestProjectMemories } from "../../../lib/chat-project-memory";
import { sessionAllows } from "../../../lib/remote-session-safety";
import { useAppStore } from "../../../stores/app-store";

export function ProjectMemoryButton({ session, text, sourceId }: {
  session: SessionSummary | undefined;
  text: string;
  sourceId?: string;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const showToast = useAppStore((state) => state.showToast);
  const path = session?.projectPath;
  const suggestions = useMemo(() => sourceId ? suggestProjectMemories(text) : [], [sourceId, text]);
  const [selected, setSelected] = useState<string[] | null>(null);
  const close = useCallback(() => setSelected(null), []);
  if (!session || !path || !sessionAllows(session, "canUseLocalTools") || !text.trim()) return null;

  async function save(project: string, notes: string | string[], source?: string) {
    setSaving(true);
    try {
      const result = await addMessageToProjectMemory(project, notes, source);
      showToast(result === "saved" ? t("project.memorySaved") : t("project.memoryDuplicate"), { variant: "success" });
      close();
    } catch (error) {
      const tooLarge = error instanceof Error && error.message.includes("project memory exceeds");
      showToast(tooLarge ? t("project.memoryLimit") : t("project.memorySaveFailed"), { variant: "error" });
    } finally {
      setSaving(false);
    }
  }

  return <>
    <TooltipButton
      type="button"
      className="copy-btn icon"
      tooltip={saving ? t("project.memorySaving") : t("project.memoryAddMessage")}
      disabled={saving}
      onClick={() => void save(path, text)}
    >
      <IconSparkles size={13} />
    </TooltipButton>
    {suggestions.length > 0 && <Button size="sm" variant="ghost" disabled={saving}
      onClick={() => setSelected(suggestions)}>
      {t("desk.memory")} · {suggestions.length}
    </Button>}
    {selected && <WorktreeDialogFrame id="memory-suggestions" title={t("desk.memory")}
      subtitle={path} onClose={close} busy={saving}
      actions={<>
        <Button onClick={close} disabled={saving}>{t("desk.ignore")}</Button>
        <Button variant="primary" disabled={saving || !selected.length}
          onClick={() => void save(path, selected, (session.id + " / " + sourceId).slice(0, 100))}>{t("desk.save")}</Button>
      </>}>
      <p>{t("desk.memoryHint")}</p>
      {suggestions.map(note => <Checkbox key={note} label={note} checked={selected.includes(note)}
        disabled={saving} onChange={event => setSelected(event.target.checked
          ? [...selected, note] : selected.filter(item => item !== note))} />)}
    </WorktreeDialogFrame>}
  </>;
}
