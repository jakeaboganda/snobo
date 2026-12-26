/** Turns a resort's catalog entry into rideable terrain: runs, lifts, and the short paths that join them. */
import { hyp } from '../math/exact.ts';
import type { EnuProjection } from '../geo/projection.ts';
import { Station, type Lift } from '../resort/stations.ts';
import type { Difficulty, LiftRecord, ResortArea } from '../resorts/types.ts';
import type { DemTerrainField, HeightGrid } from './DemTerrainField.ts';
import { PATH, PisteNetwork, type Piece, type PieceSpec } from './PisteNetwork.ts';

export const LEVELS: readonly Difficulty[] = ['novice', 'easy', 'intermediate', 'advanced', 'expert', 'freeride'];

/** Where somebody getting off a lift goes. */
export interface Exit {
  /** Another lift that starts right there, or -1 to strap in. */
  next: number;
  /** Distance coordinate at which they set off down the hill. */
  s: number;
}

export interface PlannedLift { lift: Lift; base: Station; top: Station; record: LiftRecord }
export interface Point { x: number; z: number }
export interface OpenPlan { network: PisteNetwork; lifts: PlannedLift[]; exits: Exit[]; /** All lifts, for drawing. */ all: Lift[] }

/** The way into a lift's corral. */
export const corralAt = (base: Station): Point => base.at(-10, 6.5);

function thin(line: Point[], least: number): Point[] {
  const out = [line[0]];
  for (let i = 1; i < line.length - 1; i++) if (hyp(line[i].x - out[out.length - 1].x, line[i].z - out[out.length - 1].z) >= least) out.push(line[i]);
  const end = line[line.length - 1];
  if (out.length > 1 && hyp(end.x - out[out.length - 1].x, end.z - out[out.length - 1].z) < least) out.pop();
  out.push(end);
  return out;
}

