import { hyp } from '../math/exact.ts';
import type { BoardParams } from '../physics/boards.ts';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import { SURFACES, type SurfaceType } from '../terrain/surface.ts';

/** Cells per side (a power of two) and their size in metres. */
export const SNOW_CELLS = 1024;
export const SNOW_CELL = 0.05;
export const SNOW_SPAN = SNOW_CELLS * SNOW_CELL;
const MASK = SNOW_CELLS - 1;
/** The snow is read just ahead of the longest board, so riders never feel the track they are cutting. */
const AHEAD = 0.8;
const DT = 1 / 120;
/** Scroll in steps, so clearing is rare and small. */
const SCROLL = 16;

export interface SnowSample { loose: number; compaction: number; trench: number; ice: number }
/** An edge on the snow: its centre, and half its length as a vector. */
export interface Stroke { x: number; z: number; ax: number; az: number }
/** Cell rectangle, inclusive of x0/z0 and exclusive of x1/z1, already wrapped into the grid. */
export interface Rect { x0: number; z0: number; x1: number; z1: number }

/** A snow grid the renderer can show: the solver's own buffer and the parts of it that changed. */
export interface SnowSource { readonly data: Float32Array; readonly clock: number; takeDirty(): Rect[] }

const packed = (wear: number) => Math.min(1, wear * 2);
const scraped = (wear: number) => Math.max(0, wear * 2 - 1);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * What riding has done to the snow around the rider. One Float32 buffer, four values per cell:
 * trench depth (m), height of the lip beside it (m), wear, and when it was last cut (seconds of `clock`).
 * Wear runs from 0 (untouched) by packing to 0.5 (hard track) and by scraping on to 1 (bare ice).
 * Physics reads and writes it at 120 Hz; the renderer uploads the changed rectangles of the same buffer.
 *
 * The grid is toroidal: a world cell always lives at (ix mod n, iz mod n), and rows or columns are
 * cleared as they scroll into view.
 */
export class SnowField implements SnowSource {
  readonly data = new Float32Array(SNOW_CELLS * SNOW_CELLS * 4);
  /** Seconds of snow time, for the age of each track. */
  clock = 1;
  /** World cell index of the window's low corner. */
  private ox = 0;
  private oz = 0;
  private placed = false;
  private touched: Rect | null = null;
  private readonly others = new Map<number, Rect>();
  private readonly pending: Rect[] = [];
  private last: { x: number; z: number; ax: number; az: number } | null = null;
  private readonly out: SnowSample = { loose: 0, compaction: 0, trench: 0, ice: 0 };

  /** Fresh corduroy everywhere. */
  reset(): void {
    this.data.fill(0);
    this.placed = false;
    this.clock = 1;
    this.last = null;
    this.touched = null;
    this.others.clear();
    this.pending.length = 0;
    this.pending.push({ x0: 0, z0: 0, x1: SNOW_CELLS, z1: SNOW_CELLS });
  }

  /** Only the ridden cells, which are a few percent of the grid. */
  save() {
    const cells: number[] = [];
    for (let k = 0; k < this.data.length; k += 4) if (this.data[k] || this.data[k + 1] || this.data[k + 2] || this.data[k + 3]) cells.push(k);
    const values = new Float32Array(cells.length * 4);
    cells.forEach((k, i) => values.set(this.data.subarray(k, k + 4), i * 4));
    return { cells: Uint32Array.from(cells), values, ox: this.ox, oz: this.oz, placed: this.placed, clock: this.clock, last: this.last && { ...this.last } };
  }

  restore(s: ReturnType<SnowField['save']>): void {
    this.reset();
    s.cells.forEach((k, i) => this.data.set(s.values.subarray(i * 4, i * 4 + 4), k));
    this.ox = s.ox;
    this.oz = s.oz;
    this.placed = s.placed;
    this.clock = s.clock;
    this.last = s.last && { ...s.last };
  }

  /** Average state of the snow the board is about to meet, moving along (dx, dz). */
  sample(x: number, z: number, dx: number, dz: number, surface: SurfaceType): SnowSample {
    const { out, data } = this;
    out.loose = out.compaction = out.trench = 0;
    let scrape = 0;
    if (this.placed) {
      for (let i = 0; i < 5; i++) {
        const along = AHEAD + i * 0.09;
        const ix = Math.floor((x + dx * along) / SNOW_CELL);
        const iz = Math.floor((z + dz * along) / SNOW_CELL);
        if (!this.holds(ix, iz)) continue;
        const k = (iz & MASK) * SNOW_CELLS + (ix & MASK);
        const wear = data[k * 4 + 2];
        out.trench += data[k * 4] / 5;
        out.loose += data[k * 4 + 1] / 5;
        out.compaction += packed(wear) / 5;
        scrape += scraped(wear) / 5;
      }
    }
    out.ice = clamp01(scrape * (1 - SURFACES[surface].depth));
    return out;
  }

