import { PURE_SLIP_DEG, SKID_SLIP_DEG, type FallKind, type PhysicsEvent, type RiderState } from '../physics/CarvingPhysics.ts';
import type { Meeting } from '../physics/CollisionResolver.ts';
import type { UnloadGrade } from '../resort/ResortLoopState.ts';
import type { FailureCause } from '../physics/failures.ts';
import type { RiderControlFrame } from '../input/types.ts';

export interface SideStats { time: number; pureTime: number; maxEdge: number; slipSum: number; turns: number }
export interface RunReport {
  course: string;
  mode: string;
  finished: boolean;
  duration: number;
  distance: number;
  verticalDrop: number;
  topSpeed: number;
  averageSpeed: number;
  maxG: number;
  toe: SideStats;
  heel: SideStats;
  purity: number;
  counterRotations: number;
  waistBreaks: number;
  washouts: number;
  edgeCatches: number;
  noseDives: number;
  falls: Record<FallKind, number>;
  fallCount: number;
  unweights: number;
  transitions: number;
  /** Longest unbroken pure carve. */
  streakSeconds: number;
  streakMeters: number;
  aftOnFirm: number;
  /** How often each thing let go. */
  causes: Partial<Record<FailureCause, number>>;
  score: number | null;
  /** How each lift exit went, when the lift was ridden. */
  unloads: UnloadGrade[];
  /** Other people: null when the hill was empty. */
  etiquette: { score: number | null; passes: number; closeCalls: number; bumps: number; collisions: number; struck: number } | null;
  tips: string[];
}

const side = (): SideStats => ({ time: 0, pureTime: 0, maxEdge: 0, slipSum: 0, turns: 0 });
export const purityOf = (s: SideStats) => (s.time > 0 ? s.pureTime / s.time : 0);

/** Accumulates one run at physics rate and turns it into a coaching report. */
export class TelemetryRecorder {
  readonly toe = side();
  readonly heel = side();
  private readonly counts: Record<PhysicsEvent, number> = { transition: 0, unweight: 0, 'edge-catch': 0, washout: 0, 'nose-dive': 0, fall: 0, recover: 0 };
  private readonly falls: Record<FallKind, number> = { 'edge-catch': 0, heel: 0, toe: 0, nose: 0, step: 0, crash: 0 };
  private readonly causes: Partial<Record<FailureCause, number>> = {};
  private cause: { name: FailureCause; since: number; counted: boolean } | null = null;
  private clearFor = 0;
  private counterRotations = 0;
  private waistBreaks = 0;
  private twisted = 0;
  private broken = false;
  private lastSide = 0;
  private startY = NaN;
  private minY = Infinity;
  private topSpeed = 0;
  private maxG = 0;
  private streak = { t: 0, m: 0, bestT: 0, bestM: 0, gap: 0 };
  private aft = 0;
  private time = 0;
  private distance = 0;

  private readonly people = { passes: 0, closeCalls: 0, bumps: 0, collisions: 0, struck: 0 };
  /** Set when there is traffic on the hill. */
  shared = false;
  unloads: UnloadGrade[] = [];

  /** Count everyone met this tick. */
  meet(meetings: readonly Meeting[]): void {
    for (const m of meetings) {
      if (m.type === 'pass') this.people.passes++;
      else if (m.type === 'close') this.people.closeCalls++;
      else if (m.type !== 'bump' && m.type !== 'crash') continue;
      else if (m.cause === 'struck') this.people.struck++;
      else if (m.type === 'bump') this.people.bumps++;
      else this.people.collisions++;
    }
  }

  /** 100 for passing everyone with room; clean passes earn back a little, being hit from behind costs nothing. */
  private etiquette(): RunReport['etiquette'] {
    if (!this.shared) return null;
    const p = this.people;
    const met = p.passes + p.closeCalls + p.bumps + p.collisions;
    return { ...p, score: met ? Math.max(0, Math.min(100, 100 + Math.min(p.passes, 20) - 8 * p.closeCalls - 18 * p.bumps - 30 * p.collisions)) : null };
  }

  /** Current pure-carve streak, seconds. */
  get currentStreak(): number { return this.streak.t; }

  record(s: RiderState, c: RiderControlFrame, events: readonly PhysicsEvent[], waistBreak: boolean, dt: number): void {
    if (Number.isNaN(this.startY)) this.startY = s.y;
    this.time += dt;
    this.distance += s.speed * dt;
    this.minY = Math.min(this.minY, s.y);
    this.topSpeed = Math.max(this.topSpeed, s.speed);
    this.maxG = Math.max(this.maxG, s.gForce);
    for (const e of events) {
      this.counts[e]++;
      if (e === 'fall' && s.fall) this.falls[s.fall.kind]++;
    }

