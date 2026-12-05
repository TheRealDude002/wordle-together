import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, hardModeViolation, keyboardStates } from "../lib/game.ts";
import { isLocalWord, answerCount, validCount, pickAnswer } from "../lib/words.ts";

test("evaluate: exact + repeated letters", () => {
  assert.equal(evaluate("crane", "crane"), "ggggg");
  assert.equal(evaluate("speed", "abide"), "bbyby");
  assert.equal(evaluate("allee", "apple"), "gybbg");
});

test("hard mode", () => {
  const hist = [{ word: "slate", result: "bbgbg" }];
  assert.equal(hardModeViolation("grape", hist), null);
  assert.equal(hardModeViolation("stove", hist), "3rd letter must be A");
  assert.equal(hardModeViolation("crown", [{ word: "pearl", result: "bybbb" }]), "Guess must contain E");
});

test("keyboard states keep best mark", () => {
  const k = keyboardStates([
    { word: "slate", result: "bbgbg" },
    { word: "stale", result: "ybbbb" },
  ]);
  assert.equal(k.a, "g");
  assert.equal(k.s, "y");
  assert.equal(k.t, "b");
});

test("dictionary", () => {
  assert.ok(validCount > 6000 && answerCount > 1500);
  for (const w of ["crane", "about", "house", "later", "zonal"]) assert.ok(isLocalWord(w), w);
  assert.ok(!isLocalWord("xqzvk"));
  const { word, used } = pickAnswer([]);
  assert.match(word, /^[a-z]{5}$/);
  assert.deepEqual(used, [word]);
});
