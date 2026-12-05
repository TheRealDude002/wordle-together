"use client";
import type { CSSProperties } from "react";
import type { View } from "../lib/nav";
import { hrefFor } from "../lib/nav";
import type { AccountInfo, Creds } from "../lib/types";

const LINKS: { view: View; label: string }[] = [
  { view: "home", label: "Play" },
  { view: "daily", label: "Daily" },
  { view: "leaderboard", label: "Leaderboard" },
  { view: "how", label: "How to play" },
];

/** Which top-level link a page belongs under. */
function section(v: View): View {
  if (v === "solo" || v === "friends" || v === "versus" || v === "match") return "home";
  return v;
}

export function Wordmark() {
  return (
    <a className="wordmark" href={hrefFor("home")} aria-label="Wordle Together, home">
      <span className="wm-tiles" aria-hidden="true">
        <i style={{ "--ink": "var(--blue)" } as CSSProperties}>W</i>
        <i style={{ "--ink": "var(--pink)" } as CSSProperties}>T</i>
      </span>
      <span className="wm-text">Wordle Together</span>
    </a>
  );
}

export default function TopBar({ view, account, session }: { view: View; account: AccountInfo | null; session: Creds | null }) {
  const here = section(view);
  return (
    <header className="topnav">
      <Wordmark />
      <nav aria-label="Main">
        {LINKS.map((l) => (
          <a key={l.view} href={hrefFor(l.view)} aria-current={here === l.view ? "page" : undefined}>
            {l.label}
          </a>
        ))}
      </nav>
      <div className="navend">
        {session && (
          <a className="resume" href={hrefFor("room")}>
            Back to game
          </a>
        )}
        <a className="acct" href={hrefFor("account")} aria-current={view === "account" ? "page" : undefined}>
          {account ? account.username : "Sign in"}
        </a>
      </div>
    </header>
  );
}
