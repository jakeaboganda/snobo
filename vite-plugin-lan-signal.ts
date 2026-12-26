import type { IncomingMessage, Server } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { Duplex } from 'node:stream';
import type { Connect, Plugin } from 'vite';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { ROOM, type Message, type Role } from './src/phone/protocol.ts';

/** Enough for any session description; landmark packets are under 1 kB. */
const MAX_BYTES = 64 * 1024;
const MAX_ROOMS = 64;
/** A phone that cannot keep up gets fewer frames, never old ones. */
const MAX_WAITING = 8 * 1024;

/** The part of a WebSocket the rooms need. */
export interface Peer { send(data: string | Uint8Array): void; close(code?: number, reason?: string): void; readonly bufferedAmount: number }
interface Seat { id: string; peer: Peer }

/** Pairs one simulator with one phone per room and hands messages across. Nothing is stored. */
export class RoomHub {
  private readonly rooms = new Map<string, Partial<Record<Role, Seat>>>();
  get size(): number { return this.rooms.size; }

  /** False when the seat is taken. The same browser coming back (`id`) takes its own seat over. */
  join(room: string, role: Role, id: string, peer: Peer): boolean {
    const refuse = (why: 'full' | 'room') => { tell(peer, { t: 'refused', why }); peer.close(4001, why); return false; };
    if (!ROOM.test(room)) return refuse('room');
    let seats = this.rooms.get(room);
    if (!seats) {
      if (this.rooms.size >= MAX_ROOMS) return refuse('full');
      this.rooms.set(room, (seats = {}));
    }
    const old = seats[role];
    if (old && old.id !== id) return refuse('full');
    seats[role] = { id, peer };
    old?.peer.close(4000, 'replaced');
    const other = seats[role === 'host' ? 'phone' : 'host'];
    tell(peer, { t: 'peer', here: !!other });
    if (other) tell(other.peer, { t: 'peer', here: true });
    return true;
  }

  relay(room: string, role: Role, peer: Peer, data: string | Uint8Array): void {
    const seats = this.rooms.get(room);
    if (seats?.[role]?.peer !== peer) return;
    const to = seats[role === 'host' ? 'phone' : 'host']?.peer;
    if (!to) return;
    if (typeof data === 'string') to.send(data);
    else if (to.bufferedAmount < MAX_WAITING) to.send(data);
  }

  leave(room: string, role: Role, peer: Peer): void {
    const seats = this.rooms.get(room);
    // A socket that was replaced closes late; its seat belongs to the new one.
    if (seats?.[role]?.peer !== peer) return;
    delete seats[role];
    const other = seats[role === 'host' ? 'phone' : 'host'];
    if (other) tell(other.peer, { t: 'peer', here: false }); else this.rooms.delete(room);
  }
}
const tell = (p: Peer, m: Message) => p.send(JSON.stringify(m));

/** Other web sites must not be able to reach the relay through somebody's browser. */
export function sameOrigin(req: Pick<IncomingMessage, 'headers'>): boolean {
  const { origin, host } = req.headers;
  if (!origin) return true; // not a browser
  try { return new URL(origin).host === host; } catch { return false; }
}

/** Serve `/ws/signal` on a server that also serves other things. */
export function attachSignal(server: Pick<Server, 'on'>, hub = new RoomHub()): RoomHub {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BYTES, perMessageDeflate: false });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://relay');
    if (url.pathname !== '/ws/signal') return; // Vite's own reload channel
    const role = url.searchParams.get('role');
    if (!sameOrigin(req) || (role !== 'host' && role !== 'phone')) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const room = (url.searchParams.get('room') ?? '').toUpperCase();
    const id = (url.searchParams.get('id') ?? '').slice(0, 40);
    wss.handleUpgrade(req, socket, head, (ws) => seat(ws, room, role, id));
  });
  const seat = (ws: WebSocket, room: string, role: Role, id: string) => {
    ws.on('error', () => ws.terminate());
    if (!hub.join(room, role, id, ws)) return;
    // A phone that walks out of range never says goodbye.
    let alive = true;
    const beat = setInterval(() => { if (!alive) { ws.terminate(); return; } alive = false; ws.ping(); }, 5000);
    ws.on('pong', () => { alive = true; });
    ws.on('message', (data: RawData, binary) => { alive = true; hub.relay(room, role, ws, binary ? (data as Buffer) : data.toString()); });
    ws.on('close', () => { clearInterval(beat); hub.leave(room, role, ws); });
  };
  return hub;
}

/** Addresses other devices on the same network can reach, home and office ranges first. */
export function lanAddresses(all: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  const home = (a: string) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
  return Object.entries(all)
    .filter(([name]) => !/^(docker|br-|veth|virbr|tailscale|utun|tun|wg)/.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))
    .map((i) => i.address)
    .sort((a, b) => Number(home(b)) - Number(home(a)));
}

/** The phone relay and the address book, inside Vite's own server. */
export function lanSignal(): Plugin {
  const mount = (server: { httpServer: unknown; middlewares: Connect.Server; config: { server: { https?: unknown }; preview: { https?: unknown } } }) => {
    const http = server.httpServer as Server | null;
    if (!http) return;
    attachSignal(http);
    const secure = !!(server.config.server.https || server.config.preview.https);
    server.middlewares.use('/api/lan-info', (_req, res) => {
      const at = http.address();
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify({ addresses: lanAddresses(), port: typeof at === 'object' && at ? at.port : 0, https: secure, open: typeof at === 'object' && !!at && !/^(127\.|::1)/.test(at.address) }));
    });
    // Short enough to type by hand.
    server.middlewares.use('/phone', (req, res, next) => {
      if (!/^\/?(\?|$)/.test(req.url ?? '')) { next(); return; }
      res.writeHead(302, { location: `/phone-cam.html${(req.url ?? '').replace(/^\//, '')}` }).end();
    });
  };
  return {
    name: 'lan-signal',
    configureServer(server) { if (server.config.mode !== 'test') mount(server); },
    configurePreviewServer(server) { mount(server); },
  };
}
