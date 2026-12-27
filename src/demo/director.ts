import type { RiderState } from '../physics/CarvingPhysics.ts';
import type { World } from '../render/World.ts';
import type { Weather } from '../rendering/SkyPresets.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import type { SlopeCondition } from '../terrain/micro.ts';
import type { PisteQuery } from '../terrain/PisteSpline.ts';
import type { BoardCustomizer } from '../ui/BoardCustomizer.ts';
import { h } from '../ui/dom.ts';

/** The parts of the app a scripted tour may move. */
export interface Stage {
  readonly world: World;
  readonly workshop: BoardCustomizer;
  readonly mountain: Mountain;
  /** The rider at the last tick, and as drawn between two ticks. */
  readonly state: RiderState;
  readonly view: RiderState;
  course(id: string, slope: SlopeCondition, riders: number): Promise<void>;
  /** Drop in on one of the known boards, or on the one last equipped; at the top, or `from` metres down the run. */
  ride(board: string | null, from?: number): void;
  openWorkshop(): void;
  simulate(seconds: number): void;
  head(yaw: number, pitch: number): void;
  hud(on: boolean): void;
  profiler(on: boolean): void;
  /** Where along the run most people are. */
  busiest(): number;
}

interface Cut {
  /** Seconds. */
  length: number;
  title: string; note: string;
  /** Moments worth a still, seconds into the cut. */
  stills: readonly { at: number; label: string; /** Left off the contact sheet. */ spare?: true }[];
  enter(s: Stage): void;
  /** Called before every frame, with the seconds since the cut began. */
  move?(s: Stage, t: number): void;
  /** Carries straight on from the cut before: no curtain, no pause. */
  joined?: boolean;
  /** Where the caption stands clear of the workshop's readings, or of the HUD. */
  card?: 'aside' | 'beside';
}
export interface Shot { id: string; name: string; course: string; slope: SlopeCondition; riders: number; cuts: readonly Cut[] }

const ease = (t: number, a: number, b: number) => { const k = Math.min(1, Math.max(0, (t - a) / (b - a))); return k * k * (3 - 2 * k); };
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const query = (): PisteQuery => ({ s: 0, d: 0, tx: 0, tz: 0 }) as PisteQuery;

// --- Cameras

type Lens = readonly [ex: number, ey: number, ez: number, tx: number, ty: number, tz: number, fov: number];
/** Seconds into the cut, for cameras. */
let now = 0;

/** Take the camera away from its rig until `release`. */
function hold(s: Stage, f: () => Lens): void {
  const { rig } = s.world;
  rig.mode = 'low';
  rig.update = () => {
    const [ex, ey, ez, tx, ty, tz, fov] = f();
    const c = rig.camera;
    c.position.set(ex, ey, ez); c.up.set(0, 1, 0); c.fov = fov; c.near = 0.12;
    c.updateProjectionMatrix(); c.lookAt(tx, ty, tz); c.updateMatrixWorld();
  };
}
function release(s: Stage): void { delete (s.world.rig as { update?: unknown }).update; s.world.rig.cut(); }

/** Go down with the rider: degrees round them (0 is ahead, 90 the right of the run), distance, height, lens. */
function beside(s: Stage, f: (t: number) => readonly [deg: number, away: number, up: number, fov: number]): void {
  hold(s, () => {
    const v = s.view; const { field, spline } = s.mountain;
    // Turned with the run rather than the rider, or every carve would swing the picture about.
    const { tx, tz } = spline.nearest(v.x, v.z, query());
    const [deg, away, up, fov] = f(now);
    const a = (deg * Math.PI) / 180;
    const y = field.getHeightAt(v.x, v.z);
    const x = v.x + (tx * Math.cos(a) - tz * Math.sin(a)) * away;
    const z = v.z + (tz * Math.cos(a) + tx * Math.sin(a)) * away;
    return [x, Math.max(y + up, field.getHeightAt(x, z) + 0.55), z, v.x, y + 0.75, v.z, fov];
  });
}

/** From ahead of the rider, back up the run at everybody coming down it. */
function uphill(s: Stage): void {
  const { field, spline } = s.mountain;
  hold(s, () => {
    const at = spline.nearest(s.view.x, s.view.z, query()).s;
    const eye = spline.at(at + 11); const far = spline.at(Math.max(0, at - 38));
    return [eye.x, field.getHeightAt(eye.x, eye.z) + 3.6, eye.z, far.x, field.getHeightAt(far.x, far.z) - 1, far.z, 58];
  });
}

