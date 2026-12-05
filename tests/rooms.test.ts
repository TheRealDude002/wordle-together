process.env.DICT_API = "off";
import { test } from "node:test";
import assert from "node:assert/strict";

const { store } = await import("../lib/store.ts");
const rooms = await import("../lib/rooms.ts");
const mm = await import("../lib/matchmaking.ts");
const safety = await import("../lib/safety.ts");
type Room = import("../lib/rooms.ts").Room;

const ip = (n: number) => safety.hashIp("10.0.0." + n);
let dev = 0;
const D = () => "dev" + ++dev;

async function setRoom(code: string, fn: (r: Room) => void) {
  const r = (await store.get<Room>("room:" + code))!;
  fn(r);
  await store.set("room:" + code, r, 3600);
}
async function type(code: string, c: { pid: string; token: string }, word: string) {
  for (const ch of word) await rooms.act(code, c.pid, c.token, { type: "letter", ch });
}
const noCooldown = (code: string) => setRoom(code, (r) => r.players.forEach((p) => (p.lastSubmit = 0)));

test("friends room: join, both type, win, next word", async () => {
  const { room, creds } = await rooms.createRoom("friends", [{ name: "Ann", device: D(), ip: ip(1) }]);
  const code = room.code;
  const b = await rooms.joinRoom(code, { name: "Bob", device: D(), ip: ip(2) });
  const c = await rooms.joinRoom(code, { name: "Eve", device: D(), ip: ip(3) }).catch((e) => e);
  assert.match(String(c.message), /full/);
  await setRoom(code, (r) => (r.round.answer = "crane"));

  await rooms.act(code, creds[0].pid, creds[0].token, { type: "letter", ch: "c" });
  await rooms.act(code, b.pid, b.token, { type: "letter", ch: "r" }); // partner contributes
  await type(code, b, "ane");
  const st = await rooms.act(code, creds[0].pid, creds[0].token, { type: "submit" });
  assert.equal(st.round.status, "won");
  assert.equal(st.round.answer, "crane");
  assert.equal(st.round.guesses[0].result, "ggggg");
  assert.equal(st.stats.won, 1);

  const st2 = await rooms.act(code, b.pid, b.token, { type: "next", n: st.round.n });
  assert.equal(st2.round.n, 2);
  assert.equal(st2.round.status, "playing");
  assert.equal(st2.round.answer, undefined, "answer hidden while playing");
});

test("answer never leaks while playing; gibberish rejected", async () => {
  const { room, creds } = await rooms.createRoom("solo", [{ name: "A", device: D(), ip: ip(1) }]);
  const c = creds[0];
  await type(room.code, c, "xqzvk");
  await assert.rejects(rooms.act(room.code, c.pid, c.token, { type: "submit" }), /Not in word list/);
  const pr = await rooms.poll(room.code, c.pid, c.token, -1, 0);
  assert.equal(pr.state?.round.answer, undefined);
  assert.equal(JSON.stringify(pr).includes(room.round.answer), false);
});

test("bad token is rejected", async () => {
  const { room } = await rooms.createRoom("friends", [{ name: "A", device: D(), ip: ip(1) }]);
  await assert.rejects(rooms.poll(room.code, "nope", "nope", 0, 0), /not in this room/);
});

test("random room: hard mode + per-player quota + cooldown", async () => {
  const { room, creds } = await rooms.createRoom("random", [
    { name: "A", device: D(), ip: ip(1) },
    { name: "B", device: D(), ip: ip(2) },
  ]);
  const code = room.code;
  const [A, B] = creds;
  await setRoom(code, (r) => (r.round.answer = "crane"));
  assert.equal((await rooms.poll(code, A.pid, A.token, -1, 0)).state?.hard, true);

  await type(code, A, "slate");
  await rooms.act(code, A.pid, A.token, { type: "submit" });
  // cooldown
  await type(code, A, "grape");
  await assert.rejects(rooms.act(code, A.pid, A.token, { type: "submit" }), /Slow down/);
  await noCooldown(code);
  await rooms.act(code, A.pid, A.token, { type: "submit" });
  // hard-mode: must keep A in 3rd place and E at the end
  await noCooldown(code);
  await type(code, A, "stove");
  await assert.rejects(rooms.act(code, A.pid, A.token, { type: "submit" }), /3rd letter must be A/);
  for (let i = 0; i < 5; i++) await rooms.act(code, A.pid, A.token, { type: "back" }).catch(() => {});
  await setRoom(code, (r) => (r.round.draft = []));
  await type(code, A, "frame");
  await rooms.act(code, A.pid, A.token, { type: "submit" });
  await noCooldown(code);
  // partner is active -> A has now used all 3 of their guesses
  await rooms.act(code, B.pid, B.token, { type: "back" });
  await type(code, A, "brace");
  await assert.rejects(rooms.act(code, A.pid, A.token, { type: "submit" }), /used your 3 guesses/);
  // B can still guess
  await rooms.act(code, B.pid, B.token, { type: "submit" });
  const s = await rooms.poll(code, B.pid, B.token, -1, 0);
  assert.equal(s.state?.round.guesses.length, 4);
  assert.equal(s.state?.quota?.used, 1);
});

