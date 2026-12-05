"use client";
import { useCallback, useEffect, useState } from "react";

/** Every screen in the app. The address bar always shows where you are (#/solo, #/daily, ...), so Back and Forward work. */
export type View = "home" | "solo" | "friends" | "versus" | "match" | "daily" | "leaderboard" | "how" | "account" | "room";

const VIEWS: View[] = ["home", "solo", "friends", "versus", "match", "daily", "leaderboard", "how", "account", "room"];

export function parseHash(hash: string): View {
  const first = hash.replace(/^#\/?/, "").split(/[?/]/)[0];
  return (VIEWS as string[]).includes(first) ? (first as View) : "home";
}

export function hrefFor(v: View): string {
  return v === "home" ? "#/" : `#/${v}`;
}

export function useView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>("home");
  useEffect(() => {
    const sync = () => setView(parseHash(window.location.hash));
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const go = useCallback((v: View) => {
    if (parseHash(window.location.hash) === v) return;
    window.location.hash = hrefFor(v);
  }, []);
  return [view, go];
}
