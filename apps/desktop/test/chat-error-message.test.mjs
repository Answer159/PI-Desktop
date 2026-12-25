import { readStoreSource, readTranscriptSource } from "./helpers/source-contracts.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import i18n from "i18next";
import { I18nextProvider } from "react-i18next";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

test("provider failures keep recovery actions without exposing diagnostics in history, retries or notifications", async () => {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { AssistantErrorMessage } = await server.ssrLoadModule("/src/features/chat/transcript/shared.tsx");
    const { RunActivityIndicator } = await server.ssrLoadModule("/src/features/chat/transcript/ActivityGroup.tsx");
    const { useAppStore } = await server.ssrLoadModule("/src/stores/app-store.ts");
    const { modelsFetchErrorText } = await server.ssrLoadModule("/src/components/settings/models-fetch-error-copy.ts");
    const { catalogs } = await server.ssrLoadModule("../../packages/i18n/src/index.ts");
    await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } } });
    const render = (Component, props) => renderToStaticMarkup(
      createElement(I18nextProvider, { i18n }, createElement(Component, props)),
    );
    const message = "502 <!DOCTYPE html><html>private-diagnostic</html>";
    const error = { code: "NETWORK_ERROR", message, networkCode: "ENOTFOUND", providerStatus: 502 };
    const card = render(AssistantErrorMessage, { message: {
      id: "failure", providerId: "private-provider", modelId: "private-model",
      error: { ...error, details: { networkCode: "ENOTFOUND" } },
    } });
    const retry = render(RunActivityIndicator, { activity: { phase: "retrying", since: Date.now(), error } });
    for (const html of [card, retry]) {
      assert.doesNotMatch(html, /private-|DOCTYPE|ENOTFOUND|NETWORK_ERROR|502/);
      assert.ok(html.includes(renderToStaticMarkup(i18n.t("errors.NETWORK_ERROR"))), html);
    }
    assert.ok(card.includes(renderToStaticMarkup(i18n.t("errors.action.continue"))));
    const config = render(AssistantErrorMessage, { message: {
      id: "invalid", error: { code: "PROVIDER_UNAUTHORIZED", message: "private-key" },
    } });
    assert.ok(config.includes(i18n.t("errors.action.openSettings")));
    assert.doesNotMatch(config, /private-key/);
    const certificate = render(AssistantErrorMessage, { message: {
      id: "cert", error: { ...error, details: { networkCode: "CERT_HAS_EXPIRED" } },
    } });
    assert.ok(certificate.includes(renderToStaticMarkup(i18n.t("errors.providerCertificate"))));
    const search = render(AssistantErrorMessage, { message: {
      id: "search", error: { code: "PROVIDER_ERROR", message: "Unsupported parameter: web_search_options" },
    } });
    assert.match(search, /this model.*web search/i);
    assert.doesNotMatch(search, /web_search_options/);
    assert.doesNotMatch(modelsFetchErrorText("upstream: private-diagnostic", i18n.t), /private-/);
    useAppStore.getState().showToast(message, { variant: "error" });
    const toast = useAppStore.getState().toasts.at(-1);
    assert.ok(toast.message);
    assert.doesNotMatch(toast.message, /DOCTYPE|private-/);
    useAppStore.getState().showToast("Check the selected folder.", { variant: "error" });
    assert.equal(useAppStore.getState().toasts.at(-1).message, "Check the selected folder.");
    const { ErrorBoundary } = await server.ssrLoadModule("/src/features/app/chrome.tsx");
    const boundary = new ErrorBoundary({ children: null });
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error(message));
    const fallback = renderToStaticMarkup(boundary.render());
    assert.ok(fallback.includes(renderToStaticMarkup(i18n.t("app.uiCrashed"))));
    assert.doesNotMatch(fallback, /DOCTYPE|private-/);
  } finally {
    await server.close();
  }
});

const read = (path) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");
const readRoot = (path) =>
  readFile(new URL(`../../../${path}`, import.meta.url), "utf8");

// The message_end projection (including the !event.message.error guard) lives
// in src/lib/session-transcript.ts since the native side-chat re-keying.
const readSessionTranscript = () => read("src/lib/session-transcript.ts");

test("provider failures stay in the transcript as structured assistant messages", async () => {
  const [runtime, store, sessionTranscript] = await Promise.all([
    readRoot("packages/agent-runtime/src/runtime.ts"),
    readStoreSource(),
    readSessionTranscript(),
  ]);

  assert.match(runtime, /error:\s*classifiedError,\s*isError:\s*true/);
  assert.match(runtime, /m\.status === "error" \|\| m\.isError \|\| m\.error/);
  assert.match(sessionTranscript, /failed && empty && !event\.message\.error/);
  assert.match(store, /assistantErrorMessage\(event\.error\)/);
});

test("assistant error messages offer a single Continue action without raw copy controls", async () => {
  const transcript = await readTranscriptSource();
  const component = transcript.slice(
    transcript.indexOf("function AssistantErrorMessage"),
    transcript.indexOf("const TOOL_ACTION_KEYS"),
  );

  assert.match(component, /function AssistantErrorMessage/);
  assert.doesNotMatch(component, /copyErrorDetails/);
  assert.doesNotMatch(component, /retryLastPrompt/);
  assert.doesNotMatch(component, /error\.retriable/);
  assert.doesNotMatch(component, /errors\.action\.retry/);
  assert.match(component, /errors\.action\.continue/);
  assert.match(component, /chat\.continueCurrentTaskPrompt/);
  assert.match(component, /setSettingsTab\("agent"\)/);
});

test("dismissing an assistant error hides its card without changing transcript data", async () => {
  const [transcript, appState, initialState, interactionSlice, sessionSlice] =
    await Promise.all([
      readTranscriptSource(),
      read("src/stores/app-state.ts"),
      read("src/stores/slices/initial-state.ts"),
      read("src/stores/slices/interaction-slice.ts"),
      read("src/stores/slices/session-slice.ts"),
    ]);
  const component = transcript.slice(
    transcript.indexOf("function AssistantErrorMessage"),
    transcript.indexOf("const TOOL_ACTION_KEYS"),
  );
  const dismissAction = interactionSlice.slice(
    interactionSlice.indexOf("dismissAssistantErrorMessage:"),
    interactionSlice.indexOf("setPage:"),
  );

  assert.match(component, /dismissedAssistantErrorMessages\[message\.id\]/);
  assert.match(component, /if \(!error \|\| dismissed\) return null/);
  assert.match(component, /aria-label=\{t\("chat\.dismissError"\)\}/);
  assert.match(component, /title=\{t\("chat\.dismissError"\)\}/);
  assert.match(component, /onClick=\{\(\) => dismissAssistantErrorMessage\(message\.id\)\}/);
  assert.match(appState, /messages: UiMessage\[\];/);
  assert.match(appState, /dismissedAssistantErrorMessages: Record<string, true>/);
  assert.match(initialState, /dismissedAssistantErrorMessages: \{\}/);
  assert.match(dismissAction, /\.\.\.state\.dismissedAssistantErrorMessages/);
  assert.match(dismissAction, /\[messageId\]: true/);
  assert.doesNotMatch(dismissAction, /messages\s*:|replaceSessionMessages|deleteMessage|api\./);
  assert.doesNotMatch(sessionSlice, /dismissedAssistantErrorMessages/);
});