  /** How much deeper the packed tracks are on the right of a point than on the left, metres. (rx, rz) points right. */
  rut(x: number, z: number, rx: number, rz: number): number {
    if (!this.placed) return 0;
    let sum = 0;
    for (const side of [-0.16, 0.16]) {
      const ix = Math.floor((x + rx * side) / SNOW_CELL);
      const iz = Math.floor((z + rz * side) / SNOW_CELL);
      if (!this.holds(ix, iz)) continue;
      const k = ((iz & MASK) * SNOW_CELLS + (ix & MASK)) * 4;
      const deep = this.data[k] * packed(this.data[k + 2]);
      sum += side > 0 ? deep : -deep;
    }
    return sum;
  }

  private holds(ix: number, iz: number): boolean {
    return ix >= this.ox && iz >= this.oz && ix < this.ox + SNOW_CELLS && iz < this.oz + SNOW_CELLS;
  }

  /** Set the state of a disc of snow directly, for tests and scripted conditions. */
  paint(x: number, z: number, radius: number, state: Partial<SnowSample>): void {
    if (!this.placed) this.scroll(x, z);
    const { loose = -1, compaction = -1, trench = -1, ice = -1 } = state;
    const wear = ice > 0 ? 0.5 + 0.5 * ice : compaction >= 0 || ice >= 0 ? 0.5 * Math.max(0, compaction) : -1;
    const values = [trench, loose, wear, this.clock];
    const n = Math.ceil(radius / SNOW_CELL);
    const cx = Math.floor(x / SNOW_CELL);
    const cz = Math.floor(z / SNOW_CELL);
    for (let j = -n; j <= n; j++) {
      for (let i = -n; i <= n; i++) {
        if (i * i + j * j > n * n || !this.holds(cx + i, cz + j)) continue;
        const k = ((cz + j) & MASK) * SNOW_CELLS + ((cx + i) & MASK);
        values.forEach((v, q) => { if (v >= 0) this.data[k * 4 + q] = v; });
        this.touch(cx + i, cz + j);
      }
    }
  }

  /** Inside the window, with room for a board. */
  near(x: number, z: number): boolean {
    return this.placed && this.holds(Math.floor((x - 1.2) / SNOW_CELL), Math.floor((z - 1.2) / SNOW_CELL)) && this.holds(Math.floor((x + 1.2) / SNOW_CELL), Math.floor((z + 1.2) / SNOW_CELL));
  }

  /** Move the window without marking the snow, for a rider passing overhead. */
  follow(x: number, z: number): void {
    this.scroll(x, z);
    this.last = null;
  }

  /**
   * Cut the track of somebody else's board or skis from where they last were. `writer` keeps each rider's
   * changes in their own rectangle, so a crowd never forces the whole grid to be uploaded.
   */
  // `berm` is how far to the right of the edge its ridge lies, metres; 0 for none.
  trace(writer: number, last: Stroke | null, to: Stroke, skid: number, pair: number, bite: number, berm = 0): Stroke {
    if (!last || hyp(to.x - last.x, to.z - last.z) > 1.5) return to;
    const own = this.touched;
    this.touched = this.others.get(writer) ?? null;
    const sweep = hyp(to.x - last.x, to.z - last.z) + hyp(to.ax - last.ax, to.az - last.az);
    const across = Math.max(1, Math.ceil((sweep * (0.15 + 0.85 * skid)) / (SNOW_CELL * 1.1)));
    const l = hyp(to.ax, to.az) || 1;
    // Skis are exactly 32 cells long: a hair less, so that rounding in `l` never adds a stamp.
    const along = Math.ceil((l * 2) / SNOW_CELL - 1e-6);
    const trench = 0.028 * bite * (1 - 0.75 * skid) + 0.003;
    for (let i = 1; i <= across; i++) {
      const t = i / across;
      const x = last.x + (to.x - last.x) * t;
      const z = last.z + (to.z - last.z) * t;
      for (let j = 0; j <= along; j++) {
        const u = (j / along) * 2 - 1;
        for (const side of pair ? [-pair, pair] : [0]) this.press(x + to.ax * u - (to.az / l) * side, z + to.az * u + (to.ax / l) * side, trench, 0.1, skid * 0.07, i === across && skid > 0.4 && j % 3 === 0 ? trench * 0.9 : 0);
        // A carved edge leaves a low ridge on the outside of the turn.
        if (berm !== 0 && i === across && skid < 0.4 && j % 2 === 0) this.press(x + to.ax * u - (to.az / l) * berm, z + to.az * u + (to.ax / l) * berm, 0, 0, 0, trench * 0.33);
      }
    }
    if (this.touched) this.others.set(writer, this.touched);
    this.touched = own;
    return to;
  }

