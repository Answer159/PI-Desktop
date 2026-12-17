import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MIXAI_ORIGIN } from "@pi-desktop/shared";
import { api } from "../../lib/api";
import { SettingsRow } from "../../features/settings/primitives";
import { Button } from "../ui";

export function NewApiWebsite() {
  const { t } = useTranslation();
  const [error, setError] = useState(false);

  return (
    <SettingsRow title={t("settings.iagent.website")}>
      {error && <span role="alert">{t("settings.iagent.websiteError")}</span>}
      <Button type="button" onClick={() => {
        setError(false);
        void api.browserOpenExternal(`${MIXAI_ORIGIN}/keys`).catch(() => setError(true));
      }}>{t("settings.iagent.openWebsite")}</Button>
    </SettingsRow>
  );
}
