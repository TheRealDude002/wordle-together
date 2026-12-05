// Tiny key-value layer.
//  - Production (Vercel): Upstash Redis over its REST API (no SDK needed).
//  - Local `next dev` with no Redis env vars: in-memory map.
// NOTE: the in-memory store does NOT work on Vercel (each serverless instance has its own memory).

export interface Store {
  kind: "redis" | "memory";
  get<T>(k: string): Promise<T | null>;
  set(k: string, v: unknown, ttlSec?: number): Promise<void>;
  del(k: string): Promise<void>;
  /** set only if absent; returns true if it was set */
  setNx(k: string, v: string, ttlMs: number): Promise<boolean>;
  incr(k: string, ttlSec: number): Promise<number>;
}

const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

async function cmd(args: (string | number)[]): Promise<unknown> {
  const res = await fetch(URL_!, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    cache: "no-store",
  });
  const j = (await res.json()) as { result?: unknown; error?: string };
  if (!res.ok || j.error) throw new Error("redis: " + (j.error || res.status));
  return j.result;
}

function makeRedis(): Store {
  return {
    kind: "redis",
    async get<T>(k: string) {
      const r = (await cmd(["GET", k])) as string | null;
      return r == null ? null : (JSON.parse(r) as T);
    },
    async set(k, v, ttl) {
      const a: (string | number)[] = ["SET", k, JSON.stringify(v)];
      if (ttl) a.push("EX", ttl);
      await cmd(a);
    },
    async del(k) {
      await cmd(["DEL", k]);
    },
    async setNx(k, v, ttlMs) {
      return (await cmd(["SET", k, JSON.stringify(v), "NX", "PX", ttlMs])) === "OK";
    },
    async incr(k, ttl) {
      const n = (await cmd(["INCR", k])) as number;
      if (n === 1) await cmd(["EXPIRE", k, ttl]);
      return n;
    },
  };
}

type Entry = { v: unknown; exp: number };
function makeMemory(): Store {
  const g = globalThis as unknown as { __wmem?: Map<string, Entry> };
  const m = (g.__wmem ??= new Map());
  const live = (k: string) => {
    const e = m.get(k);
    if (!e) return undefined;
    if (e.exp && e.exp < Date.now()) {
      m.delete(k);
      return undefined;
    }
    return e;
  };
  return {
    kind: "memory",
    async get<T>(k: string) {
      const e = live(k);
      return e ? (structuredClone(e.v) as T) : null;
    },
    async set(k, v, ttl) {
      m.set(k, { v: structuredClone(v), exp: ttl ? Date.now() + ttl * 1000 : 0 });
    },
    async del(k) {
      m.delete(k);
    },
    async setNx(k, v, ttlMs) {
      if (live(k)) return false;
      m.set(k, { v, exp: Date.now() + ttlMs });
      return true;
    },
    async incr(k, ttl) {
      const e = live(k);
      const n = ((e?.v as number) || 0) + 1;
      m.set(k, { v: n, exp: e ? e.exp : Date.now() + ttl * 1000 });
      return n;
    },
  };
}

export const hasRedis = !!(URL_ && TOKEN);
export const store: Store = hasRedis ? makeRedis() : makeMemory();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run fn while holding a short-lived lock on `key`. */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const id = Math.random().toString(36).slice(2);
  const lk = "lock:" + key;
  let got = false;
  for (let i = 0; i < 80 && !got; i++) {
    got = await store.setNx(lk, id, 5000);
    if (!got) await sleep(40 + Math.random() * 40);
  }
  if (!got) throw new Error("busy");
  try {
    return await fn();
  } finally {
    const cur = await store.get<string>(lk);
    if (cur === id) await store.del(lk);
  }
}