    // An incident has to last a moment, and one that flickers is still one incident.
    if (s.failure) {
      if (this.cause?.name !== s.failure) this.cause = { name: s.failure, since: this.time, counted: false };
      this.clearFor = 0;
      if (!this.cause.counted && (s.fall || this.time - this.cause.since > 0.15)) {
        this.cause.counted = true;
        this.causes[s.failure] = (this.causes[s.failure] ?? 0) + 1;
      }
    } else if ((this.clearFor += dt) > 0.4) this.cause = null;

    const twist = Math.abs(c.shoulderTwist) > 20 ? Math.sign(c.shoulderTwist) : 0;
    if (twist !== 0 && twist !== this.twisted) this.counterRotations++;
    this.twisted = twist;
    if (waistBreak && !this.broken) this.waistBreaks++;
    this.broken = waistBreak;

    const engaged = s.turnSide !== 0 && s.speed > 1.5;
    if (engaged) {
      const stats = s.edgeAngle > 0 ? this.toe : this.heel;
      const sign = Math.sign(s.edgeAngle);
      if (sign !== this.lastSide) stats.turns++;
      this.lastSide = sign;
      stats.time += dt;
      if (s.pureCarve) stats.pureTime += dt;
      stats.slipSum += s.slip * dt;
      stats.maxEdge = Math.max(stats.maxEdge, Math.abs(s.edgeAngle));
      if (s.foreAft < -0.3 && (s.surface === 'firm_corduroy' || s.surface === 'soft_groomer')) this.aft += dt;
    }
    const k = this.streak;
    if (s.pureCarve) {
      k.t += dt;
      k.m += s.speed * dt;
      k.gap = 0;
      if (k.t > k.bestT) { k.bestT = k.t; k.bestM = k.m; }
    } else if (engaged || s.fall || (k.gap += dt) > 0.6) {
      // Crossing a flat base between clean carves keeps the streak alive; slipping does not.
      k.t = 0;
      k.m = 0;
    }
  }

  report(course: string, mode: string, finished: boolean, score: number | null): RunReport {
    const { toe, heel, counts } = this;
    const total = toe.time + heel.time;
    const r: RunReport = {
      course, mode, finished, score, toe, heel,
      duration: this.time, distance: this.distance,
      verticalDrop: Number.isNaN(this.startY) ? 0 : Math.max(0, this.startY - this.minY),
      topSpeed: this.topSpeed, averageSpeed: this.time ? this.distance / this.time : 0, maxG: this.maxG,
      purity: total ? (toe.pureTime + heel.pureTime) / total : 0,
      counterRotations: this.counterRotations, waistBreaks: this.waistBreaks,
      washouts: counts.washout, edgeCatches: counts['edge-catch'], noseDives: counts['nose-dive'],
      falls: this.falls, fallCount: counts.fall,
      unweights: counts.unweight, transitions: counts.transition,
      streakSeconds: this.streak.bestT, streakMeters: this.streak.bestM,
      aftOnFirm: total ? this.aft / total : 0, causes: this.causes, unloads: [...this.unloads], etiquette: this.etiquette(), tips: [],
    };
    r.tips = coachingTips(r);
    return r;
  }
}

