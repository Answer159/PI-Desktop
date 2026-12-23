import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { WorktreeDialogFrame } from "../../features/worktree/WorktreeDialogFrame";
import { reviewFollowUp } from "../../lib/code-review";
import { useAppStore } from "../../stores/app-store";
import { Button, Select, Textarea } from "../ui";

type Anchor = { key: string; location: string; excerpt: string };
type Comment = Anchor & { text: string };
const Comments = createContext<{
  items: Comment[];
  edit: (anchor: Anchor) => void;
} | null>(null);

export function ReviewLine({ anchor, number, side }: { anchor: Anchor; number: number; side: "old" | "new" }) {
  const { t } = useTranslation();
  const context = useContext(Comments);
  if (!context) return <span className="review-line-number">{number}</span>;
  const marked = context.items.some(note => note.key === anchor.key);
  const label = t(side === "old" ? "panel.review.oldLine" : "panel.review.newLine", { line: number });
  return <Button variant="ghost" className="review-line-number" data-side={side} aria-label={t("desk.comment") + " " + label + " " + anchor.location}
    title={t("desk.comment")} onClick={() => context.edit(anchor)}>{marked ? "● " : "+ "}{number}</Button>;
}

export function LineComments({ sessionId, children }: { sessionId: string; children: ReactNode }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<Comment[]>([]);
  const [draft, setDraft] = useState<Comment>();
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => setDraft(undefined), []);
  const edit = (anchor: Anchor) => {
    if (!busy) setDraft(items.find(item => item.key === anchor.key) ?? { ...anchor, text: "" });
  };
  const others = items.filter(item => item.key !== draft?.key);
  async function submit() {
    setBusy(true);
    const store = useAppStore.getState();
    try {
      const notes = items.map(item => item.location + "\n" + item.excerpt + "\n" + item.text);
      if (await store.sendPrompt(reviewFollowUp(notes), undefined, sessionId)) setItems([]);
      else store.showToast(t("desk.sendFailed"), { variant: "error" });
    } catch {
      store.showToast(t("desk.sendFailed"), { variant: "error" });
    } finally {
      setBusy(false);
    }
  }
  return <Comments.Provider value={{ items, edit }}>
    {!!items.length && <div className="review-history-selector">
      <Select aria-label={t("desk.comment")} value="" disabled={busy} onChange={e => edit(items[Number(e.target.value)])}>
        <option value="" disabled>{t("desk.comment")}</option>
        {items.map((item, i) => <option key={item.key} value={i}>{item.location} · {item.text.slice(0, 80)}</option>)}
      </Select>
      <Button size="sm" variant="primary" disabled={busy} onClick={() => void submit()}>{t("desk.sendNotes")} ({items.length})</Button>
    </div>}
    {children}
    {draft && <WorktreeDialogFrame id="review-line" title={t("desk.comment")} subtitle={draft.location} onClose={close}
      actions={<>
        {others.length !== items.length && <Button onClick={() => { setItems(others); close(); }}>{t("desk.remove")}</Button>}
        <Button variant="primary" disabled={!draft.text.trim() || others.length >= 20}
          onClick={() => { setItems([...others, draft]); close(); }}>{t("desk.save")}</Button>
      </>}>
      <pre className="worktree-setup-log">{draft.excerpt}</pre>
      <Textarea rows={4} maxLength={1200} value={draft.text} aria-label={t("desk.comment")}
        onChange={event => setDraft({ ...draft, text: event.target.value })} />
      {others.length >= 20 && <p role="alert">{t("desk.maxNotes")}</p>}
    </WorktreeDialogFrame>}
  </Comments.Provider>;
}
