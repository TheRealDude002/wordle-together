"use client";
import { useCallback, useEffect, useState } from "react";
import Game from "../components/Game";
import Match from "../components/Match";
import { Account, Daily, Friends, Home, How, LeaderboardPage, Solo, Versus } from "../components/Pages";
import type { PageProps } from "../components/Pages";
import TopBar from "../components/TopBar";
import { api, loadSession, loadSettings, saveSession, saveSettings } from "../lib/client";
import type { Settings } from "../lib/client";
import { useView } from "../lib/nav";
import type { AccountInfo, Creds } from "../lib/types";

export default function Page() {
  const [view, go] = useView();
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Creds | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoMatch, setAutoMatch] = useState(false);
  const [matchKind, setMatchKind] = useState<"coop" | "duel">("coop");
  const [settings, setSettings] = useState<Settings>({ dark: false, contrast: false, reactions: true });
  const [account, setAccount] = useState<AccountInfo | null>(null);

  useEffect(() => {
    const s = loadSettings();
    setSettings(s);
    saveSettings(s);
    api<{ account: AccountInfo | null }>("me")
      .then((r) => setAccount(r.account))
      .catch(() => {});
    // An invite link (/?room=CODE) opens the join screen.
    const q = new URLSearchParams(window.location.search);
    if (q.get("room") && !window.location.hash) go(q.get("race") ? "versus" : "friends");
    const saved = loadSession();
    if (!saved) {
      setReady(true);
      return;
    }
    // Keep the previous room if it still exists (a refresh shouldn't lose your game).
    api("join", { code: saved.code, pid: saved.pid, token: saved.token, name: "" })
      .then(() => setSession(saved))
      .catch(() => saveSession(null))
      .finally(() => setReady(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const enter = useCallback(
    (c: Creds) => {
      saveSession(c);
      setSession(c);
      setNotice(null);
      setAutoMatch(false);
      go("room");
    },
    [go]
  );

  const handleExit = useCallback(
    (msg?: string, rematch?: boolean, kind?: "coop" | "duel") => {
      setSession(null);
      setNotice(msg ?? null);
      setAutoMatch(!!rematch);
      if (rematch) setMatchKind(kind ?? "coop");
      go(rematch ? "match" : "home");
      api<{ account: AccountInfo | null }>("me")
        .then((r) => setAccount(r.account))
        .catch(() => {});
    },
    [go]
  );

  // A game address with no game behind it goes home.
  useEffect(() => {
    if (ready && view === "room" && !session) go("home");
  }, [ready, view, session, go]);

  if (!ready) return null;

  if (view === "room" && session) {
    return <Game key={session.code + session.pid} session={session} settings={settings} onSettings={setSettings} onExit={handleExit} onHome={() => go("home")} />;
  }

  const props: PageProps = { account, onAccount: setAccount, onEnter: enter, notice, session, go };
  return (
    <div className="site">
      <TopBar view={view} account={account} session={session} />
      <main className="main">
        {view === "solo" ? (
          <Solo {...props} />
        ) : view === "friends" ? (
          <Friends {...props} />
        ) : view === "versus" ? (
          <Versus {...props} />
        ) : view === "match" ? (
          <Match key={autoMatch ? "again" : "match"} {...props} autoStart={autoMatch} initialKind={matchKind} />
        ) : view === "daily" ? (
          <Daily {...props} />
        ) : view === "leaderboard" ? (
          <LeaderboardPage />
        ) : view === "how" ? (
          <How />
        ) : view === "account" ? (
          <Account {...props} />
        ) : (
          <Home {...props} />
        )}
      </main>
    </div>
  );
}
