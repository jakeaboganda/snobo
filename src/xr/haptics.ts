import type { PhysicsEvent, RiderState } from '../physics/CarvingPhysics.ts';
import type { Meeting } from '../physics/CollisionResolver.ts';

export interface Pulse { intensity: number; ms: number }
type Felt = Pick<RiderState, 'edgeAngle' | 'speed' | 'edgeLock' | 'chatter' | 'ice' | 'washing' | 'hop' | 'binding'> & { fall: unknown };
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Hum of a locked edge: louder with speed, gone on a flat base or in the air. */
export function hum(s: Felt): number {
  if (s.fall || s.hop > 0 || s.binding !== 'strapped' || Math.abs(s.edgeAngle) < 7 || s.washing) return 0;
  return clamp01((0.05 + 0.3 * clamp01(s.speed / 20)) * (0.35 + 0.65 * clamp01(s.edgeLock)) * clamp01(Math.abs(s.edgeAngle) / 25));
}
/** How hard the board rattles: chatter, ice under a loaded edge, and a tail breaking loose. */
export function rattle(s: Felt): number {
  if (s.fall || s.hop > 0 || s.speed < 1.5) return 0;
  return clamp01(Math.max(s.chatter, s.ice * 0.8 * clamp01(Math.abs(s.edgeAngle) / 25), s.washing ? 0.45 : 0));
}

/** Decides what the controllers should do now. Call once per headset frame. */
export class Haptics {
  private blow: Pulse | null = null;
  private phase = 0;
  private wait = 0;
  private wasUp = 0;

  /** Sharp knocks from this physics tick: collisions, landings, falls, edge catches. */
  hit(events: readonly PhysicsEvent[], meetings: readonly Meeting[], s: Felt): void {
    let i = 0;
    for (const e of events) i = Math.max(i, e === 'fall' || e === 'edge-catch' ? 1 : e === 'washout' ? 0.6 : 0);
    for (const m of meetings) i = Math.max(i, m.type === 'crash' ? 1 : m.type === 'bump' ? 0.75 : 0);
    if (this.wasUp > 0.06 && s.hop === 0) i = Math.max(i, 0.4 + Math.min(0.5, this.wasUp * 1.5));
    this.wasUp = s.hop > 0 ? Math.max(this.wasUp, s.hop) : 0;
    if (i > (this.blow?.intensity ?? 0)) this.blow = { intensity: i, ms: 60 + 80 * i };
  }

  next(s: Felt, dt: number): Pulse | null {
    const { blow } = this;
    if (blow) { this.blow = null; this.wait = blow.ms / 1000; return blow; }
    this.wait -= dt;
    if (this.wait > 0) return null;
    const r = rattle(s);
    if (r > 0.12) {
      // One short knock per cycle, 15 to 25 times a second.
      const hz = 15 + 10 * r;
      const before = Math.floor(this.phase);
      this.phase += dt * hz;
      return Math.floor(this.phase) > before ? { intensity: 0.25 + 0.6 * r, ms: 500 / hz } : null;
    }
    const h = hum(s);
    if (h < 0.02) return null;
    this.wait = 0.04;
    return { intensity: h, ms: 55 };
  }
  reset(): void { this.blow = null; this.wait = this.phase = this.wasUp = 0; }
}
