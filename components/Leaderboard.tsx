"use client";
import { useEffect, useState } from "react";
import { api, ApiError } from "../lib/client";
import type { Leaderboard as LB } from "../lib/types";
import Modal from "./Modal";

function fmt(ms: number) {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

export default function Leaderboard({ onClose }: { onClose?: () => void }) {
  const [data, setData] = useState<LB | null>(null);
  const [tab, setTab] = useState<"today" | "skill" | "all">("today");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<LB>("leaderboard")
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't load the leaderboard"));
  }, []);

  const body = (
    <>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "today"} className={tab === "today" ? "on" : ""} onClick={() => setTab("today")}>
          Today&apos;s daily
        </button>
        <button role="tab" aria-selected={tab === "skill"} className={tab === "skill" ? "on" : ""} onClick={() => setTab("skill")}>
          Skill
        </button>
        <button role="tab" aria-selected={tab === "all"} className={tab === "all" ? "on" : ""} onClick={() => setTab("all")}>
          Most wins
        </button>
      </div>
      {error && <p className="err">{error}</p>}
      {!data && !error && <p style={{ textAlign: "center" }}><span className="spinner" /></p>}
      {data && tab === "today" && (
        <>
          <ol className="lb">
            {data.today.map((e, i) => (
              <li key={i}>
                <span className="rank">{i + 1}</span>
                <span className="who">{e.names.join(" & ")}</span>
                <span className="score">{e.won ? `${e.guesses}/6 · ${fmt(e.ms)}` : "Not solved"}</span>
              </li>
            ))}
          </ol>
          {data.today.length === 0 && <p style={{ textAlign: "center", color: "var(--muted)" }}>Nobody has finished today&apos;s word yet. Be the first!</p>}
          <p style={{ textAlign: "center", color: "var(--muted)", fontSize: 12 }}>Ranked when everyone in the room is signed in and it&apos;s your first try at today&apos;s word. Fewest guesses wins, then fastest.</p>
        </>
      )}
      {data && tab === "skill" && (
        <>
          <ol className="lb">
            {data.skill.map((e, i) => (
              <li key={i}>
                <span className="rank">{i + 1}</span>
                <span className="who">{e.username}</span>
                <span className="score">
                  {e.avg.toFixed(2)} avg · {e.solved}/{e.n}
                </span>
              </li>
            ))}
          </ol>
          {data.skill.length === 0 && <p style={{ textAlign: "center", color: "var(--muted)" }}>Nobody has played {data.skillMin} ranked dailies yet.</p>}
          <p style={{ textAlign: "center", color: "var(--muted)", fontSize: 12 }}>
            Average guesses over each player&apos;s last 30 ranked daily words (a miss counts as 7). Lower is better. Needs at least {data.skillMin} dailies, so playing more doesn&apos;t help, playing well does.
          </p>
        </>
      )}
      {data && tab === "all" && (
        <>
          <ol className="lb">
            {data.allTime.map((e, i) => (
              <li key={i}>
                <span className="rank">{i + 1}</span>
                <span className="who">{e.username}</span>
                <span className="score">{e.dailyWins} wins · best streak {e.bestStreak}</span>
              </li>
            ))}
          </ol>
          {data.allTime.length === 0 && <p style={{ textAlign: "center", color: "var(--muted)" }}>No daily wins yet.</p>}
        </>
      )}
    </>
  );
  return onClose ? (
    <Modal title="Leaderboard" onClose={onClose}>
      {body}
    </Modal>
  ) : (
    <div className="lbpage">{body}</div>
  );
}
