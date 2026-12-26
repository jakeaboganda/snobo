import type { RiderControlFrame } from '../input/types.ts';
import { neutralFrame } from '../input/types.ts';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import type { AgentView } from '../traffic/riders.ts';
import type { PisteQuery, PisteSpline } from '../terrain/PisteSpline.ts';

/** Scripted rider linking C-turns down the piste. Runs behind the menu and in the headless ride tests. */
export class DemoRider {
  private readonly frame: RiderControlFrame = neutralFrame();
  private side = 1;
  private hold = 0;
  private flex = 0;
  /** Too slow or too far out to link turns: point at the piste and gather speed first. */
  private gather = false;
  private kick = 0;

  constructor(private readonly spline: PisteSpline, private readonly maxEdge = 58, private readonly toeSide = 1, /** People to steer around. */ private readonly others: readonly AgentView[] = []) {}

  update(s: RiderState, dt: number): RiderControlFrame {
    const f = this.frame;
    if (s.binding !== 'strapped') return this.lift(s, dt);
    const q = this.spline.nearest(s.x, s.z, { s: 0, d: 0, tx: 0, tz: 0 } as PisteQuery);
    // Heading relative to the run direction, positive = pointing right of it.
    const rel = Math.atan2(q.tx * s.fz - q.tz * s.fx, q.tx * s.fx + q.tz * s.fz);
    this.hold += dt;
    const width = this.spline.widthAt(q.s);
    const across = rel * this.side;
    // Speed is shed by finishing turns: the faster the rider, the further across they carry the arc.
    // Near a boundary the arc ends early, and on the way back from one it runs long.
    const fast = Math.min(1, Math.max(0, (s.speed - 7.5) / 4));
    const slow = Math.min(1, Math.max(0, (8 - s.speed) / 4, s.speed < 11 ? (11 - s.pitch) / 6 : 0));
    // Judge the boundary from where the rider will be once the next turn has taken hold.
    const soon = q.d + s.speed * (0.6 + 0.35 * s.ice) * Math.sin(rel); // ice lets go later
    const place = Math.max(-0.7, Math.min(1.2, (soon * this.side) / width));
    const limit = (1.2 + 0.5 * fast - (0.85 - 0.25 * fast) * place) * (1 - 0.7 * slow);
    // Carrying on uphill without speed to spare only ends in a standstill.
    const stalling = s.fy > 0.03 && s.speed < (place < -0.3 ? 5.5 : 8) && across > 0.2;
    if (!this.gather && this.hold > 0.7 && (across > limit || stalling)) {
      this.side = -this.side;
      this.hold = 0;
      this.flex = 0.16;
    }
    // Only toward a side with room to finish the turn: missing someone is no help if it ends in the trees.
    const away = this.threat(s, q);
    if (away && !this.gather && away !== this.side && this.hold > 0.35 && Math.abs(q.d + away * 13) < width) {
      this.side = away;
      this.hold = 0;
      this.flex = 0.16;
    }
    this.flex = Math.max(0, this.flex - dt);
    const out = Math.abs(q.d) > width;
    // The link paths to and from the lifts are too narrow to turn on.
    const narrow = width < 12;
    this.gather = this.gather ? out || s.speed < 6 || narrow : s.speed < 4.2 || narrow || Math.abs(q.d) > width + 1;
    let goal = this.side * this.toeSide * this.maxEdge;
    if (this.gather) {
      // Mostly straight down whatever the hill does here, leaning back toward the middle of the run.
      // On a level platform the fall line means nothing, so follow the run instead.
      const down = Math.atan2(q.tx * s.nz - q.tz * s.nx, q.tx * s.nx + q.tz * s.nz) * Math.min(1, Math.max(0, (s.pitch - 3) / 5));
      const back = Math.max(-1, Math.min(1, q.d / width));
      const heading = Math.max(-1.1, Math.min(1.1, (out ? 0.15 : 0.6) * down - back * (out ? 1.2 : 0.5 + 0.7 * Math.max(0, Math.abs(back) - 0.55) / 0.45)));
      const turn = heading - rel;
      // Small corrections ride a flat base; only a real heading error earns an edge.
      let tilt = Math.abs(turn) < 0.15 ? 0 : Math.max(-40, Math.min(40, turn * 60));
      // Turning up the hill, the edge has to be tipped past the slope itself before it holds.
      const climb = Math.asin(s.ry) * 57.3;
      if (tilt * climb > 0) tilt = Math.sign(tilt) * Math.max(Math.abs(tilt), Math.abs(climb) + 14);
      goal = tilt * this.toeSide;
      if (tilt) this.side = Math.sign(tilt);
      this.hold = 0.4;
    }
    const crossing = goal !== 0 && Math.sign(f.edgeAngleTarget) !== Math.sign(goal);
    const rate = (crossing ? 190 : 95) * dt;
    // Never commit to the new edge while still sliding: wait on a flat base, or it catches.
    const waiting = crossing && s.slip > 13 && s.speed > 3 && goal * this.toeSide * s.slipSigned > 0;
    // Tipping inside, stand the board up a little before it becomes a fall.
    // Off a steep start there is not yet the speed to lean on: build the angle with it.
    const aim = waiting || s.speed < 1.2 ? 0 : this.gather ? goal : s.speed < 5.5 ? goal * 0.55 : Math.abs(s.balance) > 0.25 ? goal * 0.6 : goal;
    f.edgeAngleTarget += Math.max(-rate, Math.min(rate, aim - f.edgeAngleTarget));
    if (waiting && Math.abs(f.edgeAngleTarget) < 1e-6) f.edgeAngleTarget = -Math.sign(goal) * 1e-6;
    f.edgeInitiationLead = this.hold < 0.5 ? 0.6 : 0;
    const deep = s.surface === 'deep_powder' || s.surface === 'off_piste_trees';
    f.foreAftWeight += ((deep ? -0.2 : this.hold < 0.5 ? 0.3 : 0.05) - f.foreAftWeight) * Math.min(1, dt * 6);
    // Sink into the legs where the snow is rough, so there is give in them for the next bump.
    const target = this.flex > 0 ? 0.85 : 0.4 + 0.15 * Math.min(1, s.crud * 2);
    f.kneeFlex += (target - f.kneeFlex) * Math.min(1, dt * 9);
    f.verticalVelocity = this.flex > 0 ? -1.2 : 0;
    return f;
  }

