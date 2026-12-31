/** A safe, user-facing failure: only `status` and `code` reach the browser. */
export class LanError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

// Internal invocation marker: cannot be supplied by a renderer or JSON client.
export const LAN_SESSION_CREATE = Symbol("lan-session-create");

/** An authenticated browser request after transport checks. */
export interface LanRequest {
  method: "GET" | "POST";
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown>;
  deviceId: string;
  /** Trusted transport metadata, never fields from the client payload. */
  mobileControl?: boolean;
  modeControl?: boolean;
  requireActive?(): void;
  desktopLink?: boolean;
  directoryKey?: string;
}

export type LanChange = { sessionId?: string; activity?: boolean };