test("random room: an absent partner can't cap your guesses", async () => {
  const { room, creds } = await rooms.createRoom("random", [
    { name: "A", device: D(), ip: ip(1) },
    { name: "B", device: D(), ip: ip(2) },
  ]);
  const [A] = creds;
  await setRoom(room.code, (r) => {
    r.round.answer = "crane";
    r.players[1].lastAct = Date.now() - 5 * 60_000; // B has been idle for 5 minutes
  });
  for (const w of ["slate", "grape", "frame", "brace"]) {
    await type(room.code, A, w);
    await rooms.act(room.code, A.pid, A.token, { type: "submit" });
    await noCooldown(room.code);
  }
  const s = await rooms.poll(room.code, A.pid, A.token, -1, 0);
  assert.equal(s.state?.round.guesses.length, 4);
});

test("random room: can't instantly wipe partner's letters, can after grace", async () => {
  const { room, creds } = await rooms.createRoom("random", [
    { name: "A", device: D(), ip: ip(1) },
    { name: "B", device: D(), ip: ip(2) },
  ]);
  const [A, B] = creds;
  await rooms.act(room.code, A.pid, A.token, { type: "letter", ch: "x" });
  await assert.rejects(rooms.act(room.code, B.pid, B.token, { type: "back" }), /moment/);
  await rooms.act(room.code, A.pid, A.token, { type: "back" }); // own letter: fine
  await rooms.act(room.code, A.pid, A.token, { type: "letter", ch: "y" });
  await setRoom(room.code, (r) => (r.round.draft[0].at -= 10_000));
  const st = await rooms.act(room.code, B.pid, B.token, { type: "back" });
  assert.equal(st.round.draft.length, 0);
});

test("voice signalling is delivered only to the partner, in order", async () => {
  const { room, creds } = await rooms.createRoom("friends", [{ name: "A", device: D(), ip: ip(1) }]);
  const b = await rooms.joinRoom(room.code, { name: "B", device: D(), ip: ip(2) });
  const [A] = creds;
  await rooms.act(room.code, A.pid, A.token, { type: "signal", kind: "offer", data: { sid: 1, sdp: "x" } });
  await rooms.act(room.code, A.pid, A.token, { type: "signal", kind: "ice", data: { sid: 1 } });
  const forB = await rooms.poll(room.code, b.pid, b.token, -1, 0);
  assert.deepEqual(forB.signals.map((s) => s.kind), ["offer", "ice"]);
  const forA = await rooms.poll(room.code, A.pid, A.token, -1, 0);
  assert.equal(forA.signals.length, 0);
  const next = await rooms.poll(room.code, b.pid, b.token, -1, forB.signals[0].id);
  assert.deepEqual(next.signals.map((s) => s.kind), ["ice"]);
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "signal", kind: "evil", data: 1 }), /bad signal/);
});

test("matchmaking pairs two searchers, and one waiting searcher gets the room via poll", async () => {
  await store.del("mm:queue");
  const a = D(), b = D();
  const r1 = await mm.findMatch({ name: "A", device: a, ip: ip(1) });
  assert.equal(r1.status, "waiting");
  const r2 = await mm.findMatch({ name: "B", device: b, ip: ip(2) });
  assert.equal(r2.status, "matched");
  const r1b = await mm.findMatch({ name: "A", device: a, ip: ip(1), ticket: (r1 as any).ticket });
  assert.equal(r1b.status, "matched");
  assert.equal((r1b as any).code, (r2 as any).code);
  assert.notEqual((r1b as any).pid, (r2 as any).pid);
});

