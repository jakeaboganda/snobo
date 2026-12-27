import * as THREE from 'three/webgpu';
import { wire } from './atmosphere.ts';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LANE_LENGTH, LANE_START, laneR, laneTurn, leaving, queue } from '../resort/LiftCrowd.ts';
import { HANGER, roll, SEATS, type CablePoint, type LiftLine } from '../resort/LiftSystem.ts';
import { GATE_AT, WAIT_AT } from '../resort/ResortLoopState.ts';
import { GAUGE, LOAD_A, RAMP, UNLOAD_A, type Station } from '../resort/stations.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import { bake, moves } from './bake.ts';
import { STAFF, type Crowd } from './Crowd.ts';
import { kit, restretch } from './kit.ts';
import { signTexture } from './props.ts';
import { Towers, type Stand } from './Towers.ts';
import { box, tint } from './shapes.ts';

/** The part of the resort loop the scenery needs: which chair is the player's, and what it is doing. */
export interface LiftView {
  /** Lift clock of the lift the player is using, or a free-running one. */
  time: number;
  seed: number;
  leg: number;
  chair: number;
  /** Player is on that chair. */
  aboard: boolean;
  bar: number;
  swingA: number;
  swingB: number;
  gate: number;
}

interface Staff { x: number; y: number; z: number; yaw: number }

