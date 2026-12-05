// Daily challenge (one shared word per UTC day), account stats and leaderboards.
//
// Anti-cheat: the daily word is identical in every room, so only each player's FIRST daily attempt
// counts. A room is "ranked" only if every player is signed in and none has played today's word yet.
import { createHash } from "node:crypto";
import { answerAt, answerCount } from "./words.ts";
import { store, withLock } from "./store.ts";
import { fillStats, getAccount, updateAccount } from "./accounts.ts";
import type { Account, StatMode, Strike } from "./accounts.ts";
import type { BoardEntry, Leaderboard } from "./types.ts";

export const todayKey = (d = new Date()): string => d.toISOString().slice(0, 10);

export function dailyWord(date: string): string {
  const h = createHash("sha256")
    .update(date + (process.env.DAILY_SALT || "wordle-together-daily"))
    .digest();
  return answerAt(h.readUInt32BE(0) % answerCount);
}

const prevDay = (date: string) => new Date(new Date(date + "T00:00:00Z").getTime() - 86400000).toISOString().slice(0, 10);

export interface RoundEnd {
  code: string;
  daily: string | null;
  mode: StatMode;
  won: boolean; // won the round (in a race: won the race)
  solved: boolean; // found the word
  guesses: number;
  ms: number;
  players: { uid?: string }[];
  rows: { result: string; by?: string }[]; // each guess's colours and the account that submitted it
}

interface AllTimeEntry {
  uid: string;
  username: string;
  dailyWins: number;
  bestStreak: number;
}
interface SkillEntry {
  uid: string;
  username: string;
  avg: number; // average guesses over recent ranked dailies, a miss counts as 7
  n: number; // how many dailies that average covers
  solved: number; // how many of those were solved
}

export const SKILL_WINDOW = 30; // recent dailies that count towards the skill average
export const SKILL_MIN = 5; // dailies needed before you appear on the skill board
export const STRIKES_TO_BAN = 3;
const STRIKE_DAYS = 90; // strikes older than this are forgotten

/**
 * Anti-cheat for the daily word. Someone who already knows the answer (from another site) tends to
 * either type it straight away, or burn one throwaway guess that shares no letters with it and
 * then type it. Each such result is a strike: it isn't ranked, and enough strikes ban the account
 * from the leaderboards. Returns the account that made the winning guess, or null.
 */
