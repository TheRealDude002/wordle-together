"use client";
import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { api } from "../lib/client";
import { hrefFor } from "../lib/nav";
import type { View } from "../lib/nav";
import type { AccountInfo, Creds } from "../lib/types";
import AuthModal from "./AuthModal";
import Leaderboard from "./Leaderboard";
import NameField from "./NameField";
import Rules from "./Rules";
import { useStart } from "./useStart";

export interface PageProps {
  account: AccountInfo | null;
  onAccount: (a: AccountInfo | null) => void;
  onEnter: (c: Creds) => void;
  notice: string | null;
  session: Creds | null;
  go: (v: View) => void;
}

function Page({ title, lead, children, wide }: { title: string; lead?: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={`page${wide ? " wide" : ""}`}>
      <h1 className="ptitle">{title}</h1>
      {lead && <p className="lead">{lead}</p>}
      {children}
    </section>
  );
}

function Notice({ text }: { text: string | null }) {
  return text ? <div className="notice" role="status">{text}</div> : null;
}

function Err({ text }: { text: string | null }) {
  return text ? <p className="err" role="alert">{text}</p> : null;
}

/* ---------------------------------------------------------------- home */

const HERO: { ch: string; ink: "blue" | "pink"; r: "g" | "y" | "b" }[] = [
  { ch: "W", ink: "blue", r: "b" },
  { ch: "O", ink: "pink", r: "y" },
  { ch: "R", ink: "blue", r: "g" },
  { ch: "D", ink: "pink", r: "b" },
  { ch: "S", ink: "blue", r: "y" },
];

function HeroBoard() {
  return (
    <div className="hero-board" aria-hidden="true">
      <div className="hrow">
        {HERO.map((t, i) => (
          <div key={i} className={`tile hero-tile ${t.r}`} style={{ "--i": i, "--ink": `var(--${t.ink})` } as CSSProperties}>
            {t.ch}
          </div>
        ))}
      </div>
      {[0, 1].map((r) => (
        <div className="hrow" key={r}>
          {[0, 1, 2, 3, 4].map((c) => (
            <div key={c} className="tile" />
          ))}
        </div>
      ))}
    </div>
  );
}

const MODES: { view: View; title: string; text: string }[] = [
  { view: "solo", title: "Solo", text: "Just you and the word. Play as many rounds as you like." },
  { view: "friends", title: "With a friend", text: "Make a private room, send the code, and solve it on one shared board." },
  { view: "match", title: "Quick match", text: "Get paired with a random player. Hard mode and fair-play limits are on." },
  { view: "daily", title: "Daily word", text: "Everyone gets the same word today. Climb the leaderboard." },
];

