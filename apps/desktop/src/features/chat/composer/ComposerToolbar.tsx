import { useRef, type Dispatch, type SetStateAction } from "react";
import type { TFunction } from "i18next";
import {
  keybindingDisplayParts,
  type Mode,
  type PermissionMode,
  type ShortcutPlatform,
  type SessionThinkingLevel,
  type PluginComposerTransformMeta,
} from "@pi-desktop/shared";
import { type AppState, useAppStore } from "../../../stores/app-store";
import type { ChatAgent } from "@pi-desktop/shared";
import { externalOptions, saveExternalOptions } from "../../agent-board/preference";
import { ExternalPicker } from "../../agent-board/ExternalPicker";
import { ComposerModePicker } from "./ComposerModePicker";
import { modeErrorMessage } from "../../modes/mode-run-model";
import { ComposerPermissionPicker } from "./ComposerPermissionPicker";
import { ContextUsageInspector } from "../../../components/ContextUsageInspector";
import { ComposerControlSlots } from "./ComposerControlSlots";
import { TooltipButton } from "../../../components/ui";
import {
  IconArrowUp,
  IconFileText,
  IconPlus,
  IconSparkles,
  IconStop,
  IconUndo2,
} from "../../../components/icons";
import { DictationControl } from "../../voice/DictationControl";
import type { useVoiceInput } from "../../voice/useVoiceInput";
import { LiveVoiceControls } from "../../voice/live/LiveVoiceControls";
import { ComputerUseIndicator } from "../../computer-use/ComputerUseIndicator";
import { ComposerModelPicker } from "./ComposerModelPicker";
import type { useComposerModelMenu } from "./hooks/useComposerModelMenu";

type ModelMenuController = ReturnType<typeof useComposerModelMenu>;
type ContextUsage = Parameters<typeof ContextUsageInspector>[0];

export type ComposerToolbarProps = {
  t: TFunction;
  dictation: ReturnType<typeof useVoiceInput>;
  mode: Mode;
  chatAgent?: ChatAgent;
  childSession?: boolean;
  planningLive: boolean;
  providerId?: string;
  modelId?: string;
  thinkingLevel: SessionThinkingLevel;
  composerPermissionMode: Exclude<PermissionMode, "inherit">;
  modeOpen: boolean;
  setModeOpen: Dispatch<SetStateAction<boolean>>;
  permissionOpen: boolean;
  setPermissionOpen: Dispatch<SetStateAction<boolean>>;
  controlsBlocked: boolean;
  localToolsAllowed?: boolean;
  attachmentsAllowed?: boolean;
  stopAllowed?: boolean;
  pasting: boolean;
  importDocument: (file: File) => Promise<void>;
  pickAndAttach: () => Promise<void>;
  configureActiveSession: AppState["configureActiveSession"];
  showToast: AppState["showToast"];
  modelMenu: ModelMenuController;
  modelLabel: string;
  thinkingLabel: string;
  /** The selected model asks for OpenAI's priority tier (ADR 0334). */
  modelFastMode?: boolean;
  contextUsage: ContextUsage | null;
  value: string;
  modelReady: boolean;
  revisingPlan?: boolean;
  sendBlocked: boolean;
  composerTransforms: PluginComposerTransformMeta[];
  activeTransformKey: string | null;
  undoTransform: PluginComposerTransformMeta | null;
  runComposerTransform: (transform: PluginComposerTransformMeta) => Promise<void>;
  undoComposerTransform: () => void;
  runActive: boolean;
  hasDraftContent: boolean;
  abort: AppState["abort"];
  submit: () => Promise<void>;
  workSessionId?: string;
  workSessionLabel?: string;
};

