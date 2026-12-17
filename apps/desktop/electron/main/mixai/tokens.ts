import type { MixaiAccount } from "./account.ts";
import { headerToken, type HostCall, type JsonObject, MixaiError, mixaiScope, object, positiveId } from "./client.ts";

export type SessionKey = { tokenId: number; key: string };

export type TokenTarget = { group: string; id?: number; label?: string };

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
  async function list(userId: number) {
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
        if (row.user_id !== undefined && row.user_id !== userId) continue;
        if (typeof row.group !== "string" || typeof row.name !== "string") throw new MixaiError("protocol");
        matches.set(row.id, row);
      }
      read += entries.length;
      if (read === total) return [...matches.entries()].sort(([left], [right]) => left - right);
      if (!entries.length || read > total) break;
    }
    throw new MixaiError("protocol");
  }

  async function find(userId: number, group: string) {
    return (await list(userId)).filter(([, row]) => belongs(row, group));
  }

  async function inventory(userId: number, available: JsonObject, defaults: readonly string[]) {
    const entries = await list(userId);
    const targets: TokenTarget[] = [];
    // Once a user manages keys on the website, deleting the last one must
    // not cause a background refresh to provision a new unrestricted key.
    const preference = `${mixaiScope}:website-keys:v1:${userId}`;
    const { value } = await call<{ value?: string }>("secrets.getForRuntime", { secretRef: preference });
    const hasPersonal = value === "1" || entries.some(([, row]) => row.name !== name);
    if (hasPersonal && value !== "1") await call("secrets.set", { secretRef: preference, value: "1" });
    for (const [id, row] of entries) {
      const group = String(row.group);
      if ((group && !Object.hasOwn(available, group)) || !usable(row, now())) continue;
      if (row.name === name && (defaults.includes(group) || !group)) continue;
      // User keys in the same group can have different model allowlists and budgets.
      const label = String(row.name).trim().slice(0, 80);
      targets.push({ group, id, label: [label, group, "#" + id].filter(Boolean).join(" · ") });
    }
    for (const group of defaults) {
      if (!hasPersonal || entries.some(([, row]) => belongs(row, group) && usable(row, now()))) {
        targets.push({ group });
      }
    }
    return { targets, hasPersonal };
  }

  // The gateway shares one rate limit across individual and batch reveals.
  // Fetch only new, active website keys and discard this map after each refresh.
  async function revealBatch(ids: number[]) {
    const sessions = new Map<number, SessionKey>();
    if (ids.length < 2) return sessions;
    const batch = object(await account.authenticated("/api/token/batch/keys", { method: "POST", body: { ids } }));
    const keys = object(batch.keys);
    for (const id of ids) {
      const key = keys[id];
      if (!headerToken(key)) continue;
      sessions.set(id, { tokenId: id, key: key.startsWith("sk-") ? key : "sk-" + key });
    }
    return sessions;
  }

  async function readKey(userId: number, id: number, target: TokenTarget, previous?: SessionKey) {
    const detail = object(await account.authenticated(`/api/token/${id}`));
    if (detail.id !== id || detail.group !== target.group ||
        (detail.user_id !== undefined && detail.user_id !== userId) ||
        (!target.id && !belongs(detail, target.group)) || !usable(detail, now())) {
      throw new MixaiError("rejected");
    }
    // Reuse only a live, validated binding from the current account's in-memory catalog.
    if (previous?.tokenId === id && previous.key) return { tokenId: id, key: previous.key };
    const { key } = object(await account.authenticated(`/api/token/${id}/key`, { method: "POST" }));
    if (!headerToken(key)) throw new MixaiError("protocol");
    return { tokenId: id, key: key.startsWith("sk-") ? key : `sk-${key}` };
  }

  async function resolve(userId: number, target: TokenTarget, allowCreate: boolean, previous?: SessionKey) {
    if (target.id) return readKey(userId, target.id, target, previous);
    const { group } = target;
    const groupScope = group ? `:${encodeURIComponent(group)}` : "";
    const secretRef = `${mixaiScope}:token:v1:${userId}${groupScope}`;
    const { value } = await call<{ value?: string }>("secrets.getForRuntime", { secretRef });
    const binding = value ? object(JSON.parse(value)) : {};
    const persist = (next: { id: number } | { creating: true }) => call("secrets.set", { secretRef, value: JSON.stringify(next) });
    const boundId = positiveId(binding.id) ? binding.id : undefined;
    if (boundId !== undefined) {
      try {
        return await readKey(userId, boundId, target, previous);
      } catch (error) {
        if (!(error instanceof MixaiError) || error.kind !== "rejected" ||
            (error.status !== undefined && error.status !== 404)) throw error;
        const replacement = (await find(userId, group)).find(([id, row]) => id !== boundId && usable(row, now()));
        if (!replacement) throw error;
        const [id] = replacement;
        const key = await readKey(userId, id, target);
        await persist({ id });
        return key;
      }
    }
    let matches = await find(userId, group);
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
      matches = await find(userId, group);
    }
    const usableToken = matches.find(([, row]) => usable(row, now()));
    if (!usableToken) throw new MixaiError("rejected");
    const [id] = usableToken;
    await persist({ id });
    return readKey(userId, id, target);
  }

  return { inventory, resolve, revealBatch };
}
