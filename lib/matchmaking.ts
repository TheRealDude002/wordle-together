// Random matchmaking: a small queue stored in one key, guarded by a lock.
// Clients poll every ~1.5s, which doubles as a heartbeat (entries unseen for 12s are dropped).
import { store, withLock } from "./store.ts";
import { createRoom, MATCH_DUEL_MIN } from "./rooms.ts";
import { isBlocked, standing } from "./safety.ts";
import type { Tier } from "./safety.ts";
import type { Creds, MatchResponse } from "./types.ts";

interface Entry {
  ticket: string;
  device: string;
  uid?: string;
  ip: string;
  name: string;
  tier: Tier;
  kind?: "coop" | "duel";
  joined: number;
  seen: number;
}
const QKEY = "mm:queue";
const STALE_MS = 12_000;

export async function findMatch(input: {
  name: string;
  device: string;
  uid?: string;
  ip: string;
  ticket?: string;
  kind?: "coop" | "duel";
}): Promise<MatchResponse> {
  const { name, device, ip, ticket, uid } = input;
  const kind = input.kind === "duel" ? "duel" : "coop";
  const st = await standing(device, ip, uid);
  if (st.banned) return { status: "banned", until: st.until! };

  return withLock("mm", async () => {
    const now = Date.now();
    let q = ((await store.get<Entry[]>(QKEY)) || []).filter((e) => now - e.seen < STALE_MS);

    if (ticket) {
      const res = await store.get<Creds>(`mm:res:${ticket}`);
      if (res) {
        await store.del(`mm:res:${ticket}`);
        return { status: "matched", ...res };
      }
      const me = q.find((e) => e.ticket === ticket);
      if (!me) return { status: "expired" };
      me.seen = now;
      await store.set(QKEY, q, 120);
      return { status: "waiting", ticket };
    }

    q = q.filter((e) => e.device !== device); // one search per browser
    let idx = -1;
    for (let i = 0; i < q.length; i++) {
      const e = q[i];
      if ((e.kind ?? "coop") !== kind) continue; // co-op and race players wait in separate lines
      if (e.tier !== st.tier) continue; // probation players only meet each other
      if (await isBlocked([device, ...(uid ? [uid] : [])], [e.device, ...(e.uid ? [e.uid] : [])])) continue;
      idx = i;
      break;
    }
    if (idx >= 0) {
      const other = q.splice(idx, 1)[0];
      const { creds } = await createRoom(
        kind === "duel" ? "duel" : "random",
        [
          { name: other.name, device: other.device, ip: other.ip, uid: other.uid },
          { name, device, ip, uid },
        ],
        kind === "duel" ? { matchmade: true, limitMin: MATCH_DUEL_MIN } : {}
      );
      await store.set(`mm:res:${other.ticket}`, creds[0], 120);
      await store.set(QKEY, q, 120);
      return { status: "matched", ...creds[1] };
    }
    const t = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    q.push({ ticket: t, device, uid, ip, name, tier: st.tier, kind, joined: now, seen: now });
    await store.set(QKEY, q, 120);
    return { status: "waiting", ticket: t };
  });
}

export async function cancelMatch(ticket: string): Promise<void> {
  await withLock("mm", async () => {
    const q = ((await store.get<Entry[]>(QKEY)) || []).filter((e) => e.ticket !== ticket);
    await store.set(QKEY, q, 120);
  });
}
