import type { RiderControlFrame } from '../input/types.ts';
import type { ReplayLog, Ride } from './ReplayLog.ts';

export const REPLAY_RATES = [1, 0.5, 0.25, 0.1] as const;
/** Ticks between save points: jumping back re-rides at most this much. */
const SAVE_EVERY = 120 * 20;

/** Rides a recorded run again through the real solver, at any speed, from any moment. */
export class ReplayPlayer<R extends Ride = Ride> {
  tick = 0;
  playing = true;
  rate: number = 1;
  private readonly saves = new Map<number, ReturnType<R['save']>>();

  constructor(readonly log: ReplayLog, readonly ride: R) {
    log.rewind(ride);
  }

  get done(): boolean { return this.tick >= this.log.ticks; }

  /** One physics step with the recorded input, which is returned for drawing the rider. */
  step(): RiderControlFrame {
    if (this.tick % SAVE_EVERY === 0 && !this.saves.has(this.tick)) this.saves.set(this.tick, this.ride.save() as ReturnType<R['save']>);
    const c = this.log.inputAt(this.tick++);
    this.ride.step(c);
    return c;
  }

  /**
   * Move to `tick` by restoring the nearest save point and re-riding from there. `each` runs after every
   * step. Stops after `budget` milliseconds; returns true once it has arrived.
   */
  seek(tick: number, each: () => void, onJump: () => void, budget = Infinity): boolean {
    const target = Math.max(0, Math.min(this.log.ticks, Math.round(tick)));
    let from = -1;
    for (const t of this.saves.keys()) if (t <= target && t > from) from = t;
    if (target < this.tick || from > this.tick) {
      if (from >= 0) { this.ride.restore(this.saves.get(from)! as never); this.tick = from; }
      else { this.log.rewind(this.ride); this.tick = 0; }
      onJump();
    }
    const end = performance.now() + budget;
    while (this.tick < target) {
      this.step();
      each();
      if (this.tick % 60 === 0 && performance.now() > end) return false;
    }
    return true;
  }
}
