import '@fontsource/barlow-semi-condensed/400.css';
import '@fontsource/barlow-semi-condensed/600.css';
import './phone.css';
import { PoseTracker } from '../input/PoseTracker.ts';
import { h } from '../ui/dom.ts';
import { encodePacket, ROOM, type Message, type Orientation, type PhoneMode } from './protocol.ts';
import { SignalSocket } from './SignalSocket.ts';

const QUALITY = [
  { label: '640 × 480, 30 fps', width: 640, height: 480, fps: 30 },
  { label: '1280 × 720, 30 fps', width: 1280, height: 720, fps: 30 },
  { label: '1280 × 720, 60 fps', width: 1280, height: 720, fps: 60 },
] as const;
const MAX_BITRATE = 2_500_000;
const SVG = 'http://www.w3.org/2000/svg';

/** Somebody riding sideways to the camera, board turned about twenty degrees toward it. */
function silhouette(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 100 190');
  svg.setAttribute('class', 'guide');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = `<circle cx="51" cy="17" r="11"/>
    <path d="M41 31 Q51 26 60 31 L64 45 L79 68 L74 73 L59 57 L60 94 L68 126 L63 164 L73 169 L55 170 L56 128 L49 104 L43 128 L38 170 L22 168 L31 163 L33 126 L40 94 L41 57 L26 73 L21 68 L37 45 Z"/>
    <rect x="8" y="173" width="84" height="8" rx="4" transform="rotate(-6 50 177)"/>`;
  return svg;
}

class PhoneCam {
  private readonly root = document.querySelector<HTMLElement>('#phone')!;
  private readonly video = h('video', { muted: true, playsInline: true, autoplay: true });
  private readonly badge = h('div.link', { attrs: { role: 'status' } }, 'Not connected');
  private readonly hint = h('div.hint', {}, 'Prop the phone upright at hip height. Fit head to feet inside the outline.');
  private readonly lens = h('select.wide', { attrs: { 'aria-label': 'Camera lens' }, onchange: () => { this.deviceId = this.lens.value; void this.open(); } });
  private readonly size = h('select.wide', { attrs: { 'aria-label': 'Resolution' }, onchange: () => { this.quality = this.size.selectedIndex; void this.open(); } }, ...QUALITY.map((q) => h('option', {}, q.label)));
  private readonly face = h('button', { onclick: () => { this.facing = this.facing === 'user' ? 'environment' : 'user'; this.deviceId = ''; this.mirror = this.facing === 'user'; void this.open(); } });
  private readonly flip = h('button', { onclick: () => { this.mirror = !this.mirror; this.paint(); } }, 'Mirror');
  private readonly how = { video: h('button', { onclick: () => this.setMode('video', true) }, 'Send video'), landmarks: h('button', { onclick: () => this.setMode('landmarks', true) }, 'Send pose only') };
  private readonly dim = h('button.dim', { hidden: true, onclick: () => { this.dim.hidden = true; } }, 'Still filming. Tap to wake the screen');
  private readonly start = h('div.start');
  private socket: SignalSocket | null = null;
  private stream: MediaStream | null = null;
  private facing: 'user' | 'environment' = 'user';
  private deviceId = '';
  private quality = 0;
  private mirror = true;
  private mode: PhoneMode = 'video';
  private pc: RTCPeerConnection | null = null;
  private call = 0;
  private early: RTCIceCandidateInit[] = [];
  private tracker: PoseTracker | null = null;
  private fps = 0;
  private lastFrame = 0;
  private opening = 0;
  private trouble = '';
  private redial = 0;
  private audio: AudioContext | null = null;

