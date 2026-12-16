import { useEffect, useState } from "react";
import type { SessionUsageCost } from "@pi-desktop/shared";
import { api } from "../../../lib/api";

export type SessionUsageCostState =
  | { status: "loading"; data?: undefined }
  | { status: "error"; data?: undefined }
  | { status: "ready"; data: SessionUsageCost };

type Loaded = { sessionId: string; key: string; state: SessionUsageCostState };

/**
 * Reads the host's whole-session cost rollup while `enabled`. The renderer
 * holds only a window of the transcript, so summing loaded messages would
 * undercount long sessions. `refreshKey` changes whenever a request may have
 * been billed; the previous figure stays visible until the refresh lands so
 * the value does not flicker during a run. Results for an older session or
 * key are dropped.
 */
export function useSessionUsageCost({
  enabled,
  sessionId,
  refreshKey,
  mixai = false,
  running = false,
  load = api.getSessionUsageCost,
}: {
  enabled: boolean;
  sessionId?: string;
  refreshKey: string;
  mixai?: boolean;
  running?: boolean;
  load?: (sessionId: string, includeMixai?: boolean) => Promise<SessionUsageCost>;
}): SessionUsageCostState | undefined {
  const [loaded, setLoaded] = useState<Loaded>();

  useEffect(() => {
    if (!enabled || !sessionId) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read(id: string, followUp = false) {
      try {
        const data = await load(id, mixai);
        if (current) setLoaded({ sessionId: id, key: refreshKey, state: { status: "ready", data } });
      } catch {
        if (current) setLoaded({ sessionId: id, key: refreshKey, state: { status: "error" } });
      }
      // The gateway can settle after the last local usage event.
      if (current && mixai && (running || !followUp)) timer = setTimeout(() => void read(id, true), 4000);
    }
    void read(sessionId);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [enabled, load, mixai, refreshKey, running, sessionId]);

  if (!enabled || !sessionId) return undefined;
  if (loaded?.sessionId !== sessionId) return { status: "loading" };
  // A stale ready figure beats a spinner; a stale error is retried silently.
  if (loaded.key !== refreshKey && loaded.state.status !== "ready") return { status: "loading" };
  return loaded.state;
}
