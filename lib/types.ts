// Types shared by the server and the browser (type-only, no runtime code).

export type Mode = "friends" | "random" | "solo";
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
  };
  quota: { used: number; max: number } | null; // matchmade rooms only
  needsPartner: boolean; // friends room with an empty seat: the board is locked until someone joins
  daily: string | null; // YYYY-MM-DD when this is a daily-challenge room
  reaction: { id: number; by: string; e: string } | null; // latest quick reaction
  stats: { played: number; won: number; streak: number; best: number };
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
  };
}

export interface BoardEntry {
  names: string[];
  guesses: number;
  won: boolean;
  ms: number;
}
export interface Leaderboard {
  date: string;
  today: BoardEntry[];
  allTime: { username: string; dailyWins: number; bestStreak: number }[];
}

/** Shown in the rules text; the server enforces the real value in rooms.ts. */
export const RANDOM_QUOTA_PUBLIC = 3;
