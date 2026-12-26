import { decodePacket, newRoom, ROOM, type LandmarkPacket, type Message, type Orientation, type PhoneMode } from './protocol.ts';
import { SignalSocket } from './SignalSocket.ts';

export interface LanInfo { addresses: string[]; port: number; https: boolean; open: boolean }
/** Why the phone cannot be used here, in words for the rider. */
const NEEDS = 'Phone cameras need the local HTTPS server. Stop this one, run "npm run dev:vr", then open the address it prints.';

/** Pages this simulator can be reached at from the phone. */
export async function phoneAddresses(room: string): Promise<string[]> {
  const info = await fetch('/api/lan-info').then((r) => (r.ok && r.headers.get('content-type')?.includes('json') ? (r.json() as Promise<LanInfo>) : null)).catch(() => null);
  if (!info || !info.https || !info.open) throw new Error(NEEDS);
  const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  // Opened by its network address already, as on a headset: that one is known to work.
  const hosts = [...(local ? [] : [location.host]), ...info.addresses.map((a) => `${a}:${info.port}`)];
  if (!hosts.length) throw new Error('This computer is not on a network. Connect it to the same Wi-Fi as the phone.');
  return [...new Set(hosts)].map((h) => `https://${h}/phone-cam.html?room=${room}`);
}

/** The simulator's end of a phone used as a camera. */
export class PhoneLink {
  readonly room: string;
  mode: PhoneMode;
  /** Live picture, in video mode. */
  stream: MediaStream | null = null;
  orientation: Orientation | null = null;
  /** When the last picture or packet came, on this page's clock. */
  lastFrame = -1e9;
  onStream: ((s: MediaStream | null) => void) | null = null;
  onPacket: ((p: LandmarkPacket) => void) | null = null;
  onChange: (() => void) | null = null;
  private readonly socket: SignalSocket;
  private pc: RTCPeerConnection | null = null;
  private session = -1;
  private early: RTCIceCandidateInit[] = [];

  constructor(mode: PhoneMode) {
    // The same code every time, so a phone set up once finds its way back.
    const kept = localStorage.getItem('phone-room');
    this.room = kept && ROOM.test(kept) ? kept : newRoom();
    localStorage.setItem('phone-room', this.room);
    this.mode = mode;
    this.socket = new SignalSocket('host', this.room);
    this.socket.onMessage = (m) => void this.take(m).catch((e: unknown) => console.warn('Phone link:', e));
    this.socket.onBinary = (data) => {
      const p = this.mode === 'landmarks' ? decodePacket(data) : null;
      if (!p) return;
      this.beat();
      this.onPacket?.(p);
    };
    this.socket.onChange = () => this.onChange?.();
  }

  get paired(): boolean { return this.socket.peer; }
  get refused(): boolean { return this.socket.refused !== null; }
  get rtt(): number { return this.socket.rtt; }
  /** Milliseconds from the phone's clock to this page's. */
  get offset(): number { return this.socket.offset; }
  /** Frames are arriving now. */
  get live(): boolean { return performance.now() - this.lastFrame < 500; }
  beat(): void { this.lastFrame = performance.now(); }

  setMode(mode: PhoneMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (mode === 'landmarks') this.hangUp();
    this.socket.send({ t: 'mode', mode });
    this.onChange?.();
  }
  chime(kind: 'step' | 'done' | 'fail'): void { this.socket.send({ t: 'chime', kind }); }

  private async take(m: Message): Promise<void> {
    if (m.t === 'peer') {
      if (m.here) this.socket.send({ t: 'mode', mode: this.mode });
      else if (this.mode === 'landmarks') this.hangUp();
      return;
    }
    if (m.t === 'mode') {
      // Chosen on the phone.
      if (m.mode !== 'video' && m.mode !== 'landmarks') return;
      this.mode = m.mode;
      if (m.mode === 'landmarks') this.hangUp();
      this.onChange?.();
    } else if (m.t === 'orientation') this.orientation = m.at;
    else if (m.t === 'offer') await this.answer(m.id, m.sdp);
    else if (m.t === 'ice' && m.id === this.session) {
      if (this.pc?.remoteDescription) await this.pc.addIceCandidate(m.candidate); else this.early.push(m.candidate);
    }
  }

  private async answer(id: number, sdp: string): Promise<void> {
    this.pc?.close();
    // No servers: only addresses on this network are ever tried.
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc; this.session = id; this.early = [];
    pc.onicecandidate = (e) => { if (e.candidate) this.socket.send({ t: 'ice', id, candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      // Show each picture as it comes: smoothness is worth less than a tenth of a second.
      const r = e.receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null; playoutDelayHint?: number };
      try { if ('jitterBufferTarget' in r) r.jitterBufferTarget = 0; else if ('playoutDelayHint' in r) (r as { playoutDelayHint?: number }).playoutDelayHint = 0; } catch { /* older browsers */ }
      this.stream = e.streams[0] ?? new MediaStream([e.track]);
      this.onStream?.(this.stream);
      this.onChange?.();
    };
    pc.onconnectionstatechange = () => this.onChange?.();
    await pc.setRemoteDescription({ type: 'offer', sdp });
    for (const c of this.early.splice(0)) await pc.addIceCandidate(c);
    await pc.setLocalDescription();
    if (this.pc === pc) this.socket.send({ t: 'answer', id, sdp: pc.localDescription!.sdp });
  }

  private hangUp(): void {
    this.pc?.close();
    this.pc = null; this.session = -1;
    if (this.stream) { this.stream = null; this.onStream?.(null); }
  }

  /** What to tell the rider. */
  status(fps: number): string {
    if (this.refused) return 'Another simulator window is using this code. Close it, then try again.';
    if (!this.socket.connected) return 'Connecting to the relay…';
    if (!this.paired) return 'Waiting for the phone…';
    if (!this.live) return 'Phone connected. Waiting for its camera…';
    return `Connected | ${Math.round(fps)} fps | ${Math.max(1, Math.round(this.rtt))} ms RTT`;
  }

  dispose(): void {
    this.onStream = this.onPacket = this.onChange = null;
    this.hangUp();
    this.socket.close();
  }
}