  /** Keep the window centred on the rider. */
  private scroll(x: number, z: number): void {
    this.clock += DT;
    const tx = Math.floor(x / SNOW_CELL / SCROLL) * SCROLL - SNOW_CELLS / 2;
    const tz = Math.floor(z / SNOW_CELL / SCROLL) * SCROLL - SNOW_CELLS / 2;
    if (!this.placed) {
      this.ox = tx;
      this.oz = tz;
      this.placed = true;
      return;
    }
    if (tx !== this.ox) {
      if (Math.abs(tx - this.ox) >= SNOW_CELLS) this.clear(0, SNOW_CELLS, 0, SNOW_CELLS);
      else if (tx > this.ox) this.clear(this.ox, tx, 0, SNOW_CELLS);
      else this.clear(tx, this.ox, 0, SNOW_CELLS);
      this.ox = tx;
    }
    if (tz !== this.oz) {
      if (Math.abs(tz - this.oz) >= SNOW_CELLS) this.clear(0, SNOW_CELLS, 0, SNOW_CELLS);
      else if (tz > this.oz) this.clear(0, SNOW_CELLS, this.oz, tz);
      else this.clear(0, SNOW_CELLS, tz, this.oz);
      this.oz = tz;
    }
  }

  private clear(x0: number, x1: number, z0: number, z1: number): void {
    if (x1 - x0 >= SNOW_CELLS && z1 - z0 >= SNOW_CELLS) {
      this.data.fill(0);
      this.queue(x0, z0, x1, z1);
      return;
    }
    for (let iz = z0; iz < z1; iz++) {
      for (let ix = x0; ix < x1; ix++) {
        const k = (iz & MASK) * SNOW_CELLS + (ix & MASK);
        this.data.fill(0, k * 4, k * 4 + 4);
      }
    }
    this.queue(x0, z0, x1, z1);
  }

  /** Split a world-cell rectangle where it wraps around the grid. */
  private queue(x0: number, z0: number, x1: number, z1: number): void {
    const cut = (a: number, b: number): [number, number][] => {
      if (b - a >= SNOW_CELLS) return [[0, SNOW_CELLS]];
      const s = a & MASK;
      const e = s + b - a;
      return e <= SNOW_CELLS ? [[s, e]] : [[s, SNOW_CELLS], [0, e - SNOW_CELLS]];
    };
    for (const [ax, bx] of cut(x0, x1)) for (const [az, bz] of cut(z0, z1)) this.pending.push({ x0: ax, z0: az, x1: bx, z1: bz });
  }

  private touch(ix: number, iz: number): void {
    const t = this.touched;
    if (!t) this.touched = { x0: ix, z0: iz, x1: ix + 1, z1: iz + 1 };
    else {
      if (ix < t.x0) t.x0 = ix;
      if (iz < t.z0) t.z0 = iz;
      if (ix >= t.x1) t.x1 = ix + 1;
      if (iz >= t.z1) t.z1 = iz + 1;
    }
  }

  /** Rectangles changed since the last call. */
  takeDirty(): Rect[] {
    const t = this.touched;
    if (t) {
      this.touched = null;
      this.queue(t.x0, t.z0, t.x1, t.z1);
    }
    for (const r of this.others.values()) this.queue(r.x0, r.z0, r.x1, r.z1);
    this.others.clear();
    return this.pending.splice(0);
  }