  /** Which way to turn from the first person this line would meet, or 0. */
  private threat(s: RiderState, q: PisteQuery): number {
    let first = 2.4;
    let away = 0;
    for (const o of this.others) {
      const dx = o.x - s.x;
      const dz = o.z - s.z;
      // Where runs meet, distances along them mean nothing to each other.
      const ds = q.seam === undefined ? o.s - q.s : dx * q.tx + dz * q.tz;
      if (ds < 0 || ds > 45) continue;
      const rx = s.vx - o.vx;
      const rz = s.vz - o.vz;
      const v2 = rx * rx + rz * rz;
      const t = v2 > 0.5 ? (dx * rx + dz * rz) / v2 : 9;
      if (t < 0 || t > first) continue;
      if (Math.hypot(dx - rx * t, dz - rz * t) > 3) continue;
      first = t;
      away = (q.seam === undefined ? o.d - q.d : dz * q.tx - dx * q.tz) >= 0 ? -1 : 1;
    }
    return away;
  }

  /** Around the lifts: push in steady kicks, and stand still and flat on the ramp. */
  private lift(s: RiderState, dt: number): RiderControlFrame {
    const f = this.frame;
    this.kick = (this.kick + dt) % 0.9;
    f.foreAftWeight = s.binding === 'skate' && this.kick < 0.3 ? 0.7 : 0;
    f.edgeAngleTarget *= Math.exp(-dt / 0.1);
    f.kneeFlex += (0.45 - f.kneeFlex) * Math.min(1, dt * 6);
    f.shoulderTwist = f.verticalVelocity = f.edgeInitiationLead = 0;
    this.gather = true;
    this.hold = 0;
    return f;
  }
}
