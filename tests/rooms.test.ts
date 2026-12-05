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
