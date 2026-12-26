import type { PhysicsEvent, RiderState } from '../physics/CarvingPhysics.ts';
import type { RiderControlFrame } from '../input/types.ts';
import type { PisteSpline } from '../terrain/PisteSpline.ts';

export type DrillId = 'free' | 'garland' | 'rhythm' | 'zero-skid';
export const DRILLS: { id: DrillId; title: string; summary: string }[] = [
  { id: 'free', title: 'Free Ride', summary: 'The full run with live telemetry and a report at the end.' },
  { id: 'garland', title: 'Garlands & J-Turns', summary: 'Half-turns on one edge. Lock a pencil line until it curls uphill.' },
  { id: 'rhythm', title: 'C-Turn Rhythm', summary: 'Link turns through alternating gates, changing edge on the beat.' },
  { id: 'zero-skid', title: 'Zero-Skid Challenge', summary: 'The multiplier climbs while slip stays under 5°. Skid and it resets.' },
];

export interface Gate { x: number; z: number; tx: number; tz: number; s: number; lateral: number; status: 'next' | 'pending' | 'hit' | 'missed' }
export interface DrillContext {
  state: RiderState;
  control: RiderControlFrame;
  events: readonly PhysicsEvent[];
  /** Rider's position along and across the run. */
  s: number;
  d: number;
  /** Heading relative to the run direction, degrees, positive = right. */
  heading: number;
  dt: number;
}

/** A drill consumes physics-rate state and exposes what the HUD shows. */
export interface Drill {
  readonly id: DrillId;
  readonly gates: Gate[];
  score: number | null;
  /** Large instruction line. */
  prompt: string;
  /** Short progress line. */
  detail: string;
  /** Set for one step when a sound should play. */
  cue: 'beat' | 'success' | 'fail' | null;
  update(c: DrillContext): void;
}

class FreeRide implements Drill {
  readonly id = 'free';
  readonly gates: Gate[] = [];
  score = null;
  prompt = '';
  detail = '';
  cue = null;
  update(): void {}
}

/** One-edge half turns: point it down, set the edge, hold it clean until the nose climbs past across-the-hill. */
export class GarlandDrill implements Drill {
  readonly id = 'garland';
  readonly gates: Gate[] = [];
  score = 0;
  prompt = '';
  detail = '';
  cue: Drill['cue'] = null;
  reps = 0;
  attempts = 0;
  private phase: 'release' | 'carve' = 'release';
  private skidTime = 0;
  private hold = 0;
  private message = 0;
  static readonly FINISH_HEADING = 72;

  constructor(private readonly edge: 'toe' | 'heel', private readonly toeSide: number) {}

  update({ state: s, heading, dt }: DrillContext): void {
    this.cue = null;
    this.message = Math.max(0, this.message - dt);
    if (s.fall) {
      if (this.phase === 'carve') this.finish(false, 'Down. Get up and start the next one');
      return;
    }
    const sign = this.edge === 'toe' ? 1 : -1;
    const turnSide = sign * this.toeSide;
    const across = heading * turnSide;
    const name = this.edge === 'toe' ? 'toe side' : 'heel side';
    if (this.phase === 'release') {
      if (!this.message) this.prompt = `Flatten the board and let the nose drop downhill`;
      if (across < 30 && s.speed > 2.5) {
        if (!this.message) this.prompt = `Tip onto your ${name} edge`;
        if (s.edgeAngle * sign > 15) {
          this.phase = 'carve';
          this.skidTime = 0;
          this.hold = 0;
          this.message = 0;
          this.attempts++;
        }
      }
    } else {
      this.hold += dt;
      this.prompt = `Hold the ${name} edge until the line curls uphill`;
      if (s.slip > 5) this.skidTime += dt;
      const edging = s.edgeAngle * sign;
      if (across > GarlandDrill.FINISH_HEADING) {
        const clean = this.skidTime < 0.25;
        this.finish(clean, clean ? 'Clean pencil line. Release and go again' : 'You finished the turn, but it skidded. Ease onto the edge');
        if (clean) {
          this.reps++;
          this.score += Math.round(100 + Math.min(100, this.hold * 20));
        }
      } else if (edging < -10) {
        this.finish(false, `Stay off the ${this.edge === 'toe' ? 'heel' : 'toe'} edge in this drill`);
      } else if (edging < 5 && this.hold > 0.3) {
        this.finish(false, 'You let go early. Hold until the nose points across the hill');
      }
    }
    this.detail = `${this.reps} clean of ${this.attempts}`;
  }

  private finish(ok: boolean, text: string): void {
    this.phase = 'release';
    this.prompt = text;
    this.message = 2.2;
    this.cue = ok ? 'success' : 'fail';
  }
}

