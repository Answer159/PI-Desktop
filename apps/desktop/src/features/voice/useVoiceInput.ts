import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { VoiceInputSettings } from "@pi-desktop/shared";
import { PortalVisibilityContext } from "../../lib/portal-visibility";
import { voiceIpc } from "./voice-ipc";

const modelId = "whisper-small-q5";
type Phase = "idle" | "setup" | "downloading" | "starting" | "listening" | "transcribing" | "error";
type Issue = "permission" | "busy" | "downloadFailed" | "failed" | "noSpeech";

export function useVoiceInput(options: {
  draftKey: string;
  enabled: boolean;
  preferences?: VoiceInputSettings;
  onTranscriptionComplete(text: string): void;
}) {
  const { i18n } = useTranslation();
  const visible = useContext(PortalVisibilityContext);
  const enabled = options.enabled && visible;
  const [phase, setPhase] = useState<Phase>("idle");
  const [issue, setIssue] = useState<Issue>("failed");
  const [progress, setProgress] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const complete = useRef(options.onTranscriptionComplete);
  complete.current = options.onTranscriptionComplete;
  const generation = useRef(0);
  const owner = useRef<"mic" | "download" | null>(null);
  const pending = useRef(false);

  const cancel = useCallback(() => {
    generation.current++;
    pending.current = false;
    if (owner.current) void voiceIpc.cancel().catch(() => {});
    owner.current = null;
    setPhase("idle");
  }, []);

  // A late model load, permission prompt or transcript belongs only to its draft.
  useLayoutEffect(() => cancel, [options.draftKey, enabled, cancel]);
  useEffect(() => {
    if (!enabled) return;
    const off = voiceIpc.onModelProgress(event => {
      if (owner.current === "download" && event.modelId === modelId) setProgress(Math.floor(event.progress * 100));
    });
    const stateOff = voiceIpc.onStateChanged(event => {
      if (owner.current !== "mic") return;
      const state = event as { phase: string; durationSeconds: number };
      if (state.phase === "listening") setSeconds(Math.floor(state.durationSeconds));
      if (state.phase === "idle" && !pending.current) cancel();
    });
    const hide = () => { if (document.hidden && owner.current !== "download" && (pending.current || owner.current)) cancel(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", cancel);
    return () => {
      off();
      stateOff();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", cancel);
    };
  }, [enabled, cancel]);

  const stop = useCallback(async () => {
    if (pending.current || owner.current !== "mic") return;
    pending.current = true;
    const ticket = generation.current;
    setPhase("transcribing");
    try {
      const { text } = await voiceIpc.stop();
      if (ticket !== generation.current) return;
      if (text.trim()) {
        complete.current(text.trim());
        setPhase("idle");
      } else {
        setIssue("noSpeech");
        setPhase("error");
      }
    } catch {
      if (ticket !== generation.current) return;
      setIssue("failed");
      setPhase("error");
    } finally {
      if (ticket === generation.current) {
        pending.current = false;
        owner.current = null;
      }
    }
  }, []);

  useEffect(() => {
    if (phase !== "listening") return;
    const limit = setTimeout(() => void stop(), 120_000);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => {
      clearTimeout(limit);
      window.removeEventListener("keydown", escape, true);
    };
  }, [phase, stop, cancel]);

  async function start(download = false) {
    if (!enabled || pending.current || owner.current) return;
    pending.current = true;
    const ticket = ++generation.current;
    setProgress(0);
    setSeconds(0);
    setPhase(download ? "downloading" : "starting");
    try {
      if (download) {
        owner.current = "download";
        await voiceIpc.downloadModel(modelId);
        // Never start a microphone automatically after a lengthy download.
        if (ticket === generation.current) {
          owner.current = null;
          setPhase("idle");
        }
        return;
      }
      const models = await voiceIpc.getModels();
      if (ticket !== generation.current) return;
      const ready = models.some(model => model.info.id === modelId && ["downloaded", "loaded"].includes(model.status));
      if (!ready) {
        setPhase("setup");
        return;
      }
      const granted = await voiceIpc.requestPermission();
      if (ticket !== generation.current) return;
      if (document.hidden) return cancel();
      if (!granted) {
        setIssue("permission");
        setPhase("error");
        return;
      }
      const locale = i18n.language;
      const prefs = options.preferences?.enabled ? options.preferences : undefined;
      const language = prefs?.languages?.[0] || locale.split("-")[0] || "en";
      owner.current = "mic";
      await voiceIpc.start({
        enabled: true, modelId, deviceId: prefs?.deviceId ?? null,
        languages: [language],
        chineseVariant: prefs?.chineseVariant ?? (locale === "zh-TW" ? "traditional-taiwan" : "simplified"),
      });
      if (ticket === generation.current) setPhase("listening");
    } catch (error) {
      if (ticket !== generation.current) return;
      owner.current = null;
      setIssue(download ? "downloadFailed" : error instanceof Error && error.message === "LIVE_MICROPHONE_BUSY" ? "busy" : "failed");
      setPhase("error");
    } finally {
      if (ticket === generation.current) pending.current = false;
    }
  }

  return {
    phase, enabled, start, stop, cancel, seconds, progress, issue,
    active: phase === "starting" || phase === "listening" || phase === "transcribing",
  };
}
