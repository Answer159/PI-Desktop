import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GitPanelAction, GitPanelState } from "@pi-desktop/shared";
import { WorktreeDialogFrame } from "../../features/worktree/WorktreeDialogFrame";
import { api } from "../../lib/api";
import { useAppStore } from "../../stores/app-store";
import { IconBranch } from "../icons";
import { Button, Input, Textarea, TooltipButton } from "../ui";

export function GitPanel() {
  const sessionId = useAppStore(state => state.activeSessionId);
  const remote = useAppStore(state => state.sessions.find(item => item.id === sessionId)?.remoteWorkspace);
  return sessionId && !remote && !sessionId.startsWith("remote:")
    ? <SessionGit key={sessionId} sessionId={sessionId} /> : null;
}

function SessionGit({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<GitPanelState>();
  const [message, setMessage] = useState("");
  const [base, setBase] = useState("main");
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState<{ action: GitPanelAction; prompt: string }>();
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const running = useRef(false);
  const close = useCallback(() => {
    if (running.current) return;
    setOpen(false);
    setPending(undefined);
    setState(undefined);
  }, []);
  useEffect(() => {
    if (!open) return;
    const refresh = () => {
      if (!pending && !running.current) void run();
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [open, pending, sessionId]);

  async function run(action?: GitPanelAction) {
    if (running.current || useAppStore.getState().activeSessionId !== sessionId) return;
    running.current = true;
    setBusy(true);
    setPending(undefined);
    setDone(false);
    setError("");
    try {
      const next = await api.gitPanel({ sessionId, action, version: action ? state?.version : undefined });
      setState(next);
      if (action?.kind === "commit") setMessage("");
      if (action?.kind === "pr") setTitle("");
      setDone(!!action);
    } catch (e) {
      setState(undefined);
      setError(t(e instanceof Error && e.message.includes("stale") ? "gitPanel.stale" :
        action?.kind === "push" || action?.kind === "pr" ? "gitPanel.remoteError" : "gitPanel.error"));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const disabled = busy || !!pending;
  const canPublish = !!state?.head && !!state.branch && !!state.origin;
  function controls(file: number, hunk?: number) {
    const change = state!.files[file];
    return <div className="flex items-center gap-2">
      <Button size="sm" disabled={disabled}
        onClick={() => void run({ kind: change.staged ? "unstage" : "stage", file, hunk })}>
        {t(change.staged ? "gitPanel.unstage" : "gitPanel.stage")}
      </Button>
      {!change.staged && !change.untracked && <Button size="sm" variant="ghost" disabled={disabled}
        onClick={() => setPending({
          action: { kind: "revert", file, hunk },
          prompt: [t("gitPanel.discard"), change.path, hunk !== undefined && change.hunks[hunk].split("\n")[0]].filter(Boolean).join(" "),
        })}>{t("gitPanel.revert")}</Button>}
    </div>;
  }

  return <>
    <TooltipButton className="ct-icon-btn" tooltip={t("gitPanel.title")} onClick={() => {
      setOpen(true);
      void run();
    }}><IconBranch size={15} /></TooltipButton>
    {open && <WorktreeDialogFrame id="git-panel" title={t("gitPanel.title")} busy={busy}
      subtitle={state && [state.branch, state.head.slice(0, 9)].filter(Boolean).join(" · ")} onClose={close}
      actions={pending ? <>
        <span role="alert" className="break-all">{pending.prompt}</span>
        <Button onClick={() => setPending(undefined)}>{t("gitPanel.cancel")}</Button>
        <Button variant="primary" onClick={() => void run(pending.action)}>{t("gitPanel.confirm")}</Button>
      </> : <>
        <Button disabled={busy} onClick={() => void run()}>{t("gitPanel.refresh")}</Button>
        <Button disabled={busy} onClick={close}>{t("gitPanel.close")}</Button>
      </>}>
      {error && <p role="alert">{error}</p>}
      {(busy || done) && <p role="status">{t(busy ? "gitPanel.loading" : "gitPanel.done")}</p>}
      {state && <>
        {!state.files.length && <p>{t("gitPanel.clean")}</p>}
        {[true, false].map(staged => state.files.some(f => f.staged === staged) && <section key={String(staged)}>
          <strong>{t(staged ? "gitPanel.staged" : "gitPanel.unstaged")}</strong>
          {state.files.map((file, index) => file.staged === staged && <details key={file.path}>
            <summary className="cursor-pointer break-all py-1">{file.untracked && t("gitPanel.untracked") + " · "}{file.path}</summary>
            {/^Binary files /m.test(file.header) ? <p>{t("gitPanel.binary")}</p> : <>
              {controls(index)}
              <pre className="worktree-setup-log">{file.header}</pre>
              {file.hunks.map((text, hunk) => <div key={hunk}>
                {file.hunks.length > 1 && !/^(?:old|new) mode /m.test(file.header) && controls(index, hunk)}
                <pre className="worktree-setup-log">{text}</pre>
              </div>)}
            </>}
          </details>)}
        </section>)}
        {state.files.some(f => f.staged) && <>
          <Textarea aria-label={t("gitPanel.message")} placeholder={t("gitPanel.message")}
            value={message} maxLength={10000} disabled={disabled} rows={2} onChange={e => setMessage(e.target.value)} />
          <Button variant="primary" disabled={disabled || !message.trim() || state.files.some(f => f.staged && /^Binary files /m.test(f.header))}
            onClick={() => void run({ kind: "commit", message })}>{t("gitPanel.commit")}</Button>
        </>}
        {canPublish && <>
          <Button disabled={disabled} onClick={() => setPending({ action: { kind: "push" },
            prompt: t("gitPanel.publish", { branch: state.branch, head: state.head.slice(0, 9), origin: state.origin }),
          })}>{t("gitPanel.push")}</Button>
          {/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/.test(state.origin) &&
            <details><summary className="cursor-pointer">{t("gitPanel.pr")}</summary>
              <Input disabled={disabled} aria-label={t("gitPanel.prTitle")} placeholder={t("gitPanel.prTitle")}
                value={title} maxLength={256} onChange={e => setTitle(e.target.value)} />
              <Input disabled={disabled} aria-label={t("gitPanel.base")} placeholder={t("gitPanel.base")}
                value={base} maxLength={240} onChange={e => setBase(e.target.value)} />
              <Button disabled={disabled || !title.trim() || !base.trim() || state.branch === base}
                onClick={() => setPending({ action: { kind: "pr", title, base },
                  prompt: t("gitPanel.create", { origin: state.origin, branch: state.branch, base }),
                })}>{t("gitPanel.pr")}</Button>
            </details>}
        </>}
      </>}
    </WorktreeDialogFrame>}
  </>;
}
