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
      {cloud?.bound && cloud.mobileUrl && (
        <SettingsRow title={t("phoneTitle")} description={t("phoneHelp")}>
          <Button size="sm" onClick={() => setShowPhone(true)}>
            <IconSmartphone size={14} />{t("phoneScan")}
          </Button>
          {showPhone && (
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
      )}
      {error && <p className="lan-error" role="alert">{t(`lan:errors.${error}`, { defaultValue: t("lan:errors.FAILED") })}</p>}
    </SettingsCard>
  );
}
