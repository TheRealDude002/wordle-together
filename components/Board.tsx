import type { CSSProperties } from "react";
import type { PublicDraftLetter, PublicGuess, PublicPlayer, RoundStatus } from "../lib/types";

interface Props {
  guesses: PublicGuess[];
  draft: PublicDraftLetter[];
  status: RoundStatus;
  players: PublicPlayer[];
  shake: number;
  animateFrom: number; // rows at/after this index play the flip animation
}

export default function Board({ guesses, draft, status, players, shake, animateFrom }: Props) {
  const color = (pid: string) => players.find((p) => p.pid === pid)?.color ?? 0;
  const nameOf = (pid: string) => players.find((p) => p.pid === pid)?.name ?? "";
  const rows = [];
  for (let i = 0; i < 6; i++) {
    if (i < guesses.length) {
      const g = guesses[i];
      const anim = i >= animateFrom;
      const win = anim && status === "won" && i === guesses.length - 1;
      rows.push(
        <div key={"g" + i} className={"row" + (win ? " win" : "")} role="row" aria-label={`Guess ${i + 1}: ${g.word}`}>
          <span className="by" style={{ background: `var(--c${color(g.by)})` }} title={`Guessed by ${nameOf(g.by)}`} />
          {[...g.word].map((ch, j) => (
            <div key={j} className={`tile ${g.result[j]}${anim ? " flip" : ""}`} style={{ "--i": j } as CSSProperties}>
              {ch}
            </div>
          ))}
        </div>
      );
    } else if (i === guesses.length && status === "playing") {
      rows.push(
        <div key={"d" + shake} className={"row" + (shake ? " shake" : "")} role="row" aria-label="Current guess">
          {[0, 1, 2, 3, 4].map((j) => {
            const d = draft[j];
            return d ? (
              <div key={j} className="tile filled" style={{ "--by": `var(--c${color(d.by)})` } as CSSProperties}>
                {d.ch}
              </div>
            ) : (
              <div key={j} className="tile" />
            );
          })}
        </div>
      );
    } else {
      rows.push(
        <div key={"e" + i} className="row" role="row">
          {[0, 1, 2, 3, 4].map((j) => (
            <div key={j} className="tile" />
          ))}
        </div>
      );
    }
  }
  return <div className="board">{rows}</div>;
}
