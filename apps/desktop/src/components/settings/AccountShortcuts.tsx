import type { OAuthVendor } from "@pi-desktop/shared";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow } from "../../features/settings/primitives";
import { api } from "../../lib/api";
import { useAppStore } from "../../stores/app-store";
import { Button } from "../ui";

const consoles = [
  ["Claude", "https://platform.claude.com/settings/keys"],
  ["Gemini", "https://aistudio.google.com/apikey"],
] as const;

export function AccountShortcuts({ vendors, onLogin, busy }: {
  vendors: OAuthVendor[] | null;
  onLogin: (vendor: OAuthVendor) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const showToast = useAppStore(state => state.showToast);
  const codex = vendors?.find(vendor => vendor.vendorId === "openai-codex" && vendor.isSubscription);

  return (
    <SettingsCard title={t("settings.iagent.accounts")}>
      {codex && (
        <SettingsRow title="Codex" detail={t("settings.iagent.codex")}>
          <Button disabled={busy} onClick={() => onLogin(codex)}>
            {t("settings.vendorSignInTo", { vendor: "ChatGPT" })}
          </Button>
        </SettingsRow>
      )}
      <SettingsRow title={t("settings.apiKey")} detail={t("settings.iagent.consoles")}>
        {consoles.map(([vendor, url]) => (
          <Button key={vendor} onClick={() => {
            void api.browserOpenExternal(url).catch(() =>
              showToast(t("settings.iagent.websiteError"), { variant: "error" }));
          }}>
            {vendor}
          </Button>
        ))}
      </SettingsRow>
    </SettingsCard>
  );
}
