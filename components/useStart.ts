"use client";
import { useCallback, useState } from "react";
import { api, ApiError, lsGet } from "../lib/client";
import type { Creds } from "../lib/types";

/** Shared "create or join a room" plumbing for the start pages. */
export function useStart(onEnter: (c: Creds) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (action: "create" | "join", body: Record<string, unknown>) => {
      setBusy(true);
      setError(null);
      try {
        const r = await api<{ creds: Creds }>(action, { name: lsGet("wt.name") || "", ...body });
        onEnter(r.creds);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Something went wrong. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [onEnter]
  );
  return { busy, error, setError, run };
}
