import { MIXAI_ORIGIN } from "@pi-desktop/shared";

export type HostCall = <T>(method: string, params?: Record<string, unknown>) => Promise<T>;
export type JsonObject = Record<string, unknown>;

export function object(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MixaiError("protocol");
  return value as JsonObject;
}

export function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function headerToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._~+\/=-]{1,8192}$/.test(value);
}

type ErrorKind = "network" | "protocol" | "rejected" | "expired" | "challenge";

export class MixaiError extends Error {
  readonly kind: ErrorKind;
  readonly status?: number;
  readonly retryAt?: number;

  constructor(kind: ErrorKind, status?: number, retryAt?: number) {
    super(`MixAI ${kind}${status ? ` (HTTP ${status})` : ""}`);
    this.kind = kind;
    this.status = status;
    this.retryAt = retryAt;
  }
}

export const mixaiScope = `mixai:${new URL(MIXAI_ORIGIN).host}`;

type RequestOptions = {
  method?: "GET" | "POST" | "DELETE";
  body?: JsonObject;
  access?: string;
  refresh?: { cookie: string; sid: string };
  relay?: boolean;
};

export function createMixaiClient(fetchImpl: typeof fetch, language: () => string, now: () => number = Date.now) {
  const cooldowns = new Map<string, number>();
  return async (path: string, options: RequestOptions = {}) => {
    const url = new URL(path, MIXAI_ORIGIN);
    if (url.origin !== MIXAI_ORIGIN || url.username || url.password) throw new MixaiError("protocol");
    const scope = url.pathname === "/api/token/batch/keys"
      ? "/api/token/:id/key"
      : url.pathname.replace(/^\/api\/token\/\d+\/key$/, "/api/token/:id/key");
    const retryAt = cooldowns.get(scope);
    if (retryAt !== undefined && now() < retryAt) throw new MixaiError("rejected", 429, retryAt);
    cooldowns.delete(scope);
    const headers = new Headers({ Accept: "application/json", "Accept-Language": language() });
    if (options.access) headers.set("Authorization", `Bearer ${options.access}`);
    if (options.refresh) {
      if (!["/api/user/auth/refresh", "/api/user/auth/logout"].includes(url.pathname)) throw new MixaiError("protocol");
      headers.set("Cookie", `new_api_refresh=${options.refresh.cookie}`);
      headers.set("X-Auth-Session", options.refresh.sid);
      headers.set("Origin", MIXAI_ORIGIN);
    }
    if (options.body) headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await fetchImpl(url.href, {
        method: options.method ?? "GET", headers, redirect: "error", cache: "no-store",
        signal: AbortSignal.timeout(15_000), body: options.body && JSON.stringify(options.body),
      });
    } catch {
      throw new MixaiError("network");
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) {
        const value = response.headers.get("Retry-After")?.trim() ?? "";
        const current = now();
        const until = /^\d+$/.test(value) ? current + Number(value) * 1000 : Date.parse(value);
        const retryAt = Number.isSafeInteger(until) && until > current ? until : current + 60_000;
        cooldowns.set(scope, retryAt);
        throw new MixaiError("rejected", 429, retryAt);
      }
      throw new MixaiError(response.status >= 500 ? "network" : "rejected", response.status);
    }
    let payload: JsonObject;
    try { payload = object(await response.json()); }
    catch (error) {
      if (error instanceof TypeError || (error instanceof DOMException && ["AbortError", "TimeoutError"].includes(error.name))) {
        throw new MixaiError("network");
      }
      throw new MixaiError("protocol");
    }
    if (!options.relay && payload.success !== true) {
      throw new MixaiError(payload.success === false ? "rejected" : "protocol");
    }
    return { data: payload.data, headers: response.headers };
  };
}

export type MixaiClient = ReturnType<typeof createMixaiClient>;
