import * as THREE from 'three/webgpu';
import { wire } from './atmosphere.ts';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Gate } from '../drills/drills.ts';
import { GRADE_LABEL } from '../terrain/courses.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import { OpenForest } from './OpenForest.ts';
import { OpenProps } from './OpenProps.ts';
import { random } from './random.ts';
import { kit, restretch } from './kit.ts';
import { float, floor, hash, materialEmissive, positionLocal, step } from '../rendering/tsl.ts';
import { box, FONT, tint } from './shapes.ts';
import { kindAt, kindsOf } from './trees.ts';
import { bake, moves } from './bake.ts';
import { bakeTreeShade, Forest, type ShadeMap, type TreeSpot } from './Forest.ts';

/** A bilingual trail board. */
export function signTexture(jp: string, en: string, bg: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 300;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 512, 300);
  g.fillStyle = bg;
  g.fillRect(14, 14, 484, 272);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const fit = (text: string, size: number, weight: number, y: number) => {
    do g.font = `${weight} ${size}px ${FONT}`;
    while (g.measureText(text).width > 450 && (size -= 4) > 16);
    g.fillText(text, 256, y);
  };
  fit(jp, 118, 700, 120);
  fit(en, 54, 600, 228);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** A bamboo pole with red and yellow stripes. */
function poleGeometry(): THREE.BufferGeometry {
  const model = kit('boundary_pole');
  if (model) return model.geometry.scale(1.5, 1, 1.5);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 7; i++) {
    parts.push(tint(new THREE.CylinderGeometry(0.035, 0.035, 0.36, 6, 1, true).translate(0, 0.18 + i * 0.36, 0), i % 2 ? '#e8462f' : '#f3d36a'));
    parts.push(tint(new THREE.CylinderGeometry(0.046, 0.046, 0.03, 6).translate(0, 0.36 + i * 0.36, 0), '#7f6a35'));
  }
  return mergeGeometries(parts);
}

/** Panes that glow at night, though not in every room. */
function windows(): THREE.MeshLambertNodeMaterial {
  const m = new THREE.MeshLambertNodeMaterial({ vertexColors: true, emissive: '#ffb765', emissiveIntensity: 0 });
  const room = floor(positionLocal.x.div(2.6)).add(floor(positionLocal.y.div(3.1)).mul(41)).add(200);
  m.emissiveNode = materialEmissive.mul(step(0.42, hash(room)).mul(hash(room.add(7)).mul(0.7).add(0.45)).add(float(0.03)));
  return m;
}

type Carrier = 'chair' | 'cabin' | 'drag';

export class Props {
  readonly group = new THREE.Group();
  private readonly moving: { kind: Carrier; count: number; path: { at: (s: number) => THREE.Vector3; length: number }; spacing: number; speed: number; drop: number }[] = [];
  readonly forest: Forest;
  /** Chairs and cabins of all those lifts, one mesh for each kind. */
  private readonly carriers: { mesh: THREE.InstancedMesh; kind: Carrier }[] = [];
  private gateMeshes: THREE.Group[] = [];
  private readonly solid = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  private readonly panes = windows();
  private readonly disposables: { dispose(): void }[] = [this.solid, this.panes];
  private readonly tmp = new THREE.Matrix4();

  /** Forest, poles and signs of a whole resort, which come and go with the viewer. */
  private readonly woods: OpenForest | null = null;
  private readonly open: OpenProps | null = null;
  /** Shadows of the trees. */
  readonly shade: ShadeMap;

