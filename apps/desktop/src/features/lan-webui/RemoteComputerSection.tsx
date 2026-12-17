import { useTranslation } from "react-i18next";
import { Button, SettingsToggle } from "../../components/ui";
import { SettingsCard, SettingsRow } from "../settings/primitives";
import { useRemoteComputers } from "./use-remote-computers";
import { useLanWebUiAdmin } from "./use-lan-webui-admin";

export function RemoteComputerSection() {
  const { t } = useTranslation("lan");
  const { view, busy, error, loadFailed, run, refresh } = useLanWebUiAdmin();
  const remote = useRemoteComputers();
  const cloud = view?.cloud;
  return (
    <SettingsCard title={t("cloudTitle")} caption={t("cloudHelp")}>
      <SettingsRow title={t("cloudControl")} description={t("cloudControlHelp")}>
        <Button type="button" size="sm" disabled={remote.opening} onClick={() => void remote.open()}>
          {t("cloudOpen")}
        </Button>
      </SettingsRow>
      <SettingsRow title={t("cloudBind")} detail={cloud?.bound ? t(cloud.online ? "cloudOnline" : "cloudOffline") : undefined}>
        {loadFailed ? <Button size="sm" onClick={refresh}>{t("retry")}</Button> : (
          <SettingsToggle checked={!!cloud?.bound} label={t("cloudBind")} busy={busy} disabled={!cloud?.ready}
            onChange={() => void run({ kind: "cloud", enabled: !cloud?.bound })} />
        )}
      </SettingsRow>
      {error && <p className="lan-error" role="alert">{t(`lan:errors.${error}`, { defaultValue: t("lan:errors.FAILED") })}</p>}
    </SettingsCard>
  );
}
