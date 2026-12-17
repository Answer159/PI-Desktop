import type { MixaiAccount } from "./account.ts";
import { headerToken, type HostCall, type JsonObject, MixaiError, mixaiScope, object, positiveId } from "./client.ts";

export type SessionKey = { tokenId: number; key: string };

const name = "PI-Desktop MixAI";
const pageSize = 50;
const maxPages = 200;

function belongs(token: JsonObject, group: string) {
  return token.name === name && token.group === group;
}

function usable(token: JsonObject, now: number) {
  return token.status === 1 && (token.expired_time === -1 || positiveId(token.expired_time) && token.expired_time > now / 1000) &&
    (token.unlimited_quota === true || positiveId(token.remain_quota));
}

export function createMixaiTokens(account: MixaiAccount, call: HostCall, now: () => number) {
  async function find(group: string) {
    const matches = new Map<number, JsonObject>();
    const ids = new Set<number>();
    let expectedTotal: number | undefined;
    let read = 0;
    for (let page = 1; page <= maxPages; page++) {
      const { items, total } = object(await account.authenticated(`/api/token/?p=${page}&page_size=${pageSize}`));
      if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 ||
          expectedTotal !== undefined && expectedTotal !== total || !(Array.isArray(items) || total === 0 && items === null)) {
        throw new MixaiError("protocol");
      }
      expectedTotal = total;
      const entries = Array.isArray(items) ? items : [];
      for (const entry of entries) {
        const row = object(entry);
        if (!positiveId(row.id) || ids.has(row.id)) throw new MixaiError("protocol");
        ids.add(row.id);
        if (belongs(row, group)) matches.set(row.id, row);
      }
      read += entries.length;
      if (read === total) return [...matches.entries()].sort(([left], [right]) => left - right);
      if (!entries.length || read > total) break;
    }
    throw new MixaiError("protocol");
  }

  async function readKey(id: number, group: string, previous?: SessionKey) {
    const detail = object(await account.authenticated(`/api/token/${id}`));
    if (detail.id !== id || !belongs(detail, group) || !usable(detail, now())) throw new MixaiError("rejected");
    // Reuse only a live, validated binding from the current account's in-memory catalog.
    if (previous?.tokenId === id && previous.key) return { tokenId: id, key: previous.key };
    const { key } = object(await account.authenticated(`/api/token/${id}/key`, { method: "POST" }));
    if (!headerToken(key)) throw new MixaiError("protocol");
    return { tokenId: id, key: key.startsWith("sk-") ? key : `sk-${key}` };
  }

  return async function resolve(userId: number, group: string, allowCreate: boolean, previous?: SessionKey) {
    const groupScope = group ? `:${encodeURIComponent(group)}` : "";
    const secretRef = `${mixaiScope}:token:v1:${userId}${groupScope}`;
    const { value } = await call<{ value?: string }>("secrets.getForRuntime", { secretRef });
    const binding = value ? object(JSON.parse(value)) : {};
    const persist = (next: { id: number } | { creating: true }) => call("secrets.set", { secretRef, value: JSON.stringify(next) });
    const boundId = positiveId(binding.id) ? binding.id : undefined;
    if (boundId !== undefined) {
      try {
        return await readKey(boundId, group, previous);
      } catch (error) {
        if (!(error instanceof MixaiError) || error.kind !== "rejected" ||
            (error.status !== undefined && error.status !== 404)) throw error;
        const replacement = (await find(group)).find(([id, row]) => id !== boundId && usable(row, now()));
        if (!replacement) throw error;
        const [id] = replacement;
        const key = await readKey(id, group);
        await persist({ id });
        return key;
      }
    }
    let matches = await find(group);
    if (!matches.length) {
      if (!allowCreate || binding.creating === true) throw new MixaiError("rejected");
      await persist({ creating: true });
      try {
        // The selected group and the account wallet limits remain authoritative.
        await account.authenticated("/api/token/", { method: "POST", body: {
          name, group, expired_time: -1, unlimited_quota: true, model_limits_enabled: false,
          allow_user_quota_query: false,
        } });
      } catch (error) {
        if (error instanceof MixaiError && error.kind === "rejected") await call("secrets.delete", { secretRef });
        throw error;
      }
      matches = await find(group);
    }
    const usableToken = matches.find(([, row]) => usable(row, now()));
    if (!usableToken) throw new MixaiError("rejected");
    const [id] = usableToken;
    await persist({ id });
    return readKey(id, group);
  };
}