test("matchmaking never pairs you with yourself", async () => {
  await store.del("mm:queue");
  const a = D();
  await mm.findMatch({ name: "A", device: a, ip: ip(1) });
  const again = await mm.findMatch({ name: "A", device: a, ip: ip(1) });
  assert.equal(again.status, "waiting");
});

test("report -> pair blocked from rematching; ends room quietly", async () => {
  await store.del("mm:queue");
  const a = D(), b = D();
  const w = await mm.findMatch({ name: "A", device: a, ip: ip(1) });
  const m = (await mm.findMatch({ name: "B", device: b, ip: ip(2) })) as any;
  const wa = (await mm.findMatch({ name: "A", device: a, ip: ip(1), ticket: (w as any).ticket })) as any;
  await rooms.report(wa.code, wa.pid, wa.token);
  const st = await rooms.poll(m.code, m.pid, m.token, -1, 0);
  assert.equal(st.state?.closed, "partner-left"); // reported player isn't told
  await mm.cancelMatch("x");
  const x1 = await mm.findMatch({ name: "A", device: a, ip: ip(1) });
  assert.equal(x1.status, "waiting");
  const x2 = await mm.findMatch({ name: "B", device: b, ip: ip(2) });
  assert.equal(x2.status, "waiting", "blocked pair must not rematch");
  await mm.cancelMatch((x1 as any).ticket);
  await mm.cancelMatch((x2 as any).ticket);
});

test("3 distinct reporters -> ban; strikes -> probation tier isolates players", async () => {
  const troll = D();
  const tip = ip(99);
  // the same reporter twice still counts once
  const same = D();
  for (let i = 0; i < 2; i++) {
    const r = await safety.recordReport({ reporter: same, target: troll, targetIp: tip, count: true });
    assert.equal(r.banned, false);
  }
  assert.equal((await safety.recordReport({ reporter: D(), target: troll, targetIp: tip, count: true })).banned, false);
  const r = await safety.recordReport({ reporter: D(), target: troll, targetIp: tip, count: true });
  assert.equal(r.banned, true); // third distinct reporter
  const st = await safety.standing(troll, tip);
  assert.equal(st.banned, true);
  const res = await mm.findMatch({ name: "T", device: troll, ip: tip });
  assert.equal(res.status, "banned");

  // probation player (strike but no active ban) is only matched with other probation players
  await store.del("mm:queue");
  const p1 = D();
  await store.set(`strike:${p1}`, 1, 3600);
  const n1 = D();
  const w1 = await mm.findMatch({ name: "P", device: p1, ip: ip(50) });
  assert.equal(w1.status, "waiting");
  const nn = await mm.findMatch({ name: "N", device: n1, ip: ip(51) });
  assert.equal(nn.status, "waiting", "normal player must not be paired with probation player");
  const p2 = D();
  await store.set(`strike:${p2}`, 1, 3600);
  const pp = await mm.findMatch({ name: "P2", device: p2, ip: ip(52) });
  assert.equal(pp.status, "matched");
  await mm.cancelMatch((nn as any).ticket);
});

test("reports from a brand-new room or same network don't count toward bans", async () => {
  const target = D();
  for (let i = 0; i < 5; i++) {
    const r = await safety.recordReport({ reporter: D(), target, targetIp: ip(7), count: false });
    assert.equal(r.banned, false);
  }
  assert.equal((await safety.standing(target, ip(7))).banned, false);
});

test("rate limiter", async () => {
  const k = "t" + Math.random();
  for (let i = 0; i < 3; i++) assert.equal(await safety.rateLimit(k, 3), true);
  assert.equal(await safety.rateLimit(k, 3), false);
});

test("names are sanitised", () => {
  assert.equal(rooms.cleanName("  Ann   <b>Lee</b> "), "Ann bLeeb");
  assert.notEqual(rooms.cleanName("fuckface"), "fuckface");
  assert.ok(rooms.cleanName("").length > 2);
});