  constructor(private readonly m: Mountain, private readonly renderer: THREE.WebGPURenderer, sun: THREE.Vector3) {
    if (m.network) {
      const hotel = this.hotelSpot();
      this.woods = new OpenForest(m, sun, renderer, hotel && { ...hotel, r: 62 });
      this.forest = this.woods.forest;
      this.shade = this.woods.shade;
      const pole = poleGeometry();
      this.disposables.push(pole);
      this.open = new OpenProps(m, this.solid, pole);
    } else {
      const spots = this.trees();
      this.forest = new Forest(kindsOf(m.biome), spots.length, m.course.lighting.snowfall ? 1100 : 2000, renderer);
      this.forest.plant('all', spots);
      this.forest.commit();
      this.shade = bakeTreeShade(spots, m.field, sun);
      this.poles();
      this.signs();
    }
    this.group.add(this.forest.group);
    // The lifts the player rides are drawn by LiftScenery.
    for (const l of m.lifts) if (!m.route.some((r) => r.lift === l)) this.lift(l.type, l.points);
    for (const kind of ['chair', 'cabin', 'drag'] as const) {
      const count = this.moving.reduce((n, l) => n + (l.kind === kind ? l.count : 0), 0);
      if (!count) continue;
      const geo = kind === 'cabin'
        ? kit('gondola_cabin')?.geometry ?? mergeGeometries([box(1.9, 1.9, 2.3, 0, -3.4, 0, '#c8352b'), box(1.94, 0.85, 1.9, 0, -3.1, 0, '#23303d'), box(1.5, 0.85, 2.34, 0, -3.1, 0, '#23303d'), box(1.98, 0.16, 2.4, 0, -2.38, 0, '#f2f5f8'), box(0.09, 2.4, 0.09, 0, -1.2, 0, '#444d57')])
        : kind === 'drag' ? mergeGeometries([box(0.05, 2.5, 0.05, 0, -1.25, 0, '#59656f'), box(0.9, 0.07, 0.07, 0, -2.5, 0, '#2d3a48')])
        : mergeGeometries([box(2.3, 0.1, 0.55, 0, -2.9, 0, '#2d3a48'), box(2.3, 0.6, 0.08, 0, -2.55, -0.28, '#2d3a48'), box(0.07, 2.7, 0.07, 0, -1.3, -0.28, '#59656f')]);
      this.disposables.push(geo);
      const mesh = moves(new THREE.InstancedMesh(geo, this.solid, count));
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.carriers.push({ mesh, kind });
    }
    if (m.course.region === 'akakura-kanko' && m.projection) this.hotel();
    const lodge = this.lodgeSpot();
    if (lodge) this.house('alpine_lodge', lodge);
    this.disposables.push(...bake(this.group, this.solid));
    if (this.open) this.group.add(this.open.group);
  }

  set lite(on: boolean) { if (this.woods) this.woods.lite = on; else this.forest.lite = on; }

  private h(x: number, z: number): number { return this.m.field.getHeightAt(x, z); }

  hotelSpot(): { x: number; z: number } | null {
    return this.m.course.region === 'akakura-kanko' && this.m.projection ? this.m.projection.toLocal(36.88632, 138.16407) : null;
  }

