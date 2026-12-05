process.env.DICT_API = "off";
import { test } from "node:test";
import assert from "node:assert/strict";

const { store } = await import("../lib/store.ts");
const accounts = await import("../lib/accounts.ts");
const daily = await import("../lib/daily.ts");
const rooms = await import("../lib/rooms.ts");
const mm = await import("../lib/matchmaking.ts");
const safety = await import("../lib/safety.ts");
const { REACTIONS } = await import("../lib/types.ts");
type Room = import("../lib/rooms.ts").Room;

let n = 0;
const uname = () => "user" + ++n + Math.random().toString(36).slice(2, 6);
const IP = (i: number) => safety.hashIp("9.9.9." + i);
const D = () => "ad" + ++n;
const PW = "correct horse battery";

async function mkAccount() {
  const { account } = await accounts.register(uname(), PW, IP(Math.floor(Math.random() * 1e6)));
  return account;
}

test("register / login / duplicate / validation", async () => {
  const name = uname();
  const { account, token } = await accounts.register(name, PW, IP(1));
  assert.equal(account.username, name);
  assert.equal(accounts.verifySession(token), account.id);
  assert.notEqual(account.hash, PW, "password is hashed");
  await assert.rejects(accounts.register(name.toUpperCase(), PW, IP(2)), /taken/);
  await assert.rejects(accounts.register("a", PW, IP(3)), /Username/);
  await assert.rejects(accounts.register(uname(), "short", IP(4)), /Password/);
  await assert.rejects(accounts.register("fuckwit1", PW, IP(5)), /different username/);
  const ok = await accounts.login(name.toLowerCase(), PW, IP(6));
  assert.equal(ok.account.id, account.id);
  await assert.rejects(accounts.login(name, "wrong password!", IP(7)), /Wrong username or password/);
  await assert.rejects(accounts.login("nobody_here", PW, IP(8)), /Wrong username or password/);
});

test("session cookie: tamper, expiry, parsing", async () => {
  const tok = accounts.signSession("abc123");
  assert.equal(accounts.verifySession(tok), "abc123");
  assert.equal(accounts.verifySession(tok.slice(0, -2) + "xx"), null);
  const [payload, sig] = tok.split(".");
  const forged = Buffer.from(JSON.stringify({ u: "someone-else", e: Date.now() + 1e9 })).toString("base64url");
  assert.equal(accounts.verifySession(forged + "." + sig), null);
  const expired = Buffer.from(JSON.stringify({ u: "abc123", e: Date.now() - 1000 })).toString("base64url");
  assert.equal(accounts.verifySession(expired + "." + sig), null);
  assert.equal(accounts.verifySession(null), null);
  const c = accounts.sessionCookie(tok);
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Lax/);
  assert.equal(accounts.readCookie(`a=1; ${accounts.COOKIE_NAME}=${tok}; b=2`, accounts.COOKIE_NAME), tok);
  assert.match(accounts.sessionCookie(null), /Max-Age=0/);
  void payload;
});

test("login is rate limited (brute force)", async () => {
  const { account } = await accounts.register(uname(), PW, IP(20));
  let blocked = false;
  for (let i = 0; i < 14; i++) {
    try {
      await accounts.login(account.username, "bad password " + i, IP(21));
    } catch (e) {
      if (/Too many/.test((e as Error).message)) blocked = true;
    }
  }
  assert.ok(blocked);
});

test("daily word is deterministic per date and differs between days", () => {
  const w = daily.dailyWord("2030-01-01");
  assert.match(w, /^[a-z]{5}$/);
  assert.equal(daily.dailyWord("2030-01-01"), w);
  const set = new Set(["2030-01-02", "2030-01-03", "2030-01-04", "2030-01-05"].map(daily.dailyWord));
  assert.ok(set.size > 1);
});