/** Composer controls: mode, permission, model, plugin actions, and send/stop. */
export function ComposerToolbar({
  dictation,
  t,
  mode,
  chatAgent,
  childSession,
  planningLive,
  providerId,
  modelId,
  thinkingLevel,
  composerPermissionMode,
  modeOpen,
  setModeOpen,
  permissionOpen,
  setPermissionOpen,
  controlsBlocked,
  localToolsAllowed = true,
  attachmentsAllowed = true,
  stopAllowed = true,
  pasting,
  importDocument,
  pickAndAttach,
  configureActiveSession,
  showToast,
  modelMenu,
  modelLabel,
  thinkingLabel,
  modelFastMode = false,
  contextUsage,
  value,
  modelReady,
  revisingPlan,
  sendBlocked,
  composerTransforms,
  activeTransformKey,
  undoTransform,
  runComposerTransform,
  undoComposerTransform,
  runActive,
  hasDraftContent,
  abort,
  submit,
  workSessionId,
}: ComposerToolbarProps) {
  const documentPicker = useRef<HTMLInputElement>(null);
  const platform = (window.piDesktop?.platform ?? "darwin") as ShortcutPlatform;
  const steeringShortcut = keybindingDisplayParts("Alt+Enter", platform).join("+");
  return (
    <div className="composer-toolbar">
      <div className="composer-left">
        <div className="composer-plus">
          <TooltipButton
            type="button"
            className="icon-btn icon-btn-square"
            tooltip={t("chat.addFiles")}
            ariaLabel={t("chat.addFiles")}
            disabled={controlsBlocked || pasting || !attachmentsAllowed}
            onClick={() => {
              setPermissionOpen(false);
              void pickAndAttach();
            }}
          >
            <IconPlus size={15} aria-hidden="true" />
          </TooltipButton>
        </div>
        {localToolsAllowed && attachmentsAllowed && (
          <>
            <input
              type="file" hidden accept=".docx,.xlsx" ref={documentPicker}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void importDocument(file);
              }}
            />
            <TooltipButton
              type="button"
              className="icon-btn icon-btn-square"
              tooltip={t("chat.importDocument")}
              ariaLabel={t("chat.importDocument")}
              disabled={controlsBlocked || pasting}
              onClick={() => {
                setPermissionOpen(false);
                documentPicker.current?.click();
              }}
            >
              <IconFileText size={15} aria-hidden="true" />
            </TooltipButton>
          </>
        )}
        {localToolsAllowed ? <LiveVoiceControls t={t} workSessionId={workSessionId} /> : null}
        {localToolsAllowed ? (
          <ComputerUseIndicator sessionId={workSessionId ?? null} abort={abort} />
        ) : null}
        {!childSession && <ComposerModePicker
          t={t}
          mode={mode}
          planningLive={planningLive}
          open={modeOpen}
          setOpen={setModeOpen}
          controlsBlocked={controlsBlocked}
          onCloseOtherMenus={() => {
            modelMenu.setOpen(false);
            setPermissionOpen(false);
          }}
          onSelect={async (next) => {
            try {
              await configureActiveSession({
                mode: next,
                providerId,
                modelId,
                thinkingLevel,
              });
            } catch (error) {
              // MODE_RUN_ACTIVE / MODE_NOT_FOUND are named, not shown raw.
              showToast(modeErrorMessage(t, error), {
                variant: "error",
              });
            }
          }}
        />}
        <ComposerPermissionPicker t={t} mode={mode} chatAgent={chatAgent}
          composerPermissionMode={composerPermissionMode}
          permissionOpen={permissionOpen} setPermissionOpen={setPermissionOpen}
          controlsBlocked={controlsBlocked || (!!chatAgent && runActive)}
          onCloseOtherMenus={() => {
            modelMenu.setOpen(false);
            setModeOpen(false);
          }}
          onSelect={async (candidate) => {
                try {
                  const { activeSessionId, workspace } = useAppStore.getState();
                  await configureActiveSession({
                    mode,
                    providerId,
                    modelId,
                    thinkingLevel,
                    permissionMode: candidate,
                  });
                  // A pre-0.24.19 per-assistant read-only preference remains
                  // a ceiling until the user changes access for this assistant.
                  if (chatAgent && chatAgent !== "pi") {
                    const root = workspace?.path ?? "";
                    const old = externalOptions(chatAgent, activeSessionId, root);
                    if (old.access === "read-only") saveExternalOptions(chatAgent, activeSessionId, root, { ...old, access: "ask" });
                  }
                } catch (error) {
                  showToast(error instanceof Error ? error.message : String(error), {
                    variant: "error",
                  });
                }
          }} />
        {localToolsAllowed ? <ComposerControlSlots side="left" /> : null}
      </div>

      <div className="composer-right">
        {localToolsAllowed ? <ComposerControlSlots side="right" /> : null}
        {contextUsage ? <ContextUsageInspector {...contextUsage} /> : null}
        {chatAgent && chatAgent !== "pi" && <ExternalPicker key={chatAgent} engine={chatAgent}
          disabled={controlsBlocked || runActive} closeOthers={() => {
            setModeOpen(false);
            setPermissionOpen(false);
            modelMenu.setOpen(false);
          }} />}
        {(!chatAgent || chatAgent === "pi") && <ComposerModelPicker
          t={t}
          controller={modelMenu}
          modelLabel={modelLabel}
          thinkingLabel={thinkingLabel}
          fastMode={modelFastMode}
          thinkingLevel={thinkingLevel}
          selectedProviderId={providerId}
          selectedModelId={modelId}
          controlsBlocked={controlsBlocked}
          onCloseOtherMenus={() => setPermissionOpen(false)}
          onOpenModelSettings={() => useAppStore.getState().setSettingsTab("agent")}
        />}
        {composerTransforms.map((transform) => {
          const key = `${transform.pluginId}/${transform.id}`;
          const isActive = activeTransformKey === key;
          return (
          <TooltipButton
            key={key}
            type="button"
            className={`icon-btn icon-btn-square composer-plugin-transform-btn${isActive ? " is-loading" : ""}`}
            tooltip={transform.title}
            ariaLabel={transform.title}
            aria-busy={isActive}
            disabled={
              !value.trim() ||
              value.trim().startsWith("/") ||
              controlsBlocked ||
              sendBlocked ||
              pasting ||
              activeTransformKey !== null
            }
            onClick={() => void runComposerTransform(transform)}
          >
            {isActive ? <span className="tool-spinner" aria-hidden="true" /> : <IconSparkles size={15} aria-hidden="true" />}
          </TooltipButton>
          );
        })}
        {undoTransform ? (
          <TooltipButton
            type="button"
            className="icon-btn icon-btn-square composer-plugin-transform-undo"
            tooltip={undoTransform.undoTitle}
            ariaLabel={undoTransform.undoTitle}
            disabled={controlsBlocked}
            onClick={undoComposerTransform}
          >
            <IconUndo2 size={15} aria-hidden="true" />
          </TooltipButton>
        ) : null}
        {localToolsAllowed && <DictationControl voice={dictation} />}
        {runActive && !hasDraftContent ? (
          <TooltipButton
            type="button"
            className="stop-btn"
            tooltip={t("chat.stopGenerating")}
            ariaLabel={t("chat.stopGenerating")}
            disabled={!stopAllowed}
            onClick={() => void abort().catch((error) => {
              showToast(error instanceof Error ? error.message : String(error), { variant: "error" });
            })}
          >
            <IconStop size={14} />
          </TooltipButton>
        ) : revisingPlan ? (
          <TooltipButton
            type="button"
            className="btn btn-primary composer-plan-revision"
            tooltip={t("plan.sendRevision")}
            data-testid="send-plan-revision"
            disabled={!hasDraftContent || sendBlocked || !modelReady}
            onClick={() => void submit()}
          >
            <span>{t("plan.sendRevision")}</span>
            <IconArrowUp size={16} aria-hidden="true" />
          </TooltipButton>
        ) : (
          <TooltipButton
            type="button"
            className="send-btn"
            ariaLabel={modelReady ? t("chat.send") : t("settings.addProvider")}
            tooltip={
              runActive && chatAgent !== "codex"
                ? t("chat.sendWhileRunning", { shortcut: steeringShortcut })
                : modelReady
                  ? t("chat.send")
                  : t("settings.addProvider")
            }
            disabled={
              !hasDraftContent ||
              sendBlocked ||
              (!modelReady && !value.trim().startsWith("/"))
            }
            onClick={() => void submit()}
          >
            <IconArrowUp size={15} />
          </TooltipButton>
        )}
      </div>
    </div>
  );
}