test("friends room is locked until the partner joins, and re-locks if they leave", async () => {
  const { room, creds } = await rooms.createRoom("friends", [{ name: "A", device: D(), ip: ip(1) }]);
  const [A] = creds;
  const pr = await rooms.poll(room.code, A.pid, A.token, -1, 0);
  assert.equal(pr.state?.needsPartner, true);
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "letter", ch: "a" }), /Waiting for your partner/);
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "back" }), /Waiting for your partner/);
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "submit" }), /Waiting for your partner/);
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "next", force: true }), /Waiting for your partner/);

  const b = await rooms.joinRoom(room.code, { name: "B", device: D(), ip: ip(2) });
  const st = await rooms.act(room.code, A.pid, A.token, { type: "letter", ch: "a" });
  assert.equal(st.needsPartner, false);
  assert.equal(st.round.draft.length, 1);

  // partner leaves: board locks again, letters already typed stay
  await rooms.act(room.code, b.pid, b.token, { type: "leave" });
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "letter", ch: "b" }), /Waiting for your partner/);
  const again = await rooms.joinRoom(room.code, { name: "C", device: D(), ip: ip(3) });
  await rooms.act(room.code, again.pid, again.token, { type: "letter", ch: "b" });
});

test("solo room: playable alone, nobody can join, no voice or reactions, endless words", async () => {
  const { room, creds } = await rooms.createRoom("solo", [{ name: "Solo", device: D(), ip: ip(1) }]);
  const [S] = creds;
  assert.equal((await rooms.poll(room.code, S.pid, S.token, -1, 0)).state?.needsPartner, false);
  await assert.rejects(rooms.joinRoom(room.code, { name: "X", device: D(), ip: ip(2) }), /solo game/);
  await assert.rejects(rooms.act(room.code, S.pid, S.token, { type: "voice", on: true }), /needs a partner/);
  await assert.rejects(rooms.act(room.code, S.pid, S.token, { type: "react", e: "party" }), /two players/);
  await setRoom(room.code, (r) => (r.round.answer = "crane"));
  await type(room.code, S, "crane");
  const st = await rooms.act(room.code, S.pid, S.token, { type: "submit" });
  assert.equal(st.round.status, "won");
  assert.equal(st.mode, "solo");
  const next = await rooms.act(room.code, S.pid, S.token, { type: "next", n: st.round.n });
  assert.equal(next.round.n, 2);
  // a solo player may skip a word
  const skipped = await rooms.act(room.code, S.pid, S.token, { type: "next", force: true });
  assert.equal(skipped.round.n, 3);
});

// ---------------------------------------------------------------- race (duel) mode and time attack
async function startedDuel(answer = "plumb", limitMin = 5) {
  const { room, creds } = await rooms.createRoom("duel", [{ name: "A", device: D(), ip: ip(1) }], { limitMin });
  const A = creds[0];
  const B = await rooms.joinRoom(room.code, { name: "B", device: D(), ip: ip(2) });
  await setRoom(room.code, (r) => {
    r.round.answer = answer;
    r.round.startedAt = Date.now() - 1000; // skip the countdown
    r.round.endsAt = r.round.startedAt + limitMin * 60_000;
  });
  return { code: room.code, A, B };
}
const guess = async (code: string, c: { pid: string; token: string }, w: string) => {
  await type(code, c, w);
  return rooms.act(code, c.pid, c.token, { type: "submit" });
};

test("race: locked until the opponent joins, then a countdown, no voice", async () => {
  const { room, creds } = await rooms.createRoom("duel", [{ name: "A", device: D(), ip: ip(1) }], { limitMin: 5 });
  const A = creds[0];
  assert.equal((await rooms.poll(room.code, A.pid, A.token, -1, 0)).state?.needsPartner, true);
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "letter", ch: "a" }), /Waiting for your opponent/);
  const B = await rooms.joinRoom(room.code, { name: "B", device: D(), ip: ip(2) });
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "letter", ch: "a" }), /Get ready/);
  const st = (await rooms.poll(room.code, A.pid, A.token, -1, 0)).state!;
  assert.ok(st.timer && st.timer.startsAt > st.timer.now, "countdown is running");
  await assert.rejects(rooms.act(room.code, B.pid, B.token, { type: "voice", on: true }), /isn't available in a race/);
});

test("race: boards are private, the opponent only sees progress, never letters or colours", async () => {
  const { code, A, B } = await startedDuel();
  await guess(code, A, "crane");
  await type(code, A, "ab");
  const b = (await rooms.poll(code, B.pid, B.token, -1, 0)).state!;
  assert.equal(b.round.guesses.length, 0);
  assert.deepEqual(b.duel!.opp && { g: b.duel!.opp.guesses, d: b.duel!.opp.draftLen, f: b.duel!.opp.finished }, { g: 1, d: 2, f: false });
  assert.ok(!JSON.stringify(b).includes("crane"), "opponent's word is not in B's payload");
  assert.equal(b.round.answer, undefined);
  const a = (await rooms.poll(code, A.pid, A.token, -1, 0)).state!;
  assert.equal(a.round.guesses[0].word, "crane");
  assert.equal(a.round.draft.length, 2);
});

