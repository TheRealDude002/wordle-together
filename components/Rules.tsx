import { RANDOM_QUOTA_PUBLIC } from "../lib/types";

export default function Rules() {
  return (
    <div className="rules">
      <p>
        Find the hidden 5-letter word in 6 guesses. After each guess, every tile shows how close that letter is.
      </p>
      <div className="legend"><div className="tile g">W</div><span>Right letter, right spot</span></div>
      <div className="legend"><div className="tile y">O</div><span>Right letter, wrong spot</span></div>
      <div className="legend"><div className="tile b">R</div><span>Letter isn&apos;t in the word</span></div>

      <h3>Playing with a partner</h3>
      <ul>
        <li>The board unlocks once both of you are in the room.</li>
        <li>Either of you can type letters, delete and press Enter. Each letter is written in its author&apos;s ink, blue or magenta.</li>
        <li>Turn on Voice to talk. It only starts when you both switch it on.</li>
        <li>Quick reactions are preset phrases and emoji, nothing typed.</li>
      </ul>

      <h3>Racing</h3>
      <ul>
        <li>In a race you each get your own board for the same word, with a shared clock. It starts with a 3-2-1.</li>
        <li>You only see how many guesses and letters your opponent has used, blurred. Boards are revealed side by side when you&apos;ve both finished or time runs out.</li>
        <li>Fewest guesses wins. If you both need the same number, the faster finish wins. If only one of you solves it, that player wins.</li>
        <li>There&apos;s no voice chat in a race.</li>
      </ul>

      <h3>Time attack</h3>
      <ul>
        <li>Solo only. Solve one word before the clock runs out. Every new word starts a fresh clock.</li>
      </ul>

      <h3>Daily word</h3>
      <ul>
        <li>Everyone gets the same word each day, solo or with a partner.</li>
        <li>You&apos;re ranked on the leaderboard when everyone in the room is signed in and it&apos;s your first try.</li>
      </ul>

      <h3>Fair play in quick match</h3>
      <ul>
        <li>Hard mode is always on: revealed hints must be reused.</li>
        <li>Each player gets {RANDOM_QUOTA_PUBLIC} of the 6 guesses while their partner is active.</li>
        <li>You can&apos;t instantly erase letters your partner just typed.</li>
        <li>Report a player any time. Several reports from different players lead to a matchmaking ban.</li>
      </ul>
    </div>
  );
}