  constructor() {
    this.root.append(this.video, silhouette(), h('div.top', {}, this.badge, this.hint),
      h('div.controls', {}, this.face, this.flip, this.lens, this.size, this.how.video, this.how.landmarks, h('button.wide', { onclick: () => { this.dim.hidden = false; } }, 'Dim screen')),
      this.dim, this.start);
    this.video.addEventListener('resize', () => this.tellOrientation());
    screen.orientation?.addEventListener('change', () => this.tellOrientation());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && this.stream) { void this.stayAwake(); if (this.stream.getVideoTracks()[0]?.readyState === 'ended') void this.open(); } });
    this.count();
    setInterval(() => this.paint(), 500);
    this.welcome();
  }

  private welcome(error = ''): void {
    const given = (new URLSearchParams(location.search).get('room') ?? '').toUpperCase();
    const code = h('input', { value: ROOM.test(given) ? given : '', maxLength: 4, autocomplete: 'off', attrs: { 'aria-label': 'Room code', autocapitalize: 'characters', inputmode: 'text' } });
    const go = () => {
      const room = code.value.trim().toUpperCase();
      if (!ROOM.test(room)) { this.welcome('Enter the four characters shown next to the QR code.'); return; }
      history.replaceState(null, '', `?room=${room}`);
      // Sound and staying awake are only allowed from a tap, so do both here.
      this.audio ??= new AudioContext();
      void this.audio.resume();
      void this.begin(room);
    };
    code.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    this.start.hidden = false;
    this.start.replaceChildren(h('h1', {}, 'Use this phone as the camera'),
      h('p', {}, 'The picture goes straight to the simulator over your Wi-Fi. Nothing is recorded or sent to the internet.'),
      ...(ROOM.test(given) && !error ? [] : [h('label', {}, 'Room code'), code]),
      ...(error ? [h('p.error', { attrs: { role: 'alert' } }, error)] : []),
      h('button.go', { onclick: go }, 'Start camera'));
  }

  private async begin(room: string): Promise<void> {
    if (!(await this.open())) return;
    this.start.hidden = true;
    void this.stayAwake();
    this.socket?.close();
    const socket = new SignalSocket('phone', room);
    this.socket = socket;
    socket.onMessage = (m) => void this.take(m).catch((e: unknown) => console.warn('Phone camera:', e));
    socket.onChange = () => {
      if (socket.refused) { socket.close(); this.hangUp(); this.welcome(socket.refused === 'full' ? 'Another phone is already using this code.' : 'The simulator does not know this code.'); }
      this.paint();
    };
    this.paint();
  }

  private async stayAwake(): Promise<void> {
    try { await navigator.wakeLock?.request('screen'); } catch { /* low battery, or not supported */ }
  }

  // --- Camera ---

  private async open(): Promise<boolean> {
    const mine = ++this.opening;
    const q = QUALITY[this.quality];
    if (!navigator.mediaDevices?.getUserMedia) { this.welcome('This browser only opens cameras on a secure page. Use the https:// address and accept the certificate.'); return false; }
    // Many phones cannot open a second camera while the first is on.
    this.stream?.getTracks().forEach((t) => t.stop());
    const which = this.deviceId ? { deviceId: { exact: this.deviceId } } : { facingMode: { ideal: this.facing } };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...which, width: { ideal: q.width }, height: { ideal: q.height }, frameRate: { ideal: q.fps } } });
    } catch (err) {
      if (mine !== this.opening) return false;
      const { name } = err as DOMException;
      this.stream = null;
      this.welcome(name === 'NotAllowedError' ? 'Camera access was blocked. Allow it for this page in the browser settings, then try again.'
        : name === 'NotReadableError' ? 'Another app is using the camera. Close it, then try again.' : `The camera could not start (${name}).`);
      return false;
    }
    if (mine !== this.opening) { stream.getTracks().forEach((t) => t.stop()); return false; }
    const track = stream.getVideoTracks()[0];
    if ('contentHint' in track) track.contentHint = 'motion';
    const real = track.getSettings();
    if (real.facingMode === 'user' || real.facingMode === 'environment') this.facing = real.facingMode;
    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play().catch(() => {});
    await this.listLenses(real.deviceId ?? '');
    // The running call keeps going with the new picture.
    const sender = this.pc?.getSenders()[0];
    if (sender) await sender.replaceTrack(track).catch(() => this.dial());
    else if (this.socket) this.apply();
    if (this.tracker) this.apply();
    this.tellOrientation();
    this.paint();
    return true;
  }

  private async listLenses(current: string): Promise<void> {
    const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    this.lens.replaceChildren(...list.map((d, i) => h('option', { value: d.deviceId, selected: d.deviceId === current }, d.label || `Camera ${i + 1}`)));
    this.lens.hidden = list.length < 2;
  }

  private tellOrientation(): void {
    const { videoWidth: width, videoHeight: height } = this.video;
    if (!width) return;
    const at: Orientation = { portrait: height >= width, angle: screen.orientation?.angle ?? 0, width, height };
    this.socket?.send({ t: 'orientation', at });
  }

  private count(): void {
    const seen = () => {
      const now = performance.now();
      if (this.lastFrame) { const f = 1000 / Math.max(1, now - this.lastFrame); this.fps = this.fps ? this.fps + (f - this.fps) * 0.08 : f; }
      this.lastFrame = now;
      this.video.requestVideoFrameCallback(seen);
    };
    if ('requestVideoFrameCallback' in this.video) this.video.requestVideoFrameCallback(seen);
  }

  // --- Sending ---

  private async take(m: Message): Promise<void> {
    if (m.t === 'peer') { if (m.here) this.tellOrientation(); else this.hangUp(); }
    else if (m.t === 'mode' && (m.mode === 'video' || m.mode === 'landmarks')) this.setMode(m.mode, false);
    else if (m.t === 'answer' && m.id === this.call && this.pc) {
      await this.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
      for (const c of this.early.splice(0)) await this.pc.addIceCandidate(c);
      await this.tune();
    } else if (m.t === 'ice' && m.id === this.call && this.pc) {
      if (this.pc.remoteDescription) await this.pc.addIceCandidate(m.candidate); else this.early.push(m.candidate);
    } else if (m.t === 'chime') this.chime(m.kind);
  }

  private setMode(mode: PhoneMode, mine: boolean): void {
    if (mine) { if (mode === this.mode) return; this.socket?.send({ t: 'mode', mode }); }
    this.mode = mode;
    this.apply();
    this.paint();
  }

  /** Bring what is being sent in line with the mode. */
  private apply(): void {
    this.hangUp();
    if (!this.stream || !this.socket?.peer) return;
    if (this.mode === 'video') { void this.dial(); return; }
    const t = new PoseTracker(this.video);
    this.tracker = t;
    t.maxFps = 30;
    this.trouble = 'Loading the pose model…';
    t.onError = (e) => { this.trouble = `Pose tracking stopped: ${e}`; };
    t.onPose = (p) => {
      this.trouble = '';
      const aspect = this.video.videoWidth / Math.max(1, this.video.videoHeight);
      this.socket?.sendFrame(encodePacket(p ? p.time * 1000 : performance.now(), p?.aspect ?? aspect, p));
    };
    t.start({ stream: this.stream }).catch((e: Error) => { if (this.tracker === t) this.trouble = e.message; });
  }

  private async dial(): Promise<void> {
    this.hangUp();
    if (!this.stream) return;
    const pc = new RTCPeerConnection({ iceServers: [] });
    // Ids tell a late answer to an old call from the current one.
    const id = (this.call = Math.floor(Math.random() * 2 ** 31));
    this.pc = pc; this.early = [];
    pc.onicecandidate = (e) => { if (e.candidate) this.socket?.send({ t: 'ice', id, candidate: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      // Call again when the Wi-Fi comes back; `disconnected` often mends itself.
      if (pc === this.pc && pc.connectionState === 'failed') this.redial = window.setTimeout(() => this.apply(), 500);
      this.paint();
    };
    pc.addTrack(this.stream.getVideoTracks()[0], this.stream);
    await pc.setLocalDescription();
    if (this.pc === pc) this.socket?.send({ t: 'offer', id, sdp: pc.localDescription!.sdp });
  }

  /** Rather a rougher picture than a late one. */
  private async tune(): Promise<void> {
    const sender = this.pc?.getSenders()[0];
    if (!sender) return;
    const p = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
    p.degradationPreference = 'maintain-framerate';
    for (const e of p.encodings) { e.maxBitrate = MAX_BITRATE; e.maxFramerate = QUALITY[this.quality].fps; }
    await sender.setParameters(p).catch((e: unknown) => console.warn('Could not limit the bitrate:', e));
  }

  private hangUp(): void {
    clearTimeout(this.redial);
    this.pc?.close();
    this.pc = null; this.call = 0;
    this.tracker?.dispose();
    this.tracker = null;
    this.trouble = '';
  }

  // --- Telling ---

  private chime(kind: 'step' | 'done' | 'fail'): void {
    const { audio } = this;
    if (!audio) return;
    void audio.resume();
    ({ step: [880], done: [880, 1320], fail: [300, 220] })[kind].forEach((f, i) => {
      const o = audio.createOscillator(); const g = audio.createGain(); const t = audio.currentTime + i * 0.16;
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.6, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.4);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.42);
    });
  }

  private paint(): void {
    const s = this.socket;
    const sending = this.mode === 'video' ? this.pc?.connectionState === 'connected' : !!this.tracker && !this.trouble;
    const live = !!s?.peer && sending;
    this.badge.classList.toggle('live', live);
    this.badge.textContent = !s ? 'Not connected' : !s.connected ? 'Reconnecting…' : !s.peer ? 'Waiting for the simulator' : this.trouble || (!live ? 'Starting…'
      : `Connected | ${Math.round(this.mode === 'video' ? this.fps : this.tracker!.fps)} fps | ${Math.max(1, Math.round(s.rtt))} ms RTT`);
    this.video.classList.toggle('mirrored', this.mirror);
    this.face.textContent = this.facing === 'user' ? 'Use rear camera' : 'Use front camera';
    this.flip.setAttribute('aria-pressed', String(this.mirror));
    for (const k of ['video', 'landmarks'] as const) this.how[k].setAttribute('aria-pressed', String(this.mode === k));
  }
}

const app = new PhoneCam();
if (import.meta.env.DEV) (window as unknown as { __phone: PhoneCam }).__phone = app;