/** Passengers are drawn on chairs this close to the camera. */
const SEE = 230;
/** On a whole mountain, lifts further away than this are left out, and their chairs already at the second distance. */
const FAR = 3200;
const TURN = 1100;
/** Chairs drawn in full: how near, and how many at once. */
const CLOSE = 90;
const FINE = 48;
const cabins = (l: LiftLine) => l.lift.type === 'gondola' || l.lift.type === 'ropeway';
/** Distance from a lift to the camera on the map. */
function apart(l: LiftLine, c: THREE.Vector3): number {
  const dx = l.top.x - l.base.x;
  const dz = l.top.z - l.base.z;
  const t = Math.min(1, Math.max(0, ((c.x - l.base.x) * dx + (c.z - l.base.z) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(l.base.x + dx * t - c.x, l.base.z + dz * t - c.z);
}

/** A cabin around the same four seats, open to one side; the panes are only frames, so the view stays clear. */
function cabinGeometry(): THREE.BufferGeometry {
  const y = -HANGER;
  const red = '#c23a2b';
  const dark = '#27313b';
  return mergeGeometries([
    box(0.16, 0.16, 0.5, 0, 0.02, 0, '#2a323a'), cylinder(0.05, 0.05, HANGER - 1.6, 0, -(HANGER - 1.6) / 2, 0.1, '#5d6a76'),
    box(2.7, 0.14, 2.0, 0, y + 1.5, -0.1, '#f2f5f8'), box(2.74, 0.1, 2.04, 0, y + 1.4, -0.1, red), box(2.7, 0.12, 2.0, 0, y - 0.62, -0.1, dark),
    ...[-1.33, 1.33].flatMap((x) => [box(0.05, 0.62, 2.0, x, y - 0.3, -0.1, red), box(0.05, 0.08, 2.0, x, y + 0.04, -0.1, dark), ...[-1.05, 0.85].map((z) => box(0.07, 2.0, 0.07, x, y + 0.4, z, dark))]),
    box(2.7, 1.0, 0.05, 0, y - 0.1, 0.88, red), box(2.7, 0.4, 0.05, 0, y - 0.4, -1.08, red), box(0.06, 2.0, 0.06, 0, y + 0.4, 0.88, dark),
    box(2.4, 0.1, 0.48, 0, y - 0.06, -0.02 + 0.28, '#2b3f55'), box(2.4, 0.4, 0.06, 0, y + 0.32, 0.56, '#2b3f55'),
  ]);
}

const cylinder = (r0: number, r1: number, h: number, x: number, y: number, z: number, color: string) => tint(new THREE.CylinderGeometry(r0, r1, h, 12).translate(x, y, z), color);

/** Pipe across the chair. */
const tube = (w: number, y: number, z: number, r: number, color: string) => tint(new THREE.CylinderGeometry(r, r, w, 10).rotateZ(Math.PI / 2).translate(0, y, z), color);

/** Cables, towers, chairs and both stations of every lift the player can ride. */
export class LiftScenery {
  readonly group = new THREE.Group();
  private readonly solid = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  private readonly disposables: { dispose(): void }[] = [this.solid];
  private readonly lines: { line: LiftLine; chairs: THREE.InstancedMesh; bars: THREE.InstancedMesh; wheels: THREE.Mesh[]; flaps: THREE.Object3D[]; staff: Staff[]; home: THREE.Group }[] = [];
  private readonly boards: { x: number; z: number; group: THREE.Group; paint: (() => void) | null; home: THREE.Group }[] = [];
  /** The same words are on many lifts. */
  private readonly painted = new Map<string, THREE.MeshLambertMaterial>();
  private readonly stands: Stand[] = [];
  private readonly towers: Towers;
  /** Chairs and cabins near the camera, modelled in full, whichever lift they hang on. */
  private readonly fine: Record<'chair' | 'bar' | 'cabin', THREE.InstancedMesh | null> = { chair: null, bar: null, cabin: null };
  private readonly hinge = new THREE.Vector3(0, -HANGER + 0.38, 0.2);
  /** Where the lift being built goes. */
  private home: THREE.Group;
  private readonly blank = new THREE.MeshLambertMaterial();
  private readonly m = new THREE.Matrix4();
  private readonly tilt = new THREE.Matrix4();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly g: CablePoint = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0 };

  constructor(private readonly mountain: Mountain) {
    this.home = this.group;
    for (const line of mountain.route) {
      // On a whole mountain each lift is a group of its own, so those far away need not be drawn.
      if (mountain.network) this.group.add((this.home = new THREE.Group()));
      this.build(line);
      if (mountain.network) this.disposables.push(...bake(this.home, this.solid));
    }
    if (!mountain.network) this.disposables.push(...bake(this.group, this.solid));
    this.towers = new Towers(this.stands, this.solid, mountain.network ? FAR : Infinity);
    this.disposables.push(this.towers);
    this.group.add(this.towers.group);
    for (const [key, part] of [['chair', kit('chair_quad')], ['bar', kit('chair_quad', 'safety_bar')], ['cabin', kit('gondola_cabin')]] as const) {
      if (!part || !mountain.route.some((l) => cabins(l) === (key === 'cabin'))) continue;
      const mesh = new THREE.InstancedMesh(part.geometry, this.solid, FINE);
      mesh.frustumCulled = false;
      mesh.count = 0;
      if (key === 'bar') this.hinge.copy(part.pivot);
      this.disposables.push(part.geometry);
      this.fine[key] = mesh;
      this.group.add(mesh);
    }
    this.group.traverse((o) => { if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = false; } });
  }

  private h(x: number, z: number): number { return this.mountain.field.getHeightAt(x, z); }

  private mesh(parts: THREE.BufferGeometry[]): THREE.Mesh {
    const g = mergeGeometries(parts);
    for (const p of parts) p.dispose();
    this.disposables.push(g);
    return new THREE.Mesh(g, this.solid);
  }

  private build(line: LiftLine): void {
    const cable = wire('#46515c');
    this.disposables.push(cable);
    for (const side of [1, -1] as const) {
      const g = new THREE.BufferGeometry().setFromPoints(line.cable(side).map((p) => new THREE.Vector3(p.x, p.y, p.z)));
      this.disposables.push(g);
      this.home.add(new THREE.Line(g, cable));
    }
    // Towers, never planted in the middle of the run.
    const { spline } = this.mountain;
    const q = { s: 0, d: 0, tx: 0, tz: 0 };
    const stand = line.towers.filter((t) => { spline.nearest(t.x, t.z, q); return this.mountain.network ? spline.beyond(q) > -1 : !(Math.abs(q.d) < spline.widthAt(q.s) - 1 && q.s > 2 && q.s < spline.length - 2); });
    for (const t of stand) this.stands.push({ x: t.x, z: t.z, ground: t.ground, top: t.top, yaw: -line.base.yaw });

    // Chair: grip at the origin, seat HANGER below, facing -z.
    const y = -HANGER;
    const cabin = line.lift.type === 'gondola' || line.lift.type === 'ropeway';
    const chair = cabin ? cabinGeometry() : mergeGeometries([
      box(0.16, 0.16, 0.5, 0, 0.02, 0, '#2a323a'), cylinder(0.048, 0.048, 1.75, 0, -0.85, 0.16, '#5d6a76'), tube(2.4, -1.72, 0.16, 0.045, '#5d6a76'),
      ...[-1.17, 1.17].flatMap((x) => [cylinder(0.034, 0.034, 1.3, x, -2.36, 0.24, '#5d6a76')]),
      tube(2.3, y - 0.66 + 0.6, -0.27, 0.05, '#1b2b3c'), tube(2.3, y + 0.6, 0.25, 0.04, '#5d6a76'),
      ...SEATS.flatMap((x) => [box(0.53, 0.1, 0.48, x, y - 0.06, -0.02, '#2b3f55'), box(0.53, 0.42, 0.07, x, y + 0.34, 0.26, '#2b3f55'), box(0.44, 0.33, 0.02, x, y + 0.34, 0.3, '#1b2b3c')]),
      ...[-0.56, 0, 0.56].map((x) => box(0.025, 0.06, 0.48, x, y + 0.02, -0.02, '#17293c')),
    ]);
    // Safety bar and footrest, hinged up at the back rest.
    const bar = mergeGeometries([
      ...[-1.12, 1.12].map((x) => box(0.045, 0.045, 0.72, x, 0, -0.36, '#d8a51e')), tube(2.28, 0, -0.72, 0.026, '#d8a51e'),
      ...[-0.56, 0.56].map((x) => box(0.035, 0.72, 0.035, x, -0.36, -0.72, '#d8a51e')), tube(1.9, -0.72, -0.72, 0.026, '#d8a51e'),
    ]);
    this.disposables.push(chair, bar);
    const chairs = moves(new THREE.InstancedMesh(chair, this.solid, line.count));
    const bars = moves(new THREE.InstancedMesh(bar, this.solid, line.count));
    chairs.frustumCulled = bars.frustumCulled = false;
    this.home.add(chairs, bars);

    const wheels: THREE.Mesh[] = [];
    const staff: Staff[] = [];
    const flaps: THREE.Object3D[] = [];
    this.station(line, line.base, wheels, staff);
    this.station(line, line.top, wheels, staff);
    this.corral(line, flaps);
    this.arrivals(line);
    bars.visible = !cabin;
    this.lines.push({ line, chairs, bars, wheels, flaps, staff, home: this.home });
  }

  /** A group in station axes: +x right of the lift, -z up the line, origin on the snow under the wheel. */
  private frame(st: Station): THREE.Group {
    const g = new THREE.Group();
    g.position.set(st.x, this.h(st.x, st.z), st.z);
    g.rotation.y = -st.yaw;
    this.home.add(g);
    return g;
  }

  private station(line: LiftLine, st: Station, wheels: THREE.Mesh[], staff: Staff[]): void {
    const root = this.frame(st);
    const cable = line.gripAt(st.end === 'base' ? 0 : line.length, this.g).y - root.position.y;
    const into = st.end === 'base' ? -1 : 1; // the roof covers the line side of the wheel
    const roof = cable + 1.15;
    const housing = kit('lift_terminal');
    const legs = kit('lift_terminal', 'legs');
    // The model has its wheel at 3.62 m; the roof rises with the cable and the legs grow to meet it.
    const up = cable + 0.05 - 3.62;
    const about = into < 0 ? 0 : Math.PI;
    const shell = housing && legs ? this.mesh([
      housing.geometry.rotateY(about).translate(0, up, 0), restretch(legs.geometry, (y) => y * (1 + up / 4.1)).rotateY(about),
      box(0.2, 0.2, 12, GAUGE, cable + 0.32, into * 4.2, '#55616c'), box(0.2, 0.2, 12, -GAUGE, cable + 0.32, into * 4.2, '#55616c'),
    ]) : this.mesh([
      box(6.4, 1.3, 13, 0, roof, into * 4.2, '#e8edf1'), box(6.5, 0.32, 13.1, 0, roof - 0.35, into * 4.2, '#c23a2b'), box(5.6, 0.5, 12, 0, roof + 0.85, into * 4.2, '#f7fafc'),
      box(0.7, roof + 2, 0.7, 0, roof / 2 - 1, into * 1.2, '#8b98a4'), box(0.7, roof + 2, 0.7, 0, roof / 2 - 1, into * 8.4, '#8b98a4'),
      box(0.2, 0.2, 12, GAUGE, cable + 0.32, into * 4.2, '#55616c'), box(0.2, 0.2, 12, -GAUGE, cable + 0.32, into * 4.2, '#55616c'),
    ]);
    root.add(shell);
    const spokes = kit('lift_terminal', 'wheel');
    const wheel = moves(spokes ? this.mesh([spokes.geometry]) : this.mesh([
      tint(new THREE.TorusGeometry(GAUGE, 0.13, 8, 36).rotateX(Math.PI / 2), '#d8a51e'), tint(new THREE.CylinderGeometry(0.35, 0.35, 0.4, 14), '#39434e'),
      ...[0, 1, 2, 3].map((i) => tint(new THREE.BoxGeometry(GAUGE * 2, 0.1, 0.16).rotateY((i * Math.PI) / 4), '#d8a51e')),
    ]));
    wheel.position.set(0, cable + 0.05, 0);
    root.add(wheel);
    wheels.push(wheel);

    // Attendant's cabin on the downhill-cable side, with somebody in a yellow jacket outside it.
    const bz = st.end === 'base' ? -5 : 1.5;
    const ground = (r: number, z: number) => { const p = st.at(-z, r); return this.h(p.x, p.z) - root.position.y; };
    const booth = kit('lift_terminal', 'booth');
    const hut = booth ? this.mesh([booth.geometry]) : this.mesh([
      box(2.2, 2.9, 2.2, 0, 1.2, 0, '#d9c7a4'), box(2.24, 0.9, 1.7, 0, 1.75, 0, '#27394a'), box(1.7, 0.9, 2.24, 0, 1.75, 0, '#27394a'),
      box(2.7, 0.16, 2.7, 0, 2.72, 0, '#7a3b2e'), box(2.6, 0.2, 2.6, 0, 2.88, 0, '#f7fafc'),
    ]);
    hut.position.set(-6.2, ground(-6.2, bz), bz);
    root.add(hut);
    // Beside the loading line, or beside the ramp, always out of the riders' way.
    const [pr, pz] = st.end === 'base' ? [4.6, -LOAD_A - 2.4] : [-3.4, -1];
    const p = st.at(-pz, pr);
    staff.push({ x: p.x, y: this.h(p.x, p.z), z: p.z, yaw: st.yaw + (st.end === 'base' ? Math.PI / 2 : 0) });
  }

  private board(st: Station, a: number, r: number, jp: string, en: string, color: string, turn = 0, size = 1): void {
    const face = new THREE.PlaneGeometry(1.9 * size, 1.11 * size);
    this.disposables.push(face);
    const group = new THREE.Group();
    const model = kit('trail_signpost');
    const y = model ? 1.85 * size : 1.7 + 0.4 * size;
    const front = new THREE.Mesh(face, this.blank);
    front.position.set(0, y, model ? 0.054 * size : 0.05);
    group.add(front, model ? this.mesh([model.geometry.scale(size, size, size)]) : this.mesh([box(2 * size, 1.2 * size, 0.06, 0, y, 0, '#6d5a45'), box(0.09, y + 0.8, 0.09, 0, y / 2 - 0.3, -0.06, '#6d5a45')]));
    const p = st.at(a, r);
    group.position.set(p.x, this.h(p.x, p.z) - 0.1, p.z);
    group.rotation.y = -st.yaw + turn; // faces riders coming up the line
    this.home.add(group);
    const paint = () => {
      const key = `${jp}|${color}`;
      let mat = this.painted.get(key);
      if (!mat) {
        const tex = signTexture(jp, en, color);
        this.painted.set(key, (mat = new THREE.MeshLambertMaterial({ map: tex })));
        this.disposables.push(tex, mat);
      }
      front.material = mat;
    };
    this.boards.push({ x: p.x, z: p.z, group, paint, home: this.home });
  }

  /** Ticket gate, rope lane, wait line and red loading line. */
  private corral(line: LiftLine, flaps: THREE.Object3D[]): void {
    const { base } = line;
    const root = this.frame(base);
    const parts: THREE.BufferGeometry[] = [];
    const y = (a: number, r: number) => { const p = base.at(a, r); return this.h(p.x, p.z) - root.position.y; };
    const lane = (along: number) => { const a = LANE_START + along; return { a, r: laneR(a), turn: laneTurn(a) }; };
    for (const side of [-1, 1]) {
      // The far side leaves room for the rest of the group.
      const off = side < 0 ? -1.1 : 2.6;
      let prev: THREE.Vector3 | null = null;
      for (let s = -1; s <= (side < 0 ? 8 : 14); s += 2.5) {
        const p = lane(s);
        const r = p.r + off;
        const top = new THREE.Vector3(r, y(p.a, r) + 0.92, -p.a);
        parts.push(cylinder(0.035, 0.035, 1.1, r, top.y - 0.45, -p.a, '#d3482f'));
        if (prev) {
          const mid = prev.clone().add(top).multiplyScalar(0.5);
          const dir = top.clone().sub(prev);
          const g = new THREE.CylinderGeometry(0.018, 0.018, dir.length(), 5);
          g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize())).translate(mid.x, mid.y - 0.07, mid.z);
          parts.push(tint(g, '#f0b429'));
        }
        prev = top;
      }
    }
    const g = lane(GATE_AT);
    for (const off of [-0.95, 0.95, 2.4]) {
      const post = kit('lift_terminal', 'post');
      if (post) { parts.push(post.geometry.translate(g.r + off, y(g.a, g.r) - 0.05, -g.a)); continue; }
      parts.push(box(0.34, 1.15, 0.9, g.r + off, y(g.a, g.r) + 0.5, -g.a, '#eef2f5'), box(0.36, 0.2, 0.5, g.r + off, y(g.a, g.r) + 1.05, -g.a + 0.1, '#1c5f9e'));
    }
    const stripe = (along: number, color: string, width: number, wide: number) => {
      const p = lane(along);
      const bar = new THREE.BoxGeometry(wide, 0.05, width).rotateY(-p.turn).translate(p.r + 0.35, y(p.a, p.r) + 0.02, -p.a);
      parts.push(tint(bar, color));
    };
    stripe(LANE_LENGTH + 0.35, '#d3261c', 0.3, 3.2);
    stripe(WAIT_AT + 0.35, '#1c5f9e', 0.16, 2.6);
    root.add(this.mesh(parts));
    for (const side of [-1, 1]) {
      const flap = moves(new THREE.Group());
      const pane = this.mesh([box(0.62, 0.5, 0.04, -side * 0.31, 0, 0, '#d8a51e')]);
      flap.add(pane);
      flap.position.set(g.r + side * 0.78, y(g.a, g.r) + 0.72, -g.a);
      flap.userData.side = side;
      root.add(flap);
      flaps.push(flap);
    }
    this.board(base, LANE_START + GATE_AT, laneR(LANE_START + GATE_AT) + 4.2, 'ICリフト券', 'TICKET GATE', '#1c5f9e', -0.35);
    this.board(base, LOAD_A + 0.6, 6.4, '停止位置', 'STOP HERE', '#c22a1f', -0.5);
    this.board(base, 17, 5.4, 'セーフティーバーを下げてください', 'LOWER THE SAFETY BAR', '#1c5f9e', -0.15);
    this.board(base, -9, -4.2, line.lift.name, line.lift.type === 'gondola' ? 'GONDOLA' : line.lift.type === 'ropeway' ? 'ROPEWAY' : 'QUAD LIFT', '#22405f', 0.2, 1.1);
  }

  /** Signs, ramp edges and the strap-in bench at the top. */
  private arrivals(line: LiftLine): void {
    const { top } = line;
    this.board(top, -30, 5.2, 'セーフティーバーを上げてください', 'RAISE THE SAFETY BAR', '#1c5f9e', -0.15);
    this.board(top, -13, 6.6, '降り場注意', 'UNLOADING AHEAD', '#d98a00', -0.3);
    const root = this.frame(top);
    const parts: THREE.BufferGeometry[] = [];
    const y = (a: number, r: number) => { const p = top.at(a, r); return this.h(p.x, p.z) - root.position.y; };
    // Striped wands mark the sides of the ramp.
    for (let a = UNLOAD_A; a <= RAMP.to; a += 2.1) {
      for (const r of [-1.4, 5.1]) for (let i = 0; i < 3; i++) parts.push(cylinder(0.03, 0.03, 0.3, r, y(a, r) + 0.12 + i * 0.3, -a, i % 2 ? '#f7fafc' : '#e8462f'));
    }
    parts.push(box(4.4, 0.05, 0.25, 2.1, y(UNLOAD_A, 2.1) + 0.02, -UNLOAD_A, '#1c5f9e'));
    if (top.exit) {
      const r = top.exit * 10;
      const by = y(17, r);
      for (const dx of [-2.6, 0, 2.6]) parts.push(box(2.2, 0.09, 0.5, r + dx, by + 0.45, -17.4, '#a9743f'), box(0.1, 0.5, 0.4, r + dx - 0.9, by + 0.2, -17.4, '#6d5a45'), box(0.1, 0.5, 0.4, r + dx + 0.9, by + 0.2, -17.4, '#6d5a45'));
      this.board(top, 19, top.exit * 13.5, '装着エリア', 'STRAP IN HERE', '#1f9d55', -top.exit * 0.3);
    }
    root.add(this.mesh(parts));
  }

  /** Everything that moves, as a function of the lift clock. */
  /** For a headset: lifts far across the valley are left out. */
  lite = false;

  update(view: LiftView, camera: THREE.Vector3, crowd: Crowd | null, height: (x: number, z: number) => number): void {
    // The writing on a sign cannot be read from further away; its frame stays.
    for (const b of this.boards) {
      b.group.visible = Math.hypot(b.x - camera.x, b.z - camera.z) < SEE;
      if (b.group.visible && b.paint) { b.paint(); b.paint = null; }
    }
    this.towers.update(camera);
    const { fine } = this;
    for (const f of Object.values(fine)) if (f) f.count = 0;
    this.lines.forEach(({ line, chairs, bars, wheels, flaps, staff, home }, leg) => {
      const full = cabins(line) ? fine.cabin : fine.chair;
      let plain = 0;
      const mine = leg === view.leg;
      if (this.mountain.network) {
        const off = apart(line, camera);
        const near = this.lite ? 0.45 : 1;
        home.visible = mine || off < FAR * near;
        chairs.visible = mine || off < TURN * near;
        // Shadows reach no further than this.
        const casts = off < 260;
        if (casts !== home.userData.casts) { home.userData.casts = casts; home.traverse((o) => { if (o instanceof THREE.Mesh) o.castShadow = casts; }); chairs.castShadow = bars.castShadow = casts; }
        if (!cabins(line)) bars.visible = mine || off < SEE * 2;
        if (!chairs.visible) return;
      }
      const { time, seed } = view;
      const last = line.lastChair(time);
      const near = Math.min(Math.hypot(camera.x - line.base.x, camera.z - line.base.z), Math.hypot(camera.x - line.top.x, camera.z - line.top.z));
      staff.forEach((p, i) => {
        if (Math.hypot(p.x - camera.x, p.z - camera.z) > SEE) return;
        crowd?.extra({ ...p, act: 'stand', ski: true, t: time * (i ? 3.4 : 2.6), hue: STAFF, poles: false });
      });
      for (let i = 0; i < line.count; i++) {
        const k = last - ((((last - i) % line.count) + line.count) % line.count);
        const age = time - k * line.interval;
        const g = line.gripAt(line.distanceAt(age), this.g);
        const player = mine && view.aboard && k === view.chair;
        const up = age < line.rideTime;
        const away = Math.min(1, Math.max(0, Math.min(age - 6, Math.abs(line.rideTime - age) - 6, line.period - age - 6) / 6));
        const a = player ? view.swingA : 0.045 * away * Math.sin(time * 1.75 + k * 2.1);
        const b = player ? view.swingB : 0.03 * away * Math.sin(time * 1.6 + k);
        const yaw = Math.atan2(g.tx, -g.tz);
        this.m.makeRotationFromEuler(this.e.set(a, -yaw, b)).setPosition(g.x, g.y, g.z);
        // A chair swinging through the camera would fill the screen with its back rest.
        if (!player && (g.x - camera.x) ** 2 + (g.z - camera.z) ** 2 < 5 && Math.abs(g.y - HANGER - camera.y) < 3) this.m.makeScale(0, 0, 0);
        // The player's own cabin is the open one, to look out of.
        const detailed = !!full && !(player && cabins(line)) && full.count < FINE && (g.x - camera.x) ** 2 + (g.z - camera.z) ** 2 < CLOSE * CLOSE;
        if (detailed) full.setMatrixAt(full.count++, this.m); else chairs.setMatrixAt(plain, this.m);
        const loaded = up && line.passengers(seed, k);
        const bar = player ? view.bar : loaded ? Math.min(1, Math.max(0, Math.min(age - 4, line.rideTime - age - 9) / 1.2)) : 0;
        this.tilt.makeRotationX((1 - bar) * 1.9).setPosition(this.hinge.x, detailed ? this.hinge.y : -HANGER + 0.38, detailed ? this.hinge.z : 0.2);
        this.m.multiply(this.tilt);
        if (!detailed) bars.setMatrixAt(plain++, this.m); else if (fine.bar && !cabins(line)) fine.bar.setMatrixAt(fine.bar.count++, this.m);
        // Tinted windows all round.
        if (detailed && cabins(line)) continue;
        if (!crowd || !loaded || (g.x - camera.x) ** 2 + (g.z - camera.z) ** 2 > SEE * SEE) continue;
        for (let seat = 0; seat < SEATS.length; seat++) {
          if (!(loaded & (1 << seat))) continue;
          const side = SEATS[seat] + Math.sin(b) * HANGER;
          const along = Math.sin(a) * HANGER;
          crowd.extra({
            x: g.x - g.tz * side + g.tx * along, y: g.y - HANGER * Math.cos(a), z: g.z + g.tx * side + g.tz * along, yaw,
            act: 'chair', ski: roll(seed, k, seat, 5) < 0.6, t: time + seat * 2, hue: roll(seed, k, seat), poles: false,
          });
        }
      }
      chairs.count = bars.count = plain;
      chairs.instanceMatrix.needsUpdate = bars.instanceMatrix.needsUpdate = true;
      for (const o of [...wheels, ...flaps]) o.visible = near < SEE;
      if (near > SEE) return;
      for (const w of wheels) w.rotation.y = -(time * line.speedAt(0)) / GAUGE;
      for (const f of flaps) f.rotation.y = f.userData.side * (mine ? view.gate : 0) * -1.5;
      if (!crowd) return;
      for (const [list, walking] of [[queue(line, time, seed), true], [leaving(line, time, seed), false]] as const) {
        for (const p of list) {
          if (Math.hypot(p.x - camera.x, p.z - camera.z) > SEE) continue;
          crowd.extra({
            x: p.x, y: height(p.x, p.z), z: p.z, yaw: p.yaw, act: p.down ? 'sit' : p.speed > 0.2 ? 'ride' : 'rest', ski: p.ski, t: time, knee: walking ? 0.15 : 0.35,
            side: walking && p.speed > 1 ? (Math.sin(time * 6) > 0 ? 1 : -1) : 1, pole: walking && p.speed > 1 ? Math.abs(Math.sin(time * 6)) : 0, hue: p.hue,
          });
        }
      }
    });
    for (const f of Object.values(fine)) if (f) f.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
    this.blank.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
