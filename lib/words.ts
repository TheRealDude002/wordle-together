import { VALID_WORDS, ANSWER_WORDS } from "./words-data.ts";

const valid = new Set(VALID_WORDS.split(" "));
const answers = ANSWER_WORDS.split(" ");
for (const a of answers) valid.add(a);

export const answerCount = answers.length;
export const answerAt = (i: number): string => answers[i];
export const validCount = valid.size;

/** Is this word in the bundled dictionary? */
export function isLocalWord(w: string): boolean {
  return valid.has(w);
}

/** Random solution, avoiding words already used (the list resets when nearly exhausted). */
export function pickAnswer(used: string[]): { word: string; used: string[] } {
  let pool = answers;
  let u = used;
  if (used.length > answers.length - 50) u = [];
  const taken = new Set(u);
  pool = answers.filter((w) => !taken.has(w));
  const word = pool[Math.floor(Math.random() * pool.length)];
  return { word, used: [...u, word] };
}
