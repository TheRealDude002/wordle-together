// Daily challenge (one shared word per UTC day), account stats and leaderboards.
//
// Anti-cheat: the daily word is identical in every room, so only each player's FIRST daily attempt
// counts. A room is "ranked" only if every player is signed in and none has played today's word yet.
import { createHash } from "node:crypto";
import { answerAt, answerCount } from "./words.ts";
import { store, withLock } from "./store.ts";
import { getAccount, updateAccount } from "./accounts.ts";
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
  won: boolean;
  guesses: number;
  ms: number;
  players: { uid?: string }[];
}

interface AllTimeEntry {
  uid: string;
  username: string;
  dailyWins: number;
  bestStreak: number;
}

export async function recordRoundEnd(e: RoundEnd): Promise<{ ranked: boolean }> {
  const uids = [...new Set(e.players.map((p) => p.uid).filter((u): u is string => !!u))];
  for (const uid of uids) {
    await updateAccount(uid, (a) => {
      a.stats.played++;
      if (e.won) a.stats.won++;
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
  const ranked = e.players.length > 0 && e.players.every((p) => !!p.uid) && uids.length === e.players.length && fresh.length === uids.length;

  const names: string[] = [];
  for (const uid of uids) names.push((await getAccount(uid))?.username ?? "?");

  await withLock("lb", async () => {
    if (ranked) {
      const key = `lb:daily:${e.daily}`;
      const list = (await store.get<BoardEntry[]>(key)) || [];
      list.push({ names, guesses: e.guesses, won: e.won, ms: e.ms });
      await store.set(key, list.slice(-300), 3 * 86400);
    }
    if (fresh.length) {
      const all = (await store.get<AllTimeEntry[]>("lb:all")) || [];
      for (const uid of fresh) {
        const a = await getAccount(uid);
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
  return { ranked };
}

export async function getLeaderboard(date = todayKey()): Promise<Leaderboard> {
  const today = ((await store.get<BoardEntry[]>(`lb:daily:${date}`)) || [])
    .slice()
    .sort((a, b) => Number(b.won) - Number(a.won) || a.guesses - b.guesses || a.ms - b.ms)
    .slice(0, 20);
  const all = ((await store.get<AllTimeEntry[]>("lb:all")) || []).slice(0, 20).map((x) => ({
    username: x.username,
    dailyWins: x.dailyWins,
    bestStreak: x.bestStreak,
  }));
  return { date, today, allTime: all };
}
