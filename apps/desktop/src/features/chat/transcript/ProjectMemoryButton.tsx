import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SessionSummary } from "@pi-desktop/shared";
import { IconSparkles } from "../../../components/icons";
import { TooltipButton } from "../../../components/ui";
import { addMessageToProjectMemory } from "../../../lib/chat-project-memory";
import { sessionAllows } from "../../../lib/remote-session-safety";
import { useAppStore } from "../../../stores/app-store";

export function ProjectMemoryButton({ session, text }: {
  session: SessionSummary | undefined;
  text: string;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const showToast = useAppStore((state) => state.showToast);
  const path = session?.projectPath;
  if (!path || !sessionAllows(session, "canUseLocalTools") || !text.trim()) return null;

  return (
    <TooltipButton
      type="button"
      className="copy-btn icon"
      tooltip={saving ? t("project.memorySaving") : t("project.memoryAddMessage")}
      disabled={saving}
      onClick={async () => {
        setSaving(true);
        try {
          const result = await addMessageToProjectMemory(path, text);
          showToast(result === "saved" ? t("project.memorySaved") : t("project.memoryDuplicate"), {
            variant: "success",
          });
        } catch (error) {
          const tooLarge = error instanceof Error && error.message.includes("project memory exceeds");
          showToast(tooLarge ? t("project.memoryLimit") : t("project.memorySaveFailed"), { variant: "error" });
        } finally {
          setSaving(false);
        }
      }}
    >
      <IconSparkles size={13} />
    </TooltipButton>
  );
}