export function suspicious(e: Pick<RoundEnd, "solved" | "guesses" | "rows">): { uid: string; kind: Strike["kind"] } | null {
  if (!e.solved) return null;
  const last = e.rows[e.rows.length - 1];
  if (!last?.by) return null;
  if (e.guesses === 1) return { uid: last.by, kind: "first-guess" };
  if (e.guesses === 2 && /^[^gy]{5}$/.test(e.rows[0].result)) return { uid: last.by, kind: "blind-second" };
  return null;
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export async function recordRoundEnd(e: RoundEnd): Promise<{ ranked: boolean; strike?: string }> {
  const uids = [...new Set(e.players.map((p) => p.uid).filter((u): u is string => !!u))];
  for (const uid of uids) {
    await updateAccount(uid, (a) => {
      const s = a.stats;
      s.played++;
      if (e.won) s.won++;
      s.modes[e.mode].played++;
      if (e.won) s.modes[e.mode].won++;
      if (e.solved) {
        if (e.guesses >= 1 && e.guesses <= 6) s.dist[e.guesses - 1]++;
        s.streak++;
        s.bestStreak = Math.max(s.bestStreak, s.streak);
      } else s.streak = 0;
    });
  }
  if (!e.daily) return { ranked: false };

  // first attempt per account per day
  const fresh: string[] = [];
  for (const uid of uids) {
    if (await store.setNx(`daily:done:${e.daily}:${uid}`, "1", 3 * 86400 * 1000)) fresh.push(uid);
  }
  for (const uid of fresh) {
    await updateAccount(uid, (a) => {
      const s = a.stats;
      s.dailyPlayed++;
      if (e.won) {
        s.dailyWins++;
        s.dailyStreak = s.lastDaily === prevDay(e.daily!) ? s.dailyStreak + 1 : 1;
        s.bestDailyStreak = Math.max(s.bestDailyStreak, s.dailyStreak);
      } else {
        s.dailyStreak = 0;
      }
      s.lastDaily = e.daily;
    });
  }

  // a first-try daily that looks pre-solved earns a strike for whoever typed the answer
  const sus = fresh.length ? suspicious(e) : null;
  let bannedNow: string | null = null;
  if (sus && fresh.includes(sus.uid)) {
    const cutoff = new Date(Date.now() - STRIKE_DAYS * 86400000).toISOString().slice(0, 10);
    await updateAccount(sus.uid, (a) => {
      a.strikes = (a.strikes ?? []).filter((x) => x.date >= cutoff);
      a.strikes.push({ date: e.daily!, kind: sus.kind });
      if (!a.bannedAt && a.strikes.length >= STRIKES_TO_BAN) {
        a.bannedAt = Date.now();
        bannedNow = a.id;
      }
    });
  }

  const accounts = new Map<string, Account>();
  for (const uid of uids) {
    const a = await getAccount(uid);
    if (a) accounts.set(uid, a);
  }
  const anyBanned = uids.some((u) => !!accounts.get(u)?.bannedAt);
  const ranked =
    !sus && !anyBanned && e.players.length > 0 && e.players.every((p) => !!p.uid) && uids.length === e.players.length && fresh.length === uids.length;
  const names = uids.map((u) => accounts.get(u)?.username ?? "?");

  // the skill average only uses ranked results
  if (ranked) {
    for (const uid of uids) {
      const a = await updateAccount(uid, (acc) => {
        acc.stats.dailyScores = [...acc.stats.dailyScores, e.solved ? e.guesses : 7].slice(-SKILL_WINDOW);
      });
      if (a) accounts.set(uid, a);
    }
  }

  await withLock("lb", async () => {
    if (ranked) {
      const key = `lb:daily:${e.daily}`;
      const list = (await store.get<BoardEntry[]>(key)) || [];
      list.push({ names, uids, guesses: e.guesses, won: e.won, ms: e.ms });
      await store.set(key, list.slice(-300), 3 * 86400);

      const skill = (await store.get<SkillEntry[]>("lb:skill")) || [];
      for (const uid of uids) {
        const a = accounts.get(uid);
        if (!a) continue;
        const sc = fillStats(a.stats).dailyScores;
        const entry = { uid, username: a.username, avg: avg(sc), n: sc.length, solved: sc.filter((x) => x <= 6).length };
        const i = skill.findIndex((x) => x.uid === uid);
        if (i >= 0) skill[i] = entry;
        else skill.push(entry);
      }
      skill.sort((a, b) => a.avg - b.avg || b.n - a.n);
      await store.set("lb:skill", skill.slice(0, 300));
    }
    const forAllTime = fresh.filter((u) => !accounts.get(u)?.bannedAt);
    if (forAllTime.length) {
      const all = (await store.get<AllTimeEntry[]>("lb:all")) || [];
      for (const uid of forAllTime) {
        const a = accounts.get(uid);
        if (!a) continue;
        const entry = { uid, username: a.username, dailyWins: a.stats.dailyWins, bestStreak: a.stats.bestDailyStreak };
        const i = all.findIndex((x) => x.uid === uid);
        if (i >= 0) all[i] = entry;
        else all.push(entry);
      }
      all.sort((a, b) => b.dailyWins - a.dailyWins || b.bestStreak - a.bestStreak);
      await store.set("lb:all", all.slice(0, 100));
    }
  });
  if (bannedNow) await removeFromBoards(bannedNow, e.daily);
  return { ranked, strike: sus?.uid };
}

/** Take a banned account off every leaderboard. */
async function removeFromBoards(uid: string, date: string) {
  await withLock("lb", async () => {
    const all = (await store.get<AllTimeEntry[]>("lb:all")) || [];
    await store.set("lb:all", all.filter((x) => x.uid !== uid));
    const skill = (await store.get<SkillEntry[]>("lb:skill")) || [];
    await store.set("lb:skill", skill.filter((x) => x.uid !== uid));
    for (const d of [date, prevDay(date), prevDay(prevDay(date))]) {
      const key = `lb:daily:${d}`;
      const list = await store.get<BoardEntry[]>(key);
      if (list) await store.set(key, list.filter((x) => !x.uids?.includes(uid)), 3 * 86400);
    }
  });
}

export async function getLeaderboard(date = todayKey()): Promise<Leaderboard> {
  const today = ((await store.get<BoardEntry[]>(`lb:daily:${date}`)) || [])
    .slice()
    .sort((a, b) => Number(b.won) - Number(a.won) || a.guesses - b.guesses || a.ms - b.ms)
    .slice(0, 20)
    .map(({ names, guesses, won, ms }) => ({ names, guesses, won, ms }));
  const all = ((await store.get<AllTimeEntry[]>("lb:all")) || []).slice(0, 20).map((x) => ({
    username: x.username,
    dailyWins: x.dailyWins,
    bestStreak: x.bestStreak,
  }));
  const skill = ((await store.get<SkillEntry[]>("lb:skill")) || [])
    .filter((x) => x.n >= SKILL_MIN)
    .slice(0, 20)
    .map((x) => ({ username: x.username, avg: Math.round(x.avg * 100) / 100, n: x.n, solved: x.solved }));
  return { date, today, allTime: all, skill, skillMin: SKILL_MIN };
}
