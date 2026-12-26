import { atan, atan2, hyp } from '../math/exact.ts';
import type { LiftLine } from './LiftSystem.ts';
import { PLAYER_SEAT, roll, SEATS } from './LiftSystem.ts';
import { LOAD_A, UNLOAD_A } from './stations.ts';

export const LANE_START = -12;
export const LANE_LENGTH = LOAD_A - LANE_START;
const ease = (t: number) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };

/** The corral lane runs up beside the wheel and slides in behind the player's seat. */
export const laneR = (a: number) => 6.5 + (2.1 + SEATS[PLAYER_SEAT] - 6.5) * ease((a + 8) / (LOAD_A + 7));
export const laneTurn = (a: number) => atan((laneR(a + 0.1) - laneR(a - 0.1)) / 0.2);

/** Someone else at a lift station. */
export interface Passenger { chair: number; seat: number; x: number; z: number; yaw: number; speed: number; down: boolean; hue: number; ski: boolean }

/** Seconds a tangled group sits at the foot of the ramp. */
const TANGLED = 9;

/** People walking up to the loading line, each group timed to its own chair. */
export function queue(line: LiftLine, time: number, seed: number): Passenger[] {
  const out: Passenger[] = [];
  const next = line.lastChair(time) + 1;
  for (let k = next; k <= next + 1; k++) {
    const mask = line.passengers(seed, k);
    const left = k * line.interval - time;
    if (!mask || left > 11) continue;
    const t = ease((11 - left) / 8);
    const a = LANE_START - 3 + (LANE_LENGTH + 3) * t;
    SEATS.forEach((offset, seat) => {
      if (!(mask & (1 << seat))) return;
      const p = line.base.at(a, laneR(a) + offset - SEATS[PLAYER_SEAT]);
      out.push({ chair: k, seat, ...p, yaw: line.base.yaw + laneTurn(a), speed: left > 3 ? 1.6 : 0.2, down: false, hue: roll(seed, k, seat), ski: roll(seed, k, seat, 5) < 0.6 });
    });
  }
  return out;
}

/** Groups that have just got off: down the ramp, round the bench and away. One in seven ends up in a heap first. */
export function leaving(line: LiftLine, time: number, seed: number): Passenger[] {
  const out: Passenger[] = [];
  const { top } = line;
  const side = top.exit;
  const now = time - line.rideTime;
  const first = Math.floor(now / line.interval);
  for (let k = first; k > first - 4; k--) {
    const mask = line.passengers(seed, k);
    if (!mask) continue;
    let t = now - k * line.interval;
    let down = false;
    const fell = line.stumbles(seed, k);
    if (fell && t > 4.4) { down = t < 4.4 + TANGLED; t = down ? 4.4 : t - TANGLED; }
    SEATS.forEach((offset, seat) => {
      if (!(mask & (1 << seat))) return;
      const r0 = 2.1 + offset;
      // Metres travelled: off the seat, faster down the ramp, then an easy cruise.
      const m = t < 3 ? 1.9 * t + 0.45 * t * t : 9.75 + 4.2 * (t - 3);
      const pts = side
        ? [[UNLOAD_A, r0], [9, r0], [17, side * (9 + offset)], [11, side * (15.5 + offset)], [-22, side * (15 + offset)], [-60, side * (15 + offset * 3)]]
        : [[UNLOAD_A, r0], [9, r0], [18, 5 + offset], [30, 8 + offset]];
      let left = m + (fell ? offset * 0.8 : 0);
      for (let i = 1; i < pts.length; i++) {
        const da = pts[i][0] - pts[i - 1][0];
        const dr = pts[i][1] - pts[i - 1][1];
        const len = hyp(da, dr);
        if (left > len) { left -= len; continue; }
        const f = left / len;
        const p = top.at(pts[i - 1][0] + da * f, pts[i - 1][1] + dr * f);
        const turn = down ? 1.3 + seat : atan2(dr, da);
        out.push({ chair: k, seat, ...p, yaw: top.yaw + turn, speed: down ? 0 : t < 3 ? 2 + 0.9 * t : 4.2, down, hue: roll(seed, k, seat), ski: roll(seed, k, seat, 5) < 0.6 });
        break;
      }
    });
  }
  return out;
}
