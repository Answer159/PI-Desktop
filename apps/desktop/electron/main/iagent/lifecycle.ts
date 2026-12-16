import type { App } from "electron";
import type { IagentUpdate } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import { createMixaiIntegration } from "../mixai/integration";

export function installIagentRuntime(options: {
  app: App;
  getHost: () => HostProcess | null;
  onChange: (update: IagentUpdate) => void;
  onRefreshError: (area: "account" | "groups" | "token" | "catalog" | "logout", status?: number) => void;
}) {
  const { app, getHost, onChange, onRefreshError } = options;
  const iagent = createMixaiIntegration({
    call: <T,>(method: string, params?: unknown): Promise<T> => {
      const host = getHost();
      if (!host) throw new Error("host unavailable");
      return host.call<T>(method, params);
    },
    language: () => app.getLocale(),
    onBackgroundError: onRefreshError,
    onChange,
  });
  const refresh = () => {
    if (getHost()?.isAvailable()) void iagent.refresh().catch(() => onRefreshError("account"));
  };
  app.on("browser-window-focus", refresh);
  // The integration throttles healthy catalogs to one refresh per minute.
  const timer = setInterval(refresh, 10_000).unref();
  app.once("will-quit", () => {
    clearInterval(timer);
    app.removeListener("browser-window-focus", refresh);
  });
  return {
    iagent,
    managedProviders: () => {
      refresh();
      return iagent.providers();
    },
  };
}
