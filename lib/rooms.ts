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
import type { Creds, Mode, PollResponse, PublicState, RoundStatus, Signal } from "./types.ts";

export { GameError, cleanName, randomName };

// ---- tuning knobs for matchmade rooms -------------------------------------------------------
export const RANDOM_QUOTA = 3; // guesses each player may submit per round while partner is active
const PARTNER_ACTIVE_MS = 60_000; // partner counts as "active" if they acted within this window
const SUBMIT_COOLDOWN_MS = 2_000;
const DELETE_GRACE_MS = 4_000; // can't wipe a partner's fresh letters for a few seconds
const MIN_AGE_FOR_REPORT_MS = 30_000;
const ROOM_TTL = 6 * 3600;
const REACT_COOLDOWN_MS = 1_500;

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
    startedAt: number;
  };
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
  room.round = { n: (room.round?.n ?? 0) + 1, answer: word, guesses: [], draft: [], status: "playing", startedAt: Date.now() };
  room.quota = {};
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
  opts: { daily?: string } = {}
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
    hard: mode === "random", // matchmade rooms always play hard mode (no throwaway guesses)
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
  startRound(room);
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
    if (room.mode === "random") throw new GameError("That's a matchmade room");
    if (room.players.length >= 2) throw new GameError("Room is full (2 players max)");
    const color: 0 | 1 = room.players.some((p) => p.color === 0) ? 1 : 0;
    const p = newPlayer(who, color);
    room.players.push(p);
    if (!room.players.some((x) => x.pid === room.hostPid)) room.hostPid = p.pid;
    await save(room);
    return { code, pid: p.pid, token: p.token };
  });
}

// ---- reading ---------------------------------------------------------------------------------
export function view(room: Room, pid: string): PublicState {
  const r = room.round;
  const p = room.players.find((x) => x.pid === pid);
  const limit = quotaLimit(room, p);
  return {
    code: room.code,
    mode: room.mode,
    v: room.v,
    me: pid,
    hard: room.hard,
    hostPid: room.hostPid,
    closed: room.closed,
    players: room.players.map((x) => ({ pid: x.pid, name: x.name, color: x.color, voice: x.voice })),
    round: {
      n: r.n,
      status: r.status,
      guesses: r.guesses.map((g) => ({ word: g.word, result: g.result, by: g.by })),
      draft: r.draft.map((d) => ({ ch: d.ch, by: d.by })),
      answer: r.status === "playing" ? undefined : r.answer,
    },
    quota: room.mode === "random" ? { used: room.quota[pid] || 0, max: limit } : null,
    needsPartner: needsPartner(room),
    daily: room.daily,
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
  const room = await store.get<Room>(rk(c));
  if (!room) throw new GameError("Room not found", 404);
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
  | { type: "signal"; kind: string; data: unknown }
  | { type: "leave" };

/** A shared board can't be played until both seats are filled (solo rooms only ever have one). */
function needsPartner(room: Room): boolean {
  return room.mode === "friends" && room.players.length < 2;
}

function ensurePlaying(room: Room) {
  if (room.closed) throw new GameError("This room has ended", 410);
  if (needsPartner(room)) throw new GameError("Waiting for your partner to join", 409);
  if (room.round.status !== "playing") throw new GameError("Round is over, start the next word");
}

function apply(room: Room, p: Player, a: Action, validated?: string) {
  const now = Date.now();
  const r = room.round;
  if (a.type !== "signal" && a.type !== "voice") p.lastAct = now;

  switch (a.type) {
    case "letter": {
      ensurePlaying(room);
      const ch = String(a.ch || "").toLowerCase();
      if (!/^[a-z]$/.test(ch)) throw new GameError("Letters only");
      if (r.draft.length >= WORD_LEN) throw new GameError("Row is full");
      r.draft.push({ ch, by: p.pid, at: now });
      return;
    }
    case "back": {
      ensurePlaying(room);
      const last = r.draft[r.draft.length - 1];
      if (!last) return;
      if (room.mode === "random" && last.by !== p.pid && now - last.at < DELETE_GRACE_MS) {
        throw new GameError("Give your partner a moment before deleting their letter");
      }
      r.draft.pop();
      return;
    }
    case "submit": {
      ensurePlaying(room);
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
      if (r.guesses.length > 0 && r.status === "playing") throw new GameError("Change it between rounds");
      room.hard = !!a.on;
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
      if (room.mode === "random") {
        room.closed = "partner-left";
      } else {
        room.players = room.players.filter((x) => x.pid !== p.pid);
        room.signals = [];
        if (room.players.length === 0) room.closed = "empty";
        else if (room.hostPid === p.pid) room.hostPid = room.players[0].pid;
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
    const w = r0.round.draft.map((d) => d.ch).join("");
    if (w.length === WORD_LEN) {
      if (!(await isRealWord(w))) throw new GameError("Not in word list");
      validated = w;
    }
  }

  const { state, end } = await withLock(rk(c), async () => {
    const room = await store.get<Room>(rk(c));
    if (!room) throw new GameError("Room not found", 404);
    const me = auth(room, pid, token);
    const before = room.round.status;
    apply(room, me, a, validated);
    await save(room);
    let end: RoundEnd | null = null;
    if (before === "playing" && room.round.status !== "playing") {
      end = {
        code: room.code,
        daily: room.daily,
        won: room.round.status === "won",
        guesses: room.round.guesses.length,
        ms: Date.now() - room.round.startedAt,
        players: room.players.map((x) => ({ uid: x.uid })),
      };
    }
    return { state: view(room, me.pid), end };
  });
  // account stats / leaderboards happen outside the room lock and never fail the guess
  if (end) await recordRoundEnd(end).catch((e) => console.error("recordRoundEnd", e));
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
    if (room.mode === "random") {
      const count = Date.now() - room.created > MIN_AGE_FOR_REPORT_MS && me.ip !== partner.ip;
      await recordReport({ reporter: me.device, reporterUid: me.uid, target: partner.device, targetUid: partner.uid, targetIp: partner.ip, count });
    }
    room.closed = "partner-left"; // don't tip off the reported player
    await save(room);
  });
}
