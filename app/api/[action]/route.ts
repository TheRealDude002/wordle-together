import { NextResponse } from "next/server";
import { hasRedis } from "../../../lib/store.ts";
import { DUEL_LIMITS_MIN, GameError, TIMED_LIMITS_MIN, act, createRoom, joinRoom, poll, report, cleanName, view } from "../../../lib/rooms.ts";
import type { Action } from "../../../lib/rooms.ts";
import { findMatch, cancelMatch } from "../../../lib/matchmaking.ts";
import { hashIp, rateLimit, standing } from "../../../lib/safety.ts";
import { COOKIE_NAME, getAccount, login, publicAccount, readCookie, register, sessionCookie, verifySession } from "../../../lib/accounts.ts";
import type { Account } from "../../../lib/accounts.ts";
import { getLeaderboard, todayKey } from "../../../lib/daily.ts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Body = Record<string, unknown>;

// Quick match needs an account so a banned troll can't just reappear. Set REQUIRE_LOGIN_FOR_MATCH=off to disable.
const REQUIRE_LOGIN = process.env.REQUIRE_LOGIN_FOR_MATCH !== "off";

function json(body: unknown, opts: { status?: number; cookie?: string } = {}) {
  const headers = new Headers();
  if (opts.cookie) headers.append("Set-Cookie", opts.cookie);
  return NextResponse.json(body, { status: opts.status ?? 200, headers });
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  let body: Body = {};
  try {
    body = (await req.json()) as Body;
  } catch {
    /* empty body */
  }
  const ip = hashIp((req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "local");
  const device = typeof body.device === "string" ? body.device.slice(0, 64) : "";

  try {
    if (process.env.VERCEL && !hasRedis) {
      throw new GameError("Server storage isn't set up yet. Add an Upstash Redis database to this Vercel project (see README).", 503);
    }
    if (!device) throw new GameError("Missing device id");

    // Per-device and per-network throttles (cheap protection from spam and scripted abuse).
    const limits: Record<string, [string, number]> = {
      state: [device, 150],
      act: [device, 300],
      match: [device, 60],
      create: [ip, 20],
      join: [ip, 30],
      leaderboard: [device, 30],
    };
    const lim = limits[action];
    if (lim && !(await rateLimit(`${action}:${lim[0]}`, lim[1]))) {
      throw new GameError("Too many requests, slow down a little", 429);
    }

    // Who is signed in (if anyone)? Never throws: a bad/expired cookie just means "guest".
    let account: Account | null = null;
    const needsAccount = ["create", "join", "match", "me", "report"].includes(action);
    if (needsAccount) {
      let uid: string | null = null;
      try {
        uid = verifySession(readCookie(req.headers.get("cookie"), COOKIE_NAME));
      } catch {
        /* AUTH_SECRET missing: treat as guest */
      }
      if (uid) account = await getAccount(uid);
    }
    const uid = account?.id;
    const displayName = account ? account.username : cleanName(body.name);

    switch (action) {
      case "register": {
        const { account: a, token } = await register(body.username, body.password, ip);
        return json({ account: publicAccount(a) }, { cookie: sessionCookie(token) });
      }
      case "login": {
        const { account: a, token } = await login(body.username, body.password, ip);
        return json({ account: publicAccount(a) }, { cookie: sessionCookie(token) });
      }
      case "logout":
        return json({ ok: true }, { cookie: sessionCookie(null) });
      case "me":
        return json({ account: account ? publicAccount(account) : null });
      case "leaderboard":
        return json(await getLeaderboard());
      case "create": {
        const mode = body.duel ? "duel" : body.solo ? "solo" : "friends";
        const limitMin = Number(body.limitMin) || 0;
        const allowed = mode === "duel" ? DUEL_LIMITS_MIN : mode === "solo" && !body.daily ? TIMED_LIMITS_MIN : [];
        if (limitMin && !allowed.includes(limitMin)) throw new GameError("Pick one of the listed time limits");
        const { room, creds } = await createRoom(mode, [{ name: displayName, device, ip, uid }], {
          ...(body.daily && mode !== "duel" ? { daily: todayKey() } : {}),
          limitMin: mode === "duel" ? limitMin || 5 : limitMin || undefined,
        });
        return json({ creds: creds[0], state: view(room, creds[0].pid) });
      }
      case "join": {
        const creds = await joinRoom(body.code, { name: displayName, device, ip, uid, pid: body.pid, token: body.token });
        return json({ creds });
      }
      case "match": {
        if (REQUIRE_LOGIN && !account) throw new GameError("Create a free account or sign in to use quick match", 401, "login");
        const r = await findMatch({ name: displayName, device, uid, ip, ticket: typeof body.ticket === "string" ? body.ticket : undefined, kind: body.kind === "duel" ? "duel" : "coop" });
        return json(r);
      }
      case "unmatch": {
        if (typeof body.ticket === "string") await cancelMatch(body.ticket);
        return json({ ok: true });
      }
      case "standing": {
        const s = await standing(device, ip);
        return json({ banned: s.banned, until: s.until ?? null });
      }
      case "state": {
        const r = await poll(body.code, body.pid, body.token, Number(body.since) || 0, Number(body.sig) || 0);
        return json(r);
      }
      case "act": {
        const state = await act(body.code, body.pid, body.token, body.action as Action);
        return json({ state });
      }
      case "report": {
        await report(body.code, body.pid, body.token);
        return json({ ok: true });
      }
      default:
        throw new GameError("Unknown endpoint", 404);
    }
  } catch (e) {
    if (e instanceof GameError) return json({ error: e.message, code: e.code }, { status: e.status });
    console.error(e);
    return json({ error: "Something went wrong. Try again." }, { status: 500 });
  }
}
