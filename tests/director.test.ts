import { describe, expect, it } from 'vitest';
import { SHOTS } from '../src/demo/director.ts';

const cuts = SHOTS.flatMap((s) => s.cuts.map((c) => ({ shot: s, cut: c })));

describe('the scripted tour', () => {
  it('lasts between 60 and 90 seconds, in whole frames', () => {
    const seconds = cuts.reduce((n, { cut }) => n + cut.length, 0);
    expect(seconds).toBeGreaterThanOrEqual(60);
    expect(seconds).toBeLessThanOrEqual(90);
    for (const { cut } of cuts) expect(cut.length * 60).toBeCloseTo(Math.round(cut.length * 60), 6);
  });
  it('fills a contact sheet of twelve, with every still inside its cut', () => {
    expect(cuts.flatMap(({ cut }) => cut.stills).filter((s) => !s.spare)).toHaveLength(12);
    for (const { cut } of cuts) for (const s of cut.stills) { expect(s.at).toBeGreaterThan(0.3); expect(s.at).toBeLessThan(cut.length); }
  });
  it('shows all five subjects, a full mountain among them', () => {
    expect(SHOTS.map((s) => s.id)).toEqual(['workshop', 'gear', 'snow', 'boards', 'traffic']);
    expect(SHOTS.find((s) => s.id === 'traffic')!.riders).toBe(250);
  });
});
