import { runName } from '../resorts/course.ts';
import type { LatLonPair, LiftRecord, ResortArea, RunRecord } from '../resorts/types.ts';
import { COLOR_OF, type SignColor } from '../terrain/junctions.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import { h } from './dom.ts';

const NS = 'http://www.w3.org/2000/svg';
export const MAP_COLOR: Record<SignColor, string> = { green: '#2fc277', red: '#ff5146', black: '#0b0e13' };
/** What a click on the map means. */
export interface Pick { run?: string; lift?: string }

const W = 560;
const H = 330;

/** The mountain from above: runs in their colours, lifts dashed. Everything on it can be clicked. */
export class TrailMap {
  readonly root = h('div.trail-map');
  private readonly shade = h('canvas', { width: W, height: H });
  private readonly svg = document.createElementNS(NS, 'svg');
  private readonly label = h('p.map-label');
  private readonly marks = new Map<string, SVGElement>();
  private area: ResortArea | null = null;
  private to: (p: LatLonPair) => [number, number] = () => [0, 0];
  private back: (x: number, y: number) => LatLonPair = () => [0, 0];
  private shaded: Mountain | null = null;

  constructor(private readonly pick: (p: Pick) => void) {
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.svg.setAttribute('role', 'group');
    this.svg.setAttribute('aria-label', 'Trail map');
    this.root.append(this.shade, this.svg, this.label);
  }

  show(area: ResortArea): void {
    if (area === this.area) return;
    this.area = area;
    this.shaded = null;
    this.shade.getContext('2d')!.clearRect(0, 0, W, H);
    const all = [...area.runs.flatMap((r) => r.polylineLatLon), ...area.lifts.flatMap((l) => l.polylineLatLon)];
    const lat = all.map((p) => p[0]);
    const lon = all.map((p) => p[1]);
    const [s, n, w, e] = [Math.min(...lat), Math.max(...lat), Math.min(...lon), Math.max(...lon)];
    const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
    const scale = Math.min((W - 36) / ((e - w) * k || 1e-6), (H - 36) / (n - s || 1e-6));
    const x0 = W / 2 - ((w + e) / 2) * k * scale;
    const y0 = H / 2 + ((s + n) / 2) * scale;
    this.to = ([a, b]) => [x0 + b * k * scale, y0 - a * scale];
    this.back = (x, y) => [(y0 - y) / scale, (x - x0) / (k * scale)];
    this.marks.clear();
    this.svg.replaceChildren();
    const line = (id: string, pts: readonly LatLonPair[], cls: string, name: string, on: () => void, color?: string) => {
      const d = `M${pts.map((p) => this.to(p).map((v) => v.toFixed(1)).join(' ')).join('L')}`;
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', cls);
      if (color) g.setAttribute('style', `--c:${color}`);
      for (const c of ['hit', 'halo', 'line']) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', c); g.append(p); }
      const t = document.createElementNS(NS, 'title');
      t.textContent = name;
      g.append(t);
      g.addEventListener('click', on);
      g.addEventListener('pointerenter', () => { this.label.textContent = name; });
      g.addEventListener('pointerleave', () => { this.label.textContent = ''; });
      this.svg.append(g);
      this.marks.set(id, g);
    };
    for (const l of area.lifts) line(`lift:${l.id}`, l.polylineLatLon, `m-lift${l.liftType === 'drag_lift' ? ' drag' : ''}`, liftLabel(l), () => this.pick({ lift: l.id }));
    // Easy runs last, so they stay on top where trails share a slope.
    const order = [...area.runs].sort((a, b) => b.maxPitchDeg - a.maxPitchDeg);
    for (const r of order) line(`run:${r.id}`, r.polylineLatLon, `m-run${r.connector ? ' link' : ''}${COLOR_OF[r.difficulty] === 'black' ? ' dark' : ''}`, `${runLabel(r)} · ${Math.round(r.lengthM)} m, ${Math.round(r.maxPitchDeg)}° at most`, () => this.pick({ run: r.id }), MAP_COLOR[COLOR_OF[r.difficulty]]);
  }

  select(p: Pick): void {
    for (const [id, g] of this.marks) {
      const on = id === `run:${p.run}` || id === `lift:${p.lift}`;
      g.classList.toggle('on', on);
      if (on) this.svg.append(g);
    }
  }

  /** Shaded relief under the lines, once the heights are here. */
  relief(m: Mountain): void {
    if (this.shaded === m || !m.projection || m.area !== this.area) return;
    this.shaded = m;
    const c = this.shade.getContext('2d')!;
    const img = c.createImageData(W, H);
    const s = { h: 0, hx: 0, hz: 0 };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = m.projection.toLocal(...this.back(x, y));
      const k = (y * W + x) * 4;
      if (!m.field.contains(p.x, p.z, 0)) continue;
      m.field.sample(p.x, p.z, s);
      // Light from the north-west, as on every map.
      const lit = (0.55 * s.hx + 0.55 * s.hz + 0.63) / Math.hypot(s.hx, 1, s.hz);
      const v = 26 + 120 * Math.max(0, Math.min(1, 0.12 + lit * 0.8));
      img.data.set([v * 0.55, v * 0.76, v, 255], k);
    }
    c.putImageData(img, 0, 0);
  }
}

export const runLabel = (r: RunRecord): string => (r.nameJa && r.nameEn ? `${r.nameEn} ${r.nameJa}` : runName(r));
const LIFT: Record<LiftRecord['liftType'], string> = { gondola: 'Gondola', chair_lift: 'Chairlift', ropeway: 'Ropeway', drag_lift: 'Drag lift' };
export const liftLabel = (l: LiftRecord): string => `${[l.nameEn, l.nameJa].filter(Boolean).join(' ') || LIFT[l.liftType]} · ${LIFT[l.liftType]}, up to ${Math.round(l.topM)} m${l.liftType === 'drag_lift' ? ', not rideable' : ''}`;