test("daily room: fixed answer, no skipping, ranked result + stats + leaderboard", async () => {
  const date = daily.todayKey();
  const a1 = await mkAccount(), a2 = await mkAccount();
  const { room, creds } = await rooms.createRoom("friends", [{ name: a1.username, device: D(), ip: IP(30), uid: a1.id }], { daily: date });
  assert.equal(room.round.answer, daily.dailyWord(date));
  const b = await rooms.joinRoom(room.code, { name: a2.username, device: D(), ip: IP(31), uid: a2.id });
  await assert.rejects(rooms.act(room.code, creds[0].pid, creds[0].token, { type: "next", force: true }), /Come back tomorrow/);

  const ans = daily.dailyWord(date);
  for (const ch of ans.slice(0, 2)) await rooms.act(room.code, creds[0].pid, creds[0].token, { type: "letter", ch });
  for (const ch of ans.slice(2)) await rooms.act(room.code, b.pid, b.token, { type: "letter", ch });
  const st = await rooms.act(room.code, b.pid, b.token, { type: "submit" });
  assert.equal(st.round.status, "won");
  assert.equal(st.daily, date);

  const s1 = (await accounts.getAccount(a1.id))!.stats;
  assert.equal(s1.played, 1); assert.equal(s1.won, 1);
  assert.equal(s1.dailyWins, 1); assert.equal(s1.dailyStreak, 1);
  const lb = await daily.getLeaderboard(date);
  const mine = lb.today.find((e) => e.names.includes(a1.username));
  assert.ok(mine && mine.names.includes(a2.username) && mine.won && mine.guesses === 1);
  assert.ok(lb.allTime.some((e) => e.username === a1.username));

  // replaying the same daily word in a new room is NOT ranked again (they already know the answer)
  const again = await rooms.createRoom("friends", [{ name: "x", device: D(), ip: IP(30), uid: a1.id }], { daily: date });
  const j2 = await rooms.joinRoom(again.room.code, { name: "y", device: D(), ip: IP(31), uid: a2.id });
  for (const ch of ans) await rooms.act(again.room.code, again.creds[0].pid, again.creds[0].token, { type: "letter", ch });
  await rooms.act(again.room.code, j2.pid, j2.token, { type: "submit" });
  const lb2 = await daily.getLeaderboard(date);
  assert.equal(lb2.today.filter((e) => e.names.includes(a1.username)).length, 1, "only first attempt is ranked");
  assert.equal((await accounts.getAccount(a1.id))!.stats.dailyWins, 1, "daily stats count once per day");
});

test("daily with a guest is unranked", async () => {
  const date = "2031-05-05";
  const a = await mkAccount();
  const r = await daily.recordRoundEnd({ code: "ZZZZZ", daily: date, won: true, guesses: 3, ms: 1000, players: [{ uid: a.id }, {}] });
  assert.equal(r.ranked, false);
  assert.equal((await daily.getLeaderboard(date)).today.length, 0);
});

test("daily streak: consecutive days grow, a gap or loss resets", async () => {
  const a = await mkAccount();
  const end = (date: string, won: boolean) => daily.recordRoundEnd({ code: "S", daily: date, won, guesses: 4, ms: 1, players: [{ uid: a.id }] });
  await end("2032-03-01", true);
  await end("2032-03-02", true);
  await end("2032-03-03", true);
  let s = (await accounts.getAccount(a.id))!.stats;
  assert.equal(s.dailyStreak, 3); assert.equal(s.bestDailyStreak, 3);
  await end("2032-03-05", true); // missed the 4th
  s = (await accounts.getAccount(a.id))!.stats;
  assert.equal(s.dailyStreak, 1); assert.equal(s.bestDailyStreak, 3);
  await end("2032-03-06", false);
  assert.equal((await accounts.getAccount(a.id))!.stats.dailyStreak, 0);
});

