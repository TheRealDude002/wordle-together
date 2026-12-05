"use client";
import { useEffect, useState } from "react";
import { lsGet, lsSet } from "../lib/client";
import type { AccountInfo } from "../lib/types";

/** The name other players see. Signed-in accounts use their username instead. */
export default function NameField({ account }: { account: AccountInfo | null }) {
  const [name, setName] = useState("");
  useEffect(() => setName(lsGet("wt.name") || ""), []);
  if (account) {
    return (
      <p className="playas">
        Playing as <b>{account.username}</b>
      </p>
    );
  }
  return (
    <label className="playas">
      Playing as
      <input
        className="input slim"
        value={name}
        maxLength={16}
        placeholder="a nickname (optional)"
        onChange={(e) => {
          setName(e.target.value);
          lsSet("wt.name", e.target.value.trim() ? e.target.value.trim() : null);
        }}
      />
    </label>
  );
}