test("race: one solves, the other fails -> solver wins", async () => {
  const { code, A, B } = await startedDuel("plumb");
  const won = await guess(code, A, "plumb");
  assert.equal(won.round.status, "won");
  assert.equal(won.round.answer, undefined, "answer stays hidden until both are done");
  assert.equal(won.duel!.over, false);
  await assert.rejects(rooms.act(code, A.pid, A.token, { type: "letter", ch: "a" }), /finished/);
  let st = won;
  for (const w of ["crane", "slate", "trout", "wound", "pious", "fishy"]) st = await guess(code, B, w);
  assert.equal(st.duel!.over, true);
  assert.equal(st.duel!.result!.winner, A.pid);
  assert.equal(st.duel!.result!.reason, "only-solver");
  assert.equal(st.round.answer, "plumb");
  assert.equal(st.duel!.result!.boards[A.pid].count, 1);
  assert.equal(st.duel!.result!.boards[B.pid].guesses.length, 6, "your own board is always visible");
  assert.equal(st.duel!.wins[A.pid], 1);
});

test("race: boards are swapped only when both players choose to share", async () => {
  const { code, A, B } = await startedDuel("plumb");
  await assert.rejects(rooms.act(code, B.pid, B.token, { type: "share" }), /Finish your board first/);
  await guess(code, A, "plumb");
  await rooms.act(code, A.pid, A.token, { type: "share" }); // A shares while B is still racing
  for (const w of ["crane", "slate", "trout", "wound", "pious", "fishy"]) await guess(code, B, w);
  const view = async (c: { pid: string; token: string }) => (await rooms.poll(code, c.pid, c.token, -1, 0)).state!;

  // only A shared: neither sees the other's letters
  let a = await view(A);
  let b = await view(B);
  assert.equal(a.duel!.result!.boards[B.pid].hidden, true);
  assert.equal(a.duel!.result!.boards[B.pid].guesses.length, 0);
  assert.equal(a.duel!.result!.boards[B.pid].count, 6);
  assert.equal(b.duel!.result!.boards[A.pid].hidden, true);
  assert.ok(!JSON.stringify(a.duel).includes("fishy"), "B's words never reach A");
  assert.deepEqual(b.duel!.share, { me: false, opp: true });

  // both shared: both boards are visible to both
  await rooms.act(code, B.pid, B.token, { type: "share" });
  a = await view(A);
  b = await view(B);
  assert.equal(a.duel!.result!.boards[B.pid].guesses[5].word, "fishy");
  assert.equal(b.duel!.result!.boards[A.pid].guesses[0].word, "plumb");

  // a rematch starts private again
  await rooms.act(code, A.pid, A.token, { type: "next", n: a.round.n });
  assert.deepEqual((await view(A)).duel!.share, { me: false, opp: false });
});

test("race: both solve -> fewer guesses wins, then the faster finish", async () => {
  const x = await startedDuel("plumb");
  await guess(x.code, x.A, "crane");
  await guess(x.code, x.A, "plumb");
  await new Promise((r) => setTimeout(r, 15));
  await guess(x.code, x.B, "slate");
  await guess(x.code, x.B, "plumb");
  let st = (await rooms.poll(x.code, x.A.pid, x.A.token, -1, 0)).state!;
  assert.equal(st.duel!.over, true);
  assert.equal(st.duel!.result!.reason, "faster"); // 2 guesses each, A finished first
  assert.equal(st.duel!.result!.winner, x.A.pid);

  const y = await startedDuel("plumb");
  await guess(y.code, y.A, "crane");
  await guess(y.code, y.A, "plumb");
  await guess(y.code, y.B, "plumb");
  st = (await rooms.poll(y.code, y.A.pid, y.A.token, -1, 0)).state!;
  assert.equal(st.duel!.result!.winner, y.B.pid);
  assert.equal(st.duel!.result!.reason, "fewer-guesses");
});