test("reactions: presets only, cooldown, visible to partner", async () => {
  const { room, creds } = await rooms.createRoom("friends", [{ name: "A", device: D(), ip: IP(40) }]);
  const b = await rooms.joinRoom(room.code, { name: "B", device: D(), ip: IP(41) });
  const [A] = creds;
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "react", e: "<script>" }), /Unknown reaction/);
  const st = await rooms.act(room.code, A.pid, A.token, { type: "react", e: "party" });
  assert.equal(st.reaction?.e, "party");
  await assert.rejects(rooms.act(room.code, A.pid, A.token, { type: "react", e: "wow" }), /Easy on the reactions/);
  const pr = await rooms.poll(room.code, b.pid, b.token, -1, 0);
  assert.equal(pr.state?.reaction?.by, A.pid);
  assert.ok(REACTIONS["party"]);
  // other player isn't limited by A's cooldown
  const st2 = await rooms.act(room.code, b.pid, b.token, { type: "react", e: "nice" });
  assert.equal(st2.reaction?.id, 2);
});

test("bans follow the ACCOUNT across browsers; blocks too", async () => {
  const troll = await mkAccount();
  const dev1 = D(), tip = IP(50);
  for (let i = 0; i < 3; i++) {
    await safety.recordReport({ reporter: D(), reporterUid: "r" + i + Math.random(), target: dev1, targetUid: troll.id, targetIp: tip, count: true });
  }
  assert.equal((await safety.standing(dev1, tip, troll.id)).banned, true);
  // fresh browser, same account: still banned
  assert.equal((await safety.standing(D(), IP(99), troll.id)).banned, true);
  const res = await mm.findMatch({ name: "T", device: D(), uid: troll.id, ip: IP(99) });
  assert.equal(res.status, "banned");
  // a different, innocent account on the banned browser is also covered by the device ban
  assert.equal((await safety.standing(dev1, tip)).banned, true);
});

test("a reported pair stays blocked even if one switches browser", async () => {
  await store.del("mm:queue");
  const a = await mkAccount(), b = await mkAccount();
  const da = D(), db = D();
  const w = (await mm.findMatch({ name: a.username, device: da, uid: a.id, ip: IP(60) })) as any;
  const m = (await mm.findMatch({ name: b.username, device: db, uid: b.id, ip: IP(61) })) as any;
  const wa = (await mm.findMatch({ name: a.username, device: da, uid: a.id, ip: IP(60), ticket: w.ticket })) as any;
  await rooms.report(wa.code, wa.pid, wa.token);
  void m;
  const x1 = (await mm.findMatch({ name: a.username, device: D(), uid: a.id, ip: IP(60) })) as any; // new browser
  const x2 = await mm.findMatch({ name: b.username, device: D(), uid: b.id, ip: IP(61) });
  assert.equal(x2.status, "waiting");
  void x1;
  await store.del("mm:queue");
});

test("room round-end stats only touch signed-in players", async () => {
  const a = await mkAccount();
  const { room, creds } = await rooms.createRoom("solo", [{ name: a.username, device: D(), ip: IP(70), uid: a.id }]);
  const r = (await store.get<Room>("room:" + room.code))!;
  r.round.answer = "crane";
  await store.set("room:" + room.code, r, 3600);
  for (const ch of "crane") await rooms.act(room.code, creds[0].pid, creds[0].token, { type: "letter", ch });
  await rooms.act(room.code, creds[0].pid, creds[0].token, { type: "submit" });
  const s = (await accounts.getAccount(a.id))!.stats;
  assert.equal(s.played, 1); assert.equal(s.won, 1); assert.equal(s.dailyPlayed, 0);
});

test("solo daily: ranked on its own, leaderboard shows one name", async () => {
  const date = daily.todayKey();
  const a = await mkAccount();
  const { room, creds } = await rooms.createRoom("solo", [{ name: a.username, device: D(), ip: IP(80), uid: a.id }], { daily: date });
  const ans = daily.dailyWord(date);
  for (const ch of ans) await rooms.act(room.code, creds[0].pid, creds[0].token, { type: "letter", ch });
  const st = await rooms.act(room.code, creds[0].pid, creds[0].token, { type: "submit" });
  assert.equal(st.round.status, "won");
  const lb = await daily.getLeaderboard(date);
  const mine = lb.today.find((e) => e.names.length === 1 && e.names[0] === a.username);
  assert.ok(mine, "solo daily result is ranked");
  assert.equal((await accounts.getAccount(a.id))!.stats.dailyStreak, 1);
});