/** Alternating gates; the edge change belongs on the centreline midway between them. */
export class RhythmDrill implements Drill {
  readonly id = 'rhythm';
  readonly gates: Gate[] = [];
  score = 0;
  prompt = 'Carve around the outside of each gate';
  detail = '';
  cue: Drill['cue'] = null;
  private next = 0;
  private beat = 0;
  private combo = 0;
  private hits = 0;
  private lastTransition = -10;
  private readonly spacing = 24;

  constructor(spline: PisteSpline, private readonly start = 55, end = spline.length - 45) {
    const lateral = Math.min(8, spline.halfWidth * 0.36);
    for (let s = start, i = 0; s < end; s += this.spacing, i++) {
      const side = i % 2 ? -1 : 1;
      const p = spline.at(s, side * lateral);
      this.gates.push({ ...p, s, lateral: side * lateral, status: i ? 'pending' : 'next' });
    }
  }

  update({ s, d, state, events }: DrillContext): void {
    this.cue = null;
    if (events.includes('transition')) this.lastTransition = s;
    // Beat on the crossover between gates, led by the audio/body reaction time.
    const lead = state.speed * 0.12;
    const beatIndex = Math.floor((s + lead - this.start + this.spacing / 2) / this.spacing);
    if (beatIndex > this.beat && beatIndex <= this.gates.length) {
      this.beat = beatIndex;
      this.cue = 'beat';
    }
    const g = this.gates[this.next];
    if (g && s >= g.s) {
      const side = Math.sign(g.lateral);
      const outside = d * side - Math.abs(g.lateral);
      // Pass within a board-and-a-half inside the gate or anywhere reasonable outside it.
      const ok = outside > -3.5 && outside < 8;
      g.status = ok ? 'hit' : 'missed';
      if (ok) {
        this.hits++;
        this.combo++;
        const onBeat = Math.abs(g.s - this.spacing / 2 - this.lastTransition) < 6;
        const clean = state.slip < 5;
        this.score += 50 + (onBeat ? 50 : 0) + (clean ? 25 : 0) + Math.min(50, this.combo * 5);
        this.prompt = onBeat && clean ? 'On the beat' : onBeat ? 'Good timing. Now keep it clean' : 'Change edge on the beat, between gates';
      } else {
        this.combo = 0;
        this.prompt = outside <= -3.5 ? `Go wider ${side > 0 ? 'right' : 'left'}` : 'Tighten up, closer to the gate';
      }
      this.next++;
      if (this.gates[this.next]) this.gates[this.next].status = 'next';
    }
    this.detail = `${this.hits} of ${this.next} gates`;
  }
}

export class ZeroSkidDrill implements Drill {
  readonly id = 'zero-skid';
  readonly gates: Gate[] = [];
  score = 0;
  prompt = 'Set an edge and keep it clean';
  detail = '×1.0';
  cue: Drill['cue'] = null;
  multiplier = 1;
  private exact = 0;
  private message = 0;

  update({ state: s, control, events, dt }: DrillContext): void {
    this.cue = null;
    this.message = Math.max(0, this.message - dt);
    const twisted = Math.abs(control.shoulderTwist) > 20;
    const engaged = s.turnSide !== 0;
    const broke = twisted || s.fall !== null || events.includes('washout') || (engaged && s.slip > 12);
    if (broke) {
      if (this.multiplier > 1.05) {
        this.cue = 'fail';
        this.prompt = s.fall ? 'Reset: you fell' : twisted ? 'Reset: shoulders twisted' : 'Reset: the edge washed out';
        this.message = 1.8;
      }
      this.multiplier = 1;
    } else if (s.pureCarve) {
      const before = Math.floor(this.multiplier);
      this.multiplier = Math.min(10, this.multiplier + dt * 0.28);
      if (Math.floor(this.multiplier) > before) this.cue = 'success';
      this.exact += s.speed * dt * this.multiplier * (Math.abs(s.edgeAngle) / 45);
      if (!this.message) this.prompt = 'Clean. Keep it locked';
    } else if (engaged && !this.message) {
      this.prompt = 'Feathering. Settle the edge';
    }
    this.score = Math.round(this.exact);
    this.detail = `×${this.multiplier.toFixed(1)}`;
  }
}

export function createDrill(id: DrillId, spline: PisteSpline, edge: 'toe' | 'heel', toeSide: number, from = 0, to = spline?.length ?? 0): Drill {
  switch (id) {
    case 'garland': return new GarlandDrill(edge, toeSide);
    case 'rhythm': return new RhythmDrill(spline, from + 55, to - 45);
    case 'zero-skid': return new ZeroSkidDrill();
    default: return new FreeRide();
  }
}
