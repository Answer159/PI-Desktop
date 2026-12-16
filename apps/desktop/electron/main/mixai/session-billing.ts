import { createMixaiAccount } from "./account";
import { createMixaiClient, object, type HostCall } from "./client";

export async function readMixaiSessionBilling(call: HostCall, sessionId: string) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(sessionId)) return undefined;
  const account = createMixaiAccount(call, createMixaiClient(fetch, () => "en"), Date.now);
  const { user, expired } = await account.status();
  if (!user || expired) return undefined;
  const row = object(await account.authenticated(`/api/log/self/session-billing/${sessionId}`));
  const { quota, quota_per_unit: unit, prompt_tokens: input, completion_tokens: output, request_count: count } = row;
  if (typeof quota !== "number" || !Number.isSafeInteger(quota) || quota < 0
    || typeof unit !== "number" || !Number.isFinite(unit) || unit <= 0
    || typeof input !== "number" || typeof output !== "number" || !Number.isSafeInteger(input) || !Number.isSafeInteger(output)
    || !Number.isSafeInteger(input + output) || input < 0 || output < 0
    || typeof count !== "number" || !Number.isSafeInteger(count) || count <= 0) return undefined;
  return { usd: quota / unit, totalTokens: input + output };
}
