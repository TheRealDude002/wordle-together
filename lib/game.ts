// Pure game rules. No imports so it runs anywhere (server, browser, tests).

export const WORD_LEN = 5;
export const MAX_GUESSES = 6;

export type Mark = "g" | "y" | "b"; // green / yellow / gray

/** Standard Wordle scoring, correct for repeated letters. Returns e.g. "gybbg". */
export function evaluate(guess: string, answer: string): string {
  const res: Mark[] = Array(WORD_LEN).fill("b");
  const left: Record<string, number> = {};
  for (let i = 0; i < WORD_LEN; i++) {
    if (guess[i] === answer[i]) res[i] = "g";
    else left[answer[i]] = (left[answer[i]] || 0) + 1;
  }
  for (let i = 0; i < WORD_LEN; i++) {
    if (res[i] === "g") continue;
    const c = guess[i];
    if (left[c] > 0) {
      res[i] = "y";
      left[c]--;
    }
  }
  return res.join("");
}

const ORD = ["1st", "2nd", "3rd", "4th", "5th"];

/** Hard-mode rule: every revealed hint must be reused. Returns an error message or null. */
export function hardModeViolation(
  guess: string,
  history: { word: string; result: string }[]
): string | null {
  for (const h of history) {
    const need: Record<string, number> = {};
    for (let i = 0; i < WORD_LEN; i++) {
      if (h.result[i] === "g") {
        if (guess[i] !== h.word[i]) return `${ORD[i]} letter must be ${h.word[i].toUpperCase()}`;
        need[h.word[i]] = (need[h.word[i]] || 0) + 1;
      } else if (h.result[i] === "y") {
        need[h.word[i]] = (need[h.word[i]] || 0) + 1;
      }
    }
    const have: Record<string, number> = {};
    for (const c of guess) have[c] = (have[c] || 0) + 1;
    for (const c of Object.keys(need)) {
      if ((have[c] || 0) < need[c]) return `Guess must contain ${c.toUpperCase()}`;
    }
  }
  return null;
}

/** Best known state per letter, for coloring the on-screen keyboard. */
export function keyboardStates(
  guesses: { word: string; result: string }[]
): Record<string, Mark> {
  const rank: Record<Mark, number> = { b: 0, y: 1, g: 2 };
  const out: Record<string, Mark> = {};
  for (const g of guesses) {
    for (let i = 0; i < WORD_LEN; i++) {
      const c = g.word[i];
      const m = g.result[i] as Mark;
      if (!out[c] || rank[m] > rank[out[c]]) out[c] = m;
    }
  }
  return out;
}
