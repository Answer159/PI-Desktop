import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { MIXAI_REGISTRATION_URL, type IagentStatus, type MixaiLoginError } from "@pi-desktop/shared";
import { SettingsCard, SettingsRow } from "../../features/settings/primitives";
import { api } from "../../lib/api";
import { useAppStore } from "../../stores/app-store";
import { useMixaiStatus } from "./useMixaiStatus";
import { useModalDialog } from "../../lib/use-modal-dialog";
import { IconUser } from "../icons";
import { NewApiWebsite } from "./NewApiWebsite";
import { Button, Field, Input, OverlayBackdrop, PasswordInput, portalOverlay } from "../ui";

const loginErrorLabel: Record<MixaiLoginError, string> = {
  credentials: "loginCredentials", network: "loginNetwork", verification: "loginVerification",
  challenge: "loginChallenge", protocol: "loginProtocol",
};

export function MixaiHomeAccount() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { status, setStatus, unavailable } = useMixaiStatus();
  const email = status?.sync !== "expired" && status?.account?.email;
  const label = email ? `MixAI · ${email}` : t("settings.iagent.connect");
  return (
    <>
      <Button variant="ghost" className="no-drag w-full min-w-0 shrink-0 justify-start"
        data-nav="mixai" aria-haspopup="dialog" aria-expanded={open} title={label}
        onClick={() => setOpen(true)}>
        <IconUser size={16} aria-hidden />
        <span className="truncate">{label}</span>
      </Button>
      {open && <AccountDialog status={status} setStatus={setStatus}
        unavailable={unavailable} onClose={() => setOpen(false)} />}
    </>
  );
}

function AccountDialog({ status, setStatus, unavailable, onClose }: {
  status?: IagentStatus;
  setStatus: (next: IagentStatus) => void;
  unavailable: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useModalDialog(dialog, { onClose: busy ? undefined : onClose });

  async function run(action: () => Promise<void>, errorKey: string) {
    setBusy(true);
    setError(undefined);
    try { await action(); }
    catch { setError(errorKey); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    void run(async () => {
      if (challenge) {
        const result = await api.iagentConfirm(challenge, code);
        if (result.loginError) {
          setError(loginErrorLabel[result.loginError]);
          if (result.loginError === "challenge") setChallenge(undefined);
        } else {
          setStatus(result);
          setChallenge(undefined);
        }
        setCode("");
      } else {
        const result = await api.iagentLogin(username, password);
        if (result.requiresTwoFactor) setChallenge(result.challengeId);
        else if (result.status.loginError) setError(loginErrorLabel[result.status.loginError]);
        else setStatus(result.status);
      }
    }, "loginError").finally(() => setPassword(""));
  }

  const connected = status && status.sync !== "expired" && status.account;
  const modelCount = status?.groups.reduce((total, group) => total + group.models, 0) ?? 0;
  const lastSync = status?.syncedAt && new Intl.DateTimeFormat(i18n.resolvedLanguage, { timeStyle: "short" }).format(status.syncedAt);
  return portalOverlay(
    <OverlayBackdrop className="overlay provider-dialog-overlay" onClick={busy ? undefined : onClose}>
      <div ref={dialog} className="dialog oauth-dialog" role="dialog" aria-modal="true"
        aria-label={t("settings.iagent.title")} tabIndex={-1}>
        <SettingsCard title={t("settings.iagent.title")} caption={t("settings.iagent.caption")}>
          <NewApiWebsite />
          {connected ? (
            <>
              <SettingsRow title={connected.email} detail={
                [status.sync === "stale" && modelCount ? t("settings.iagent.cached") : t(`settings.iagent.${status.sync}`), lastSync].filter(Boolean).join(" · ")
              }>
                <Button disabled={busy} onClick={() => void run(async () => setStatus(await api.iagentRefresh()), "accountError")}>
                  {t("settings.iagent.refresh")}
                </Button>
                <Button disabled={busy} onClick={() => void run(async () => {
                  setStatus(await api.iagentLogout());
                  useAppStore.setState({ settings: await api.getSettings() });
                }, "accountError")}>
                  {t("settings.iagent.disconnect")}
                </Button>
              </SettingsRow>
              <SettingsRow title={t("settings.iagent.chatModels")} detail={t("settings.iagent.catalogCount", { groups: status.groups.length, models: modelCount })}>
                {status.groups.length > 0 ? (
                  <details>
                    <summary>{t("settings.iagent.groups")}</summary>
                    <ul>{status.groups.map((group) => <li key={group.id}>{group.name} · {group.models}</li>)}</ul>
                  </details>
                ) : null}
              </SettingsRow>
            </>
          ) : (
            <form className="settings-stack p-4" onSubmit={submit}>
              {status?.sync === "expired" ? <p role="status">{t("settings.iagent.expired")}</p> : null}
              {challenge ? (
                <Field label={t("settings.iagent.code")}>
                  <Input value={code} onChange={(event) => setCode(event.target.value)} disabled={busy}
                    inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
                </Field>
              ) : (
                <>
                  <Field label={t("settings.iagent.email")}>
                    <Input value={username} onChange={(event) => setUsername(event.target.value)} disabled={busy}
                      autoComplete="username" maxLength={320} required />
                  </Field>
                  <Field label={t("settings.iagent.password")}>
                    <PasswordInput value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy}
                      autoComplete="current-password" required showLabel={t("settings.iagent.showPassword")}
                      hideLabel={t("settings.iagent.hidePassword")} />
                  </Field>
                </>
              )}
              <div className="flex gap-2">
                <Button type="submit" variant="primary" disabled={busy}>
                  {t(challenge ? "settings.iagent.verify" : "settings.iagent.connect")}
                </Button>
                {!challenge ? (
                  <Button type="button" disabled={busy}
                    onClick={() => void run(async () => { await api.browserOpenExternal(MIXAI_REGISTRATION_URL); }, "accountError")}>
                    {t("settings.iagent.register")}
                  </Button>
                ) : null}
                {challenge ? <Button type="button" disabled={busy} onClick={() => {
                  setChallenge(undefined);
                  setCode("");
                  setError(undefined);
                }}>{t("common.cancel")}</Button> : null}
              </div>
            </form>
          )}
          {(error || unavailable) && <p className="p-4" role="alert">{t(`settings.iagent.${error ?? "accountError"}`)}</p>}
        </SettingsCard>
        <div className="provider-dialog-actions">
          <Button disabled={busy} onClick={onClose}>{t("common.close")}</Button>
        </div>
      </div>
    </OverlayBackdrop>
  );
}
