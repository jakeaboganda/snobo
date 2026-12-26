import { describe, expect, it } from 'vitest';
import { GROOMED, iceStreak, noRelief, relief } from '../src/terrain/micro.ts';
import { mountainOf } from './engines.ts';

const W = 25;
/** How alike the ice is at two places a step apart, averaged over the run: 1 the same, 0 unrelated. */
function alike(ds: number, dd: number): number {
  let n = 0; let a = 0; let b = 0; let aa = 0; let bb = 0; let ab = 0;
  for (let s = 100; s < 2100; s += 7.3) for (let d = -12; d <= 12; d += 2.9) {
    const p = iceStreak(s, d, W, 22); const q = iceStreak(s + ds, d + dd, W, 22);
    n++; a += p; b += q; aa += p * p; bb += q * q; ab += p * q;
  }
  return (ab / n - (a / n) * (b / n)) / Math.sqrt((aa / n - (a / n) ** 2) * (bb / n - (b / n) ** 2));
}
/** Distance at which the likeness falls to one half. */
function reach(along: boolean): number { let v = 0.1; while (v < 60 && alike(along ? v : 0, along ? 0 : v) > 0.5) v += 0.1; return v; }
const share = (pitch: number, pick = (_s: number, _d: number) => true, wear = 0) => {
  let n = 0; let sum = 0;
  for (let s = 100; s < 3100; s += 4.1) for (let d = -22; d <= 22; d += 1.7) if (pick(s, d)) { n++; sum += iceStreak(s, d, W, pitch, wear); }
  return sum / n;
};

describe('scraped ice', () => {
  it('lies in streaks three and a half to five times as long down the run as they are wide', () => {
    const ratio = reach(true) / reach(false);
    expect(ratio).toBeGreaterThan(3.5); expect(ratio).toBeLessThan(5);
  });
  it('gathers on steep pitches and on the outside of the turns, and grooming buries it', () => {
    expect(share(26)).toBeGreaterThan(1.7 * share(12));
    const outer = (s: number, d: number) => (d / W) * Math.sin((s * 2 * Math.PI) / 46 - 0.5);
    expect(share(20, (s, d) => outer(s, d) > 0.55)).toBeGreaterThan(1.15 * share(20, (s, d) => outer(s, d) < 0));
    expect(share(20, undefined, GROOMED)).toBeLessThan(0.5 * share(20));
  });
  it('has no hard edges: a hand further on it is almost the same', () => {
    let worst = 0;
    for (let s = 100; s < 1100; s += 3.1) for (let d = -20; d < 20; d += 0.93) worst = Math.max(worst, Math.abs(iceStreak(s, d + 0.1, W, 24) - iceStreak(s, d, W, 24)));
    expect(worst).toBeLessThan(0.2);
  });
  it('is what the bumps report on worn snow, and what the board meets on groomed snow', () => {
    const r = relief('chop', 5, 9, 640, 3, W, 21, 1, noRelief());
    expect(r.ice).toBe(iceStreak(640, 3, W, 21));
    const m = mountainOf('champion-a');
    let hard = 0; let all = 0;
    for (let s = 60; s < m.spline.length - 60; s += 3) { const p = m.spline.at(s, 4); const ice = m.relief(p.x, p.z, noRelief()).ice; all++; if (ice > 0.3) hard++; expect(ice).toBeLessThanOrEqual(0.6); }
    expect(hard).toBeGreaterThan(0); expect(hard / all).toBeLessThan(0.25);
  });
});
