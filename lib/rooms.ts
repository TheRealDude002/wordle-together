// Room state + all game/co-op rules, enforced on the server.
import { store, withLock } from "./store.ts";
import { evaluate, hardModeViolation, MAX_GUESSES, WORD_LEN } from "./game.ts";
import { pickAnswer } from "./words.ts";
import { isRealWord } from "./dictionary.ts";
import { recordReport } from "./safety.ts";
import { GameError } from "./errors.ts";
import { cleanName, randomName } from "./names.ts";
import { dailyWord, recordRoundEnd } from "./daily.ts";
import type { RoundEnd } from "./daily.ts";
import { REACTIONS } from "./types.ts";
import type { Creds, DuelView, Mode, PollResponse, PublicState, RoundStatus, Signal } from "./types.ts";

export { GameError, cleanName, randomName };

// ---- tuning knobs for matchmade rooms -------------------------------------------------------
export const RANDOM_QUOTA = 3; // guesses each player may submit per round while partner is active
const PARTNER_ACTIVE_MS = 60_000; // partner counts as "active" if they acted within this window
const SUBMIT_COOLDOWN_MS = 2_000;
const DELETE_GRACE_MS = 4_000; // can't wipe a partner's fresh letters for a few seconds
const MIN_AGE_FOR_REPORT_MS = 30_000;
const ROOM_TTL = 6 * 3600;
const REACT_COOLDOWN_MS = 1_500;
export const COUNTDOWN_MS = 3_500; // 3-2-1 before a race starts
export const DUEL_LIMITS_MIN = [3, 5, 10];
export const TIMED_LIMITS_MIN = [1, 2, 3, 5];
export const MATCH_DUEL_MIN = 5;

interface Player {
  pid: string;
  token: string;
  name: string;
  device: string;
  uid?: string; // account id when signed in
  ip: string;
  color: 0 | 1;
  voice: boolean;
  lastAct: number;
  lastSubmit: number;
  lastReact: number;
  board?: DBoard; // race mode: this player's private board
}
interface DBoard {
  guesses: Guess[];
  draft: string;
  status: "playing" | "won" | "lost" | "timeout";
  doneAt: number | null;
  shared?: boolean; // chose to show this board to the opponent after finishing (only revealed if both share)
}
interface Guess {
  word: string;
  by: string;
  result: string;
  at: number;
}
interface Letter {
  ch: string;
  by: string;
  at: number;
}
interface SignalRec extends Signal {
  to: string;
}
export interface Room {
  code: string;
  mode: Mode;
  created: number;
  v: number;
  hostPid: string;
  hard: boolean;
  closed: string | null;
  players: Player[];
  round: {
    n: number;
    answer: string;
    guesses: Guess[];
    draft: Letter[];
    status: RoundStatus;
    startedAt: number; // when guessing starts (after the countdown in a race)
    endsAt?: number; // 0 / missing = no clock
    timedOut?: boolean; // solo time attack: the clock ran out
    settled?: boolean; // race: the round is finished and the result is fixed
    result?: { winner: string | null; reason: "only-solver" | "fewer-guesses" | "faster" | "nobody" | "tie" };
  };
  limitMs?: number | null; // time limit per round (time attack and race)
  matchmade?: boolean; // paired by quick match
  duelWins?: Record<string, number>;
  daily: string | null; // YYYY-MM-DD for daily-challenge rooms
  reaction: { id: number; by: string; e: string; at: number } | null;
  reactSeq: number;
  used: string[];
  quota: Record<string, number>;
  stats: { played: number; won: number; streak: number; best: number };
  signals: SignalRec[];
  sigSeq: number;
}

const rk = (code: string) => "room:" + code;