  private trees(): TreeSpot[] {
    const { m } = this;
    const rnd = random(m.course.id.length * 7919 + 17);
    const lodge = this.lodgeSpot();
    const hotel = this.hotelSpot();
    const liftClear = (x: number, z: number) => m.lifts.every((l) => {
      for (let i = 1; i < l.points.length; i++) {
        const a = l.points[i - 1];
        const b = l.points[i];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(x - a.x - dx * t, z - a.z - dz * t) < 8) return false;
      }
      return true;
    });
    const spots: TreeSpot[] = [];
    const place = (x: number, z: number) => {
      if (!m.field.contains(x, z, 15) || m.atStation(x, z, 7) || m.onOtherPiste(x, z, 2) || !liftClear(x, z)) return;
      if (hotel && Math.hypot(x - hotel.x, z - hotel.z) < 62) return;
      if (lodge && Math.hypot(x - lodge.x, z - lodge.z) < 17) return;
      const y = this.h(x, z);
      if (y > 1720) return; // above the treeline
      const width = 0.6 + rnd() * 0.75;
      spots.push({ x, y: y - 0.25, z, turn: rnd() * 6.28, width, height: width * (0.9 + rnd() * 0.35), kind: kindAt(m.biome, y, m.offPisteDistance(x, z) - m.course.powderWidth, rnd), tone: rnd() });
    };
    // Dense forest beside the run, thinning with distance.
    const step = 5;
    for (let s = -40; s < m.spline.length + 80; s += step) {
      const p = m.spline.at(Math.min(m.spline.length, Math.max(0, s)));
      const clear = m.spline.widthAt(Math.max(0, s)) + 2 + m.course.powderWidth;
      const over = s < 0 ? s : Math.max(0, s - m.spline.length);
      for (const side of [-1, 1]) {
        for (let d = 0; d < 170; d += 7 + d * 0.05) {
          if (rnd() < 0.36) continue;
          const lat = side * (clear + d + rnd() * 6);
          const along = over + (rnd() - 0.5) * step;
          const x = p.x + p.tx * along - p.tz * lat;
          const z = p.z + p.tz * along + p.tx * lat;
          if (m.offPisteDistance(x, z) > 1 + m.course.powderWidth) place(x, z);
        }
      }
    }
    // Sparse cover across the rest of the hill.
    const area = (m.field.maxX - m.field.minX) * (m.field.maxZ - m.field.minZ);
    for (let i = 0; i < Math.min(9000, area / 900); i++) {
      const x = m.field.minX + rnd() * (m.field.maxX - m.field.minX);
      const z = m.field.minZ + rnd() * (m.field.maxZ - m.field.minZ);
      const off = m.offPisteDistance(x, z);
      if (off > 165 && off < 1100) place(x, z);
    }
    return spots;
  }

  /** Striped bamboo boundary poles down both sides. */
  private poles(): void {
    const { spline } = this.m;
    const geo = poleGeometry();
    this.disposables.push(geo);
    const n = Math.floor(spline.length / 14);
    const mesh = moves(new THREE.InstancedMesh(geo, this.solid, n * 2));
    for (let i = 0; i < n; i++) {
      for (const side of [0, 1]) {
        const p = spline.at(i * 14 + 6, (side ? 1 : -1) * (spline.widthAt(i * 14 + 6) + 0.4));
        // No poles in the middle of a lift station.
        if (this.m.atStation(p.x, p.z, 1)) { mesh.setMatrixAt(i * 2 + side, this.tmp.makeScale(0, 0, 0)); continue; }
        mesh.setMatrixAt(i * 2 + side, this.tmp.makeRotationZ(((i * 37) % 7 - 3) * 0.02).setPosition(p.x, this.h(p.x, p.z) - 0.1, p.z));
      }
    }
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private sign(s: number, side: number, jp: string, en: string, bg: string): void {
    const tex = signTexture(jp, en, bg);
    const { spline } = this.m;
    const p = spline.at(s, side * (spline.widthAt(s) + 1.8));
    const group = new THREE.Group();
    const panel = new THREE.PlaneGeometry(2.6, 1.52);
    const model = kit('trail_signpost');
    const mat = new THREE.MeshLambertMaterial({ map: tex });
    const front = new THREE.Mesh(panel, mat);
    front.position.set(0, model ? 2.53 : 2.5, model ? 0.076 : 0.06);
    const frame = new THREE.Mesh(model ? model.geometry.scale(1.38, 1.37, 1.37) : mergeGeometries([
      box(2.72, 1.64, 0.06, 0, 2.5, 0, '#6d5a45'), box(0.1, 3.4, 0.1, -1.05, 1.5, -0.06, '#6d5a45'), box(0.1, 3.4, 0.1, 1.05, 1.5, -0.06, '#6d5a45'),
      box(2.8, 0.14, 0.24, 0, 3.38, 0, '#f4f8fb'),
    ]), this.solid);
    frame.castShadow = true;
    group.add(front, frame);
    group.position.set(p.x, this.h(p.x, p.z) - 0.2, p.z);
    group.rotation.y = Math.atan2(-p.tx, -p.tz) + side * 0.35; // face uphill, toed in to the run
    this.disposables.push(tex, panel, mat, frame.geometry);
    this.group.add(group);
  }

  private signs(): void {
    const { course, spline, field, runStart, runEnd } = this.m;
    const grade = GRADE_LABEL[course.grade];
    this.sign(runStart + 32, 1, grade.jp, grade.en, grade.color);
    this.sign(spline.length * 0.52, -1, grade.jp, grade.en, grade.color);
    // A speed warning above each marked steepening.
    let last = -400;
    for (let s = runStart + 80; s < runEnd - 120; s += 20) {
      const drop = (a: number, b: number) => {
        const p = spline.at(a);
        const q = spline.at(b);
        return (field.getHeightAt(p.x, p.z) - field.getHeightAt(q.x, q.z)) / (b - a);
      };
      if (s - last > 380 && drop(s, s + 80) > drop(s - 60, s) + 0.05) {
        this.sign(s, 1, 'スピード注意', 'SLOW DOWN', '#d98a00');
        last = s;
      }
    }
    this.sign(runEnd - 60, -1, 'ゴール', 'FINISH', '#1c5f9e');
  }

  private lift(type: string, line: { x: number; z: number }[]): void {
    const { m } = this;
    const gondola = type === 'gondola' || type === 'ropeway';
    const drag = type === 'drag_lift';
    const height = gondola ? 14 : drag ? 5 : 9;
    // Drop crowded survey points so towers stay plausibly spaced.
    const pts = line.filter((p, i) => {
      if (i === 0 || i === line.length - 1) return true;
      const prev = line[i - 1];
      return Math.hypot(p.x - prev.x, p.z - prev.z) > 28;
    });
    const tops = pts.map((p, i) => new THREE.Vector3(p.x, this.h(p.x, p.z) + (i === 0 || i === pts.length - 1 ? (drag ? 4 : 5) : height), p.z));
    // Lift the cable where convex terrain would push it into the snow.
    const samples: THREE.Vector3[] = [];
    for (let i = 1; i < tops.length; i++) {
      const a = tops[i - 1];
      const b = tops[i];
      const n = Math.max(2, Math.ceil(a.distanceTo(b) / 12));
      for (let k = i === 1 ? 0 : 1; k <= n; k++) {
        const t = k / n;
        const p = a.clone().lerp(b, t);
        p.y = Math.max(p.y - 4 * t * (1 - t) * a.distanceTo(b) * 0.018, this.h(p.x, p.z) + (drag ? 3.6 : 4.5));
        samples.push(p);
      }
    }
    const cum = [0];
    for (let i = 1; i < samples.length; i++) cum.push(cum[i - 1] + samples[i].distanceTo(samples[i - 1]));
    const length = cum[cum.length - 1];
    if (length < 60) return;
    const dir = tops[tops.length - 1].clone().sub(tops[0]).setY(0).normalize();
    const right = new THREE.Vector3(-dir.z, 0, dir.x);
    const gauge = gondola ? 2.6 : drag ? 1.2 : 2.1;

    const lineMat = wire('#66727f');
    this.disposables.push(lineMat);
    for (const side of [-1, 1]) {
      const g = new THREE.BufferGeometry().setFromPoints(samples.map((p) => p.clone().addScaledVector(right, side * gauge)));
      this.disposables.push(g);
      this.group.add(new THREE.Line(g, lineMat));
    }
    const steel = gondola ? '#8d99a6' : '#6f7d8a';
    const towerGeo = mergeGeometries([
      tint(new THREE.CylinderGeometry(0.32, 0.5, 1, 8).translate(0, 0.5, 0), steel),
    ]);
    const armGeo = mergeGeometries([box(gauge * 2 + 1, 0.35, 0.4, 0, 0, 0, steel), box(0.5, 0.3, 1.8, -gauge, 0.1, 0, '#3b4652'), box(0.5, 0.3, 1.8, gauge, 0.1, 0, '#3b4652')]);
    this.disposables.push(towerGeo, armGeo);
    const { halfWidth, length: runLength } = m.spline;
    const q = { s: 0, d: 0, tx: 0, tz: 0 };
    const stand = tops.filter((t) => {
      m.spline.nearest(t.x, t.z, q);
      if (m.network) return m.spline.beyond(q) > -1.5;
      return !(Math.abs(q.d) < halfWidth - 2 && q.s > 2 && q.s < runLength - 2); // never plant steel mid-run
    });
    const towers = new THREE.InstancedMesh(towerGeo, this.solid, stand.length);
    const arms = new THREE.InstancedMesh(armGeo, this.solid, stand.length);
    const yaw = Math.atan2(dir.x, dir.z);
    stand.forEach((t, i) => {
      const ground = this.h(t.x, t.z) - 1;
      towers.setMatrixAt(i, this.tmp.makeScale(1, t.y - ground, 1).setPosition(t.x, ground, t.z));
      arms.setMatrixAt(i, this.tmp.makeRotationY(yaw).setPosition(t.x, t.y - 0.2, t.z));
    });
    towers.castShadow = arms.castShadow = true;
    this.group.add(towers, arms);

    const spacing = gondola ? 95 : drag ? 24 : 32;
    const perSide = Math.floor(length / spacing);
    if (!perSide) return;
    let cursor = 1;
    const at = (s: number) => {
      const back = s > length;
      const u = back ? 2 * length - s : s;
      if (cum[cursor - 1] > u || cum[cursor] < u) {
        cursor = 1;
        while (cursor < cum.length - 1 && cum[cursor] < u) cursor++;
      }
      const t = (u - cum[cursor - 1]) / (cum[cursor] - cum[cursor - 1] || 1);
      return samples[cursor - 1].clone().lerp(samples[cursor], t).addScaledVector(right, back ? -gauge : gauge);
    };
    this.moving.push({ kind: gondola ? 'cabin' : drag ? 'drag' : 'chair', count: perSide * 2, path: { at, length: length * 2 }, spacing: (length * 2) / (perSide * 2), speed: gondola ? 5 : drag ? 2.6 : 3.2, drop: yaw });
  }

  /** The red-roofed hotel, a simplified original massing at its surveyed position beside Hotel Main. */
  private hotel(): void {
    const at = this.hotelSpot()!;
    if (kit('akakan_hotel')) { this.house('akakan_hotel', at); return; }
    const parts: THREE.BufferGeometry[] = [];
    const roof = (w: number, d: number, h: number, x: number, y: number, z: number) => {
      const shape = new THREE.Shape([new THREE.Vector2(-d / 2, 0), new THREE.Vector2(d / 2, 0), new THREE.Vector2(0, h)]);
      const g = new THREE.ExtrudeGeometry(shape, { depth: w, bevelEnabled: false }).rotateY(Math.PI / 2).translate(x - w / 2, y, z);
      parts.push(tint(g, '#b3271e'));
    };
    const wing = (w: number, d: number, floors: number, x: number, z: number) => {
      const h = floors * 3.3;
      parts.push(box(w, h + 10, d, x, h / 2 - 5, z, '#efe6d6'));
      parts.push(box(w + 0.3, 0.5, d + 0.3, x, 1.2, z, '#8a6b50'));
      for (let f = 0; f < floors; f++) {
        for (let i = 0; i < Math.floor(w / 3.2); i++) {
          const wx = x - w / 2 + 1.9 + i * 3.2;
          for (const s of [-1, 1]) parts.push(box(1.5, 1.6, 0.12, wx, 2 + f * 3.3, z + s * (d / 2 + 0.04), '#31465c'));
        }
      }
      roof(w + 2, d + 2.4, d * 0.42, x, h, z);
      parts.push(box(w * 0.96, 0.25, 1, x, h + d * 0.42 - 0.15, z, '#f5f8fb'));
    };
    wing(46, 13, 4, 0, 0);
    wing(16, 17, 5, -4, 0);
    wing(20, 12, 3, 32, 3);
    parts.push(box(3.2, 8, 3.2, -4, 24, 0, '#efe6d6'));
    parts.push(tint(new THREE.ConeGeometry(3.4, 4.5, 4).rotateY(Math.PI / 4).translate(-4, 30.2, 0), '#b3271e'));
    const geo = mergeGeometries(parts);
    this.disposables.push(geo);
    const mesh = new THREE.Mesh(geo, this.solid);
    mesh.position.set(at.x, this.h(at.x, at.z) + 0.5, at.z);
    mesh.castShadow = true;
    this.group.add(mesh);
  }

  /** A building that stands on the slope with its front to the run, its windows a thing of their own so that they can light up. */
  private house(name: 'akakan_hotel' | 'alpine_lodge', at: { x: number; z: number }): void {
    const walls = kit(name);
    const panes = kit(name, 'windows');
    if (!walls) return;
    const q = { s: 0, d: 0, tx: 0, tz: 0 };
    this.m.spline.nearest(at.x, at.z, q);
    const run = this.m.spline.at(q.s);
    const turn = Math.atan2(run.x - at.x, run.z - at.z);
    walls.geometry.computeBoundingBox();
    const { min, max } = walls.geometry.boundingBox!;
    // Stand clear of the uphill side, and carry the foundations down to the lowest corner.
    const ground = [[min.x, min.z], [min.x, max.z], [max.x, min.z], [max.x, max.z], [0, max.z], [0, 0]].map(([x, z]) => this.h(at.x + x * Math.cos(turn) + z * Math.sin(turn), at.z - x * Math.sin(turn) + z * Math.cos(turn)));
    const y = name === 'alpine_lodge' ? Math.max(...ground) + 0.2 : this.h(at.x, at.z) + 0.5;
    restretch(walls.geometry, (v) => (v < min.y + 0.05 ? Math.min(v, Math.min(...ground) - y - 1) : v));
    const home = new THREE.Group();
    home.position.set(at.x, y, at.z);
    home.rotation.y = turn;
    this.disposables.push(walls.geometry);
    home.add(new THREE.Mesh(walls.geometry, this.solid));
    if (panes) { this.disposables.push(panes.geometry); home.add(new THREE.Mesh(panes.geometry, this.panes)); }
    home.traverse((o) => { o.castShadow = true; });
    this.group.add(home);
  }

  /** Lamps behind the windows, 0 by day to 1 at night. */
  glow(power: number): void { this.panes.emissiveIntensity = power * 1.6; }

  /** Level ground beside the end of a slope that has no building of its own. */
  private lodgeSpot(): { x: number; z: number } | null {
    const { m } = this;
    if (m.network || this.hotelSpot() || !kit('alpine_lodge')) return null;
    let best: { x: number; z: number } | null = null;
    let least = Infinity;
    for (let s = m.runEnd - 240; s <= m.runEnd; s += 15) for (const side of [-1, 1]) {
      const p = m.spline.at(s, side * (m.spline.widthAt(s) + 17));
      if (!m.field.contains(p.x, p.z, 30) || m.atStation(p.x, p.z, 16)) continue;
      const hs = [[-9, 0], [9, 0], [0, -9], [0, 9]].map(([x, z]) => this.h(p.x + x, p.z + z));
      const steep = Math.max(...hs) - Math.min(...hs);
      if (steep < least) { least = steep; best = { x: p.x, z: p.z }; }
    }
    return least < 4.5 ? best : null;
  }

  setGates(gates: Gate[]): void {
    for (const g of this.gateMeshes) {
      this.group.remove(g);
      g.traverse((o) => {
        if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
      });
    }
    this.gateMeshes = gates.map((gate) => {
      const group = new THREE.Group();
      const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
      const pole = new THREE.CylinderGeometry(0.03, 0.03, 1.9, 6).translate(0, 0.9, 0);
      const inner = new THREE.Mesh(pole, mat);
      const outer = new THREE.Mesh(pole.clone(), mat);
      outer.position.x = 1.1;
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.06, 0.62).translate(0.55, 1.35, 0), mat);
      group.add(inner, outer, flag);
      group.position.set(gate.x, this.h(gate.x, gate.z), gate.z);
      group.rotation.y = Math.atan2(-gate.tx, -gate.tz) + (gate.lateral > 0 ? 0 : Math.PI);
      group.traverse((o) => { o.castShadow = true; });
      this.group.add(group);
      return group;
    });
    this.updateGates(gates);
  }

  updateGates(gates: Gate[]): void {
    const color = { next: '#ff4a1c', pending: '#2d6fd2', hit: '#23a35a', missed: '#8b949e' };
    gates.forEach((g, i) => ((this.gateMeshes[i].children[0] as THREE.Mesh).material as THREE.MeshLambertMaterial).color.set(color[g.status]));
  }

  update(time: number, camera: THREE.Vector3): void {
    for (const { mesh, kind } of this.carriers) {
      let k = 0;
      for (const l of this.moving) {
        if (l.kind !== kind) continue;
        for (let i = 0; i < l.count; i++) mesh.setMatrixAt(k++, this.tmp.makeRotationY(l.drop).setPosition(l.path.at((i * l.spacing + time * l.speed) % l.path.length)));
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (this.woods) this.woods.update(this.renderer, camera); else this.forest.update(camera);
    this.open?.update(camera);
  }

  dispose(): void {
    this.setGates([]);
    if (this.woods) this.woods.dispose(); else this.forest.dispose();
    this.open?.dispose();
    this.group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
    for (const d of this.disposables) d.dispose();
  }
}
