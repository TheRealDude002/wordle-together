"use client";
import { useState } from "react";
import { api, ApiError } from "../lib/client";
import type { AccountInfo } from "../lib/types";
import Modal from "./Modal";

interface Props {
  reason?: string | null;
  onClose: () => void;
  onAuthed: (a: AccountInfo) => void;
}

export default function AuthModal({ reason, onClose, onAuthed }: Props) {
  const [mode, setMode] = useState<"login" | "register">("register");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ account: AccountInfo }>(mode, { username, password });
      onAuthed(r.account);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={mode === "register" ? "Create your account" : "Welcome back"} onClose={onClose}>
      {reason && <p style={{ textAlign: "center", color: "var(--muted)" }}>{reason}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="setting" style={{ border: 0, padding: "6px 0" }}>
          <input className="input" autoFocus autoComplete="username" placeholder="Username" maxLength={16} value={username} onChange={(e) => setUsername(e.target.value)} aria-label="Username" />
        </div>
        <div className="setting" style={{ border: 0, padding: "6px 0" }}>
          <input
            className="input"
            type="password"
            autoComplete={mode === "register" ? "new-password" : "current-password"}
            placeholder={mode === "register" ? "Password (8+ characters)" : "Password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-label="Password"
          />
        </div>
        {error && <p className="err" role="alert">{error}</p>}
        <div className="actions">
          <button className="btn primary lg" type="submit" disabled={busy || !username || !password}>
            {mode === "register" ? "Create account" : "Sign in"}
          </button>
        </div>
      </form>
      <p style={{ textAlign: "center", color: "var(--muted)", marginTop: 14 }}>
        {mode === "register" ? "Already have one?" : "New here?"}{" "}
        <a href="#" onClick={(e) => { e.preventDefault(); setError(null); setMode(mode === "register" ? "login" : "register"); }}>
          {mode === "register" ? "Sign in" : "Create an account"}
        </a>
      </p>
      <p style={{ textAlign: "center", color: "var(--muted)", fontSize: 12 }}>
        Free, no email needed. An account keeps your daily streak and lets quick match tell repeat troublemakers apart.
      </p>
    </Modal>
  );
}