// ---- helpers ---------------------------------------------------------------------------------
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function genCode(): string {
  let s = "";
  for (let i = 0; i < 5; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);
const newToken = () => crypto.randomUUID() + crypto.randomUUID();

function startRound(room: Room) {
  const { word, used } = pickAnswer(room.used);
  room.used = used;
  const now = Date.now();
  const startedAt = room.mode === "duel" ? now + COUNTDOWN_MS : now;
  room.round = {
    n: (room.round?.n ?? 0) + 1,
    answer: word,
    guesses: [],
    draft: [],
    status: "playing",
    startedAt,
    endsAt: room.limitMs ? startedAt + room.limitMs : 0,
    settled: false,
  };
  room.quota = {};
  if (room.mode === "duel") for (const p of room.players) p.board = { guesses: [], draft: "", status: "playing", doneAt: null };
}

/** A race can only start once both seats are filled; until then the board is locked. */
function armDuel(room: Room) {
  if (room.mode === "duel" && room.players.length === 2) startRound(room);
}

function newPlayer(p: { name: string; device: string; ip: string; uid?: string }, color: 0 | 1): Player {
  return {
    pid: uid(),
    token: newToken(),
    name: cleanName(p.name),
    device: p.device,
    uid: p.uid,
    ip: p.ip,
    lastReact: 0,
    color,
    voice: false,
    lastAct: Date.now(),
    lastSubmit: 0,
  };
}

async function save(room: Room) {
  room.v++;
  await store.set(rk(room.code), room, ROOM_TTL);
}

function auth(room: Room, pid: unknown, token: unknown): Player {
  const p = room.players.find((x) => x.pid === pid && x.token === token);
  if (!p) throw new GameError("You are not in this room", 401);
  return p;
}

function other(room: Room, pid: string): Player | undefined {
  return room.players.find((x) => x.pid !== pid);
}

// ---- creating / joining ---------------------------------------------------------------------
export async function createRoom(
  mode: Mode,
  people: { name: string; device: string; ip: string; uid?: string }[],
  opts: { daily?: string; limitMin?: number; matchmade?: boolean } = {}
): Promise<{ room: Room; creds: Creds[] }> {
  let code = genCode();
  for (let i = 0; i < 10 && (await store.get(rk(code))); i++) code = genCode();
  const players = people.map((p, i) => newPlayer(p, (i % 2) as 0 | 1));
  const room: Room = {
    code,
    mode,
    created: Date.now(),
    v: 0,
    hostPid: players[0].pid,
    hard: mode === "random", // matchmade co-op rooms always play hard mode (no throwaway guesses)
    limitMs: opts.limitMin ? opts.limitMin * 60_000 : null,
    matchmade: !!opts.matchmade || mode === "random",
    duelWins: {},
    closed: null,
    players,
    round: { n: 0, answer: "", guesses: [], draft: [], status: "playing", startedAt: 0 },
    daily: opts.daily ?? null,
    reaction: null,
    reactSeq: 0,
    used: [],
    quota: {},
    stats: { played: 0, won: 0, streak: 0, best: 0 },
    signals: [],
    sigSeq: 0,
  };
  if (mode === "duel" && players.length < 2) {
    room.round = { n: 0, answer: "", guesses: [], draft: [], status: "playing", startedAt: 0, endsAt: 0, settled: false };
    for (const p of room.players) p.board = { guesses: [], draft: "", status: "playing", doneAt: null };
  } else startRound(room);
  if (room.daily) room.round.answer = dailyWord(room.daily);
  await save(room);
  return { room, creds: players.map((p) => ({ code, pid: p.pid, token: p.token })) };
}

export async function joinRoom(
  codeRaw: unknown,
  who: { name: string; device: string; ip: string; uid?: string; pid?: unknown; token?: unknown }
): Promise<Creds> {
  const code = String(codeRaw || "").toUpperCase().trim();
  if (!/^[A-Z0-9]{5}$/.test(code)) throw new GameError("Room codes are 5 characters");
  return withLock(rk(code), async () => {
    const room = await store.get<Room>(rk(code));
    if (!room) throw new GameError("Room not found. Check the code?", 404);
    // resume
    if (who.pid && who.token) {
      const me = room.players.find((x) => x.pid === who.pid && x.token === who.token);
      if (me) return { code, pid: me.pid, token: me.token };
    }
    if (room.closed) throw new GameError("That room has ended", 410);
    if (room.mode === "solo") throw new GameError("That's a solo game, so nobody else can join");
    if (room.mode === "random" || room.matchmade) throw new GameError("That's a matchmade room");
    if (room.players.length >= 2) throw new GameError("Room is full (2 players max)");
    const color: 0 | 1 = room.players.some((p) => p.color === 0) ? 1 : 0;
    const p = newPlayer(who, color);
    room.players.push(p);
    if (!room.players.some((x) => x.pid === room.hostPid)) room.hostPid = p.pid;
    armDuel(room);
    await save(room);
    return { code, pid: p.pid, token: p.token };
  });
}

// ---- reading ---------------------------------------------------------------------------------
export function view(room: Room, pid: string): PublicState {
  const r = room.round;
  const p = room.players.find((x) => x.pid === pid);
  const limit = quotaLimit(room, p);
  const duel = room.mode === "duel";
  const mine = duel ? p?.board : undefined;
  const settled = !!r.settled;
  const round: PublicState["round"] = duel
    ? {
        n: r.n,
        status: mine?.status === "won" ? "won" : !mine || mine.status === "playing" ? "playing" : "lost",
        guesses: (mine?.guesses ?? []).map((g) => ({ word: g.word, result: g.result, by: g.by })),
        draft: [...(mine?.draft ?? "")].map((ch) => ({ ch, by: pid })),
        answer: settled ? r.answer : undefined,
        timedOut: mine?.status === "timeout",
      }
    : {
        n: r.n,
        status: r.status,
        guesses: r.guesses.map((g) => ({ word: g.word, result: g.result, by: g.by })),
        draft: r.draft.map((d) => ({ ch: d.ch, by: d.by })),
        answer: r.status === "playing" ? undefined : r.answer,
        timedOut: !!r.timedOut,
      };
  const foe = duel ? room.players.find((x) => x.pid !== pid) : undefined;
  // boards are swapped only when both players chose to share; your own is always yours to see
  const mutual = !!(mine?.shared && foe?.board?.shared);
  const duelView: DuelView | null = duel
    ? {
        matchmade: !!room.matchmade,
        over: settled,
        opp: foe
          ? { pid: foe.pid, name: foe.name, guesses: foe.board?.guesses.length ?? 0, draftLen: foe.board?.draft.length ?? 0, finished: !!foe.board && foe.board.status !== "playing" }
          : null,
        wins: room.duelWins ?? {},
        share: { me: !!mine?.shared, opp: !!foe?.board?.shared },
        result:
          settled && r.result
            ? {
                winner: r.result.winner,
                reason: r.result.reason,
                boards: Object.fromEntries(
                  room.players.map((x) => [
                    x.pid,
                    {
                      guesses: x.pid === pid || mutual ? (x.board?.guesses ?? []).map((g) => ({ word: g.word, result: g.result, by: g.by })) : [],
                      count: x.board?.guesses.length ?? 0,
                      hidden: !(x.pid === pid || mutual),
                      status: x.board?.status ?? "lost",
                      ms: x.board?.doneAt ? x.board.doneAt - r.startedAt : null,
                    },
                  ])
                ),
              }
            : undefined,
      }
    : null;
  return {
    code: room.code,
    mode: room.mode,
    v: room.v,
    me: pid,
    hard: room.hard,
    hostPid: room.hostPid,
    closed: room.closed,
    players: room.players.map((x) => ({ pid: x.pid, name: x.name, color: x.color, voice: x.voice })),
    round,
    quota: room.mode === "random" ? { used: room.quota[pid] || 0, max: limit } : null,
    needsPartner: needsPartner(room),
    daily: room.daily,
    timer: (room.limitMs || duel) && r.startedAt ? { startsAt: r.startedAt, endsAt: r.endsAt || 0, now: Date.now() } : null,
    duel: duelView,
    reaction: room.reaction ? { id: room.reaction.id, by: room.reaction.by, e: room.reaction.e } : null,
    stats: room.stats,
  };
}

function quotaLimit(room: Room, p?: Player): number {
  if (room.mode !== "random" || !p) return MAX_GUESSES;
  const partner = other(room, p.pid);
  const partnerActive = !!partner && Date.now() - partner.lastAct < PARTNER_ACTIVE_MS;
  return partnerActive ? RANDOM_QUOTA : MAX_GUESSES; // an absent partner can't cap you
}

export async function poll(
  code: unknown,
  pid: unknown,
  token: unknown,
  since: number,
  sig: number,
  opts: { touch?: boolean } = {}
): Promise<PollResponse> {
  const touch = opts.touch !== false;
  const c = String(code || "").toUpperCase();
  let room = await store.get<Room>(rk(c));
  if (!room) throw new GameError("Room not found", 404);
  if (needsSettle(room, Date.now())) room = (await settleExpired(c)) ?? room;
  const me = auth(room, pid, token);
  const now = Date.now();
  const partner = other(room, me.pid);
  let partnerSeen: number | null | undefined;
  if (touch) {
    [, partnerSeen] = await Promise.all([
      store.set(`seen:${c}:${me.pid}`, now, 90),
      partner ? store.get<number>(`seen:${c}:${partner.pid}`) : Promise.resolve(null),
    ]);
  }
  const signals = room.signals
    .filter((s) => s.to === me.pid && s.id > sig)
    .map((s) => ({ id: s.id, from: s.from, kind: s.kind, data: s.data }));
  const out: PollResponse = { now, partnerAct: partner?.lastAct ?? null, signals };
  if (touch) out.partnerSeen = partnerSeen ?? null;
  if (room.v !== since) out.state = view(room, me.pid);
  return out;
}

// ---- acting ----------------------------------------------------------------------------------
export type Action =
  | { type: "letter"; ch: string }
  | { type: "back" }
  | { type: "submit" }
  | { type: "next"; n?: number; force?: boolean }
  | { type: "hard"; on: boolean }
  | { type: "voice"; on: boolean }
  | { type: "react"; e: string }
  | { type: "share" }
  | { type: "signal"; kind: string; data: unknown }
  | { type: "leave" };

/** A shared board can't be played until both seats are filled (solo rooms only ever have one). */
function needsPartner(room: Room): boolean {
  return (room.mode === "friends" || room.mode === "duel") && room.players.length < 2;
}

function ensurePlaying(room: Room, p: Player, now: number) {
  if (room.closed) throw new GameError("This room has ended", 410);
  if (needsPartner(room)) throw new GameError(room.mode === "duel" ? "Waiting for your opponent to join" : "Waiting for your partner to join", 409);
  if (room.mode === "duel") {
    if (room.round.settled) throw new GameError("Round is over");
    if (now < room.round.startedAt) throw new GameError("Get ready, the race hasn't started");
    if (p.board?.status !== "playing") throw new GameError("You're finished. Waiting for your opponent");
    return;
  }
  if (room.round.status !== "playing") throw new GameError("Round is over, start the next word");
}

// ---- clocks and race results --------------------------------------------------------------
function endFor(room: Room, uids: (string | undefined)[], won: boolean, guesses: number, ms: number, solved = won, board?: DBoard): RoundEnd {
  const uidOf = (pid: string) => room.players.find((x) => x.pid === pid)?.uid;
  const src = board ? board.guesses : room.round.guesses;
  return {
    code: room.code,
    daily: room.daily,
    mode: room.daily ? "daily" : room.mode,
    won,
    solved,
    guesses,
    ms,
    players: uids.map((uid) => ({ uid })),
    rows: src.map((g) => ({ result: g.result, by: uidOf(g.by) })),
  };
}

/** Both boards are finished (solved, failed or out of time): fix the result. */
function duelFinish(room: Room): RoundEnd[] {
  const r = room.round;
  if (r.settled || room.players.length < 2) return [];
  r.settled = true;
  r.status = "lost";
  const [a, b] = room.players;
  const A = a.board!;
  const B = b.board!;
  const sa = A.status === "won";
  const sb = B.status === "won";
  let winner: string | null = null;
  let reason: NonNullable<Room["round"]["result"]>["reason"];
  if (!sa && !sb) reason = "nobody";
  else if (sa !== sb) {
    winner = sa ? a.pid : b.pid;
    reason = "only-solver";
  } else if (A.guesses.length !== B.guesses.length) {
    winner = A.guesses.length < B.guesses.length ? a.pid : b.pid;
    reason = "fewer-guesses";
  } else if ((A.doneAt ?? 0) !== (B.doneAt ?? 0)) {
    winner = (A.doneAt ?? 0) < (B.doneAt ?? 0) ? a.pid : b.pid;
    reason = "faster";
  } else reason = "tie";
  r.result = { winner, reason };
  room.duelWins = room.duelWins ?? {};
  if (winner) room.duelWins[winner] = (room.duelWins[winner] || 0) + 1;
  return room.players.map((p) =>
    endFor(room, [p.uid], p.pid === winner, p.board!.guesses.length, (p.board!.doneAt ?? r.endsAt ?? Date.now()) - r.startedAt, p.board!.status === "won", p.board!)
  );
}

/** Apply the clock: unfinished boards time out, and a timed solo round is lost. Mutates the room. */
function settleTime(room: Room, now: number): RoundEnd[] {
  const r = room.round;
  if (!r.endsAt || now < r.endsAt) return [];
  if (room.mode === "solo" && r.status === "playing") {
    r.status = "lost";
    r.timedOut = true;
    room.stats.played++;
    room.stats.streak = 0;
    return [endFor(room, room.players.map((p) => p.uid), false, r.guesses.length, r.endsAt - r.startedAt)];
  }
  if (room.mode === "duel" && !r.settled && room.players.length === 2) {
    for (const p of room.players) {
      if (p.board && p.board.status === "playing") {
        p.board.status = "timeout";
        p.board.doneAt = r.endsAt;
      }
    }
    return duelFinish(room);
  }
  return [];
}

function needsSettle(room: Room, now: number): boolean {
  const r = room.round;
  if (!r.endsAt || now < r.endsAt) return false;
  return (room.mode === "solo" && r.status === "playing") || (room.mode === "duel" && !r.settled && room.players.length === 2);
}

async function settleExpired(c: string): Promise<Room | null> {
  const { room, ends } = await withLock(rk(c), async () => {
    const room = await store.get<Room>(rk(c));
    if (!room) return { room: null, ends: [] as RoundEnd[] };
    const ends = settleTime(room, Date.now());
    if (ends.length) await save(room);
    return { room, ends };
  });
  for (const e of ends) await recordRoundEnd(e).catch((err) => console.error("recordRoundEnd", err));
  return room;
}

/** A player left a private race: back to waiting for an opponent, scores cleared. */
function resetDuel(room: Room) {
  room.round = { n: room.round.n, answer: "", guesses: [], draft: [], status: "playing", startedAt: 0, endsAt: 0, settled: false };
  room.duelWins = {};
  for (const p of room.players) p.board = { guesses: [], draft: "", status: "playing", doneAt: null };
}

function apply(room: Room, p: Player, a: Action, validated: string | undefined, ends: RoundEnd[]) {
  const now = Date.now();
  const r = room.round;
  if (a.type !== "signal" && a.type !== "voice") p.lastAct = now;

  switch (a.type) {
    case "letter": {
      ensurePlaying(room, p, now);
      const ch = String(a.ch || "").toLowerCase();
      if (!/^[a-z]$/.test(ch)) throw new GameError("Letters only");
      if (room.mode === "duel") {
        if (p.board!.draft.length >= WORD_LEN) throw new GameError("Row is full");
        p.board!.draft += ch;
        return;
      }
      if (r.draft.length >= WORD_LEN) throw new GameError("Row is full");
      r.draft.push({ ch, by: p.pid, at: now });
      return;
    }
    case "back": {
      ensurePlaying(room, p, now);
      if (room.mode === "duel") {
        p.board!.draft = p.board!.draft.slice(0, -1);
        return;
      }
      const last = r.draft[r.draft.length - 1];
      if (!last) return;
      if (room.mode === "random" && last.by !== p.pid && now - last.at < DELETE_GRACE_MS) {
        throw new GameError("Give your partner a moment before deleting their letter");
      }
      r.draft.pop();
      return;
    }
    case "submit": {
      ensurePlaying(room, p, now);
      if (room.mode === "duel") {
        const b = p.board!;
        const w = b.draft;
        if (w.length < WORD_LEN) throw new GameError("Not enough letters");
        if (validated !== w) throw new GameError("Not in word list");
        if (b.guesses.some((g) => g.word === w)) throw new GameError("Already guessed");
        if (room.hard) {
          const v = hardModeViolation(w, b.guesses);
          if (v) throw new GameError(v);
        }
        const res = evaluate(w, r.answer);
        b.guesses.push({ word: w, by: p.pid, result: res, at: now });
        b.draft = "";
        if (res === "ggggg") {
          b.status = "won";
          b.doneAt = now;
        } else if (b.guesses.length >= MAX_GUESSES) {
          b.status = "lost";
          b.doneAt = now;
        }
        if (room.players.length === 2 && room.players.every((x) => x.board && x.board.status !== "playing")) ends.push(...duelFinish(room));
        return;
      }
      const word = r.draft.map((d) => d.ch).join("");
      if (word.length < WORD_LEN) throw new GameError("Not enough letters");
      if (validated !== word) throw new GameError("Not in word list");
      if (r.guesses.some((g) => g.word === word)) throw new GameError("Already guessed");
      if (room.hard) {
        const v = hardModeViolation(word, r.guesses);
        if (v) throw new GameError(v);
      }
      if (room.mode === "random") {
        const limit = quotaLimit(room, p);
        if ((room.quota[p.pid] || 0) >= limit) {
          throw new GameError(`You've used your ${limit} guesses this round. Let your partner take a turn`);
        }
        if (now - p.lastSubmit < SUBMIT_COOLDOWN_MS) throw new GameError("Slow down a little");
      }
      const result = evaluate(word, r.answer);
      r.guesses.push({ word, by: p.pid, result, at: now });
      r.draft = [];
      room.quota[p.pid] = (room.quota[p.pid] || 0) + 1;
      p.lastSubmit = now;
      if (result === "ggggg") {
        r.status = "won";
        room.stats.played++;
        room.stats.won++;
        room.stats.streak++;
        room.stats.best = Math.max(room.stats.best, room.stats.streak);
      } else if (r.guesses.length >= MAX_GUESSES) {
        r.status = "lost";
        room.stats.played++;
        room.stats.streak = 0;
      }
      return;
    }
    case "next": {
      if (room.closed) throw new GameError("This room has ended", 410);
      if (needsPartner(room)) throw new GameError("Waiting for your partner to join", 409);
      if (room.mode === "duel") {
        if (a.n !== undefined && a.n !== r.n) return; // your opponent already started the rematch
        if (!r.settled) throw new GameError("Finish this round first");
        startRound(room);
        return;
      }
      if (room.daily) throw new GameError("That was today's daily word. Come back tomorrow for a new one!");
      if (r.status === "playing") {
        if (room.mode === "random") throw new GameError("Finish this round first");
        if (!a.force) throw new GameError("Round still in progress");
        room.stats.played++; // skipping counts as a loss
        room.stats.streak = 0;
      } else if (a.n !== undefined && a.n !== r.n) {
        return; // the other player already started the next one
      }
      startRound(room);
      return;
    }
    case "hard": {
      if (room.mode === "random") throw new GameError("Hard mode is always on in matchmade rooms");
      if (p.pid !== room.hostPid) throw new GameError("Only the room host can change this");
      if (room.mode === "duel" && !r.settled && r.startedAt && now >= r.startedAt) throw new GameError("Change it between rounds");
      if (r.guesses.length > 0 && r.status === "playing") throw new GameError("Change it between rounds");
      room.hard = !!a.on;
      return;
    }
    case "share": {
      if (room.mode !== "duel") throw new GameError("Sharing boards is only for races");
      if (!p.board || (p.board.status === "playing" && !r.settled)) throw new GameError("Finish your board first");
      p.board.shared = true; // one-way: once both have shared, the boards have been seen
      return;
    }
    case "react": {
      if (room.mode === "solo") throw new GameError("Reactions are for two players");
      const e = String(a.e || "");
      if (!(e in REACTIONS)) throw new GameError("Unknown reaction");
      if (now - p.lastReact < REACT_COOLDOWN_MS) throw new GameError("Easy on the reactions");
      p.lastReact = now;
      room.reaction = { id: ++room.reactSeq, by: p.pid, e, at: now };
      return;
    }
    case "voice": {
      if (room.mode === "solo") throw new GameError("Voice chat needs a partner");
      if (room.mode === "duel") throw new GameError("Voice chat isn't available in a race");
      p.voice = !!a.on;
      if (!p.voice) room.signals = [];
      return;
    }
    case "signal": {
      const partner = other(room, p.pid);
      if (!partner) return;
      const kind = String(a.kind || "").slice(0, 12);
      if (!["offer", "answer", "ice"].includes(kind)) throw new GameError("bad signal");
      if (JSON.stringify(a.data ?? null).length > 6000) throw new GameError("signal too large");
      room.signals.push({ id: ++room.sigSeq, to: partner.pid, from: p.pid, kind, data: a.data });
      if (room.signals.length > 60) room.signals = room.signals.slice(-60);
      return;
    }
    case "leave": {
      if (room.mode === "random" || room.matchmade) {
        room.closed = "partner-left";
      } else {
        room.players = room.players.filter((x) => x.pid !== p.pid);
        room.signals = [];
        if (room.players.length === 0) room.closed = "empty";
        else if (room.hostPid === p.pid) room.hostPid = room.players[0].pid;
        if (room.mode === "duel") resetDuel(room);
      }
      return;
    }
  }
  throw new GameError("Unknown action");
}

export async function act(code: unknown, pid: unknown, token: unknown, a: Action): Promise<PublicState> {
  const c = String(code || "").toUpperCase();
  if (!/^[A-Z0-9]{5}$/.test(c)) throw new GameError("Bad room code");

  // Word validation may call the dictionary API, so do it outside the lock.
  let validated: string | undefined;
  if (a.type === "submit") {
    const r0 = await store.get<Room>(rk(c));
    if (!r0) throw new GameError("Room not found", 404);
    auth(r0, pid, token);
    const me0 = auth(r0, pid, token);
    const w = r0.mode === "duel" ? me0.board?.draft ?? "" : r0.round.draft.map((d) => d.ch).join("");
    if (w.length === WORD_LEN) {
      if (!(await isRealWord(w))) throw new GameError("Not in word list");
      validated = w;
    }
  }

  const { state, end } = await withLock(rk(c), async () => {
    const room = await store.get<Room>(rk(c));
    if (!room) throw new GameError("Room not found", 404);
    const me = auth(room, pid, token);
    const ends: RoundEnd[] = settleTime(room, Date.now());
    if (ends.length) await save(room); // keep a timeout even if this action is then rejected
    const before = room.round.status;
    apply(room, me, a, validated, ends);
    await save(room);
    if (room.mode !== "duel" && before === "playing" && room.round.status !== "playing") {
      ends.push(endFor(room, room.players.map((x) => x.uid), room.round.status === "won", room.round.guesses.length, Date.now() - room.round.startedAt));
    }
    return { state: view(room, me.pid), end: ends };
  });
  // account stats / leaderboards happen outside the room lock and never fail the guess
  for (const e of end) await recordRoundEnd(e).catch((err) => console.error("recordRoundEnd", err));
  return state;
}

/** Report your partner in a matchmade room. Always ends the room and blocks the pair. */
export async function report(code: unknown, pid: unknown, token: unknown): Promise<void> {
  const c = String(code || "").toUpperCase();
  await withLock(rk(c), async () => {
    const room = await store.get<Room>(rk(c));
    if (!room) throw new GameError("Room not found", 404);
    const me = auth(room, pid, token);
    const partner = other(room, me.pid);
    if (!partner) throw new GameError("There's nobody to report");
    if (room.mode === "random" || room.matchmade) {
      const count = Date.now() - room.created > MIN_AGE_FOR_REPORT_MS && me.ip !== partner.ip;
      await recordReport({ reporter: me.device, reporterUid: me.uid, target: partner.device, targetUid: partner.uid, targetIp: partner.ip, count });
    }
    room.closed = "partner-left"; // don't tip off the reported player
    await save(room);
  });
}
