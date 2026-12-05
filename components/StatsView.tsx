"use client";
import type { AccountInfo } from "../lib/types";

const MODE_LABELS: [keyof AccountInfo["stats"]["modes"], string][] = [
  ["daily", "Daily word"],
  ["solo", "Solo"],
  ["friends", "With a friend"],
  ["random", "Quick match"],
  ["duel", "Races"],
];
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

/** Account-wide statistics: used on the account page and in the in-game stats popup. */
export default function StatsView({ account, compact = false }: { account: AccountInfo; compact?: boolean }) {
  const s = account.stats;
  const solved = s.dist.reduce((a, b) => a + b, 0);
  const avgGuesses = solved ? s.dist.reduce((sum, n, i) => sum + n * (i + 1), 0) / solved : 0;
  const top = Math.max(1, ...s.dist);
  const skill = s.dailyScores.length ? s.dailyScores.reduce((a, b) => a + b, 0) / s.dailyScores.length : 0;
  const { strikes, banned } = account.ranked;

  return (
    <div className={`statsview${compact ? " compact" : ""}`}>
      {banned && (
        <p className="banbox" role="alert">
          <b>Banned from leaderboards.</b> Several of your daily words were solved in a way that suggests the answer was known in advance.
          You can still play, but your results aren&apos;t ranked.
        </p>
      )}
      {!banned && strikes > 0 && (
        <p className="strikebox" role="status">
          {strikes} of 3 strikes. A daily solved on the first guess, or right after a guess with no matching letters, isn&apos;t ranked. Three strikes in 90 days bans you from the leaderboards.
        </p>
      )}

      <div className="stats">
        <div><b>{s.played}</b><span>Played</span></div>
        <div><b>{pct(s.won, s.played)}</b><span>Win %</span></div>
        <div><b>{s.streak}</b><span>Streak</span></div>
        <div><b>{s.bestStreak}</b><span>Best</span></div>
      </div>

      <h3>Guess distribution</h3>
      <ol className="dist" aria-label="Words solved by number of guesses">
        {s.dist.map((n, i) => (
          <li key={i}>
            <span className="n">{i + 1}</span>
            <span className="bar" style={{ width: `${Math.max(7, (n / top) * 100)}%` }} data-on={n > 0 ? "" : undefined}>
              {n}
            </span>
          </li>
        ))}
      </ol>
      <p className="avgline">{solved ? `Average ${avgGuesses.toFixed(2)} guesses per solve` : "Solve a word to start your chart"}</p>

      <h3>Daily word</h3>
      <dl className="minifacts">
        <div><dt>Streak</dt><dd>{s.dailyStreak}</dd></div>
        <div><dt>Best streak</dt><dd>{s.bestDailyStreak}</dd></div>
        <div><dt>Solved</dt><dd>{s.dailyWins}<small>/{s.dailyPlayed}</small></dd></div>
        <div>
          <dt>Skill</dt>
          <dd>{s.dailyScores.length >= 5 ? skill.toFixed(2) : "–"}</dd>
        </div>
      </dl>
      <p className="avgline">
        {s.dailyScores.length >= 5
          ? `Average guesses over your last ${s.dailyScores.length} ranked dailies (a miss counts as 7). Lower is better.`
          : `Play ${5 - s.dailyScores.length} more ranked ${5 - s.dailyScores.length === 1 ? "daily" : "dailies"} to get a skill score.`}
      </p>

      {!compact && (
        <>
          <h3>By mode</h3>
          <table className="modes-t">
            <thead>
              <tr><th>Mode</th><th>Played</th><th>Won</th><th>Win %</th></tr>
            </thead>
            <tbody>
              {MODE_LABELS.map(([k, label]) => (
                <tr key={k}>
                  <td>{label}</td>
                  <td>{s.modes[k].played}</td>
                  <td>{s.modes[k].won}</td>
                  <td>{pct(s.modes[k].won, s.modes[k].played)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="avgline">The guess chart, streaks and per-mode numbers start from this update. In races, &ldquo;won&rdquo; means you won the race.</p>
        </>
      )}
    </div>
  );
}