// --- How tightly the rider really turns

/** Distance ridden over angle turned, while the board is well on edge and holding. */
class Gauge {
  private x = 0; private z = 0; private vx = 0; private vz = 0;
  private far = 0; private bent = 0;
  private edged = 0; private held = 0;
  /** Share of the time on edge that the edge held. */
  get hold(): number { return this.edged ? this.held / this.edged : 1; }
  read(v: RiderState): number | null {
    const step = Math.hypot(v.x - this.x, v.z - this.z);
    const speeds = Math.hypot(v.vx, v.vz) * Math.hypot(this.vx, this.vz);
    if (step > 0 && Math.abs(v.edgeAngle) > 30) { this.edged++; if (!v.washing) this.held++; }
    if (step > 0 && step < 1 && speeds > 9 && Math.abs(v.edgeAngle) > 35 && !v.washing) {
      this.far += step;
      this.bent += Math.abs(Math.asin(Math.max(-1, Math.min(1, (this.vx * v.vz - this.vz * v.vx) / speeds))));
    }
    this.x = v.x; this.z = v.z; this.vx = v.vx; this.vz = v.vz;
    return this.bent > 0.6 ? this.far / this.bent : null;
  }
}

/** Metres down Champion A: a 19 to 23 degree pitch where a soft board begins to skid and a stiff one does not. */
const PITCH = 684;

const measured = new Map<string, string>();
/** One board down a steep, icy pitch. Both boards start from the same place on the same snow. */
function duel(board: string, name: string, about: string, label: string): Cut {
  let gauge = new Gauge(); let said = 0;
  return {
    length: 7.5, title: name, note: about, card: 'beside', stills: [{ at: 4.6, label }],
    enter(s) { release(s); s.world.setWeather('bluebird'); s.ride(board, PITCH); s.simulate(1.6); s.world.rig.mode = 'low'; s.hud(true); gauge = new Gauge(); said = -1; this.note = about; },
    move(s, t) {
      const r = gauge.read(s.state);
      if (!r || t - said < 0.4) return;
      said = t;
      measured.set(name, `${r.toFixed(1)} m turns, edge held ${Math.round(gauge.hold * 100)}% of the time`);
      this.note = [about, ...[...measured].map(([n, v]) => (measured.size > 1 ? `${n}: ${v}` : `Measured now: ${v}`))].join('\n');
    },
  };
}

// --- The tour

let step = 0;
const SKIES: readonly { sky: Weather; title: string; note: string; label: string; from: (t: number) => readonly [number, number, number, number] }[] = [
  { sky: 'bluebird', title: 'Tracks cut into the snow', note: 'Trenches with raised lips and their own shadows', label: 'Bluebird: carved trenches', from: (t) => [mix(20, 4, ease(t, 0, 4.5)), 4.4, 1.7, 52] },
  { sky: 'golden', title: 'Golden hour', note: 'Low sun through the spray', label: 'Golden hour: low sun', from: (t) => [mix(178, 150, ease(t, 0, 4.5)), 4.4, 1.3, 50] },
  { sky: 'storm', title: 'Myoko storm', note: 'Flat light and falling snow', label: 'Storm: flat light', from: () => [168, 5.2, 1.7, 52] },
  { sky: 'night', title: 'Night skiing ナイター', note: 'Floodlights along the run', label: 'Night: floodlights', from: (t) => [mix(150, 195, ease(t, 0, 4.5)), 6, 2.2, 54] },
];

