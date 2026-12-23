import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GitReviewTarget } from "@pi-desktop/shared";
import { api, completeReadOnly } from "../../lib/api";
import { parseFindings, reviewFollowUp, reviewInstructions, type Finding } from "../../lib/code-review";
import { useAppStore } from "../../stores/app-store";
import { WorktreeDialogFrame } from "../../features/worktree/WorktreeDialogFrame";
import { IconDiff } from "../icons";
import { Button, Checkbox, Input, Select, Textarea, TooltipButton } from "../ui";

export function CodeReview({ sessionId }: { sessionId: string }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<GitReviewTarget>("uncommitted");
  const [ref, setRef] = useState("");
  const [focus, setFocus] = useState("");
  const [diff, setDiff] = useState("");
  const [findings, setFindings] = useState<Finding[]>();
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const close = useCallback(() => {
    request.current?.abort();
    setBusy(false);
    setOpen(false);
  }, []);
  useEffect(() => {
    const show = (e: Event) => { e.preventDefault(); setOpen(true); };
    window.addEventListener("pi:review", show);
    return () => {
      request.current?.abort();
      window.removeEventListener("pi:review", show);
    };
  }, []);
  function reset() {
    setDiff("");
    setFindings(undefined);
    setSelected([]);
    setError("");
  }
  async function run() {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const current = await api.gitReviewDiff(sessionId, target, target === "uncommitted" ? undefined : ref.trim());
      if (controller.signal.aborted) return;
      if (!current.trim() || current.length > 90000) {
        reset();
        setError(t(current.trim() ? "desk.tooLarge" : "desk.empty"));
        return;
      }
      if (current !== diff) {
        reset();
        setDiff(current);
        if (diff) setError(t("desk.changed"));
        return;
      }
      if (findings) {
        const notes = selected.map(index => findings[index]).map(item => item.location + " " + item.issue);
        if (await useAppStore.getState().sendPrompt(reviewFollowUp(notes), undefined, sessionId)) {
          reset();
          close();
        } else setError(t("desk.sendFailed"));
        return;
      }
      const prompt = JSON.stringify({ language: i18n.language, focus, diff });
      if (prompt.length > 96 * 1024) {
        setError(t("desk.tooLarge"));
        return;
      }
      const reply = await completeReadOnly(sessionId, reviewInstructions, prompt, controller.signal);
      if (!controller.signal.aborted) setFindings(parseFindings(reply));
    } catch {
      if (!controller.signal.aborted) setError(t(!diff ? "desk.diffFailed" : findings ? "desk.sendFailed" : "desk.reviewFailed"));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <>
    <TooltipButton className="ct-icon-btn" tooltip={t("desk.review")} onClick={() => setOpen(true)}>
      <IconDiff size={15} />
    </TooltipButton>
    {open && <WorktreeDialogFrame id="code-review" title={t("desk.review")} subtitle={t("desk.privacy")} onClose={close}
      actions={<>
        {diff && <Button onClick={reset} disabled={busy}>{t("desk.reset")}</Button>}
        <Button onClick={close}>{t("common.close")}</Button>
        <Button variant="primary" disabled={busy || (target !== "uncommitted" && !ref.trim()) || (!!findings && !selected.length)}
          onClick={() => void run()}>
          {t(busy ? "desk.wait" : findings ? "desk.fix" : diff ? "desk.analyze" : "desk.preview")}
        </Button>
      </>}>
      <Select aria-label={t("desk.target")} value={target} disabled={busy}
        onChange={event => { reset(); setRef(""); setTarget(event.target.value as GitReviewTarget); }}>
        <option value="uncommitted">{t("desk.working")}</option>
        <option value="base">{t("desk.base")}</option>
        <option value="commit">{t("desk.commit")}</option>
      </Select>
      {target !== "uncommitted" && <Input aria-label={t("desk.ref")} value={ref} disabled={busy}
        placeholder={target === "base" ? "main" : "HEAD"} onChange={e => { reset(); setRef(e.target.value); }} />}
      {!findings && <Textarea aria-label={t("desk.focus")} placeholder={t("desk.focus")} rows={2}
        value={focus} maxLength={1200} disabled={busy} onChange={e => setFocus(e.target.value)} />}
      {diff && <details open={!findings}><summary>{t("desk.preview")}</summary>
        <pre className="worktree-setup-log">{diff}</pre></details>}
      {findings && !findings.length && <p role="status">{t("desk.none")}</p>}
      {!!findings?.length && <div className="worktree-file-list">
        {findings.map((item, i) => <Checkbox key={i} disabled={busy}
          label={<span><strong>P{item.priority} · {item.location}</strong> {item.issue}</span>}
          checked={selected.includes(i)} onChange={event => setSelected(event.target.checked
            ? [...selected, i] : selected.filter(n => n !== i))} />)}
      </div>}
      {error && <p role="alert">{error}</p>}
    </WorktreeDialogFrame>}
  </>;
}
