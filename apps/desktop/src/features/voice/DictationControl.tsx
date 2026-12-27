import { useTranslation } from "react-i18next";
import { IconClose, IconMic, IconStop } from "../../components/icons";
import { AnchoredMenu } from "../../components/settings/AnchoredMenu";
import { Button, TooltipButton } from "../../components/ui";
import type { useVoiceInput } from "./useVoiceInput";
import "../../styles/voice.css";

export function DictationControl({ voice }: { voice: ReturnType<typeof useVoiceInput> }) {
  const { t } = useTranslation("dictation");
  const { phase, issue, cancel } = voice;
  if (voice.active) {
    const listening = phase === "listening";
    return (
      <div className="dictation-controls">
        <span role="status" className="sr-only">{t(phase, { seconds: voice.seconds })}</span>
        {listening ? (
          <TooltipButton type="button" className="icon-btn dictation-stop" tooltip={t("stop")}
            ariaLabel={t("stop")} onClick={() => void voice.stop()}>
            <IconStop size={13} className="voice-mic-active" aria-hidden="true" />
            <span aria-hidden="true">{Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, "0")}</span>
          </TooltipButton>
        ) : <span className="voice-spinner" title={t(phase)} />}
        <TooltipButton type="button" className="icon-btn icon-btn-square" tooltip={t("cancel")}
          ariaLabel={t("cancel")} onClick={cancel}>
          <IconClose size={14} aria-hidden="true" />
        </TooltipButton>
      </div>
    );
  }
  const downloading = phase === "downloading";
  const open = downloading || phase === "setup" || phase === "error";
  const download = phase === "setup" || issue === "downloadFailed";
  return (
    <AnchoredMenu open={open} onClose={cancel} label={t("start")} role="dialog" align="end" side="top"
      className="live-voice-control" menuClassName="live-voice-popup"
      trigger={ref => (
        <TooltipButton ref={ref} type="button" className="icon-btn icon-btn-square"
          tooltip={t("start")} ariaLabel={t("start")} aria-expanded={open}
          disabled={!voice.enabled} onClick={() => open ? cancel() : void voice.start()}>
          <IconMic size={16} aria-hidden="true" />
        </TooltipButton>
      )}>
      <div className="live-voice-preparation">
        <div className="live-voice-panel-heading">
          <strong>{t("setup")}</strong>
          <TooltipButton type="button" className="icon-btn icon-btn-square" tooltip={t("cancel")}
            ariaLabel={t("cancel")} onClick={cancel}>
            <IconClose size={15} aria-hidden="true" />
          </TooltipButton>
        </div>
        {downloading ? <p role="status">{t("downloading", { percent: voice.progress })}</p> : (
          <>
            <p className="live-voice-hint" role={phase === "error" ? "alert" : undefined}>
              {phase === "error" ? t(issue) : t("detail")}
            </p>
            <Button type="button" variant="primary" onClick={() => void voice.start(download)}>
              {t(phase === "error" ? "retry" : "download")}
            </Button>
          </>
        )}
      </div>
    </AnchoredMenu>
  );
}
