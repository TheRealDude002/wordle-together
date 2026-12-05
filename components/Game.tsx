"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, deviceId, saveSession, saveSettings } from "../lib/client";
import type { Settings } from "../lib/client";
import { keyboardStates } from "../lib/game";
import { Voice } from "../lib/voice";
import type { VoiceStatus } from "../lib/voice";
import { REACTIONS } from "../lib/types";
import type { AccountInfo, Creds, PollResponse, PublicState } from "../lib/types";
import Board from "./Board";
import Keyboard from "./Keyboard";
import Leaderboard from "./Leaderboard";
import Modal from "./Modal";
import { IconBack, IconChart, IconCopy, IconFlag, IconGear, IconHelp, IconLeave, IconMic, IconPlus, IconSpeaker } from "./Icons";
import DuelStage, { fmtClock } from "./DuelStage";
import Rules from "./Rules";
import StatsView from "./StatsView";

type ModalKind = null | "help" | "stats" | "settings" | "report" | "leave" | "skip" | "lb";
type ActionBody = Record<string, unknown>;

interface Props {
  session: Creds;
  settings: Settings;
  onSettings: (s: Settings) => void;
  onExit: (msg?: string, rematch?: boolean, kind?: "coop" | "duel") => void;
  onHome: () => void;
}

const AWAY_MS = 14_000; // no poll for this long = partner looks offline
const IDLE_MS = 90_000; // online but hasn't touched the board

