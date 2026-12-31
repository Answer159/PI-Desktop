import { useState } from "react";
import { IconSmartphone } from "../../components/icons";
import { LanDialog } from "./LanDialog";
import { ConnectionQr, CopyButton } from "./LanPairDialog";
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
  const [showPhone, setShowPhone] = useState(false);
  const connect = async () => {
    if (!cloud?.bound && !await run({ kind: "cloud", enabled: true })) return;
    setShowPhone(true);
  };
  return (
    <SettingsCard title={t("cloudTitle")} caption={t("cloudHelp")}>
      <SettingsRow title={t("phoneTitle")} detail={cloud?.bound ? (
        <span className="lan-status" role="status">
          <span className={cloud.online ? "settings-remote-host-pulse is-online" : "settings-remote-host-pulse"} aria-hidden="true" />
          {t(cloud.online ? "cloudOnline" : "cloudOffline")}
        </span>
      ) : t("phoneStart")}>
        {loadFailed ? <Button size="sm" onClick={refresh}>{t("retry")}</Button> : (
          <Button size="sm" disabled={busy || !cloud?.ready || (cloud.bound && !cloud.mobileUrl)} onClick={() => void connect()}>
            <IconSmartphone size={14} />{t(cloud?.bound ? "phoneScan" : "connectPhone")}
          </Button>
        )}
        {showPhone && cloud?.bound && cloud.mobileUrl && (
          <LanDialog id="phone-connect" title={t("phoneTitle")} description={t("phoneHelp")}
            icon={<IconSmartphone size={18} />} onClose={() => setShowPhone(false)}>
            <div className="lan-pair-scan">
              <ConnectionQr link={cloud.mobileUrl} label={t("phoneScan")} />
              <p role="status">{t(cloud.online ? "cloudOnline" : "cloudOffline")}</p>
              <CopyButton text={cloud.mobileUrl} />
            </div>
          </LanDialog>
        )}
      </SettingsRow>
      {error && <p className="lan-error" role="alert">{t(`lan:errors.${error}`, { defaultValue: t("lan:errors.FAILED") })}</p>}
      {cloud?.bound && (
        <SettingsRow title={t("cloudBind")} nested>
          <SettingsToggle checked label={t("cloudBind")} busy={busy} disabled={!cloud.ready || loadFailed}
            onChange={() => { setShowPhone(false); void run({ kind: "cloud", enabled: false }); }} />
        </SettingsRow>
      )}
      <SettingsRow title={t("cloudControl")} description={t("cloudControlHelp")}>
        <Button type="button" size="sm" disabled={remote.opening} onClick={() => void remote.open()}>
          {t("cloudOpen")}
        </Button>
      </SettingsRow>
    </SettingsCard>
  );
}
