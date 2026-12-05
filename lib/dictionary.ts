// "Unlimited" dictionary: the bundled list covers ~6.5k common words; anything else is
// checked against the free dictionaryapi.dev service (results cached). Set DICT_API=off to disable.
import { isLocalWord } from "./words.ts";
import { store } from "./store.ts";

const DAY = 86400;

export async function isRealWord(w: string): Promise<boolean> {
  if (!/^[a-z]{5}$/.test(w)) return false;
  if (isLocalWord(w)) return true;
  if (process.env.DICT_API === "off") return false;
  const ck = "dict:" + w;
  const cached = await store.get<boolean>(ck);
  if (cached !== null) return cached;
  try {
    const res = await fetch(
      "https://api.dictionaryapi.dev/api/v2/entries/en/" + w,
      { signal: AbortSignal.timeout(1800), cache: "no-store" }
    );
    if (res.status === 200) {
      await store.set(ck, true, 30 * DAY);
      return true;
    }
    if (res.status === 404) {
      await store.set(ck, false, 7 * DAY);
      return false;
    }
  } catch {
    /* network problem: fail closed, don't cache */
  }
  return false;
}