/** Two or three adjustments, most costly habit first. */
export function coachingTips(r: Omit<RunReport, 'tips'>): string[] {
  const tips: [weight: number, text: string][] = [];
  const minutes = Math.max(0.5, r.duration / 60);
  const toe = purityOf(r.toe);
  const heel = purityOf(r.heel);
  const turns = Math.max(1, r.toe.turns + r.heel.turns);
  const times = (n: number) => (n === 1 ? 'once' : `${n} times`);
  const pct = (v: number) => `${Math.round(v * 100)}%`;

  if (r.waistBreaks) tips.push([3 + r.waistBreaks / minutes, `You folded at the waist ${r.waistBreaks} time${r.waistBreaks > 1 ? 's' : ''}. On heel side, sit your hips down over the heels as if onto a low chair and keep your chest up.`]);
  if (r.counterRotations) tips.push([3 + r.counterRotations / minutes, `Your shoulders twisted off the board line ${r.counterRotations} time${r.counterRotations > 1 ? 's' : ''}. Keep them stacked over your hips and let the sidecut finish the turn.`]);
  if (r.falls.heel) tips.push([4.5 + r.falls.heel, `You sat down on your heel side ${times(r.falls.heel)}. Speed holds you up in a carve, so ease off the edge as the board slows or comes across the hill.`]);
  if (r.falls.toe) tips.push([4.3 + r.falls.toe, `You tipped over your toes ${times(r.falls.toe)}. Bring your hips back over the board as the turn finishes instead of holding the lean.`]);
  if (r.falls.step) tips.push([4.6 + r.falls.step, `You lost your footing ${times(r.falls.step)}. Shift less, more slowly, and keep both feet flat. A few degrees of lean is enough.`]);
  if (r.edgeCatches) tips.push([4 + r.edgeCatches, `You caught the downhill edge ${r.edgeCatches} time${r.edgeCatches > 1 ? 's' : ''}. Finish the skid first, pass through a flat base, then tip onto the new edge.`]);
  const e = r.etiquette;
  if (e && e.collisions + e.bumps) tips.push([4.8 + e.collisions, `You ran into other riders ${times(e.collisions + e.bumps)}. The rider uphill gives way: look past the next roller, read their turns, and pass with a turn's width to spare.`]);
  else if (e && e.closeCalls > 1) tips.push([2.4 + e.closeCalls * 0.2, `You passed within arm's reach ${times(e.closeCalls)}. Pick your line two turns earlier and leave slower riders room to swing.`]);
  if (r.unloads.includes('stumble')) tips.push([3.4, 'You went down getting off the lift. Stand up straight, look at the flat beyond the ramp, and keep the board under 12° of edge until you stop.']);
  const { inside = 0, outside = 0, shear = 0 } = r.causes;
  if (r.causes['boot-out']) tips.push([3.6 + r.causes['boot-out'], `You tipped the board past what the boots clear ${times(r.causes['boot-out'])}. Stay under about 65° and add speed, not edge.`]);
  if (inside > 1 && inside / turns > 0.1) tips.push([2.6 + inside / turns, `You leaned in further than your speed could hold ${times(inside)}. Match the white marker on the gauge, and get extra edge from knees and hips instead of more lean.`]);
  if (outside / turns > 0.25) tips.push([2.1 + outside / turns, `You were pulled wide in ${Math.min(outside, turns)} of ${turns} turns: too fast for that sidecut to hold a clean arc. Finish each turn further across the hill, or ride a board with a longer radius.`]);
  if (shear / turns > 0.2) tips.push([2.15 + shear / turns, `The snow gave way under the edge ${times(shear)}. Build pressure earlier and more gradually, and ease off on the shiny icy patches.`]);
  if (r.aftOnFirm > 0.12) tips.push([3 + r.aftOnFirm * 6, `You rode the tail for ${pct(r.aftOnFirm)} of your edge time on packed snow. Flex the front knee and move your weight toward the nose as each turn starts.`]);
  if (r.noseDives) tips.push([2.5 + r.noseDives, `The nose dived ${r.noseDives} time${r.noseDives > 1 ? 's' : ''} in soft snow. Off the groomer, shift slightly aft.`]);
  if (r.toe.time > 3 && r.heel.time > 3 && Math.abs(toe - heel) > 0.12) {
    const weak = toe < heel ? 'Toe' : 'Heel';
    const fix = weak === 'Heel' ? 'Drop your hips and pull your toes up earlier' : 'Press your shins forward and roll your knees toward the snow earlier';
    tips.push([2 + Math.abs(toe - heel) * 5, `${weak} side is your weaker carve (${pct(Math.min(toe, heel))} pure against ${pct(Math.max(toe, heel))}). ${fix}, then hold still through the arc.`]);
  }
  if (r.washouts / turns > 0.25) tips.push([2.2 + r.washouts / turns, `You washed out in ${r.washouts} of ${turns} turns. Build edge angle before the board points downhill, and close each turn across the hill to shed speed.`]);
  const maxEdge = Math.max(r.toe.maxEdge, r.heel.maxEdge);
  if (turns > 3 && maxEdge < 40) tips.push([1.6, `Your edge angle peaked at ${Math.round(maxEdge)}°. Aim for 45 to 55° at the apex to tighten the arc.`]);
  if (r.transitions > 4 && r.unweights / r.transitions < 0.35) tips.push([1.2, 'Few of your edge changes were unweighted. Retract your knees quickly between turns to let the board spring across.']);
  if (r.purity > 0.85 && r.washouts / turns < 0.15 && !r.fallCount) tips.push([0.8, `${pct(r.purity)} of your edge time was a pure carve. Try a steeper run, or push past ${Math.min(65, Math.round(maxEdge) + 5)}° of edge.`]);
  tips.push([0.5, `Your longest clean carve was ${r.streakSeconds.toFixed(1)} s. Try to beat it by starting each turn with slight nose pressure.`]);
  tips.push([0.3, 'Return your weight to centre by the apex. Pressure at either end lets the other end slip.']);
  return tips.sort((a, b) => b[0] - a[0]).slice(0, 3).map((t) => t[1]);
}

export function purityLevel(slip: number): 'pure' | 'feather' | 'skid' {
  return slip < PURE_SLIP_DEG ? 'pure' : slip < SKID_SLIP_DEG ? 'feather' : 'skid';
}