  /** Mark one spot, spread over the four nearest cells so diagonal lines stay smooth. */
  private press(x: number, z: number, trench: number, pack: number, scrape: number, lip: number): void {
    const gx = x / SNOW_CELL - 0.5;
    const gz = z / SNOW_CELL - 0.5;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const { data } = this;
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) {
        if (!this.holds(ix + i, iz + j)) continue;
        const w = (i ? gx - ix : 1 - gx + ix) * (j ? gz - iz : 1 - gz + iz);
        if (w < 0.06) continue;
        const k = ((iz + j) & MASK) * SNOW_CELLS + ((ix + i) & MASK);
        const o = k * 4;
        const near = Math.min(1, w * 1.25);
        const cut = trench * near;
        if (cut > data[o]) data[o] = cut;
        // The deepest cut and the highest lip win; an edge running over a lip presses it flat.
        data[o + 1] = lip > 0 ? Math.max(data[o + 1], lip * near) : data[o + 1] * (1 - 0.4 * w);
        let p = data[o + 2];
        // Scraping packs at once, then bares the ice.
        if (p < 0.5) p += (0.5 - p) * Math.min(1, pack + scrape * 5) * w;
        data[o + 2] = p + (1 - p) * scrape * w;
        data[o + 3] = this.clock;
        this.touch(ix + i, iz + j);
      }
    }
  }

  /** Cut whatever the board or the fallen rider did this tick. */
  ride(s: RiderState, board: BoardParams, toeSide: number, depth: number): void {
    this.scroll(s.x, s.z);
    const flat = s.turnSide === 0 && !s.fall;
    const roll = Math.max(-1, Math.min(1, s.edgeAngle / 14));
    const x = s.x + s.rx * toeSide * roll * 0.12;
    const z = s.z + s.rz * toeSide * roll * 0.12;
    const half = board.effectiveEdgeLength / 2;
    // A fallen body drags sideways to its slide; otherwise the working edge does the cutting.
    const v = hyp(s.vx, s.vz) || 1;
    const ax = s.fall ? (-s.vz / v) * 0.5 : s.fx * half;
    const az = s.fall ? (s.vx / v) * 0.5 : s.fz * half;
    const { last } = this;
    this.last = { x, z, ax, az };
    if (!last || s.speed < 0.15 || hyp(x - last.x, z - last.z) > 1.5) return;

    const skid = s.fall ? 1 : flat ? 0 : clamp01((s.slip - 5) / 8);
    const hard = 1 - 0.65 * s.ice;
    const sink = (0.026 + 0.15 * depth) * hard;
    const load = Math.min(1.8, Math.max(0.2, s.gForce));
    const trench = flat ? 0.0035 + 0.05 * depth : sink * (1 - 0.7 * skid) * (0.7 + 0.3 * load);
    const scrape = skid * 0.115 * (1 - depth);
    const pack = flat ? 0.03 : 0.12 + 0.1 * skid;
    const sweep = hyp(x - last.x, z - last.z) + hyp(ax - last.ax, az - last.az);
    const across = Math.max(1, Math.ceil((sweep * (0.15 + 0.85 * skid)) / (SNOW_CELL * 0.8)));
    const along = Math.ceil((half * 2) / (SNOW_CELL * 0.9));
    for (let i = 1; i <= across; i++) {
      const t = i / across;
      const cx = last.x + (x - last.x) * t;
      const cz = last.z + (z - last.z) * t;
      const bx = last.ax + (ax - last.ax) * t;
      const bz = last.az + (az - last.az) * t;
      for (let j = 0; j <= along; j++) {
        const u = (j / along) * 2 - 1;
        if (flat) for (const w of [-0.09, 0, 0.09]) this.press(cx + bx * u + s.rx * w, cz + bz * u + s.rz * w, trench, pack, 0, 0);
        else this.press(cx + bx * u, cz + bz * u, trench, pack, scrape, 0);
        // Skidding ploughs loose snow to the outside of the slide.
        if (skid > 0.25 && i === across && j % 2 === 0) {
          this.press(cx + bx * u + (s.vx / v) * 0.11, cz + bz * u + (s.vz / v) * 0.11, 0, 0, 0, sink * (0.2 + 0.7 * skid) * Math.min(1, s.speed / 6));
        } else if (!flat && !s.fall && i === across && j % 2 === 0) {
          // A clean edge squeezes a low ridge out of the trench, on the outside of the turn.
          this.press(cx + bx * u - s.rx * s.turnSide * 0.1, cz + bz * u - s.rz * s.turnSide * 0.1, 0, 0, 0, trench * 0.33 * (1 - 0.6 * s.ice));
        }
      }
    }
  }
}
