// Types shared by the server and the browser (type-only, no runtime code).

export type Mode = "friends" | "random" | "solo" | "duel";
export type RoundStatus = "playing" | "won" | "lost";

export interface PublicPlayer {
  pid: string;
  name: string;
  color: 0 | 1;
  voice: boolean;
}

export interface PublicGuess {
  word: string;
  result: string; // "g" | "y" | "b" x5
  by: string; // pid
}

export interface PublicDraftLetter {
  ch: string;
  by: string; // pid
}

export interface PublicState {
  code: string;
  mode: Mode;
  v: number;
  me: string;
  hard: boolean;
  hostPid: string;
  closed: string | null; // "partner-left" | "empty" | null
  players: PublicPlayer[];
  round: {
    n: number;
    status: RoundStatus;
    guesses: PublicGuess[];
    draft: PublicDraftLetter[];
    answer?: string; // only revealed once the round is over
    timedOut?: boolean; // the clock ran out before this board was finished
  };
  quota: { used: number; max: number } | null; // matchmade rooms only
  needsPartner: boolean; // friends room with an empty seat: the board is locked until someone joins
  daily: string | null; // YYYY-MM-DD when this is a daily-challenge room
  timer: Timer | null; // time attack and race rounds
  duel: DuelView | null; // race mode only
  reaction: { id: number; by: string; e: string } | null; // latest quick reaction
  stats: { played: number; won: number; streak: number; best: number };
}

/** Times are server milliseconds. Clients compare `now` with their own clock to stay in sync. */
export interface Timer {
  startsAt: number;
  endsAt: number;
  now: number;
}

export type BoardStatus = "playing" | "won" | "lost" | "timeout";

export interface DuelBoard {
  guesses: PublicGuess[]; // empty when hidden
  count: number; // rows used, always known
  hidden: boolean; // the opponent's board stays private unless you both shared
  status: BoardStatus;
  ms: number | null; // time taken to finish, null if unfinished
}

/**
 * In a race each player has a private board. While it runs you only ever see how many rows the
 * opponent has used and how many letters they've typed, never letters or colours (colours would leak the word).
 */
export interface DuelView {
  matchmade: boolean;
  over: boolean;
  opp: null | { pid: string; name: string; guesses: number; draftLen: number; finished: boolean };
  wins: Record<string, number>;
  share: { me: boolean; opp: boolean }; // who has chosen to show their board this round
  result?: {
    winner: string | null; // pid, or null for a draw
    reason: "only-solver" | "fewer-guesses" | "faster" | "nobody" | "tie";
    boards: Record<string, DuelBoard>;
  };
}

export interface Signal {
  id: number;
  from: string;
  kind: string;
  data: unknown;
}

export interface PollResponse {
  now: number;
  partnerSeen?: number | null; // omitted when presence wasn't refreshed on this tick
  partnerAct: number | null;
  state?: PublicState;
  signals: Signal[];
}

export interface Creds {
  code: string;
  pid: string;
  token: string;
}

export type MatchResponse =
  | { status: "waiting"; ticket: string }
  | ({ status: "matched" } & Creds)
  | { status: "expired" }
  | { status: "banned"; until: number };

/** Preset reactions (no free text, so nothing to abuse). */
export const REACTIONS: Record<string, string> = {
  thumbs: "👍",
  wow: "😮",
  party: "🎉",
  sweat: "😅",
  think: "🤔",
  nice: "Nice one!",
  vowel: "Try a vowel?",
  stuck: "I'm stuck",
  wait: "One sec…",
};

export interface AccountInfo {
  id: string;
  username: string;
  stats: {
    played: number;
    won: number;
    dailyPlayed: number;
    dailyWins: number;
    dailyStreak: number;
    bestDailyStreak: number;
    lastDaily: string | null;
    dist: number[]; // words solved in 1..6 guesses
    streak: number;
    bestStreak: number;
    modes: Record<"solo" | "friends" | "random" | "duel" | "daily", { played: number; won: number }>;
    dailyScores: number[];
  };
  ranked: { strikes: number; banned: boolean };
}

export interface BoardEntry {
  names: string[];
  uids?: string[]; // server only: lets a ban remove the entry
  guesses: number;
  won: boolean;
  ms: number;
}
export interface Leaderboard {
  date: string;
  today: BoardEntry[];
  allTime: { username: string; dailyWins: number; bestStreak: number }[];
  skill: { username: string; avg: number; n: number; solved: number }[]; // best average guesses on recent dailies
  skillMin: number; // dailies needed to appear on the skill board
}

/** Shown in the rules text; the server enforces the real value in rooms.ts. */
export const RANDOM_QUOTA_PUBLIC = 3;
