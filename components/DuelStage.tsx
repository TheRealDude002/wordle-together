"use client";
import type { CSSProperties, ReactNode } from "react";
import type { BoardStatus, PublicState } from "../lib/types";
import Board from "./Board";

export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
const fmtTook = (ms: number | null) => (ms == null ? "" : ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

/** The opponent's board while the race runs: only how many rows and letters, softly blurred, never letters or colours. */
function BlurBoard({ guesses, draftLen, finished, color }: { guesses: number; draftLen: number; finished: boolean; color: number }) {
  return (
    <div className="board blurred" style={{ "--oc": `var(--c${color})` } as CSSProperties} aria-hidden="true">
      {Array.from({ length: 6 }, (_, i) => (
        <div className="row" key={i}>
          {Array.from({ length: 5 }, (_, j) => {
            const on = i < guesses || (i === guesses && !finished && j < draftLen);
            return <div key={j} className={`tile${on ? " ghost" : ""}`} />;
          })}
        </div>
      ))}
    </div>
  );
}

const outcome = (s: BoardStatus, guesses: number, ms: number | null) =>
  s === "won" ? `Solved in ${guesses}${ms != null ? ` · ${fmtTook(ms)}` : ""}` : s === "timeout" ? "Time ran out" : s === "lost" ? "Out of guesses" : "Didn't finish";

/** Boards are swapped only if both players choose to share, so nobody gives their technique away for free. */
function SharePanel({ pub, foeName, onShare }: { pub: PublicState; foeName: string; onShare: () => void }) {
  const s = pub.duel!.share;
  const text = s.me
    ? `You've shared your board. You'll see ${foeName}'s if they share too.`
    : s.opp
      ? `${foeName} shared their board. Share yours to swap.`
      : `Boards stay private unless you both share.`;
  return (
    <div className="sharepanel" role="status">
      <p>{text}</p>
      {!s.me && (
        <button className="btn lg" onClick={onShare}>
          Share my board
        </button>
      )}
    </div>
  );
}

function Result({ pub, onRematch, onHome, onShare }: { pub: PublicState; onRematch: () => void; onHome: () => void; onShare: () => void }) {
  const d = pub.duel!;
  const res = d.result!;
  const me = pub.players.find((p) => p.pid === pub.me)!;
  const foe = pub.players.find((p) => p.pid !== pub.me);
  const mine = res.boards[pub.me];
  const theirs = foe ? res.boards[foe.pid] : undefined;
  const iWon = res.winner === pub.me;
  const foeName = foe?.name ?? "Opponent";
  const headline = res.winner === null ? (res.reason === "nobody" ? "Nobody got it" : "It's a tie") : iWon ? "You win" : `${foeName} wins`;
  let why = "";
  if (res.reason === "only-solver") why = iWon ? `Only you solved it.` : `Only ${foeName} solved it.`;
  else if (res.reason === "fewer-guesses") why = `${iWon ? "You" : foeName} solved it in fewer guesses (${Math.min(mine.count, theirs?.count ?? 9)} vs ${Math.max(mine.count, theirs?.count ?? 0)}).`;
  else if (res.reason === "faster") {
    const gap = Math.abs((mine.ms ?? 0) - (theirs?.ms ?? 0));
    why = `Same number of guesses, ${iWon ? "you were" : `${foeName} was`} faster by ${fmtTook(gap)}.`;
  } else if (res.reason === "tie") why = "Same guesses, same time.";
  else why = "Time ran out or everyone used all six guesses.";
  const myWins = d.wins[pub.me] || 0;
  const foeWins = foe ? d.wins[foe.pid] || 0 : 0;
  return (
    <section className="duel-result" aria-live="polite">
      <h2 className={iWon ? "won" : ""}>{headline}</h2>
      <p className="why">{why}</p>
      <p className="theword">
        The word was <b>{pub.round.answer}</b>
      </p>
      <div className="sidebyside">
        <figure>
          <figcaption>
            <span className="dot" style={{ background: `var(--c${me.color})` }} /> <b>You</b>
            <small>{outcome(mine.status, mine.count, mine.ms)}</small>
          </figcaption>
          <Board guesses={mine.guesses} draft={[]} status="lost" players={pub.players} shake={0} animateFrom={99} />
        </figure>
        {foe && theirs && (
          <figure>
            <figcaption>
              <span className="dot" style={{ background: `var(--c${foe.color})` }} /> <b>{foe.name}</b>
              <small>{outcome(theirs.status, theirs.count, theirs.ms)}</small>
            </figcaption>
            {theirs.hidden ? (
              <BlurBoard guesses={theirs.count} draftLen={0} finished color={foe.color} />
            ) : (
              <Board guesses={theirs.guesses} draft={[]} status="lost" players={pub.players} shake={0} animateFrom={99} />
            )}
          </figure>
        )}
      </div>
      {foe && !(d.share.me && d.share.opp) && <SharePanel pub={pub} foeName={foeName} onShare={onShare} />}
      <p className="score">
        Score: you {myWins}, {foeName} {foeWins}
      </p>
      <div className="actions">
        <button className="btn primary lg" onClick={onRematch}>
          Rematch
        </button>
        <button className="btn lg" onClick={onHome}>
          Home
        </button>
      </div>
    </section>
  );
}

interface Props {
  pub: PublicState;
  now: number; // server-synced clock
  shake: number;
  animFrom: number;
  keyboard: ReactNode;
  waiting: ReactNode; // the "waiting for your opponent" panel, or null
  onRematch: () => void;
  onHome: () => void;
  onShare: () => void;
}

export default function DuelStage({ pub, now, shake, animFrom, keyboard, waiting, onRematch, onHome, onShare }: Props) {
  const d = pub.duel!;
  if (d.over && d.result) return <Result pub={pub} onRematch={onRematch} onHome={onHome} onShare={onShare} />;
  const t = pub.timer;
  const counting = !!t && t.startsAt > now && !waiting;
  const left = t ? (t.endsAt ? t.endsAt - Math.max(now, t.startsAt) : 0) : 0;
  const me = pub.players.find((p) => p.pid === pub.me)!;
  const opp = d.opp;
  const oppColor = pub.players.find((p) => p.pid !== pub.me)?.color ?? 1;
  const mineDone = pub.round.status !== "playing";
  return (
    <div className="duel">
      {t && t.endsAt > 0 && !waiting && (
        <div className={`clock${left <= 30_000 && !counting ? " low" : ""}`} role="timer" aria-label="Time left">
          {fmtClock(left)}
        </div>
      )}
      <section className="duel-me" aria-label="Your board">
        <div className="duel-head">
          <span className="dot" style={{ background: `var(--c${me.color})` }} />
          <b>You</b>
          <small>
            {pub.round.guesses.length}/6 guesses
          </small>
        </div>
        <div className={`stage${waiting ? " locked" : ""}`}>
          <Board guesses={pub.round.guesses} draft={pub.round.draft} status={mineDone ? "lost" : "playing"} players={pub.players} shake={shake} animateFrom={animFrom} />
          {waiting}
          {counting && t && (
            <div className="countdown" role="status" aria-live="assertive">
              <small>Race starts in</small>
              <b>{Math.max(1, Math.ceil((t.startsAt - now) / 1000))}</b>
            </div>
          )}
        </div>
        {mineDone && (
          <p className="duel-note" role="status">
            {pub.round.status === "won" ? `You solved it in ${pub.round.guesses.length}.` : pub.round.timedOut ? "Time ran out." : "You're out of guesses."} Waiting for {opp?.name ?? "your opponent"} to finish…
          </p>
        )}
        {mineDone && !d.share.me && (
          <button className="btn sharebtn" onClick={onShare}>
            Share my board after the race
          </button>
        )}
        {mineDone && d.share.me && <p className="duel-note">Board shared. You&apos;ll see theirs only if they share too.</p>}
        {keyboard}
      </section>
      <aside className="duel-opp" aria-label="Opponent's board, hidden until the race ends">
        <div className="duel-head">
          <span className="dot" style={{ background: `var(--c${oppColor})` }} />
          <b>{opp?.name ?? "Opponent"}</b>
          <small>{opp ? (opp.finished ? "Finished" : `${opp.guesses}/6 guesses`) : "Not here yet"}</small>
        </div>
        <BlurBoard guesses={opp?.guesses ?? 0} draftLen={opp?.draftLen ?? 0} finished={!!opp?.finished} color={oppColor} />
        <p className="hiddennote">Their board stays hidden. After the race, boards are swapped only if you both choose to share.</p>
      </aside>
    </div>
  );
}
