import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import { useAppStore } from "../../stores/app-store";

export function useRemoteComputers() {
  const { t } = useTranslation("lan");
  const [opening, setOpening] = useState(false);
  const open = async () => {
    setOpening(true);
    try {
      await api.remoteComputersOpen();
    } catch {
      useAppStore.getState().showToast(t("cloudOpenFailed"), { variant: "error" });
    } finally {
      setOpening(false);
    }
  };
  return { opening, open };
}