export function planResort(area: ResortArea, field: DemTerrainField, proj: EnuProjection): OpenPlan {
  const local = (l: readonly (readonly [number, number])[]) => l.map(([lat, lon]) => proj.toLocal(lat, lon));
  const h = (p: Point) => field.getHeightAt(p.x, p.z);
  const inside = (l: Point[]) => l.every((p) => field.contains(p.x, p.z, 25));
  const runs: PieceSpec[] = [];
  for (const r of area.runs) {
    const line = local(r.polylineLatLon);
    if (!inside(line)) continue;
    runs.push({ id: r.id, line: thin(line, 9), half: r.estimatedWidthM / 2, level: LEVELS.indexOf(r.difficulty), snow: r.grooming === 'mogul' ? 1 : r.grooming === 'backcountry' ? 2 : 0, link: false, run: r });
  }
  if (!runs.length) throw new Error('This resort has no runs inside its height data');

  // A first network, to see what lies near the ends of runs and lifts.
  const draft = new PisteNetwork(runs, field);
  const box = { s: 0, d: 0, tx: 0, tz: 0 };
  const all: Lift[] = [];
  const lifts: PlannedLift[] = [];
  const joins: { spec: PieceSpec; to: { run: number; x: number; z: number } | null; from: number; lift: number }[] = [];
  const exits: Exit[] = [];

  for (const record of area.lifts) {
    const pts = local([record.polylineLatLon[0], ...record.towerCoords, record.polylineLatLon[record.polylineLatLon.length - 1]]);
    if (!inside(pts)) continue;
    const lift: Lift = { id: record.id, name: record.nameJa || record.nameEn || (record.liftType === 'gondola' ? 'ゴンドラ' : 'リフト'), type: record.liftType, points: pts };
    all.push(lift);
    const a = pts[0];
    const b = pts[pts.length - 1];
    const span = hyp(b.x - a.x, b.z - a.z);
    if (record.liftType === 'drag_lift' || span < 120 || h(b) - h(a) < 8) continue;
    const ux = (b.x - a.x) / span;
    const uz = (b.z - a.z) / span;
    // Best way down from the top: close, properly downhill, and with most of a run still ahead.
    let best: { score: number; p: Piece; i: number; side: number } | null = null;
    for (const p of draft.pieces) {
      for (let i = p.lo; i <= p.hi - 60; i += 4) {
        const x = draft.xs[i];
        const z = draft.zs[i];
        if (Math.abs(x - b.x) > 190 || Math.abs(z - b.z) > 190) continue;
        const r = -(x - b.x) * uz + (z - b.z) * ux;
        const side = r >= 0 ? 1 : -1;
        const bench = { x: b.x + ux * 14 - uz * side * 10, z: b.z + uz * 14 + ux * side * 10 };
        const d = hyp(x - bench.x, z - bench.z);
        if (d < 32 || d > 180) continue;
        const drop = h(b) - h({ x, z });
        if (drop < d * 0.03) continue;
        const facing = ((x - bench.x) * draft.tx[i] + (z - bench.z) * draft.tz[i]) / d;
        const score = d + Math.min(70, (i - p.lo) * 0.2) + (facing < 0 ? 60 : (1 - facing) * 20) + Math.max(0, drop / d - 0.45) * 200;
        if (!best || score < best.score) best = { score, p, i, side };
      }
    }
    const plan = { lift, record, base: new Station('base', a.x, a.z, ux, uz, 0), top: new Station('top', b.x, b.z, ux, uz, best?.side ?? 1) };
    if (best) {
      const { top } = plan;
      const side = best.side;
      const goal = { x: draft.xs[best.i], z: draft.zs[best.i] };
      const g = top.local(goal.x, goal.z);
      // Most runs leave back under the line, so the path first swings round the station.
      const line = [top.bench, ...(g.a < -8 ? [top.at(2, side * 15)] : []), ...(g.a < -45 ? [top.at(-22, side * Math.max(15, Math.min(28, Math.abs(g.r))))] : []), goal];
      joins.push({ spec: { id: `out-${record.id}`, line, half: PATH, level: best.p.level, snow: 0, link: true, run: null }, to: { run: draft.pieces.indexOf(best.p), ...goal }, from: -1, lift: lifts.length });
      exits.push({ next: -1, s: 0 });
    } else {
      // No path: start on the nearest run, if one is close.
      const q = draft.nearest(b.x, b.z, box);
      if (Math.abs(q.d) > 220) continue;
      exits.push({ next: -1, s: q.s });
    }
    lifts.push(plan);
  }

  // From the end of each run to the nearest lift below it.
  draft.pieces.forEach((p, k) => {
    const e = { x: draft.xs[p.hi], z: draft.zs[p.hi] };
    if (carryOn(draft, p, e)) return;
    let best: { d: number; at: PlannedLift; to: Point } | null = null;
    for (const l of lifts) {
      const to = corralAt(l.base);
      const d = hyp(to.x - e.x, to.z - e.z);
      if (d < 200 && (!best || d < best.d) && h(e) - h(to) > d * 0.015) best = { d, at: l, to };
    }
    if (!best || best.d < 26) return;
    const { base } = best.at;
    const g = base.local(e.x, e.z);
    const line = [e, ...(g.a > 45 ? [base.at(30, 18)] : []), ...(g.a > 12 ? [base.at(4, 16)] : []), base.at(-14, 9)];
    joins.push({ spec: { id: `in-${p.id}`, line: line.filter((q, i) => !i || hyp(q.x - line[i - 1].x, q.z - line[i - 1].z) > 6), half: PATH, level: p.level, snow: 0, link: true, run: null }, to: null, from: k, lift: -1 });
  });

  const network = new PisteNetwork([...runs, ...joins.map((j) => j.spec)], field);
  const q = { s: 0, d: 0, tx: 0, tz: 0 };
  joins.forEach((j, k) => {
    const piece = network.pieces[runs.length + k];
    if (j.to) piece.next = network.nearestOn(network.pieces[j.to.run], j.to.x, j.to.z, q).s;
    if (j.from >= 0) network.pieces[j.from].next = piece.s0 + 1;
    if (j.lift >= 0) exits[j.lift].s = piece.s0 + 1;
  });
  network.pieces.slice(0, runs.length).forEach((p) => {
    if (p.next < 0) p.next = carryOn(network, p, { x: network.xs[p.hi], z: network.zs[p.hi] })?.s ?? -1;
  });
  // Places found on the draft keep their place within the run.
  exits.forEach((e, k) => { if (!joins.some((j) => j.lift === k)) { const p = draft.pieceAt(e.s); e.s = network.pieces[draft.pieces.indexOf(p)].s0 + e.s - p.s0; } });
  // A lift with nothing but another lift beside its top leads straight on to that one.
  exits.forEach((e, k) => {
    if (joins.some((j) => j.lift === k)) return;
    const { top } = lifts[k];
    const on = lifts.findIndex((l, i) => i !== k && hyp(l.base.x - top.x, l.base.z - top.z) < 110);
    if (on >= 0) e.next = on;
  });
  return { network, lifts, exits, all };
}

