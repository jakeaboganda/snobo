import type { Difficulty, RunRecord } from '../resorts/types.ts';
import type { Piece, PisteNetwork } from './PisteNetwork.ts';

/** Colours of trail signs: green for beginners, red for intermediates, black for the advanced. */
export type SignColor = 'green' | 'red' | 'black';
export const COLOR_OF: Record<Difficulty, SignColor> = { novice: 'green', easy: 'green', intermediate: 'red', advanced: 'black', expert: 'black', freeride: 'black' };
const GRADE_EN: Record<SignColor, string> = { green: 'Beginner', red: 'Intermediate', black: 'Advanced' };
const GRADE_JA: Record<SignColor, string> = { green: '初級', red: '中級', black: '上級' };

export interface SignLine { ja: string; en: string; color: SignColor; arrow: 'left' | 'right' | 'ahead' }
/** A post at the edge of a run. `fork` is where the ways part. */
export interface SignPost { x: number; z: number; tx: number; tz: number; side: number; lines: SignLine[]; fork: { s: number; from: string; to: string } | null }

const line = (r: RunRecord, arrow: SignLine['arrow']): SignLine => {
  const color = COLOR_OF[r.difficulty];
  return { ja: r.nameJa || `${GRADE_JA[color]}コース`, en: r.nameEn || (r.nameJa ? '' : `${GRADE_EN[color]} course`), color, arrow };
};

/** Every board on the mountain: a run's own name where it starts, and both ways wherever one run leaves another. */
export function signPosts(net: PisteNetwork): SignPost[] {
  const out: SignPost[] = [];
  const q = { s: 0, d: 0, tx: 0, tz: 0 };
  const runs = net.pieces.filter((p): p is Piece & { run: RunRecord } => !!p.run);
  /** The nearer free edge of the run, or null where other runs lie on both sides. */
  const post = (p: Piece, s: number, wish: number, lines: SignLine[], fork: SignPost['fork']): void => {
    for (const side of [wish, -wish]) {
      const at = net.at(s, side * (net.widthAt(s) + 1.8));
      if (net.beyond(net.nearest(at.x, at.z, q)) < 1) continue;
      out.push({ ...at, side, lines, fork });
      return;
    }
  };
  for (const b of runs) {
    const x = net.xs[b.lo];
    const z = net.zs[b.lo];
    let parent: { p: Piece & { run: RunRecord }; s: number; d: number } | null = null;
    let near = Infinity;
    for (const a of runs) {
      if (a === b) continue;
      net.nearestOn(a, x, z, q);
      const gap = Math.abs(q.d) - a.half;
      // Not at the parent's very start or end: there the two merely follow each other.
      if (gap > 14 || gap > near || q.s < a.s0 + 45 || q.s > a.s1 - 45) continue;
      near = gap;
      parent = { p: a, s: q.s, d: q.d };
    }
    if (parent) {
      const { p: a, s } = parent;
      // Which way the new run goes, seen from the old one some way further down.
      const on = net.at(Math.min(b.s1, b.s0 + 45));
      net.nearestOn(a, on.x, on.z, q);
      const right = Math.abs(q.d) > 4 ? q.d > 0 : parent.d > 0;
      const s0 = Math.max(a.s0 + 12, s - 26);
      post(a, s0, right ? 1 : -1, [line(b.run, right ? 'right' : 'left'), line(a.run, right ? 'left' : 'right')], { s, from: a.id, to: b.id });
    }
    if (b.run.nameJa || b.run.nameEn) post(b, Math.min(b.s1, b.s0 + 16), parent ? -1 : 1, [line(b.run, 'ahead')], null);
  }
  return out;
}

/** The runs a rider could mean by "this one": what the HUD names, held for a moment so a crossing does not flicker. */
export class RunWatch {
  current: RunRecord | null = null;
  private next: RunRecord | null = null;
  private since = 0;
  constructor(private readonly net: PisteNetwork) {}
  /** `off`: metres beyond the edge. True when the name has changed. */
  update(s: number, off: number, dt: number): boolean {
    const { run } = this.net.pieceAt(s);
    // On the paths between runs, and in the trees, the last name stands.
    if (!run || off > 3 || run === this.current) { this.next = null; return false; }
    if (run !== this.next) { this.next = run; this.since = 0; }
    this.since += dt;
    if (this.current && this.since < 1) return false;
    this.current = run;
    return true;
  }
  reset(): void { this.current = this.next = null; }
}
