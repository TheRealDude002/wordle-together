// Peer-to-peer voice chat (WebRTC, audio only). Audio never touches the server; the server only
// relays the small offer/answer/ICE messages ("signals") between the two players in a room.
//
// STUN is enough for most home networks. Strict corporate/mobile NATs need a TURN relay: set
// NEXT_PUBLIC_TURN_URL / NEXT_PUBLIC_TURN_USERNAME / NEXT_PUBLIC_TURN_CREDENTIAL (see README).

export type VoiceStatus = "off" | "starting" | "waiting" | "connecting" | "connected" | "denied" | "error";

function iceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  const url = process.env.NEXT_PUBLIC_TURN_URL;
  if (url) {
    servers.push({
      urls: url.split(",").map((s) => s.trim()),
      username: process.env.NEXT_PUBLIC_TURN_USERNAME,
      credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL,
    });
  }
  return servers;
}

type Send = (kind: "offer" | "answer" | "ice", data: unknown) => void;

interface SignalData {
  sid: number;
  sdp?: RTCSessionDescriptionInit;
  c?: RTCIceCandidateInit | null;
}

export class Voice {
  private send: Send;
  private onStatus: (s: VoiceStatus) => void;
  private pc: RTCPeerConnection | null = null;
  private stream: MediaStream | null = null;
  private sid = 0;
  private pendingIce: RTCIceCandidateInit[] = [];
  private remoteSet = false;
  private audio: HTMLAudioElement;
  status: VoiceStatus = "off";

  constructor(send: Send, onStatus: (s: VoiceStatus) => void) {
    this.send = send;
    this.onStatus = onStatus;
    this.audio = new Audio();
    this.audio.autoplay = true;
  }

  private set(s: VoiceStatus) {
    this.status = s;
    this.onStatus(s);
  }

  /** Ask for the microphone. Must be called from a click. Returns false if refused. */
  async enableMic(): Promise<boolean> {
    this.set("starting");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      this.set("waiting");
      return true;
    } catch (e) {
      const name = (e as { name?: string })?.name;
      this.set(name === "NotAllowedError" || name === "SecurityError" ? "denied" : "error");
      return false;
    }
  }

  private newPc() {
    this.closePc();
    const pc = new RTCPeerConnection({ iceServers: iceServers() });
    this.pc = pc;
    this.remoteSet = false;
    this.pendingIce = [];
    this.stream?.getTracks().forEach((t) => pc.addTrack(t, this.stream!));
    pc.ontrack = (e) => {
      this.audio.srcObject = e.streams[0];
      this.audio.play().catch(() => {});
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send("ice", { sid: this.sid, c: e.candidate.toJSON() } satisfies SignalData);
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === "connected") this.set("connected");
      else if (s === "connecting") this.set("connecting");
      else if (s === "failed") this.set("error");
      else if (s === "disconnected") this.set("connecting");
    };
    return pc;
  }

  /** Called on the "offerer" side once both players have the mic on. */
  async makeOffer() {
    if (!this.stream) return;
    this.sid = Date.now();
    const pc = this.newPc();
    this.set("connecting");
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.send("offer", { sid: this.sid, sdp: pc.localDescription!.toJSON() } satisfies SignalData);
  }

  async handle(kind: string, raw: unknown) {
    if (!this.stream) return; // mic not on: ignore
    const d = raw as SignalData;
    try {
      if (kind === "offer" && d.sdp) {
        if (d.sid === this.sid && this.pc) return; // duplicate
        this.sid = d.sid;
        const pc = this.newPc();
        this.set("connecting");
        await pc.setRemoteDescription(d.sdp);
        this.remoteSet = true;
        await this.flushIce();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.send("answer", { sid: this.sid, sdp: pc.localDescription!.toJSON() } satisfies SignalData);
      } else if (kind === "answer" && d.sdp && this.pc && d.sid === this.sid) {
        await this.pc.setRemoteDescription(d.sdp);
        this.remoteSet = true;
        await this.flushIce();
      } else if (kind === "ice" && d.c && d.sid === this.sid) {
        if (this.pc && this.remoteSet) await this.pc.addIceCandidate(d.c).catch(() => {});
        else this.pendingIce.push(d.c);
      }
    } catch {
      this.set("error");
    }
  }

  private async flushIce() {
    const list = this.pendingIce;
    this.pendingIce = [];
    for (const c of list) await this.pc?.addIceCandidate(c).catch(() => {});
  }

  /** Partner turned their mic off: drop the connection but keep our mic ready. */
  partnerLeft() {
    this.closePc();
    if (this.stream) this.set("waiting");
  }

  setMicMuted(m: boolean) {
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !m));
  }
  setPartnerMuted(m: boolean) {
    this.audio.muted = m;
  }

  private closePc() {
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
    this.audio.srcObject = null;
  }

  stop() {
    this.closePc();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.set("off");
  }
}