export const SHOTS: readonly Shot[] = [
  { id: 'workshop', name: 'Board workshop', course: 'joshi-hotel-main', slope: 'fresh', riders: 40, cuts: [
    { length: 12.9, title: 'Build your own board', note: 'Every change alters how it rides', card: 'aside',
      stills: [{ at: 2.9, label: 'Workshop: full rocker, side view' }, { at: 6.2, label: 'Workshop: swallowtail, from above', spare: true }, { at: 12.3, label: 'Workshop: wood veneer' }],
      enter(s) { release(s); s.openWorkshop(); s.workshop.set({ name: 'My board', finish: 'satin_carbon' }); s.workshop.pickTab('Shape & Profile'); s.workshop.look('hero'); step = 0; },
      move(s, t) {
        const w = s.workshop;
        const plan: readonly (readonly [number, () => void])[] = [
          [0.9, () => w.look('side')], [2.0, () => w.set({ camberProfile: 'full_rocker' })], [3.5, () => w.set({ camberProfile: 'directional_s_rocker' })],
          [4.6, () => { w.look('top'); w.set({ shape: 'true_twin' }); }], [5.5, () => w.set({ shape: 'swallowtail' })], [6.5, () => w.set({ shape: 'alpine_carve' })],
          [8.9, () => w.pickTab('Stance & Bindings')], [10.4, () => { w.pickTab('Design & Colors'); w.set({ topsheetPattern: 'myoko_topo' }); }], [11.5, () => w.set({ topsheetPattern: 'wood_veneer' })],
        ];
        while (step < plan.length && t >= plan[step][0]) plan[step++][1]();
        if (t > 7.1 && t < 8.8) { const k = ease(t, 7.2, 8.6); w.set({ lengthCm: Math.round(mix(156, 176, k)), waistWidthMm: Math.round(mix(250, 272, k)), sidecutRadiusM: Math.round(mix(7.8, 12.5, k) * 10) / 10 }); }
        if (t > 9.0 && t < 10.3) { const k = ease(t, 9.1, 10.1); w.set({ frontBindingDeg: Math.round(mix(21, 36, k)), rearBindingDeg: Math.round(mix(3, 24, k)) }); }
      } },
    { length: 3, title: 'Then ride it', note: 'Saved, equipped and on the snow', stills: [],
      enter(s) { s.workshop.equip(); s.ride(null); s.simulate(6.5); s.hud(false); beside(s, (t) => [40 - t * 14, 3.6, 1.6, 46]); } },
  ] },
  { id: 'gear', name: 'Gear and resort', course: 'joshi-hotel-main', slope: 'fresh', riders: 40, cuts: [
    { length: 3.4, title: 'Modelled gear', note: 'Board, bindings, boots, pack, helmet and goggles', stills: [{ at: 1.9, label: 'Rider and gear up close' }],
      enter(s) { s.world.setWeather('bluebird'); s.ride('akakan161'); s.simulate(9); s.hud(false); beside(s, (t) => [mix(75, -50, ease(t, 0, 3.4)), 2.9, 1.25, 44]); } },
    { length: 3.4, title: 'First person', note: 'Your own boots and board, and a watch that reads the ride', stills: [{ at: 2.0, label: 'First person: looking down' }],
      enter(s) { release(s); s.ride('akakan161'); s.simulate(8.6); s.world.rig.mode = 'first'; s.hud(false); },
      move(s, t) { const d = ease(t, 0.5, 1.2) - ease(t, 2.8, 3.4); s.head(-0.12 * d, -0.12 - 0.95 * d); } },
    { length: 2.2, title: 'A working lift', note: 'Towers, sheaves and quad chairs', stills: [{ at: 1.0, label: 'Lift tower and quad chairs', spare: true }],
      enter(s) {
        const { route, field } = s.mountain; const tw = route[0].towers[2];
        s.world.avatar.root.visible = false;
        hold(s, () => { const x = tw.x + 9 - now * 1.2; const z = tw.z + 12; return [x, Math.max(tw.ground + 4.5, field.getHeightAt(x, z) + 1.5), z, tw.x, tw.ground + 7, tw.z, 56]; });
      } },
    { length: 2.3, title: 'Akakura Kanko Hotel', note: 'Beside the run, where it really stands', stills: [{ at: 1.1, label: 'Akakura Kanko Hotel', spare: true }],
      enter(s) {
        const at = s.world.props!.hotelSpot()!; const { field, spline } = s.mountain;
        const r = spline.at(spline.nearest(at.x, at.z, query()).s); const k = 70 / Math.hypot(r.x - at.x, r.z - at.z);
        s.world.avatar.root.visible = false;
        hold(s, () => { const x = at.x + (r.x - at.x) * k + 15 + now * 4; const z = at.z + (r.z - at.z) * k; return [x, field.getHeightAt(x, z) + 6, z, at.x, field.getHeightAt(at.x, at.z) + 9, at.z, 52]; });
      } },
    { length: 2.2, title: 'The lift station', note: 'Bullwheel, ticket gate, signs and cedars', stills: [{ at: 1.0, label: 'Lift station and signs' }],
      enter(s) {
        const { route, field } = s.mountain; const b = route[0].base;
        s.world.avatar.root.visible = false;
        hold(s, () => { const e = b.at(-9 + now * 0.8, 9); const t = b.at(5, 0); return [e.x, field.getHeightAt(e.x, e.z) + 3, e.z, t.x, field.getHeightAt(t.x, t.z) + 3, t.z, 60]; });
      } },
  ] },
  // One unbroken ride: only the sky and the camera change on the way down.
  { id: 'snow', name: 'Snow and weather', course: 'joshi-hotel-main', slope: 'fresh', riders: 40, cuts: SKIES.map((k, i): Cut => ({
    length: 4.5, title: k.title, note: k.note, joined: i > 0, stills: [{ at: 3.4, label: k.label }],
    enter(s) {
      if (i === 0) { s.world.setWeather(k.sky); s.ride('myoko168'); s.simulate(8); s.hud(false); } else s.world.setWeather(k.sky, 1.2);
      beside(s, k.from);
    },
  })) },
  { id: 'boards', name: 'Two boards, one pitch', course: 'champion-a', slope: 'chop', riders: 24, cuts: [
    duel('park156', 'Park Twin 156', 'Sidecut 7.8 m, hybrid camrock, flex 4', 'Park Twin 156 on chop and ice'),
    duel('race178', 'Alpine Race Pro 178', 'Sidecut 13.5 m, full camber, flex 9.5. Same start, same snow', 'Alpine Race Pro 178, same pitch'),
  ] },
  { id: 'traffic', name: 'A full mountain', course: 'joshi-hotel-main', slope: 'chop', riders: 250, cuts: [
    { length: 8, title: '250 riders on the mountain', note: 'Every one of them simulated 120 times a second', stills: [{ at: 4, label: '250 riders with the profiler' }],
      enter(s) { release(s); s.world.setWeather('bluebird'); s.ride('myoko168'); s.simulate(6); s.ride('myoko168', s.busiest()); s.simulate(3.5); s.hud(false); s.profiler(true); uphill(s); } },
  ] },
];

