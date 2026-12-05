"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { api, ApiError, lsGet, lsSet, saveSession } from "../lib/client";
import type { AccountInfo, Creds, MatchResponse } from "../lib/types";
import AuthModal from "./AuthModal";
import Leaderboard from "./Leaderboard";

interface Props {
  notice: string | null;
  autoMatch: boolean;
  account: AccountInfo | null;
  onAccount: (a: AccountInfo | null) => void;
  onEnter: (c: Creds) => void;
}

const LOGO = [
  ["W", "g"],
  ["O", "y"],
  ["R", "b"],
  ["D", "g"],
  ["S", "y"],
] as const;

export default function Lobby({ notice, autoMatch, account, onAccount, onEnter }: Props) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const ticketRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchingRef = useRef(false);
  const [auth, setAuth] = useState<null | { reason: string | null; thenMatch: boolean }>(null);
  const [showLb, setShowLb] = useState(false);

  useEffect(() => {
    setName(lsGet("wt.name") || "");
    const room = new URLSearchParams(window.location.search).get("room");
    if (room) setCode(room.toUpperCase().slice(0, 5));
  }, []);

  const rememberName = () => lsSet("wt.name", name.trim() ? name.trim() : null);

  const enter = (c: Creds) => {
    saveSession(c);
    window.history.replaceState(null, "", window.location.pathname);
    onEnter(c);
  };

  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : "Something went wrong");

  async function createRoom() {
    setBusy(true);
    setError(null);
    rememberName();
    try {
      const r = await api<{ creds: Creds }>("create", { name });
      enter(r.creds);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function joinRoom() {
    if (code.trim().length !== 5) return setError("Enter the 5-character room code");
    setBusy(true);
    setError(null);
    rememberName();
    try {
      const r = await api<{ creds: Creds }>("join", { name, code: code.trim() });
      enter(r.creds);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function createDaily() {
    setBusy(true);
    setError(null);
    rememberName();
    try {
      const r = await api<{ creds: Creds }>("create", { name, daily: true });
      enter(r.creds);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await api("logout").catch(() => {});
    onAccount(null);
  }

  const stopSearch = useCallback(async () => {
    searchingRef.current = false;
    setSearching(false);
    if (timerRef.current) clearTimeout(timerRef.current);
    const t = ticketRef.current;
    ticketRef.current = null;
    if (t) api("unmatch", { ticket: t }).catch(() => {});
  }, []);

  const startSearch = useCallback(async () => {
    setError(null);
    rememberName();
    searchingRef.current = true;
    setSearching(true);
    const step = async () => {
      if (!searchingRef.current) return;
      try {
        const r = await api<MatchResponse>("match", { name: name || lsGet("wt.name") || "", ticket: ticketRef.current || undefined });
        if (!searchingRef.current) return;
        if (r.status === "matched") {
          searchingRef.current = false;
          setSearching(false);
          ticketRef.current = null;
          enter({ code: r.code, pid: r.pid, token: r.token });
          return;
        }
        if (r.status === "banned") {
          const until = new Date(r.until).toLocaleString();
          setError(`Quick match is paused for your device until ${until} after reports from other players. Private rooms still work.`);
          searchingRef.current = false;
          setSearching(false);
          return;
        }
        ticketRef.current = r.status === "waiting" ? r.ticket : null; // "expired" -> search again
      } catch (e) {
        searchingRef.current = false;
        setSearching(false);
        if (e instanceof ApiError && e.code === "login") {
          setAuth({ reason: "Quick match needs a free account, so repeat troublemakers can't just come back under a new name.", thenMatch: true });
        } else fail(e);
        return;
      }
      timerRef.current = setTimeout(step, 1500);
    };
    step();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  useEffect(() => {
    if (autoMatch) startSearch();
    return () => {
      searchingRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      const t = ticketRef.current;
      if (t) api("unmatch", { ticket: t }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="lobby">
      <div className="accountbar">
        {account ? (
          <>
            <span className="who">{account.username}</span>
            <small title="Daily streak">🔥 {account.stats.dailyStreak}</small>
            <button className="btn" onClick={signOut}>Sign out</button>
          </>
        ) : (
          <button className="btn" onClick={() => setAuth({ reason: null, thenMatch: false })}>Sign in</button>
        )}
      </div>
      <div className="logo" aria-hidden="true">
        {LOGO.map(([ch, m], i) => (
          <div key={i} className={`tile ${m}`} style={{ "--i": i } as CSSProperties}>
            {ch}
          </div>
        ))}
      </div>
      <h1>Wordle Together</h1>
      <p className="sub">Solve it with a friend. Both of you can type, guess and talk.</p>

      {notice && <div className="notice">{notice}</div>}

      {!account && (
        <div className="card">
          <h2>Your name</h2>
          <div className="field">
            <input className="input" value={name} maxLength={16} placeholder="Pick a nickname (optional)" onChange={(e) => setName(e.target.value)} aria-label="Your name" />
          </div>
        </div>
      )}

      <div className="card">
        <h2>Play with a friend</h2>
        <p>Create a private room and share the code or link. Up to 2 players.</p>
        <button className="btn primary lg" style={{ width: "100%" }} onClick={createRoom} disabled={busy || searching}>
          Create a room
        </button>
        <p style={{ margin: "14px 0 8px" }}>Got a code?</p>
        <div className="field">
          <input
            className="input code"
            value={code}
            maxLength={5}
            placeholder="ABCDE"
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
            onKeyDown={(e) => e.key === "Enter" && joinRoom()}
            aria-label="Room code"
          />
          <button className="btn lg" onClick={joinRoom} disabled={busy || searching}>
            Join
          </button>
        </div>
      </div>

      <div className="card">
        <h2>Daily challenge</h2>
        <p>One shared word for everyone today. Solve it together. It&apos;s ranked when you&apos;re both signed in, and your first try is the one that counts.</p>
        <div className="field">
          <button className="btn primary lg" style={{ flex: 1 }} onClick={createDaily} disabled={busy || searching}>
            Play today&apos;s word
          </button>
          <button className="btn lg" onClick={() => setShowLb(true)}>
            Leaderboard
          </button>
        </div>
      </div>

      <div className="card">
        <h2>Quick match</h2>
        <p>Get paired with a random player. Matchmade rooms use hard mode and a fair share of guesses each, and you can report or leave at any time.</p>
        {searching ? (
          <div className="searching">
            <span>
              <span className="spinner" /> &nbsp;Looking for a partner…
            </span>
            <button className="btn" onClick={stopSearch}>
              Cancel
            </button>
          </div>
        ) : (
          <button className="btn lg" style={{ width: "100%" }} onClick={startSearch} disabled={busy}>
            Find a random partner
          </button>
        )}
      </div>

      {error && <p className="err" role="alert">{error}</p>}
      {auth && (
        <AuthModal
          reason={auth.reason}
          onClose={() => setAuth(null)}
          onAuthed={(a) => {
            const again = auth.thenMatch;
            setAuth(null);
            onAccount(a);
            if (again) setTimeout(() => startSearch(), 50);
          }}
        />
      )}
      {showLb && <Leaderboard onClose={() => setShowLb(false)} />}
      <p className="note">Voice chat is optional, peer-to-peer, and only starts when both players switch it on.</p>
    </main>
  );
}