/** The run that takes over where this one ends. */
function carryOn(net: PisteNetwork, p: Piece, e: Point): { s: number } | null {
  let best: { s: number } | null = null;
  let near = Infinity;
  for (const o of net.pieces) {
    if (o === p || o.link) continue;
    for (let i = o.lo; i <= o.hi - 40; i += 2) {
      const d = hyp(net.xs[i] - e.x, net.zs[i] - e.z);
      if (d < near && d < o.half + 12) { near = d; best = { s: i * 2 }; }
    }
  }
  return best;
}

/** Give every connecting path one even slope that never climbs, blended into the hill at its sides. */
export function gradePaths(grid: HeightGrid, net: PisteNetwork, read: (x: number, z: number) => number): HeightGrid {
  const data = new Float32Array(grid.data);
  const { width: w, height: h, cellSize, originX, originZ } = grid;
  const q = { s: 0, d: 0, tx: 0, tz: 0 };
  const ease = (t: number) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };
  for (const p of net.pieces) {
    if (!p.link) continue;
    const s0 = p.s0 + 4;
    const s1 = p.s1 - 2;
    const L = s1 - s0;
    if (L < 12) continue;
    const at = (s: number) => { const c = net.at(s); return read(c.x, c.z); };
    const y0 = at(s0);
    const y1 = Math.min(y0 - 0.3, at(s1));
    // Steep enough at both ends to meet the snow there, but within what keeps the whole curve going down.
    const most = -3 * (y0 - y1);
    const m0 = Math.max(most, Math.min(0, (at(s0 + 4) - at(s0 - 4)) / 8) * L);
    const m1 = Math.max(most, Math.min(0, (at(s1 + 2) - at(s1 - 8)) / 10) * L);
    const done = new Set<number>();
    for (let i = p.lo; i <= p.hi; i += 2) {
      const ci = Math.round((net.xs[i] - originX) / cellSize);
      const cj = Math.round((net.zs[i] - originZ) / cellSize);
      const n = Math.ceil(24 / cellSize);
      for (let j = Math.max(0, cj - n); j <= Math.min(h - 1, cj + n); j++) {
        for (let c = Math.max(0, ci - n); c <= Math.min(w - 1, ci + n); c++) {
          const k = j * w + c;
          if (done.has(k)) continue;
          done.add(k);
          net.nearestOn(p, originX + c * cellSize, originZ + j * cellSize, q);
          const t = Math.min(1, Math.max(0, (q.s - s0) / L));
          const blend = (1 - ease((Math.abs(q.d) - PATH) / 14)) * ease((q.s - p.s0) / 8) * ease((p.s1 - q.s) / 8);
          if (blend <= 0) continue;
          const t2 = t * t;
          const t3 = t2 * t;
          const y = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * y1 + (t3 - t2) * m1;
          data[k] += (y - data[k]) * blend;
        }
      }
    }
  }
  return { ...grid, data };
}

/** Lift stations by 64 m square, so that a lookup never walks through all of them. */
export class StationMap {
  static readonly CELL = 64;
  /** Nothing about a station matters further away than this. */
  static readonly REACH = 46;
  readonly start: Int32Array;
  readonly list: Int32Array;
  constructor(stations: readonly Station[], readonly x0: number, readonly z0: number, readonly w: number, readonly h: number) {
    const lists: number[][] = Array.from({ length: w * h }, () => []);
    const C = StationMap.CELL;
    const R = StationMap.REACH;
    stations.forEach((s, k) => {
      for (let j = Math.max(0, Math.floor((s.z - R - z0) / C)); j <= Math.min(h - 1, Math.floor((s.z + R - z0) / C)); j++) {
        for (let i = Math.max(0, Math.floor((s.x - R - x0) / C)); i <= Math.min(w - 1, Math.floor((s.x + R - x0) / C)); i++) lists[j * w + i].push(k);
      }
    });
    this.start = new Int32Array(w * h + 1);
    lists.forEach((l, i) => { this.start[i + 1] = this.start[i] + l.length; });
    this.list = Int32Array.from(lists.flat());
  }
  cell(x: number, z: number): number {
    const i = Math.min(this.w - 1, Math.max(0, Math.floor((x - this.x0) / StationMap.CELL)));
    const j = Math.min(this.h - 1, Math.max(0, Math.floor((z - this.z0) / StationMap.CELL)));
    return j * this.w + i;
  }
}

