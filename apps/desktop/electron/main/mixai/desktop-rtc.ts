import { MessageChannelMain, WebContentsView } from "electron";
import { join } from "node:path";
import { getModuleDirectory } from "../module-path";

// No persistent partition, workspace API, keys or plaintext in this renderer.
export async function createDirectPeer(stun: string, receive: (frame: { signal?: unknown; data?: string }) => void) {
  const view = new WebContentsView({ webPreferences: {
    preload: join(getModuleDirectory(import.meta.url), "../preload/rtc-peer.cjs"),
    sandbox: true, contextIsolation: true, nodeIntegration: false,
    backgroundThrottling: false, partition: "pi-remote-rtc",
  } });
  const contents = view.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", event => event.preventDefault());
  const { port1, port2 } = new MessageChannelMain();
  let open = false;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    open = false;
    port1.close();
    // Retain the unattached view until its channel closes.
    if (!contents.isDestroyed()) view.webContents?.close();
  }
  try {
    const html = '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;">';
    await contents.loadURL("data:text/html," + encodeURIComponent(html));
    contents.once("render-process-gone", close);
    contents.once("destroyed", close);
    port1.on("message", ({ data }) => {
      if (closed) return;
      if (data?.closed) close();
      else if (data?.open) open = true;
      else if (data?.signal || typeof data?.data === "string") receive(data);
    });
    port1.start();
    contents.postMessage("rtc", { stun }, [port2]);
    return {
      close,
      signal(signal: unknown) { if (!closed && !contents.isDestroyed()) port1.postMessage({ signal }); },
      send(data: string) {
        if (!open || contents.isDestroyed()) return false;
        port1.postMessage({ data });
        return true;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
