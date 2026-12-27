import { describe, expect, it } from 'vitest';
import { LIMITS, PRESETS } from '../src/board/config.ts';
import { Garage } from '../src/board/garage.ts';
import { meters, turnAt } from '../src/board/meters.ts';

const shelf = (text: string | null = null) => {
  const s = { text, getItem: () => s.text, setItem: (_: string, v: string) => { s.text = v; } };
  return s;
};

describe('garage', () => {
  it('keeps a changed ready-made board as a new one, and finds it again next visit', () => {
    const s = shelf();
    const g = new Garage(s);
    const kept = g.save({ ...PRESETS[0], lengthCm: 160 });
    expect(kept.id).not.toBe(PRESETS[0].id);
    expect(g.get(PRESETS[0].id).lengthCm).toBe(PRESETS[0].lengthCm);
    expect(new Garage(s).get(kept.id)).toEqual(kept);
    g.save({ ...kept, lengthCm: 162 });
    expect(new Garage(s).all).toHaveLength(PRESETS.length + 1);
    expect(new Garage(s).get(kept.id).lengthCm).toBe(162);
    g.remove(kept.id);
    expect(new Garage(s).all).toHaveLength(PRESETS.length);
  });
  it('maps the boards of before the workshop and falls back when one is gone', () => {
    const g = new Garage(null);
    expect(g.get('race').id).toBe('race178');
    expect(g.get('nothing').id).toBe('myoko168');
  });
  it('reads back its own export and gives it a name of its own', () => {
    const g = new Garage(shelf());
    const b = g.import(JSON.stringify(PRESETS[3]));
    expect(b.sidecutRadiusM).toBe(PRESETS[3].sidecutRadiusM);
    expect(b.name).not.toBe(PRESETS[3].name);
    expect(g.all.map((x) => x.id)).toHaveLength(new Set(g.all.map((x) => x.id)).size);
  });
  it('refuses what is no board, and tames one that lies', () => {
    const g = new Garage(shelf());
    for (const bad of ['', 'null', '[]', '{"a":1}', '"x"']) expect(() => g.import(bad)).toThrow(/not a board/);
    const b = g.import('{"sidecutRadiusM":1e9,"lengthCm":"NaN","waistWidthMm":-5,"shape":"<img>","primary":"url(evil)","name":7,"id":"park156","__proto__":{"x":1}}');
    for (const [k, [lo, hi]] of Object.entries(LIMITS)) { const v = b[k as keyof typeof LIMITS]; expect(v).toBeGreaterThanOrEqual(lo); expect(v).toBeLessThanOrEqual(hi); }
    expect(b.primary).toMatch(/^#[0-9a-f]{6}$/i);
    expect(b.id).not.toBe('park156');
  });
  it('survives a damaged store', () => {
    for (const t of ['{', '{}', '[null,3,{"id":"park156"}]']) expect(new Garage(shelf(t)).all.length).toBeGreaterThanOrEqual(PRESETS.length);
  });
  it('draws boards that differ', () => {
    const [park, race] = [PRESETS[0], PRESETS.find((p) => p.id === 'race178')!];
    expect(turnAt(park, 20)!.radius).toBeLessThan(turnAt(race, 20)!.radius);
    for (const p of PRESETS) for (const m of meters(p)) { expect(m.value).toBeGreaterThanOrEqual(0); expect(m.value).toBeLessThanOrEqual(100); }
  });
});