test("race: time runs out -> unfinished boards time out, result is settled by the next poll", async () => {
  const { code, A, B } = await startedDuel("plumb", 3);
  await guess(code, A, "crane");
  await setRoom(code, (r) => (r.round.endsAt = Date.now() - 1));
  const a = (await rooms.poll(code, A.pid, A.token, -1, 0)).state!;
  assert.equal(a.duel!.over, true);
  assert.equal(a.round.timedOut, true);
  assert.equal(a.duel!.result!.reason, "nobody");
  assert.equal(a.duel!.result!.winner, null);
  assert.equal(a.duel!.result!.boards[B.pid].status, "timeout");
  await assert.rejects(rooms.act(code, B.pid, B.token, { type: "letter", ch: "a" }), /over/);

  // one solved before time ran out, the other timed out -> solver wins
  const z = await startedDuel("plumb", 3);
  await guess(z.code, z.A, "plumb");
  await setRoom(z.code, (r) => (r.round.endsAt = Date.now() - 1));
  const s = (await rooms.poll(z.code, z.B.pid, z.B.token, -1, 0)).state!;
  assert.equal(s.duel!.result!.winner, z.A.pid);
});

test("race: rematch starts a fresh word and boards; leaving a private race resets it", async () => {
  const { code, A, B } = await startedDuel("plumb");
  await assert.rejects(rooms.act(code, A.pid, A.token, { type: "next" }), /Finish this round/);
  await guess(code, A, "plumb");
  const done = await guess(code, B, "plumb");
  assert.equal(done.duel!.over, true);
  const again = await rooms.act(code, A.pid, A.token, { type: "next", n: done.round.n });
  assert.equal(again.round.n, done.round.n + 1);
  assert.equal(again.round.guesses.length, 0);
  assert.equal(again.duel!.over, false);
  assert.ok(again.timer!.startsAt > again.timer!.now, "countdown again");
  const same = await rooms.act(code, B.pid, B.token, { type: "next", n: done.round.n }); // stale click is ignored
  assert.equal(same.round.n, again.round.n);
  await rooms.act(code, B.pid, B.token, { type: "leave" });
  const st = (await rooms.poll(code, A.pid, A.token, -1, 0)).state!;
  assert.equal(st.needsPartner, true);
  assert.deepEqual(st.duel!.wins, {});
});

test("quick match: race and co-op players wait in separate lines", async () => {
  await store.del("mm:queue");
  const a = D(), b = D(), c = D();
  const t1 = (await mm.findMatch({ name: "A", device: a, ip: ip(1), kind: "duel" })) as any;
  assert.equal(t1.status, "waiting");
  const coop = (await mm.findMatch({ name: "C", device: c, ip: ip(3) })) as any;
  assert.equal(coop.status, "waiting", "a co-op searcher does not pair with a race searcher");
  const m = (await mm.findMatch({ name: "B", device: b, ip: ip(2), kind: "duel" })) as any;
  assert.equal(m.status, "matched");
  const st = (await rooms.poll(m.code, m.pid, m.token, -1, 0)).state!;
  assert.equal(st.mode, "duel");
  assert.equal(st.duel!.matchmade, true);
  assert.equal(st.needsPartner, false);
  assert.ok(st.timer!.endsAt - st.timer!.startsAt === 5 * 60_000);
  await mm.cancelMatch(coop.ticket);
});

test("time attack (solo): clock runs, expiry loses the round and reveals the word", async () => {
  const { room, creds } = await rooms.createRoom("solo", [{ name: "S", device: D(), ip: ip(1) }], { limitMin: 2 });
  const S = creds[0];
  const first = (await rooms.poll(room.code, S.pid, S.token, -1, 0)).state!;
  assert.equal(first.timer!.endsAt - first.timer!.startsAt, 120_000);
  await setRoom(room.code, (r) => (r.round.answer = "plumb"));
  await type(room.code, S, "cra");
  await setRoom(room.code, (r) => (r.round.endsAt = Date.now() - 1));
  const st = (await rooms.poll(room.code, S.pid, S.token, -1, 0)).state!;
  assert.equal(st.round.status, "lost");
  assert.equal(st.round.timedOut, true);
  assert.equal(st.round.answer, "plumb");
  await assert.rejects(rooms.act(room.code, S.pid, S.token, { type: "letter", ch: "n" }), /over/);
  const next = await rooms.act(room.code, S.pid, S.token, { type: "next", n: st.round.n });
  assert.equal(next.round.timedOut, false);
  assert.equal(next.timer!.endsAt - next.timer!.startsAt, 120_000, "each round gets a fresh clock");
});
