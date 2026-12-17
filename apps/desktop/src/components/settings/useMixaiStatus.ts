import { useEffect, useState } from "react";
import type { IagentStatus } from "@pi-desktop/shared";
import { api } from "../../lib/api";

export function useMixaiStatus() {
  const [status, setStatus] = useState<IagentStatus>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let subscribed = true;
    let receivedUpdate = false;
    const off = api.onIagentChanged((update) => {
      receivedUpdate = true;
      setStatus(update.status);
    });
    void api.iagentStatus().then((value) => {
      if (subscribed && !receivedUpdate) setStatus(value);
    }).catch(() => {
      if (subscribed && !receivedUpdate) setUnavailable(true);
    });
    return () => {
      subscribed = false;
      off();
    };
  }, []);

  return { status, setStatus, unavailable: unavailable && !status };
}
