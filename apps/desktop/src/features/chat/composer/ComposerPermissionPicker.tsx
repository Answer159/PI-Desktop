import type { Dispatch, SetStateAction } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { ChatAgent, PermissionMode, Mode } from "@pi-desktop/shared";
import { AnchoredMenu } from "../../../components/settings/AnchoredMenu";
import { TooltipButton } from "../../../components/ui";
import { IconCheck, IconChevronDown } from "../../../components/icons";
import { PERMISSION_MODE_I18N_KEYS } from "../../../lib/permission-mode-labels";

/** Controlled permission UI shared by conversations and task drafts. */
export function ComposerPermissionPicker({t, mode, composerPermissionMode, chatAgent,
  permissionOpen, setPermissionOpen, controlsBlocked, onCloseOtherMenus, onSelect,
}: {
  t: TFunction;
  mode: Mode;
  composerPermissionMode: Exclude<PermissionMode, "inherit">;
  chatAgent?: ChatAgent;
  permissionOpen: boolean;
  setPermissionOpen: Dispatch<SetStateAction<boolean>>;
  controlsBlocked: boolean;
  onCloseOtherMenus: () => void;
  onSelect: (mode: Exclude<PermissionMode, "inherit">) => void | Promise<void>;
}) {
  const { t: board } = useTranslation("board");
  const titles = { ask: "ask", "read-only": "readOnly", "accept-edits": "assist", auto: "automatic" } as const;
  const chatPermissions = !!chatAgent;
  const assistHint = chatAgent === "codex" ? "codexAssistHint" : chatAgent === "claude" ? "claudeAssistHint" : "piAssistHint";
  const hints = { ask: "askHint", "read-only": "readHint", "accept-edits": assistHint, auto: "automaticHint" } as const;
  return (
        <AnchoredMenu
          className="composer-permission"
          open={permissionOpen && mode !== "goal"}
          onClose={() => setPermissionOpen(false)}
          menuClassName={chatPermissions ? "composer-permission-menu chat-access-menu" : "composer-permission-menu"}
          label={t("chat.permissionMode")}
          role="menu"
          align="start"
          side="top"
          trigger={(ref) => (
            <TooltipButton
              ref={ref}
              type="button"
              className={`icon-btn mode-chip ${permissionOpen ? "active" : ""}`}
              tooltip={
                mode === "goal"
                  ? `${t("chat.permissionMode")} · ${t("goal.autoWarning")}`
                  : mode === "plan" && composerPermissionMode === "auto"
                    ? `${t("chat.permissionMode")} · ${t("plan.autoWarning")}`
                    : t("chat.permissionMode")
              }
              ariaLabel={
                mode === "goal"
                  ? `${t("chat.permissionMode")} · ${t("goal.autoWarning")}`
                  : mode === "plan" && composerPermissionMode === "auto"
                    ? `${t("chat.permissionMode")} · ${t("plan.autoWarning")}`
                    : t("chat.permissionMode")
              }
              aria-haspopup={mode === "goal" ? undefined : "menu"}
              aria-expanded={mode === "goal" ? false : permissionOpen}
              disabled={controlsBlocked || mode === "goal"}
              onClick={() => {
                onCloseOtherMenus();
                setPermissionOpen((open) => !open);
              }}
            >
              <span className="text-sm">
                {chatPermissions ? board(titles[composerPermissionMode]) : t(PERMISSION_MODE_I18N_KEYS[composerPermissionMode])}
              </span>
              <IconChevronDown size={12} />
            </TooltipButton>
          )}
        >
          {chatPermissions && <div className="px-3 py-2 text-xs text-text-secondary">
            {board("childPermissions")}
          </div>}
          {(chatPermissions ? ["ask", "read-only", "accept-edits", "auto"] as const : ["ask", "accept-edits", "auto"] as const).map((candidate) => (
            <button
              key={candidate}
              type="button"
              role="menuitemradio"
              aria-checked={composerPermissionMode === candidate}
              disabled={controlsBlocked}
              className={`composer-plus-item ${composerPermissionMode === candidate ? "active" : ""}`}
              onClick={async () => {
                setPermissionOpen(false);
                await onSelect(candidate);
              }}
            >
              <span className="flex-1 text-left">{chatPermissions ? <>
                {board(titles[candidate])}
                <small className="block whitespace-normal text-xs opacity-75">{board(hints[candidate])}</small>
              </> : <>{t(PERMISSION_MODE_I18N_KEYS[candidate])}</>}</span>
              {composerPermissionMode === candidate ? <IconCheck size={13} /> : null}
            </button>
          ))}
        </AnchoredMenu>
  );
}
