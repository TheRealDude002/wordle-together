// Push-style updates: a streaming response ("Server-Sent Events" format) that the browser reads with
// fetch(). The server watches the room every ~400ms and sends a message the moment something changes,
// so your partner's typing shows up in well under a second. Each stream lasts ~50s (serverless
// functions have a time limit) and the client reconnects; if streaming isn't possible the client
// quietly falls back to normal polling via /api/state.
import { hasRedis } from "../../../lib/store.ts";
import { GameError, poll } from "../../../lib/rooms.ts";
import { rateLimit } from "../../../lib/safety.ts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const TICK_MS = 400;
const LIFETIME_MS = 50_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function plain(message: string, status: number) {
  return new Response(JSON.stringify({ error: message }), { status, headers: { "Content-Type": "application/json" } });
}

export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    /* empty */
  }
  const device = typeof body.device === "string" ? body.device.slice(0, 64) : "";
  if (!device) return plain("Missing device id", 400);
  if (process.env.VERCEL && !hasRedis) return plain("Server storage isn't set up yet", 503);
  if (!(await rateLimit(`stream:${device}`, 30))) return plain("Too many connections", 429);

  let since = Number(body.since) || 0;
  let sig = Number(body.sig) || 0;
  const { code, pid, token } = body;
  const enc = new TextEncoder();
  const started = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (o: unknown) => {
        try {
          controller.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`));
        } catch {
          /* client went away */
        }
      };
      let tick = 0;
      try {
        while (!req.signal.aborted && Date.now() - started < LIFETIME_MS) {
          const touch = tick % 8 === 0; // presence heartbeat about every 3s
          const r = await poll(code, pid, token, since, sig, { touch });
          if (r.state) since = r.state.v;
          if (r.signals.length) sig = Math.max(sig, ...r.signals.map((s) => s.id));
          if (r.state || r.signals.length || touch) send(r);
          tick++;
          await sleep(TICK_MS);
        }
        send({ bye: true });
      } catch (e) {
        if (e instanceof GameError) send({ error: e.message, status: e.status });
        else {
          console.error(e);
          send({ error: "stream error", status: 500 });
        }
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