export function Home({ account, onEnter, notice, session }: PageProps) {
  const { busy, error, run } = useStart(onEnter);
  return (
    <section className="home">
      <div className="hero">
        <div className="hero-copy">
          <h1>Solve it together.</h1>
          <p className="lead">One grid, two pens. Either of you can type, guess and talk it through, or play alone when you&apos;d rather.</p>
          <NameField account={account} />
          <div className="hero-actions">
            <button className="btn primary lg" disabled={busy} onClick={() => run("create", { solo: true })}>
              Play solo
            </button>
            <a className="btn lg" href={hrefFor("friends")}>
              Play with a friend
            </a>
          </div>
          <Err text={error} />
        </div>
        <HeroBoard />
      </div>
      <Notice text={notice} />
      {session && (
        <div className="banner">
          <span>You&apos;re still in room <b className="codechip">{session.code}</b>.</span>
          <a className="btn primary" href={hrefFor("room")}>Back to game</a>
        </div>
      )}
      <ul className="modes">
        {MODES.map((m) => (
          <li key={m.view}>
            <a href={hrefFor(m.view)}>
              <span className="mtitle">{m.title}</span>
              <span className="mtext">{m.text}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------------------------------------------------------------- solo */

export function Solo({ account, onEnter, session }: PageProps) {
  const { busy, error, run } = useStart(onEnter);
  return (
    <Page title="Solo" lead="Play on your own. The word stays on the server until the round is over, so there's no peeking.">
      <NameField account={account} />
      <div className="choices">
        <div className="choice">
          <h2>Endless words</h2>
          <p>A fresh word after every round. Skip any word you&apos;re stuck on.</p>
          <button className="btn primary lg" disabled={busy} onClick={() => run("create", { solo: true })}>
            Start playing
          </button>
        </div>
        <div className="choice">
          <h2>Today&apos;s word</h2>
          <p>One word, one go. {account ? "It counts toward your daily streak and the leaderboard." : "Sign in to count it toward your daily streak and the leaderboard."}</p>
          <button className="btn lg" disabled={busy} onClick={() => run("create", { solo: true, daily: true })}>
            Play today&apos;s word
          </button>
        </div>
      </div>
      <Err text={error} />
      {session && <p className="hint">You still have a game open. <a href={hrefFor("room")}>Go back to it</a> before starting another.</p>}
    </Page>
  );
}

/* ---------------------------------------------------------------- friends */

export function Friends({ account, onEnter, session }: PageProps) {
  const { busy, error, setError, run } = useStart(onEnter);
  const [code, setCode] = useState("");
  useEffect(() => {
    const room = new URLSearchParams(window.location.search).get("room");
    if (room) setCode(room.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5));
  }, []);
  const join = () => {
    if (code.length !== 5) return setError("Enter the 5-character room code.");
    void run("join", { code });
  };
  return (
    <Page title="Play with a friend" lead="Two players, one board. It unlocks as soon as your friend joins.">
      <NameField account={account} />
      <div className="choices">
        <div className="choice">
          <h2>Make a room</h2>
          <p>You&apos;ll get a code and an invite link to send.</p>
          <button className="btn primary lg" disabled={busy} onClick={() => run("create", {})}>
            Create room
          </button>
        </div>
        <div className="choice">
          <h2>Join with a code</h2>
          <p>Ask your friend for their 5-character code.</p>
          <div className="field">
            <input
              className="input code"
              value={code}
              maxLength={5}
              placeholder="ABCDE"
              aria-label="Room code"
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && join()}
            />
            <button className="btn lg" disabled={busy} onClick={join}>
              Join room
            </button>
          </div>
        </div>
      </div>
      <Err text={error} />
      {session && <p className="hint">You still have a game open. <a href={hrefFor("room")}>Go back to it</a> before starting another.</p>}
    </Page>
  );
}

/* ---------------------------------------------------------------- daily */

export function Daily({ account, onEnter }: PageProps) {
  const { busy, error, run } = useStart(onEnter);
  return (
    <Page title="Daily word" lead="One word for everyone, new every day. Your first try is the one that counts." wide>
      <NameField account={account} />
      <div className="hero-actions">
        <button className="btn primary lg" disabled={busy} onClick={() => run("create", { solo: true, daily: true })}>
          Play solo
        </button>
        <button className="btn lg" disabled={busy} onClick={() => run("create", { daily: true })}>
          Play with a friend
        </button>
      </div>
      <Err text={error} />
      {!account && <p className="hint">Sign in to be ranked. Everyone in a shared room needs an account to count.</p>}
      <h2 className="sub">Today&apos;s leaderboard</h2>
      <Leaderboard />
    </Page>
  );
}

export function LeaderboardPage() {
  return (
    <Page title="Leaderboard" lead="Fewest guesses wins, then fastest time. Only first tries at the daily word are ranked." wide>
      <Leaderboard />
    </Page>
  );
}

/* ---------------------------------------------------------------- how to play */

export function How() {
  return (
    <Page title="How to play">
      <Rules />
    </Page>
  );
}

/* ---------------------------------------------------------------- account */

export function Account({ account, onAccount }: PageProps) {
  const [auth, setAuth] = useState(false);
  async function signOut() {
    await api("logout").catch(() => {});
    onAccount(null);
  }
  if (!account) {
    return (
      <Page title="Your account" lead="Free, no email needed. An account keeps your daily streak, puts you on the leaderboard, and unlocks quick match.">
        <button className="btn primary lg" onClick={() => setAuth(true)}>
          Sign in or create account
        </button>
        {auth && (
          <AuthModal
            onClose={() => setAuth(false)}
            onAuthed={(a) => {
              setAuth(false);
              onAccount(a);
            }}
          />
        )}
      </Page>
    );
  }
  const s = account.stats;
  const rate = s.played ? Math.round((s.won / s.played) * 100) : 0;
  return (
    <Page title={account.username}>
      <dl className="facts">
        <div><dt>Daily streak</dt><dd>{s.dailyStreak}</dd></div>
        <div><dt>Best daily streak</dt><dd>{s.bestDailyStreak}</dd></div>
        <div><dt>Daily words solved</dt><dd>{s.dailyWins}</dd></div>
        <div><dt>Rounds played</dt><dd>{s.played}</dd></div>
        <div><dt>Rounds won</dt><dd>{s.won} <small>({rate}%)</small></dd></div>
      </dl>
      <button className="btn lg" onClick={signOut}>
        Sign out
      </button>
    </Page>
  );
}
