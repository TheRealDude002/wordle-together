"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, lsGet } from "../lib/client";
import type { Creds, MatchResponse } from "../lib/types";
import AuthModal from "./AuthModal";
import NameField from "./NameField";
import type { PageProps } from "./Pages";

export default function Match({ account, onAccount, onEnter, autoStart, notice }: PageProps & { autoStart: boolean }) {
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [auth, setAuth] = useState(false);
  const ticketRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveRef = useRef(false);

  const stop = useCallback(() => {
    liveRef.current = false;
    setSearching(false);
    if (timerRef.current) clearTimeout(timerRef.current);
    const t = ticketRef.current;
    ticketRef.current = null;
    if (t) api("unmatch", { ticket: t }).catch(() => {});
  }, []);

  const start = useCallback(() => {
    setError(null);
    liveRef.current = true;
    setSearching(true);
    const step = async () => {
      if (!liveRef.current) return;
      try {
        const r = await api<MatchResponse>("match", { name: lsGet("wt.name") || "", ticket: ticketRef.current || undefined });
        if (!liveRef.current) return;
        if (r.status === "matched") {
          liveRef.current = false;
          setSearching(false);
          ticketRef.current = null;
          onEnter({ code: r.code, pid: r.pid, token: r.token } as Creds);
          return;
        }
        if (r.status === "banned") {
          liveRef.current = false;
          setSearching(false);
          setError(`Quick match is paused for your device until ${new Date(r.until).toLocaleString()} after reports from other players. Private rooms still work.`);
          return;
        }
        ticketRef.current = r.status === "waiting" ? r.ticket : null; // "expired" -> search again
      } catch (e) {
        liveRef.current = false;
        setSearching(false);
        if (e instanceof ApiError && e.code === "login") setAuth(true);
        else setError(e instanceof ApiError ? e.message : "Something went wrong. Try again.");
        return;
      }
      timerRef.current = setTimeout(step, 1500);
    };
    void step();
  }, [onEnter]);

  useEffect(() => {
    if (autoStart) start();
    return () => {
      liveRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      const t = ticketRef.current;
      if (t) api("unmatch", { ticket: t }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="page">
      <h1 className="ptitle">Quick match</h1>
      <p className="lead">We pair you with another player who&apos;s looking right now. You can report or leave at any time.</p>
      {notice && <div className="notice" role="status">{notice}</div>}
      <NameField account={account} />
      <ul className="plain">
        <li>Hard mode is on: revealed hints must be reused.</li>
        <li>Each of you gets 3 of the 6 guesses while you&apos;re both active.</li>
        <li>You need a free account, so repeat troublemakers can&apos;t return under a new name.</li>
      </ul>
      {searching ? (
        <div className="searching" role="status">
          <span><span className="spinner" /> Looking for a partner…</span>
          <button className="btn" onClick={stop}>Cancel search</button>
        </div>
      ) : (
        <button className="btn primary lg" onClick={start}>Find a partner</button>
      )}
      {error && <p className="err" role="alert">{error}</p>}
      {auth && (
        <AuthModal
          reason="Quick match needs a free account, so repeat troublemakers can't just come back under a new name."
          onClose={() => setAuth(false)}
          onAuthed={(a) => {
            setAuth(false);
            onAccount(a);
            setTimeout(start, 50);
          }}
        />
      )}
    </section>
  );
}
