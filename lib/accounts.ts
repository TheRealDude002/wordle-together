// Minimal built-in accounts: username + password (scrypt-hashed), signed httpOnly session cookie.
// No external auth service is needed. Set AUTH_SECRET (long random string) in production.
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { store, withLock } from "./store.ts";
import { GameError } from "./errors.ts";
import { looksBad } from "./names.ts";
import { rateLimit } from "./safety.ts";

const scrypt = promisify(scryptCb) as (pw: string, salt: string, len: number) => Promise<Buffer>;

export type StatMode = "solo" | "friends" | "random" | "duel" | "daily";
export interface AccountStats {
  played: number; // rounds finished while signed in (every mode)
  won: number;
  dailyPlayed: number;
  dailyWins: number;
  dailyStreak: number;
  bestDailyStreak: number;
  lastDaily: string | null; // YYYY-MM-DD
  // added later; filled in by fillStats() for older accounts
  dist: number[]; // words solved in 1..6 guesses (every mode, race boards included)
  streak: number; // words solved in a row
  bestStreak: number;
  modes: Record<StatMode, { played: number; won: number }>; // "won" in a race means winning the race
  dailyScores: number[]; // last 30 ranked daily results: guesses used, 7 for a miss (skill leaderboard)
}
/** Daily results that look like the word was known in advance (see daily.ts). */
export interface Strike {
  date: string; // daily word date
  kind: "first-guess" | "blind-second";
}
export interface Account {
  id: string;
  username: string;
  salt: string;
  hash: string;
  created: number;
  stats: AccountStats;
  strikes?: Strike[];
  bannedAt?: number | null; // banned from ranked play (leaderboards)
}
export interface PublicAccount {
  id: string;
  username: string;
  stats: AccountStats;
  ranked: { strikes: number; banned: boolean };
}

const MODES: StatMode[] = ["solo", "friends", "random", "duel", "daily"];
export function fillStats(s: Partial<AccountStats>): AccountStats {
  const modes = { ...(s.modes ?? {}) } as AccountStats["modes"];
  for (const m of MODES) modes[m] = modes[m] ?? { played: 0, won: 0 };
  return {
    played: s.played ?? 0,
    won: s.won ?? 0,
    dailyPlayed: s.dailyPlayed ?? 0,
    dailyWins: s.dailyWins ?? 0,
    dailyStreak: s.dailyStreak ?? 0,
    bestDailyStreak: s.bestDailyStreak ?? 0,
    lastDaily: s.lastDaily ?? null,
    dist: s.dist?.length === 6 ? s.dist : [0, 0, 0, 0, 0, 0],
    streak: s.streak ?? 0,
    bestStreak: s.bestStreak ?? 0,
    modes,
    dailyScores: s.dailyScores ?? [],
  };
}
const emptyStats = (): AccountStats => fillStats({});
const TEN_YEARS_MS = 10 * 365 * 86400 * 1000;
const SESSION_MS = 30 * 86400 * 1000;
export const COOKIE_NAME = "wt_session";

const ukey = (lower: string) => "user:" + lower;
const akey = (id: string) => "acct:" + id;

// ---- session cookie ---------------------------------------------------------------------------
function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (s) return s;
  if (process.env.VERCEL) throw new GameError("Server is missing the AUTH_SECRET environment variable", 503);
  return "dev-only-secret-change-me";
}
const hmac = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");

export function signSession(uid: string): string {
  const payload = Buffer.from(JSON.stringify({ u: uid, e: Date.now() + SESSION_MS })).toString("base64url");
  return payload + "." + hmac(payload);
}

export function verifySession(tok: string | null | undefined): string | null {
  if (!tok) return null;
  const [payload, sig] = tok.split(".");
  if (!payload || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(hmac(payload));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const { u, e } = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof u !== "string" || typeof e !== "number" || e < Date.now()) return null;
    return u;
  } catch {
    return null;
  }
}

export function sessionCookie(tok: string | null): string {
  const secure = process.env.VERCEL || process.env.NODE_ENV === "production" ? "; Secure" : "";
  const base = `${COOKIE_NAME}=${tok ?? ""}; Path=/; HttpOnly; SameSite=Lax`;
  return tok ? `${base}; Max-Age=${SESSION_MS / 1000}${secure}` : `${base}; Max-Age=0${secure}`;
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// ---- accounts ---------------------------------------------------------------------------------
export const publicAccount = (a: Account): PublicAccount => ({
  id: a.id,
  username: a.username,
  stats: fillStats(a.stats),
  ranked: { strikes: a.strikes?.length ?? 0, banned: !!a.bannedAt },
});

export async function getAccount(id: string): Promise<Account | null> {
  return store.get<Account>(akey(id));
}

export async function register(username: unknown, password: unknown, ip: string) {
  const u = String(username ?? "").trim();
  const pw = String(password ?? "");
  if (!/^[A-Za-z0-9_]{3,16}$/.test(u)) throw new GameError("Username: 3 to 16 letters, numbers or underscores");
  if (looksBad(u)) throw new GameError("Please pick a different username");
  if (pw.length < 8 || pw.length > 100) throw new GameError("Password must be 8 to 100 characters");
  if (!(await rateLimit("reg:" + ip, 5, 86400))) throw new GameError("Too many new accounts from this network today", 429);
  const id = randomBytes(8).toString("hex");
  if (!(await store.setNx(ukey(u.toLowerCase()), id, TEN_YEARS_MS))) throw new GameError("That username is taken", 409);
  const salt = randomBytes(16).toString("hex");
  const hash = (await scrypt(pw, salt, 32)).toString("hex");
  const account: Account = { id, username: u, salt, hash, created: Date.now(), stats: emptyStats() };
  await store.set(akey(id), account);
  return { account, token: signSession(id) };
}

export async function login(username: unknown, password: unknown, ip: string) {
  const lower = String(username ?? "").trim().toLowerCase().slice(0, 32);
  if (!(await rateLimit("login:" + ip, 20, 300)) || !(await rateLimit("loginu:" + lower, 10, 300))) {
    throw new GameError("Too many attempts. Wait a few minutes", 429);
  }
  const id = await store.get<string>(ukey(lower));
  const account = id ? await store.get<Account>(akey(id)) : null;
  // always run scrypt so unknown usernames take as long as wrong passwords
  const got = await scrypt(String(password ?? ""), account?.salt ?? "0".repeat(32), 32);
  const want = Buffer.from(account?.hash ?? "", "hex");
  if (!account || got.length !== want.length || !timingSafeEqual(got, want)) throw new GameError("Wrong username or password", 401);
  return { account, token: signSession(account.id) };
}

/** Atomically change an account (stats). */
export async function updateAccount(uid: string, fn: (a: Account) => void): Promise<Account | null> {
  return withLock(akey(uid), async () => {
    const a = await store.get<Account>(akey(uid));
    if (!a) return null;
    a.stats = fillStats(a.stats);
    fn(a);
    await store.set(akey(uid), a);
    return a;
  });
}
