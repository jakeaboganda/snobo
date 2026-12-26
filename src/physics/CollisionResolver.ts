import { hyp } from '../math/exact.ts';
import type { Agent } from '../traffic/riders.ts';
import type { Subject, Traffic } from '../traffic/Traffic.ts';
import type { CarvingPhysics } from './CarvingPhysics.ts';
import type { FailureCause } from './failures.ts';

export const PLAYER_MASS = 75;
/** Relative speed at which a clip becomes a crash, m/s. */
export const HARD_IMPACT = 4.5;
/** Centre distances for contact and for a close call, metres. */
export const CONTACT = 0.8;
export const CLOSE_CALL = 1.2;
const RESTITUTION = 0.2;

export type Meeting =
  | { type: 'close' | 'pass'; agent: number; x: number; z: number }
  | { type: 'bump' | 'crash'; agent: number; x: number; z: number; speed: number; cause: FailureCause; outcome: 'absorbed' | 'washout' | 'fall' };

interface Body { x: number; z: number; vx: number; vz: number; mass: number }

/** Momentum exchange between two bodies in the horizontal plane. */
export function impact(a: Body, b: Body): { speed: number; tier: 1 | 2; a: [number, number]; b: [number, number]; nx: number; nz: number } {
  let nx = b.x - a.x;
  let nz = b.z - a.z;
  const l = hyp(nx, nz);
  const rx = a.vx - b.vx;
  const rz = a.vz - b.vz;
  const speed = hyp(rx, rz);
  if (l > 1e-4) { nx /= l; nz /= l; } else { nx = speed > 0 ? rx / speed : 1; nz = speed > 0 ? rz / speed : 0; }
  const closing = Math.max(0, rx * nx + rz * nz);
  const reduced = 1 / (1 / a.mass + 1 / b.mass);
  // Mostly along the line between them, with some drag as jackets and boards rub past.
  const j = (1 + RESTITUTION) * closing * reduced;
  const sx = rx - closing * nx;
  const sz = rz - closing * nz;
  const rub = 0.18 * reduced;
  const px = j * nx + rub * sx;
  const pz = j * nz + rub * sz;
  return { speed, tier: speed >= HARD_IMPACT ? 2 : 1, a: [-px / a.mass, -pz / a.mass], b: [px / b.mass, pz / b.mass], nx, nz };
}

/** Finds every meeting between the player and the traffic this tick and works out what it does to both. */
export class CollisionResolver {
  readonly meetings: Meeting[] = [];

  step(physics: CarvingPhysics, traffic: Traffic, player: Subject): void {
    this.meetings.length = 0;
    if (!player.onSnow) return;
    const p = physics.state;
    for (const a of traffic.agents) {
      const dx = a.x - p.x;
      const dz = a.z - p.z;
      const dist = hyp(dx, dz);
      const { pass } = a;
      const at = traffic.relation(a, player);
      const ahead = Math.sign(at.ahead);
      if (dist > 14) { pass.side = ahead; pass.near = 99; pass.close = pass.hit = false; continue; }
      pass.near = Math.min(pass.near, dist);
      const rel = hyp(p.vx - a.vx, p.vz - a.vz);
      if (dist < CONTACT && !pass.hit) { pass.hit = true; this.collide(physics, traffic, a, player, ahead, at.speed); continue; }
      // Coming apart again after getting within arm's reach at speed.
      if (!pass.close && !pass.hit && !p.fall && pass.near < CLOSE_CALL && dist > pass.near + 0.12 && rel > 2.5 && p.speed > 5) {
        pass.close = true;
        traffic.startle(a, at.right);
        this.meetings.push({ type: 'close', agent: a.id, x: a.x, z: a.z });
      }
      if (pass.side === 1 && ahead < 0 && at.ahead < -1.5) {
        pass.side = -1;
        if (!pass.hit && !pass.close && !p.fall && a.act !== 'tumble') this.meetings.push({ type: 'pass', agent: a.id, x: a.x, z: a.z });
      } else if (pass.side === 0) pass.side = ahead;
    }
  }

  private collide(physics: CarvingPhysics, traffic: Traffic, a: Agent, player: Subject, ahead: number, along: number): void {
    const p = physics.state;
    const hit = impact({ x: p.x, z: p.z, vx: p.vx, vz: p.vz, mass: PLAYER_MASS }, a);
    // Whoever was uphill had the view, and the duty to use it.
    const struck = ahead < 0 && along > player.vs;
    const fault: FailureCause = a.act === 'parked' ? 'sitter' : struck ? 'struck' : 'uphill';
    const hard = hit.tier === 2;
    const cause = hard || fault === 'sitter' ? fault : 'bump';
    let outcome: 'absorbed' | 'washout' | 'fall' = 'fall';
    if (!p.fall) {
      if (hard) physics.crash(p.vx + hit.a[0], p.vz + hit.a[1], cause);
      else outcome = physics.bump(hit.a[0], hit.a[1], cause);
    }
    // Sitting riders are already down; the rest topple when hit hard, or when they were barely standing.
    const down = a.act !== 'parked' && a.act !== 'sit' && (hard || (a.skill < 0.35 && hit.speed > 2.4));
    if (a.act === 'parked' && !hard) a.startle = 1.5;
    else traffic.shove(a, hit.b[0], hit.b[1], down || (hard && a.act === 'parked'));
    this.meetings.push({ type: hard ? 'crash' : 'bump', agent: a.id, x: (p.x + a.x) / 2, z: (p.z + a.z) / 2, speed: hit.speed, cause, outcome });
  }
}
