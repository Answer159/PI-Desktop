import type { IPC, Result, StartupAnimationDescriptor } from "@pi-desktop/shared";

declare global {
  interface Window {
    piDesktop?: {
      invoke: <T = unknown>(channel: string, ...args: unknown[]) => Promise<Result<T>>;
      on: (channel: string, listener: (...args: unknown[]) => void) => () => void;
      onLiveVoicePort?: () => () => void;
      channels: typeof IPC;
      platform: NodeJS.Platform;
      /** Authoritative OS locale passed from the main process at window creation. */
      locale?: string;
      /**
       * Boot animation the main process resolved for this window, or null to
       * keep the brand splash. Available before the first paint (D679).
       */
      startupAnimation?: StartupAnimationDescriptor | null;
      /** Resolve a native dropped File to its source path. */
      getDroppedFilePath?: (file: File) => string | null;
    };
  }
}
