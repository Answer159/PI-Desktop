import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { ExternalAgent, ExternalModel } from "@pi-desktop/shared";
import { AnchoredMenu } from "../../components/settings/AnchoredMenu";
import { TooltipButton } from "../../components/ui";
import { IconCheck, IconChevronDown } from "../../components/icons";
import { api } from "../../lib/api";
import { useAppStore } from "../../stores/app-store";
import { externalOptions, saveExternalOptions, subscribeAgent } from "./preference";

export function ExternalPicker({ engine, kind, disabled, closeOthers }: {
  engine: ExternalAgent;
  kind: "model" | "access";
  disabled: boolean;
  closeOthers: () => void;
}) {
  const { t } = useTranslation("board");
  const session = useAppStore(s => s.activeSessionId);
  const workspace = useAppStore(s => s.workspace?.path ?? "");
  const selected = useSyncExternalStore(subscribeAgent, () => externalOptions(engine, session, workspace));
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<ExternalModel[]>();
  const [failed, setFailed] = useState(false);
  const model = kind === "model";
  const value = model ? selected.model ?? "" : selected.access;
  const label = t(model ? "chooseModel" : "chooseAccess");
  const choices = model
    ? [{ id: "", label: t("defaultModel") }, ...(models ?? [])]
    : [{ id: "ask", label: t("ask") }, { id: "read-only", label: t("readOnly") }];
  const current = choices.find(item => item.id === value)?.label ?? value;
  useEffect(() => { setOpen(false); }, [engine, session, workspace, disabled]);
  useEffect(() => {
    if (!model || !open) return;
    let active = true;
    setFailed(false);
    api.agentModels(engine).then(rows => {
      if (active) { setModels(rows); setFailed(!rows.length); }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [engine, open, model]);
  return <AnchoredMenu
    className={model ? "composer-model external-picker" : "composer-permission"}
    open={open} onClose={() => setOpen(false)}
    menuClassName="composer-permission-menu external-options" role="menu"
    label={label} align={model ? "end" : "start"} side="top"
    trigger={ref => <TooltipButton
      ref={ref} type="button" className={`icon-btn mode-chip ${open ? "active" : ""}`}
      tooltip={model ? current : t(selected.access === "ask" ? "askHint" : "readHint")}
      ariaLabel={label + " · " + current} aria-haspopup="menu" aria-expanded={open}
      disabled={disabled} onClick={() => { closeOthers(); setOpen(!open); }}>
      <span className="text-sm external-picker-label">{current}</span><IconChevronDown size={12} />
    </TooltipButton>}>
    {choices.map(item => <button key={item.id} type="button" role="menuitemradio"
      aria-checked={value === item.id} disabled={disabled}
      className={`composer-plus-item ${value === item.id ? "active" : ""}`}
      onClick={() => {
        saveExternalOptions(engine, session, workspace, model
          ? { ...selected, model: item.id || undefined }
          : { ...selected, access: item.id === "read-only" ? "read-only" : "ask" });
        setOpen(false);
      }}>
      <span className="flex-1 text-left">{item.label}</span>
      {value === item.id && <IconCheck size={13} />}
    </button>)}
    {model && (failed || !models) && <small role="status">{t(failed ? "modelsFailed" : "loadingModels")}</small>}
  </AnchoredMenu>;
}