/** Frames drawn behind the curtain after a cut, while detail, shadows and followers settle. */
const SETTLE = 24;

/** Plays the tour. The same choreography runs live with `?demo=1` and, frame by frame, under the recorder. */
export class Director {
  readonly shots = SHOTS;
  private readonly card = h('div.demo-card', { hidden: true }, h('b'), h('span'));
  private readonly veil = h('div.demo-veil');
  private shot: Shot | null = null;
  private cut = 0;
  private t = 0;
  private waiting = 0;
  /** True while the picture belongs in the film. */
  rolling = false;
  done = false;

  constructor(private readonly stage: Stage) { document.body.append(this.veil, this.card); }

  /** Load what a shot needs and stop right before its first frame. */
  async prepare(id: string): Promise<void> {
    const shot = this.shots.find((s) => s.id === id);
    if (!shot) throw new Error(`No shot called ${id}`);
    this.rolling = this.done = false;
    this.shot = null;
    this.veil.style.opacity = '1';
    this.card.hidden = true;
    this.stage.profiler(false);
    release(this.stage);
    await this.stage.course(shot.course, shot.slope, shot.riders);
    this.shot = shot;
    this.enter(0);
  }

  private enter(i: number): void {
    const cut = this.shot!.cuts[i];
    this.cut = i; this.t = now = 0;
    this.stage.world.avatar.root.visible = true;
    cut.enter(this.stage);
    this.waiting = cut.joined ? 0 : SETTLE;
  }

  /** Before each frame, with the seconds it will advance. */
  update(dt: number): void {
    if (!this.shot || this.done) return;
    if (this.t >= this.shot.cuts[this.cut].length - 1e-6) {
      if (this.cut + 1 < this.shot.cuts.length) this.enter(this.cut + 1);
      else { this.done = true; this.rolling = false; return; }
    }
    const cut = this.shot.cuts[this.cut];
    this.rolling = this.waiting <= 0;
    now = this.t;
    cut.move?.(this.stage, now);
    if (this.rolling) this.t += dt; else this.waiting--;
    this.veil.style.opacity = this.rolling ? '0' : '1';
    this.card.hidden = !this.rolling;
    this.card.className = `demo-card ${cut.card ?? ''}`;
    this.card.children[0].textContent = cut.title;
    this.card.children[1].textContent = cut.note;
  }

  /** The whole tour at the speed of the clock. */
  async play(): Promise<void> {
    for (const s of this.shots) {
      await this.prepare(s.id);
      await new Promise<void>((over) => { const look = () => { if (this.done) over(); else setTimeout(look, 30); }; look(); });
    }
    this.close();
  }

  close(): void {
    this.shot = null;
    release(this.stage);
    this.stage.profiler(false);
    this.card.remove(); this.veil.remove();
  }
}
