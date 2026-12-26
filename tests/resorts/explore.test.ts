import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { liftTo, nearestLift, startOf } from '../../src/resort/starts.ts';
import { findResorts, type Find } from '../../src/resorts/search.ts';
import type { ResortIndex } from '../../src/resorts/types.ts';
import { RunWatch, signPosts } from '../../src/terrain/junctions.ts';
import { featuredRows, runRows } from '../../src/xr/screens.ts';
import { area, openResort } from './open.ts';

const all = (JSON.parse(readFileSync('public/resorts/index.json', 'utf8')) as ResortIndex).resorts;
const find = (f: Partial<Find>, cached: string[] = []) => findResorts(all, { query: '', region: 'All Japan', sort: 'featured', ...f }, new Set(cached));

describe('finding a resort', () => {
  it('knows English and Japanese names, in any spelling', () => {
    expect(find({ query: 'Niseko' })[0].slug).toBe('niseko');
    for (const q of ['白馬', 'hakuba']) expect(find({ query: q }).map((r) => r.slug)).toContain('happo-one');
    expect(find({ query: 'Myoko' }).map((r) => r.slug)).toContain('myoko-suginohara');
    expect(find({ query: 'ZAO' })[0].slug).toBe('zao-onsen');
    expect(find({ query: 'ニセコ' }).map((r) => r.slug)).toEqual(find({ query: 'にせこ' }).map((r) => r.slug));
    expect(find({ query: 'no such place' })).toEqual([]);
  });
  it('filters by region and sorts by what was asked', () => {
    const north = find({ region: 'Hokkaido', sort: 'drop' });
    expect(north.length).toBeGreaterThan(30);
    expect(north.every((r) => r.region === 'Hokkaido')).toBe(true);
    const falls = (v: number[]) => v.every((x, i) => !i || x <= v[i - 1]);
    expect(falls(north.map((r) => r.verticalDropM))).toBe(true);
    expect(falls(find({ sort: 'longest' }).map((r) => r.longestRunM))).toBe(true);
    expect(falls(find({ sort: 'runs' }).map((r) => r.runCount))).toBe(true);
    expect(find({ sort: 'cached' }, ['kiroro'])[0].slug).toBe('kiroro');
  });
  it('reaches every pinned resort and every named run through the headset pages', () => {
    const slugs = new Set<string>();
    for (let page = 0; page < 5; page++) for (const r of featuredRows(all, page, new Set())) if (r.id.startsWith('resort:')) slugs.add(r.id.slice(7));
    expect(slugs.size).toBe(all.filter((r) => r.featuredTier === 1).length);
    const first = runRows(area('niseko'), 0);
    expect(first.length).toBeLessThanOrEqual(12);
    expect(first[0].id).toMatch(/^run:resort:niseko\//);
  });
});

const happo = await openResort('happo-one');
describe.skipIf(!happo)('signs, names and starts on Happo-One', () => {
  const m = happo!;
  const net = m.network!;
  it('puts a board with both ways at every fork, beside the snow', () => {
    const forks = signPosts(net).filter((p) => p.fork);
    expect(forks.length).toBeGreaterThan(5);
    for (const f of forks) {
      expect(f.lines).toHaveLength(2);
      expect(new Set(f.lines.map((l) => l.arrow))).toEqual(new Set(['left', 'right']));
      expect(f.lines.every((l) => l.ja && ['green', 'red', 'black'].includes(l.color))).toBe(true);
      expect(net.beyond(net.nearest(f.x, f.z, { s: 0, d: 0, tx: 0, tz: 0 }))).toBeGreaterThan(0.5);
    }
  });
  it('names a run at once, a crossed one only after a second on it, and never the trees', () => {
    const [a, b] = net.pieces.filter((p) => p.run);
    const w = new RunWatch(net);
    expect(w.update(a.s0 + 50, -5, 1 / 60)).toBe(true);
    for (let i = 0; i < 50; i++) expect(w.update(b.s0 + 50, -5, 1 / 60)).toBe(false);
    for (let i = 0; i < 200; i++) expect(w.update(b.s0 + 50, 20, 1 / 60)).toBe(false);
    expect(w.current).toBe(a.run);
    let turned = 0;
    for (let i = 0; i < 90; i++) if (w.update(b.s0 + 50, -5, 1 / 60)) turned++;
    expect([turned, w.current]).toEqual([1, b.run]);
  });
  it('starts at any run or lift on the map', () => {
    for (const r of m.area!.runs) {
      const p = net.pieces.find((k) => k.id === r.id);
      if (!p) continue;
      const s = startOf(m, { run: r.id });
      expect(s.s).toBe(p.s0 + 10);
      expect(m.route[s.lift]).toBeDefined();
    }
    for (const l of m.area!.lifts) {
      const s = startOf(m, { lift: l.id });
      const i = m.route.findIndex((k) => k.lift.id === l.id);
      if (i >= 0) expect(s.lift).toBe(i);
      expect(s.s).toBeGreaterThanOrEqual(0);
      expect(s.s).toBeLessThan(net.pieces[net.pieces.length - 1].s1);
    }
  });
  it('finds the lift that leads back to a run, and the nearest one', () => {
    m.exits.forEach((e, i) => {
      if (e.next >= 0) return;
      // Straight below its own exit, no other lift can be further away than this one.
      const best = liftTo(m, e.s + 1);
      expect(Math.abs(m.exits[best].s - e.s)).toBeLessThan(1500);
      expect(nearestLift(m, m.route[i].base.x, m.route[i].base.z)).toBe(i);
    });
  });
});
