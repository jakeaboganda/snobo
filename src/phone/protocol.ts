import type { PoseSample } from '../input/biomechanics.ts';

/** Shared by the phone, the simulator and the relay between them. No DOM in here, so all of it can be tested. */

export type Role = 'host' | 'phone';
/** `video`: the picture goes straight to the simulator, which finds the body. `landmarks`: the phone finds it and sends 33 points. */
export type PhoneMode = 'video' | 'landmarks';
/** How the phone is being held. `width` and `height` are the picture as the phone shows it, the right way up. */
export interface Orientation { portrait: boolean; angle: number; width: number; height: number }

export type Message =
  /** From the relay: whether the other side is there. */
  | { t: 'peer'; here: boolean }
  | { t: 'refused'; why: 'full' | 'room' }
  | { t: 'offer' | 'answer'; id: number; sdp: string }
  | { t: 'ice'; id: number; candidate: RTCIceCandidateInit }
  | { t: 'mode'; mode: PhoneMode }
  | { t: 'orientation'; at: Orientation }
  | { t: 'chime'; kind: 'step' | 'done' | 'fail' }
  /** Round trips, answered by the other side, which adds its own clock. */
  | { t: 'ping'; at: number }
  | { t: 'pong'; at: number; clock: number };

export const ROOM = /^[A-HJ-NP-Z2-9]{4}$/;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Four characters without the ones that look alike. */
export function newRoom(bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(4))): string {
  return [...bytes].map((b) => LETTERS[b % LETTERS.length]).join('');
}

export function parseMessage(text: string): Message | null {
  try {
    const m = JSON.parse(text) as Message;
    return m && typeof m === 'object' && typeof m.t === 'string' ? m : null;
  } catch { return null; }
}

// --- Landmark packets ---

const POINTS = 33;
const HEAD = 5;
const PER_POINT = 7;
const MAGIC = 20331;
/** 944 bytes with a body in view, 20 without. */
export const PACKET_BYTES = (HEAD + POINTS * PER_POINT) * 4;

export interface LandmarkPacket { /** Milliseconds on the phone's own clock. */ time: number; aspect: number; pose: PoseSample | null }

/** `pose` null says that the camera is running but sees nobody. */
export function encodePacket(time: number, aspect: number, pose: Pick<PoseSample, 'image' | 'world'> | null): ArrayBuffer {
  const full = pose !== null && pose.image.length >= POINTS && pose.world.length >= POINTS;
  const f = new Float32Array(full ? HEAD + POINTS * PER_POINT : HEAD);
  // A float holds only seven digits, so whole seconds and the rest travel apart.
  const seconds = Math.floor(time / 1000);
  f.set([MAGIC, seconds, time - seconds * 1000, aspect, full ? POINTS : 0]);
  if (full) for (let i = 0; i < POINTS; i++) {
    const a = pose.image[i]; const w = pose.world[i];
    f.set([a.x, a.y, a.z, w.x, w.y, w.z, a.visibility ?? 1], HEAD + i * PER_POINT);
  }
  return f.buffer;
}

/** Null for anything that is not a sound packet: it came over a network. */
export function decodePacket(data: ArrayBuffer): LandmarkPacket | null {
  if (data.byteLength !== HEAD * 4 && data.byteLength !== PACKET_BYTES) return null;
  const f = new Float32Array(data);
  if (f[0] !== MAGIC || f[4] !== (data.byteLength === PACKET_BYTES ? POINTS : 0) || !f.every(Number.isFinite) || f[3] <= 0) return null;
  const time = f[1] * 1000 + f[2];
  const aspect = f[3];
  if (f[4] === 0) return { time, aspect, pose: null };
  const image = []; const world = [];
  for (let i = 0; i < POINTS; i++) {
    const [x, y, z, wx, wy, wz, visibility] = f.subarray(HEAD + i * PER_POINT, HEAD + (i + 1) * PER_POINT);
    image.push({ x, y, z, visibility }); world.push({ x: wx, y: wy, z: wz, visibility });
  }
  return { time, aspect, pose: { image, world, aspect, time: time / 1000 } };
}

// --- Which way up ---

/** Degrees clockwise to turn a received picture so that it stands as it did on the phone. Browsers normally do this themselves. */
export function turnFor(at: Orientation | null, width: number, height: number): 0 | 90 | 270 {
  if (!at || !width || !height || width === height || at.width === at.height) return 0;
  if ((at.width > at.height) === (width > height)) return 0;
  return at.angle === 270 || at.angle === 180 ? 270 : 90;
}

// --- Losing the phone ---

export const LOST_MS = 500;
const STEADY_MS = 300;

/** Decides when a silent phone counts as lost, and when it is properly back. */
export class PhoneGuard {
  lost = false;
  private since = NaN;
  /** `last` is when the newest frame came. Returns what has just changed, if anything. */
  update(now: number, last: number): 'lost' | 'back' | null {
    const silent = now - last > LOST_MS;
    if (!this.lost) {
      if (!silent) return null;
      this.lost = true; this.since = NaN;
      return 'lost';
    }
    if (silent) { this.since = NaN; return null; }
    if (Number.isNaN(this.since)) this.since = now;
    if (now - this.since < STEADY_MS) return null;
    this.lost = false;
    return 'back';
  }
  reset(): void { this.lost = false; this.since = NaN; }
}
