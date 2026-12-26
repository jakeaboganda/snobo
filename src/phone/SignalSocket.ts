import { parseMessage, type Message, type Role } from './protocol.ts';

/** This browser tab, so that it can take its own place back after a dropped connection. */
function tabId(): string {
  let id = sessionStorage.getItem('phone-link-id');
  if (!id) sessionStorage.setItem('phone-link-id', (id = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')));
  return id;
}

/** One end of the relay: reconnects by itself, and measures the round trip to the other end. */
export class SignalSocket {
  /** Whether the other side is connected too. */
  peer = false;
  connected = false;
  /** Round trip to the other side, ms, and what to add to its clock to get ours. */
  rtt = 0;
  offset = 0;
  onMessage: ((m: Message) => void) | null = null;
  onBinary: ((data: ArrayBuffer) => void) | null = null;
  onChange: (() => void) | null = null;
  /** The room is taken or does not exist; there is no point in trying again. */
  refused: 'full' | 'room' | null = null;
  private ws: WebSocket | null = null;
  private closed = false;
  private retry = 0;
  private timer = 0;
  private readonly beat = window.setInterval(() => { if (this.peer) this.send({ t: 'ping', at: performance.now() }); }, 1000);

  constructor(private readonly role: Role, readonly room: string) { this.connect(); }

  private connect(): void {
    const url = new URL('/ws/signal', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.search = new URLSearchParams({ room: this.room, role: this.role, id: tabId() }).toString();
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => { this.connected = true; this.retry = 0; this.onChange?.(); };
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => { if (typeof e.data === 'string') this.take(e.data); else this.onBinary?.(e.data); };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.connected = this.peer = false;
      if (e.code === 4000) this.closed = true; // the same tab has connected again
      this.onChange?.();
      if (!this.closed && !this.refused) this.timer = window.setTimeout(() => this.connect(), Math.min(3000, 300 * 1.6 ** this.retry++));
    };
  }

  private take(text: string): void {
    const m = parseMessage(text);
    if (!m) return;
    const now = performance.now();
    if (m.t === 'ping') this.send({ t: 'pong', at: m.at, clock: now });
    else if (m.t === 'pong') {
      const trip = now - m.at;
      this.rtt = this.rtt ? this.rtt + (trip - this.rtt) * 0.25 : trip;
      this.offset = now - trip / 2 - m.clock;
      this.onChange?.();
    } else if (m.t === 'refused') { this.refused = m.why; this.onChange?.(); }
    else if (m.t === 'peer') {
      this.peer = m.here;
      if (m.here) this.send({ t: 'ping', at: now }); else this.rtt = 0;
      this.onMessage?.(m); this.onChange?.();
    } else this.onMessage?.(m);
  }

  send(m: Message): void { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }
  /** Dropped rather than queued when the network is behind. */
  sendFrame(data: ArrayBuffer): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.peer || this.ws.bufferedAmount > data.byteLength * 2) return false;
    this.ws.send(data);
    return true;
  }

  close(): void {
    this.closed = true;
    clearInterval(this.beat); clearTimeout(this.timer);
    this.ws?.close();
  }
}
