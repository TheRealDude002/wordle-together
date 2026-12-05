// Browser-side helpers: device identity, API calls, saved settings.
import type { Creds } from "./types.ts";

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function ls(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
export function lsGet(k: string): string | null {
  try {
    return ls()?.getItem(k) ?? null;
  } catch {
    return null;
  }
}
export function lsSet(k: string, v: string | null) {
  try {
    if (v === null) ls()?.removeItem(k);
    else ls()?.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
}

/** Anonymous, per-browser id. Used for rate limits, blocks and reports (not a login). */
export function deviceId(): string {
  let d = lsGet("wt.device");
  if (!d) {
    d = crypto.randomUUID();
    lsSet("wt.device", d);
  }
  return d;
}

export async function api<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, device: deviceId() }),
      cache: "no-store",
    });
  } catch {
    throw new ApiError("You seem to be offline", 0);
  }
  let data: { error?: string; code?: string } & Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) throw new ApiError(data.error || "Request failed", res.status, data.code);
  return data as T;
}

export interface Settings {
  dark: boolean;
  contrast: boolean;
  reactions: boolean; // show partner's quick reactions
}
export function loadSettings(): Settings {
  const sysDark = typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  try {
    return { dark: sysDark, contrast: false, reactions: true, ...JSON.parse(lsGet("wt.settings") || "{}") };
  } catch {
    return { dark: sysDark, contrast: false, reactions: true };
  }
}
export function saveSettings(s: Settings) {
  lsSet("wt.settings", JSON.stringify(s));
  document.documentElement.dataset.theme = s.dark ? "dark" : "light";
  document.documentElement.dataset.contrast = s.contrast ? "1" : "0";
}

export function loadSession(): Creds | null {
  try {
    const s = JSON.parse(lsGet("wt.session") || "null");
    return s && s.code && s.pid && s.token ? s : null;
  } catch {
    return null;
  }
}
export function saveSession(c: Creds | null) {
  lsSet("wt.session", c ? JSON.stringify(c) : null);
}