export default function Game({ session, settings, onSettings, onExit, onHome }: Props) {
  const [pub, setPub] = useState<PublicState | null>(null);
  const [meta, setMeta] = useState<{ now: number; partnerSeen: number | null; partnerAct: number | null } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [modal, setModal] = useState<ModalKind>(null);
  const [me, setMe] = useState<AccountInfo | null>(null);
  // account-wide stats for the stats popup (fresh each time it opens)
  useEffect(() => {
    if (modal !== "stats") return;
    api<{ account: AccountInfo | null }>("me")
      .then((r) => setMe(r.account))
      .catch(() => {});
  }, [modal]);
  const [showEnd, setShowEnd] = useState(false);
  // true once this round's end popup has appeared; after it's closed we show the "after" bar
  const [endReady, setEndReady] = useState(false);
  const afterBarRef = useRef(false);
  const [voice, setVoice] = useState<VoiceStatus>("off");
  const [micMuted, setMicMuted] = useState(false);
  const [partnerMuted, setPartnerMuted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reactOpen, setReactOpen] = useState(false);
  const [bubble, setBubble] = useState<{ key: number; text: string; name: string; color: number } | null>(null);
  const lastReact = useRef<number | null>(null);
  const [tick, setTick] = useState(0); // re-render a few times a second while a clock is showing
  const offsetRef = useRef(0); // server clock minus this device's clock
  const lastKick = useRef(0);

  const sinceRef = useRef(-1);
  const sigRef = useRef(0);
  const pending = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const sigQueue = useRef<Promise<unknown>>(Promise.resolve());
  const animFrom = useRef<number | null>(null);
  const voiceRef = useRef<Voice | null>(null);
  const offered = useRef(false);
  const kickRef = useRef<() => void>(() => {});
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exited = useRef(false);
  const pubRef = useRef<PublicState | null>(null);
  pubRef.current = pub;
  const modalRef = useRef<ModalKind>(null);
  modalRef.current = modal;
  const voiceStatusRef = useRef<VoiceStatus>("off");
  voiceStatusRef.current = voice;

  const showToast = useCallback((m: string) => {
    setToast(m);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1900);
  }, []);

  const exit = useCallback(
    (msg?: string, rematch = false) => {
      if (exited.current) return;
      exited.current = true;
      voiceRef.current?.stop();
      saveSession(null);
      onExit(msg, rematch, pubRef.current?.mode === "duel" ? "duel" : "coop");
    },
    [onExit]
  );

  // ---------- live updates: streaming first, polling as a fallback ----------
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let conn: AbortController | null = null;
    let useStream = true;
    let running = false;

    const handle = async (r: PollResponse) => {
      if (r.partnerSeen !== undefined) {
        setMeta({ now: r.now, partnerSeen: r.partnerSeen, partnerAct: r.partnerAct });
      } else {
        setMeta((m) => (m ? { ...m, now: r.now, partnerAct: r.partnerAct } : m));
      }
      if (r.state && pending.current === 0 && r.state.v >= sinceRef.current) {
        sinceRef.current = r.state.v;
        setPub(r.state);
      }
      for (const s of r.signals ?? []) {
        sigRef.current = Math.max(sigRef.current, s.id);
        await voiceRef.current?.handle(s.kind, s.data);
      }
    };
    const fatal = (e: unknown) => {
      const err = e as ApiError;
      if (err.status === 401 || err.status === 404 || err.status === 410) {
        exit("That room is no longer available.");
        return true;
      }
      return false;
    };
    const pollOnce = async () => {
      const r = await api<PollResponse>("state", { ...session, since: sinceRef.current, sig: sigRef.current });
      if (!stopped) await handle(r);
    };

    // plain polling (fallback)
    const pollLoop = async () => {
      if (stopped || running) return;
      running = true;
      try {
        await pollOnce();
      } catch (e) {
        if (fatal(e)) {
          running = false;
          return;
        }
      }
      running = false;
      if (stopped) return;
      const negotiating = voiceStatusRef.current === "connecting" || voiceStatusRef.current === "waiting";
      timer = setTimeout(pollLoop, document.hidden ? 3000 : negotiating ? 600 : 1100);
    };

    // streaming: the server pushes a message the moment the room changes
    const streamLoop = async () => {
      let fails = 0;
      while (!stopped && useStream) {
        const started = Date.now();
        const ac = new AbortController();
        conn = ac;
        let last = Date.now();
        const watchdog = setInterval(() => {
          if (Date.now() - last > 12_000) ac.abort(); // silent stream (proxy buffering?) -> give up on it
        }, 3000);
        try {
          const res = await fetch("/api/stream", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...session, device: deviceId(), since: sinceRef.current, sig: sigRef.current }),
            cache: "no-store",
            signal: ac.signal,
          });
          if (!res.ok || !res.body) throw new ApiError("stream unavailable", res.status);
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            last = Date.now();
            buf += dec.decode(value, { stream: true });
            let i: number;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const chunk = buf.slice(0, i);
              buf = buf.slice(i + 2);
              if (!chunk.startsWith("data:")) continue;
              const msg = JSON.parse(chunk.slice(5));
              if (msg.error) throw new ApiError(msg.error, msg.status ?? 500);
              if (!msg.bye) await handle(msg as PollResponse);
            }
          }
          fails = Date.now() - started < 3000 ? fails + 1 : 0; // streams that end instantly count as failures
        } catch (e) {
          if (stopped) return;
          if (fatal(e)) return;
          fails++;
        } finally {
          clearInterval(watchdog);
        }
        if (fails >= 3) break;
        await new Promise((r) => setTimeout(r, fails ? 800 : 50));
      }
      if (!stopped) {
        useStream = false;
        void pollLoop();
      }
    };

    kickRef.current = () => {
      if (useStream) pollOnce().catch(() => {});
      else {
        if (timer) clearTimeout(timer);
        void pollLoop();
      }
    };
    void streamLoop();
    return () => {
      stopped = true;
      conn?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [session, exit]);

  // ---------- clocks (time attack and races) ----------
  const timerNow = pub?.timer?.now;
  const hasTimer = !!pub?.timer;
  useEffect(() => {
    if (timerNow !== undefined) offsetRef.current = timerNow - Date.now();
  }, [timerNow]);
  useEffect(() => {
    if (!hasTimer) return;
    const i = setInterval(() => setTick((t) => t + 1), 250);
    return () => clearInterval(i);
  }, [hasTimer]);
  useEffect(() => {
    // when the clock hits zero, ask the server to settle the round
    const pp = pubRef.current;
    const t = pp?.timer;
    if (!pp || !t || !t.endsAt) return;
    const finished = pp.duel ? pp.duel.over : pp.round.status !== "playing";
    if (!finished && Date.now() + offsetRef.current >= t.endsAt && Date.now() - lastKick.current > 1000) {
      lastKick.current = Date.now();
      kickRef.current();
    }
  }, [tick]);

  // keep the voice connection alive after tab changes and clean up on unmount
  useEffect(() => {
    return () => {
      voiceRef.current?.stop();
    };
  }, []);

  // flip animation bookkeeping: rows present at first load don't animate
  useEffect(() => {
    if (!pub) return;
    if (animFrom.current === null) animFrom.current = pub.round.guesses.length;
    else if (pub.round.guesses.length < animFrom.current) animFrom.current = 0;
  }, [pub]);

  // end-of-round modal appears after the flip finishes
  const roundN = pub?.round.n;
  const roundStatus = pub?.round.status;
  useEffect(() => {
    if (!roundStatus) return;
    if (roundStatus === "playing") {
      setShowEnd(false);
      setEndReady(false);
      return;
    }
    const t = setTimeout(() => {
      setShowEnd(true);
      setEndReady(true);
    }, animFrom.current === null ? 0 : 1500);
    return () => clearTimeout(t);
  }, [roundN, roundStatus]);

  // ---------- quick reactions ----------
  const reactionId = pub?.reaction?.id;
  const loaded = pub !== null;
  useEffect(() => {
    if (!pub) return;
    const r = pub.reaction;
    if (lastReact.current === null) {
      lastReact.current = r?.id ?? 0; // don't replay an old reaction on (re)load
      return;
    }
    if (!r || r.id === lastReact.current) return;
    lastReact.current = r.id;
    if (!settings.reactions && r.by !== pub.me) return;
    const pl = pub.players.find((x) => x.pid === r.by);
    setBubble({ key: r.id, text: REACTIONS[r.e] ?? "", name: pl && r.by !== pub.me ? pl.name : "You", color: pl?.color ?? 0 });
    const t = setTimeout(() => setBubble(null), 2800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reactionId, loaded]);

  // ---------- sending actions ----------
  const send = useCallback(
    (a: ActionBody, optimistic?: (p: PublicState) => PublicState) => {
      if (optimistic) setPub((p) => (p ? optimistic(p) : p));
      pending.current++;
      queue.current = queue.current.then(async () => {
        try {
          const r = await api<{ state: PublicState }>("act", { ...session, action: a });
          sinceRef.current = r.state.v;
          if (pending.current === 1) setPub(r.state);
        } catch (e) {
          const err = e as ApiError;
          if (err.status === 401 || err.status === 404 || err.status === 410) exit("That room is no longer available.");
          else {
            showToast(err.message);
            setShake((s) => s + 1);
          }
          sinceRef.current = -1; // force a full refresh to undo any optimistic change
        } finally {
          pending.current--;
          if (pending.current === 0) kickRef.current();
        }
      });
    },
    [session, exit, showToast]
  );

  const sendSignal = useCallback(
    (kind: string, data: unknown) => {
      sigQueue.current = sigQueue.current.then(() => api("act", { ...session, action: { type: "signal", kind, data } }).catch(() => {}));
    },
    [session]
  );

  // ---------- typing ----------
  const press = useCallback(
    (key: string) => {
      const p = pubRef.current;
      if (!p || p.closed || p.needsPartner || p.round.status !== "playing" || p.duel?.over) return;
      if (p.timer) {
        const n = Date.now() + offsetRef.current;
        if (n < p.timer.startsAt || (p.timer.endsAt && n >= p.timer.endsAt)) return;
      }
      const draftLen = p.round.draft.length;
      if (key === "ENTER") {
        if (draftLen < 5) {
          showToast("Not enough letters");
          setShake((s) => s + 1);
          return;
        }
        send({ type: "submit" });
      } else if (key === "BACK") {
        if (draftLen === 0) return;
        send({ type: "back" }, (s) => ({ ...s, round: { ...s.round, draft: s.round.draft.slice(0, -1) } }));
      } else if (/^[A-Za-z]$/.test(key)) {
        if (draftLen >= 5) return;
        send({ type: "letter", ch: key.toLowerCase() }, (s) => ({ ...s, round: { ...s.round, draft: [...s.round.draft, { ch: key.toLowerCase(), by: s.me }] } }));
      }
    },
    [send, showToast]
  );

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || modalRef.current) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (e.key === "Enter") {
        if (t && t.tagName === "BUTTON") return; // let focused buttons activate normally
        e.preventDefault();
        const p = pubRef.current;
        if (afterBarRef.current && p && !p.daily) return send({ type: "next", n: p.round.n });
        press("ENTER");
      } else if (e.key === "Backspace") press("BACK");
      else if (/^[a-zA-Z]$/.test(e.key)) press(e.key);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [press, send]);

  // ---------- voice ----------
  const myP = pub?.players.find((p) => p.pid === pub.me);
  const partner = pub?.players.find((p) => p.pid !== pub.me);
  const bothVoice = !!myP?.voice && !!partner?.voice;
  const isOfferer = !!pub && !!partner && pub.me < partner.pid;

  useEffect(() => {
    const v = voiceRef.current;
    if (!v) return;
    if (bothVoice) {
      if (isOfferer && !offered.current) {
        offered.current = true;
        v.makeOffer().catch(() => {});
      }
    } else if (offered.current || v.status === "connected" || v.status === "connecting") {
      offered.current = false;
      v.partnerLeft();
    }
  }, [bothVoice, isOfferer]);

  async function startVoice() {
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast("Voice chat needs a modern browser on https");
      return;
    }
    if (!voiceRef.current) voiceRef.current = new Voice((k, d) => sendSignal(k, d), setVoice);
    const ok = await voiceRef.current.enableMic();
    if (ok) {
      setMicMuted(false);
      voiceRef.current.setMicMuted(false);
      offered.current = false;
      send({ type: "voice", on: true });
    } else if (voiceRef.current.status === "denied") {
      showToast("Microphone blocked. Allow it in your browser's site settings");
    }
  }
  function stopVoice() {
    voiceRef.current?.stop();
    offered.current = false;
    send({ type: "voice", on: false });
  }
  function toggleMic() {
    const m = !micMuted;
    setMicMuted(m);
    voiceRef.current?.setMicMuted(m);
  }
  function togglePartnerMute() {
    const m = !partnerMuted;
    setPartnerMuted(m);
    voiceRef.current?.setPartnerMuted(m);
  }

  // ---------- room actions ----------
  async function leaveRoom() {
    try {
      await api("act", { ...session, action: { type: "leave" } });
    } catch {
      /* leaving anyway */
    }
    exit();
  }
  async function reportPartner() {
    try {
      await api("report", { ...session });
    } catch {
      /* ignore */
    }
    exit("Thanks. We've ended that room and you won't be matched with them again.", false);
  }
  async function copyInvite() {
    if (!pub) return;
    const url = `${window.location.origin}/?room=${pub.code}${pub.mode === "duel" ? "&race=1" : ""}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      showToast("Invite link copied");
    } catch {
      showToast(`Share this code: ${pub.code}`);
    }
  }
  async function shareInvite() {
    if (!pub) return;
    try {
      await navigator.share({ title: "Wordle Together", text: `Join my room ${pub.code}`, url: `${window.location.origin}/?room=${pub.code}${pub.mode === "duel" ? "&race=1" : ""}` });
    } catch {
      /* cancelled */
    }
  }
  function newWord() {
    if (!pub || pub.daily) return;
    if (pub.round.status === "playing") {
      if (pub.mode === "random") return showToast("Finish this round first");
      setModal("skip");
    } else send({ type: "next", n: pub.round.n });
  }

  // ---------- derived ----------
  const kb = useMemo(() => keyboardStates(pub?.round.guesses ?? []), [pub?.round.guesses]);
  const partnerAway = !!(meta && partner && (meta.partnerSeen == null || meta.now - meta.partnerSeen > AWAY_MS));
  const partnerIdle = !!(meta && partner && !partnerAway && meta.partnerAct && meta.now - meta.partnerAct > IDLE_MS);

  if (!pub) {
    return (
      <div className="app">
        <p style={{ textAlign: "center", marginTop: 80, color: "var(--muted)" }}>
          <span className="spinner" /> &nbsp;Joining room…
        </p>
      </div>
    );
  }

  const round = pub.round;
  const won = round.status === "won";
  const over = pub.duel ? pub.duel.over : round.status !== "playing";
  const afterBar = !pub.closed && !pub.duel && over && endReady && !showEnd;
  afterBarRef.current = afterBar;
  const isHost = pub.hostPid === pub.me;
  const winRate = pub.stats.played ? Math.round((pub.stats.won / pub.stats.played) * 100) : 0;
  const voiceLabel: Record<VoiceStatus, string> = {
    off: "Voice",
    starting: "Starting…",
    waiting: partner?.voice ? "Connecting…" : "Waiting for partner",
    connecting: "Connecting…",
    connected: "Voice on",
    denied: "Mic blocked",
    error: "Voice error",
  };
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const locked = pub.needsPartner && !pub.closed;
  const waitingPanel = locked ? (
    <div className="waiting" role="status">
      <h2>{pub.mode === "duel" ? "Waiting for your opponent" : "Waiting for your partner"}</h2>
      <p>{pub.mode === "duel" ? "The race starts with a 3-2-1 as soon as they join. Send them this code:" : "The board unlocks as soon as someone joins. Send them this code:"}</p>
      <div className="bigcode" aria-label={`Room code ${pub.code.split("").join(" ")}`}>{pub.code}</div>
      <div className="actions">
        <button className="btn primary lg" onClick={copyInvite}>
          {copied ? "Link copied" : "Copy invite link"}
        </button>
        {canShare && (
          <button className="btn lg" onClick={() => void shareInvite()}>
            Share
          </button>
        )}
      </div>
    </div>
  ) : null;
  const matchmade = pub.mode === "random" || !!pub.duel?.matchmade;
  const modeTitle = pub.mode === "solo" ? (pub.timer?.endsAt ? "Time attack" : "Solo") : pub.mode === "duel" ? "Race" : pub.mode === "random" ? "Quick match" : "With a friend";
  const nowMs = Date.now() + offsetRef.current;
  const counting = !!pub.timer && pub.timer.startsAt > nowMs;
  const myDone = round.status !== "playing";
  const voiceActive = voice === "waiting" || voice === "connecting" || voice === "connected";

  return (
    <div className={"app" + (pub.duel ? " wide" : "")}>
      <header className="gamebar">
        <button className="back" onClick={onHome} aria-label="Back to home">
          <IconBack /> <span>Home</span>
        </button>
        <div className="gtitle">
          <b>{modeTitle}</b>
          {pub.daily && <span className="dailytag">Daily</span>}
        </div>
        <div className="group">
          {!pub.daily && pub.mode !== "duel" && (
            <button className="icon-btn" onClick={newWord} aria-label="New word" title={pub.mode === "random" ? "New word (after this round)" : "New word"} disabled={pub.needsPartner || (pub.mode === "random" && !over)}>
              <IconPlus />
            </button>
          )}
          <button className="icon-btn" onClick={() => setModal("stats")} aria-label="Statistics" title="Statistics">
            <IconChart />
          </button>
          <button className="icon-btn" onClick={() => setModal("settings")} aria-label="Settings" title="Settings">
            <IconGear />
          </button>
          <button className="icon-btn" onClick={() => setModal("help")} aria-label="How to play" title="How to play">
            <IconHelp />
          </button>
          {pub.mode === "solo" && (
            <button className="icon-btn" onClick={() => void leaveRoom()} aria-label="End game" title="End this game">
              <IconLeave />
            </button>
          )}
        </div>
      </header>

      {pub.mode !== "solo" && (
        <div className="roombar">
          <div className="players">
            {pub.players.map((p) => {
              const isMe = p.pid === pub.me;
              const away = !isMe && partnerAway;
              return (
                <span key={p.pid} className={`pill${away ? " away" : ""}${isMe ? " you" : ""}`}>
                  <span className="dot" style={{ background: `var(--c${p.color})` }} />
                  {p.name}
                  {isMe && <small>(you)</small>}
                  {!isMe && <span className="presence" title={away ? "Offline" : "Online"} />}
                </span>
              );
            })}
            {pub.players.length < 2 && <span className="pill away">Seat open</span>}
          </div>
          <div className="tools">
            {pub.mode === "friends" || (pub.mode === "duel" && !matchmade) ? (
              <button className="btn codechip" onClick={copyInvite} title="Copy invite link">
                {pub.code} <IconCopy />
                {copied ? " ✓" : ""}
              </button>
            ) : (
              <span className="pill">{pub.mode === "duel" ? "Random race" : "Random match"}</span>
            )}
            {partner && (
              <div className="reactwrap">
                <button className="icon-btn sm" onClick={() => setReactOpen((o) => !o)} aria-label="Quick reactions" title="Quick reactions" aria-expanded={reactOpen}>
                  😊
                </button>
                {reactOpen && (
                  <div className="reactpop" role="menu">
                    {Object.entries(REACTIONS).map(([id, text]) => (
                      <button key={id} role="menuitem" onClick={() => { setReactOpen(false); send({ type: "react", e: id }); }}>
                        {text}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {partner && pub.mode !== "duel" &&
              (voiceActive ? (
                <>
                  <button className={`btn ${voice === "connected" ? "live" : ""}`} onClick={stopVoice} title="Turn voice off">
                    <IconMic /> {voiceLabel[voice]}
                  </button>
                  <button className="icon-btn sm" onClick={toggleMic} aria-label={micMuted ? "Unmute my mic" : "Mute my mic"} title={micMuted ? "Unmute my mic" : "Mute my mic"}>
                    <IconMic off={micMuted} />
                  </button>
                  <button className="icon-btn sm" onClick={togglePartnerMute} aria-label={partnerMuted ? "Unmute partner" : "Mute partner"} title={partnerMuted ? "Unmute partner" : "Mute partner"}>
                    <IconSpeaker off={partnerMuted} />
                  </button>
                </>
              ) : (
                <button className="btn" onClick={startVoice} disabled={voice === "starting"} title="Talk to your partner (both players must turn voice on)">
                  <IconMic /> {voiceLabel[voice]}
                </button>
              ))}
            {matchmade && partner && (
              <button className="icon-btn sm" onClick={() => setModal("report")} aria-label="Report player" title="Report player">
                <IconFlag />
              </button>
            )}
            <button className="icon-btn sm" onClick={() => (matchmade ? setModal("leave") : void leaveRoom())} aria-label="Leave room" title="Leave room">
              <IconLeave />
            </button>
          </div>
        </div>
      )}

      {voice === "error" && (
        <div className="banner warn">
          <span>Voice couldn't connect. Some networks block direct audio.</span>
          <button className="btn" onClick={() => { voiceRef.current?.stop(); send({ type: "voice", on: false }); setTimeout(startVoice, 300); }}>
            Retry
          </button>
        </div>
      )}
      {matchmade && partnerAway && !pub.closed && !over && (
        <div className="banner warn">
          <span>Your partner seems to have disconnected.</span>
          <button className="btn" onClick={() => exit(undefined, true)}>
            Find a new partner
          </button>
        </div>
      )}
      {pub.mode === "random" && partnerIdle && !over && (
        <div className="banner">
          <span>Your partner has gone quiet. You can use all your guesses meanwhile, or find someone new.</span>
          <button className="btn" onClick={() => void leaveRoom().then(() => {})} title="Leave this room">
            Leave
          </button>
        </div>
      )}

      {!pub.duel && (
        <div className="quota" aria-live="polite">
          {pub.daily ? `Daily word for ${pub.daily}` : pub.quota ? `Your guesses this round: ${pub.quota.used}/${pub.quota.max}${pub.hard ? " · hard mode" : ""}` : pub.hard ? "Hard mode on" : ""}
        </div>
      )}
      {!pub.duel && pub.timer && pub.timer.endsAt > 0 && (
        <div className={`clock${pub.timer.endsAt - nowMs <= 30_000 && !over ? " low" : ""}`} role="timer" aria-label="Time left">
          {fmtClock(over && round.timedOut ? 0 : pub.timer.endsAt - nowMs)}
        </div>
      )}

      {pub.duel ? (
        <DuelStage
          pub={pub}
          now={nowMs}
          shake={shake}
          animFrom={animFrom.current ?? 99}
          waiting={waitingPanel}
          keyboard={<Keyboard states={kb} onKey={press} disabled={locked || counting || myDone} />}
          onRematch={() => send({ type: "next", n: round.n })}
          onHome={onHome}
          onShare={() => send({ type: "share" })}
        />
      ) : (
        <>
          <div className={`stage${locked ? " locked" : ""}`}>
            <Board guesses={round.guesses} draft={round.draft} status={round.status} players={pub.players} shake={shake} animateFrom={animFrom.current ?? 99} />
            {waitingPanel}
          </div>
          {afterBar ? (
            <div className="afterbar" role="region" aria-label="Round finished">
              <p>
                {won ? "Solved" : "The word was"} <b>{round.answer}</b>
              </p>
              {pub.daily ? (
                <button className="btn primary lg" onClick={() => setModal("lb")}>
                  Leaderboard
                </button>
              ) : (
                <button className="btn primary lg" onClick={() => send({ type: "next", n: round.n })}>
                  Next word
                </button>
              )}
              <div className="row">
                <button className="btn lg" onClick={() => setShowEnd(true)}>
                  Results
                </button>
                <button className="btn lg" onClick={onHome}>
                  Home
                </button>
              </div>
            </div>
          ) : (
            <Keyboard states={kb} onKey={press} disabled={locked || (!!pub.timer && round.status === "playing" && pub.timer.endsAt > 0 && nowMs >= pub.timer.endsAt)} />
          )}
        </>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
      {bubble && (
        <div key={bubble.key} className={`bubble c${bubble.color}`} role="status">
          <small>{bubble.name}</small>
          {bubble.text}
        </div>
      )}

      {pub.closed && (
        <Modal title="Room ended" onClose={() => exit()}>
          <p style={{ textAlign: "center" }}>{matchmade ? (pub.mode === "duel" ? "Your opponent left the race." : "Your partner left the room.") : "This room has ended."}</p>
          <div className="actions">
            {matchmade && (
              <button className="btn primary lg" onClick={() => exit(undefined, true)}>
                Find a new partner
              </button>
            )}
            <button className="btn lg" onClick={() => exit()}>
              Back to home
            </button>
          </div>
        </Modal>
      )}

      {!pub.closed && !pub.duel && showEnd && over && modal === null && (
        <Modal title={won ? (pub.mode === "solo" ? "You solved it!" : "You solved it together!") : round.timedOut ? "Time's up" : "Out of guesses"} onClose={() => setShowEnd(false)}>
          <p style={{ textAlign: "center", margin: 0 }}>{won ? `Solved in ${round.guesses.length} ${round.guesses.length === 1 ? "guess" : "guesses"}` : "The word was"}</p>
          <div className="answer">{round.answer}</div>
          <p style={{ textAlign: "center" }}>
            <a href={`https://www.merriam-webster.com/dictionary/${round.answer}`} target="_blank" rel="noreferrer">
              See the definition
            </a>
          </p>
          <div className="stats">
            <div><b>{pub.stats.played}</b><span>Played</span></div>
            <div><b>{winRate}</b><span>Win %</span></div>
            <div><b>{pub.stats.streak}</b><span>Streak</span></div>
            <div><b>{pub.stats.best}</b><span>Best</span></div>
          </div>
          {pub.daily && <p style={{ textAlign: "center", color: "var(--muted)" }}>That was today&apos;s daily word. Come back tomorrow for a new one.</p>}
          <div className="actions">
            {pub.daily ? (
              <button className="btn primary lg" onClick={() => { setShowEnd(false); setModal("lb"); }}>
                Leaderboard
              </button>
            ) : (
              <button className="btn primary lg" onClick={() => send({ type: "next", n: round.n })}>
                Next word
              </button>
            )}
            <button className="btn lg" onClick={() => setShowEnd(false)}>
              Close
            </button>
            <button className="btn lg" onClick={onHome}>
              Home
            </button>
          </div>
        </Modal>
      )}

      {modal === "help" && (
        <Modal title="How to play" onClose={() => setModal(null)}>
          <Rules />
        </Modal>
      )}

      {modal === "stats" && (
        <Modal title="Statistics" onClose={() => setModal(null)}>
          {me ? (
            <>
              <StatsView account={me} compact />
              <p className="avgline">
                This game: {pub.stats.played} played, {winRate}% won. <a href="#/account" onClick={() => setModal(null)}>All your stats</a>
              </p>
            </>
          ) : (
            <>
              <div className="stats">
                <div><b>{pub.stats.played}</b><span>Played</span></div>
                <div><b>{winRate}</b><span>Win %</span></div>
                <div><b>{pub.stats.streak}</b><span>Streak</span></div>
                <div><b>{pub.stats.best}</b><span>Best</span></div>
              </div>
              <p style={{ textAlign: "center", color: "var(--muted)" }}>These cover this game only. Sign in to keep stats across games, with a guess chart and a skill score.</p>
            </>
          )}
        </Modal>
      )}

      {modal === "settings" && (
        <Modal title="Settings" onClose={() => setModal(null)}>
          <div className="setting">
            <div>Dark theme</div>
            <button className={`switch${settings.dark ? " on" : ""}`} aria-pressed={settings.dark} aria-label="Dark theme" onClick={() => { const s = { ...settings, dark: !settings.dark }; saveSettings(s); onSettings(s); }} />
          </div>
          <div className="setting">
            <div>High contrast colours<small>Orange and blue instead of green and yellow</small></div>
            <button className={`switch${settings.contrast ? " on" : ""}`} aria-pressed={settings.contrast} aria-label="High contrast" onClick={() => { const s = { ...settings, contrast: !settings.contrast }; saveSettings(s); onSettings(s); }} />
          </div>
          <div className="setting">
            <div>Show partner reactions<small>Emoji and quick phrases from your partner</small></div>
            <button className={`switch${settings.reactions ? " on" : ""}`} aria-pressed={settings.reactions} aria-label="Show partner reactions" onClick={() => { const s = { ...settings, reactions: !settings.reactions }; saveSettings(s); onSettings(s); }} />
          </div>
          <div className="setting">
            <div>
              Hard mode
              <small>
                {pub.mode === "random" ? "Always on in quick match" : isHost ? "Revealed hints must be used in later guesses" : "Only the room host can change this"}
              </small>
            </div>
            <button className={`switch${pub.hard ? " on" : ""}`} aria-pressed={pub.hard} aria-label="Hard mode" disabled={pub.mode === "random" || !isHost} onClick={() => send({ type: "hard", on: !pub.hard })} />
          </div>
        </Modal>
      )}

      {modal === "lb" && <Leaderboard onClose={() => setModal(null)} />}

      {modal === "skip" && (
        <Modal title="Skip this word?" onClose={() => setModal(null)}>
          <p style={{ textAlign: "center" }}>It counts as a loss and you'll both get a new word.</p>
          <div className="actions">
            <button className="btn danger lg" onClick={() => { setModal(null); send({ type: "next", force: true }); }}>
              Skip word
            </button>
            <button className="btn lg" onClick={() => setModal(null)}>
              Keep playing
            </button>
          </div>
        </Modal>
      )}

      {modal === "leave" && (
        <Modal title="Leave this match?" onClose={() => setModal(null)}>
          <p style={{ textAlign: "center" }}>The room will close for both of you. You can start a new quick match straight away.</p>
          <div className="actions">
            <button className="btn primary lg" onClick={() => { setModal(null); void leaveRoom(); }}>
              Leave
            </button>
            <button className="btn lg" onClick={() => setModal(null)}>
              Stay
            </button>
          </div>
        </Modal>
      )}

      {modal === "report" && (
        <Modal title="Report this player?" onClose={() => setModal(null)}>
          <p>Use this for trolling, throwing away guesses, or abusive voice chat. We'll end the room and you won't be matched with them again.</p>
          <p style={{ color: "var(--muted)" }}>Reports from several different players lead to a temporary matchmaking ban. They are not told who reported them.</p>
          <div className="actions">
            <button className="btn danger lg" onClick={() => { setModal(null); void reportPartner(); }}>
              Report and leave
            </button>
            <button className="btn lg" onClick={() => setModal(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
