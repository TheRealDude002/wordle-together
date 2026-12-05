// Anti-troll toolkit for random matchmaking.
//
//  - rate limiting per device / IP
//  - reports: distinct reporters -> strikes -> escalating matchmaking bans (1d, 3d, 7d)
//  - blocks: a reported pair is never matched again
//  - probation tier: players with strikes / repeated reports only get matched with each other
//
// Identity is an anonymous per-browser device id plus a salted IP hash. Both can be evaded by a
// determined person; add sign-in (e.g. Google/GitHub) later if you need stronger identity.
import { createHash } from "node:crypto";
import { store } from "./store.ts";

export const REPORT_THRESHOLD = 3; // distinct reporters within 7 days
const DAY = 86400;
const BAN_STEPS = [1, 3, 7].map((d) => d * DAY);
const MAX_REPORTS_PER_DAY = 5;

export type Tier = "normal" | "probation";

export function hashIp(ip: string): string {
  return createHash("sha256")
    .update((process.env.IP_SALT || "wordle-together") + ip)
    .digest("hex")
    .slice(0, 16);
}

/** Fixed-window counter. Returns true while under the limit. */
export async function rateLimit(key: string, limit: number, windowSec = 60): Promise<boolean> {
  const bucket = Math.floor(Date.now() / (windowSec * 1000));
  const n = await store.incr(`rl:${key}:${bucket}`, windowSec + 10);
  return n <= limit;
}

export interface Standing {
  banned: boolean;
  until?: number;
  strikes: number;
  tier: Tier;
}

/** A person is known by their browser (device) and, when signed in, their account. Bans cover both. */
const idsOf = (device: string, uid?: string) => (uid ? [device, uid] : [device]);

export async function standing(device: string, ip: string, uid?: string): Promise<Standing> {
  const ids = idsOf(device, uid);
  const [bans, strikesL, repsL, ipFlag] = await Promise.all([
    Promise.all(ids.map((i) => store.get<number>(`ban:${i}`))),
    Promise.all(ids.map((i) => store.get<number>(`strike:${i}`))),
    Promise.all(ids.map((i) => store.get<Record<string, number>>(`rep:${i}`))),
    store.get<number>(`ipflag:${ip}`),
  ]);
  const now = Date.now();
  const s = Math.max(0, ...strikesL.map((x) => x || 0));
  const ban = Math.max(0, ...bans.map((x) => x || 0));
  if (ban > now) return { banned: true, until: ban, strikes: s, tier: "probation" };
  const recent = Math.max(0, ...repsL.map((r) => Object.values(r || {}).filter((t) => now - t < 7 * DAY * 1000).length));
  const probation = s >= 1 || !!ipFlag || recent >= 2;
  return { banned: false, strikes: s, tier: probation ? "probation" : "normal" };
}

async function addBlock(a: string, b: string) {
  const list = (await store.get<string[]>(`block:${a}`)) || [];
  if (!list.includes(b)) {
    list.push(b);
    await store.set(`block:${a}`, list.slice(-100), 30 * DAY);
  }
}

export async function isBlocked(a: string[] | string, b: string[] | string): Promise<boolean> {
  const A = Array.isArray(a) ? a : [a];
  const B = Array.isArray(b) ? b : [b];
  const lists = await Promise.all(A.map((x) => store.get<string[]>(`block:${x}`)));
  if (lists.some((l) => l && B.some((y) => l.includes(y)))) return true;
  const lists2 = await Promise.all(B.map((y) => store.get<string[]>(`block:${y}`)));
  return lists2.some((l) => l && A.some((x) => l.includes(x)));
}

/**
 * Record a report. The pair is always blocked from rematching. `count` is false when the report
 * shouldn't weigh toward a ban (room too young, same network, ...).
 */
export async function recordReport(opts: {
  reporter: string;
  reporterUid?: string;
  target: string;
  targetUid?: string;
  targetIp: string;
  count: boolean;
}): Promise<{ banned: boolean }> {
  const { reporter, target, targetIp, count } = opts;
  const rIds = idsOf(reporter, opts.reporterUid);
  const tIds = idsOf(target, opts.targetUid);
  await Promise.all(rIds.flatMap((r) => tIds.flatMap((t) => [addBlock(r, t), addBlock(t, r)])));
  if (!count) return { banned: false };

  // Stop report-spamming: a reporter gets a handful of counted reports per day.
  const voter = opts.reporterUid || reporter; // one vote per person
  const day = Math.floor(Date.now() / 86400000);
  const used = await store.incr(`repcnt:${voter}:${day}`, DAY + 3600);
  if (used > MAX_REPORTS_PER_DAY) return { banned: false };

  const now = Date.now();
  const key = `rep:${opts.targetUid || target}`;
  const reps = (await store.get<Record<string, number>>(key)) || {};
  for (const k of Object.keys(reps)) if (now - reps[k] > 7 * DAY * 1000) delete reps[k];
  reps[voter] = now;
  await store.set(key, reps, 7 * DAY);

  if (Object.keys(reps).length >= REPORT_THRESHOLD) {
    const prev = await Promise.all(tIds.map((i) => store.get<number>(`strike:${i}`)));
    const strikes = Math.max(0, ...prev.map((x) => x || 0)) + 1;
    const dur = BAN_STEPS[Math.min(strikes - 1, BAN_STEPS.length - 1)];
    for (const i of tIds) {
      await store.set(`ban:${i}`, now + dur * 1000, dur); // both the browser and the account
      await store.set(`strike:${i}`, strikes, 30 * DAY);
    }
    await store.set(`ipflag:${targetIp}`, 1, 7 * DAY); // that network is matched with probation players only
    await store.del(key);
    return { banned: true };
  }
  return { banned: false };
}
