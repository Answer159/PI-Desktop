import { completeOneShot } from "@pi-desktop/agent-runtime";
import { IPC, OAUTH_AUTH_KIND, type AppSettings, type SessionSummary } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { VendorOAuth } from "../oauth";
import type { createSessionLaunchRuntime } from "../runtime/session-launch";
import type { IpcRegistrar } from "./types";

// Read-only side questions and reviews share no mutable turn or provider session with the agent.
export function registerReadOnlyIpc(
  registrar: IpcRegistrar,
  getHost: () => HostProcess | null,
  resolveModel: ReturnType<typeof createSessionLaunchRuntime>["resolveSessionModel"],
  vendorOAuth: Pick<VendorOAuth, "resolveAuth">,
  complete = completeOneShot,
) {
  const pending = new Map<string, AbortController>();
  registrar.handleWithEvent(IPC.invoke.agentReadOnly, async (event, request: unknown) => {
    registrar.assertMainWindowSender(event);
    if (!request || typeof request !== "object") throw new Error("Invalid read-only request");
    const { id, sessionId, system, prompt, cancelId } = request as Record<string, unknown>;
    if (typeof cancelId === "string") {
      pending.get(cancelId)?.abort();
      return;
    }
    if (typeof id !== "string" || !id || id.length > 64 || pending.has(id) || pending.size >= 4 ||
        typeof sessionId !== "string" || !sessionId || sessionId.length > 512 || sessionId.startsWith("remote:") ||
        typeof system !== "string" || system.length > 8192 ||
        typeof prompt !== "string" || prompt.length > 96 * 1024 || !prompt.trim()) {
      throw new Error("Invalid or busy read-only request");
    }
    const host = getHost();
    if (!host) throw new Error("Host unavailable");
    const controller = new AbortController();
    pending.set(id, controller);
    const { signal } = controller;
    const abort = () => controller.abort();
    const timer = setTimeout(abort, 90_000);
    event.sender.once("destroyed", abort);
    event.sender.once("did-start-loading", abort);
    try {
      const { session } = await host.call<{ session?: SessionSummary }>("session.get", { id: sessionId, messageLimit: 1 });
      if (!session || session.id !== sessionId || session.source === "remote" ||
          session.source === "pi-native" || session.scheduledRun || session.remoteWorkspace) {
        throw new Error("Local session required");
      }
      signal.throwIfAborted();
      const settings = await host.call<AppSettings>("settings.get");
      const { provider } = await resolveModel(session, settings, { thinkingLevel: "off" });
      signal.throwIfAborted();
      if (provider.extensionAgentKey || host !== getHost()) throw new Error("Session model unavailable");
      const result = await complete({
        ...provider,
        ...(provider.authKind === OAUTH_AUTH_KIND
          ? { resolveAuth: () => vendorOAuth.resolveAuth(provider.id) } : {}),
      }, {
        systemPrompt: system,
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
        tools: [],
      }, "off", { sessionId: "readonly-" + id, signal, maxOutputTokens: 4096 });
      signal.throwIfAborted();
      return result.text;
    } catch {
      // Provider failures can include private prompt fragments or request headers.
      throw new Error(signal.aborted ? "Read-only request cancelled" : "Read-only request failed");
    } finally {
      pending.delete(id);
      clearTimeout(timer);
      event.sender.removeListener("destroyed", abort);
      event.sender.removeListener("did-start-loading", abort);
    }
  });
}
