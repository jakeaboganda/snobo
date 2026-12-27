import { describe, expect, it } from 'vitest';
import { DEFAULT_BOARD_CONFIG, LIMITS, PRESETS, sanitize, SHAPES, CAMBERS, type BoardConfig, type Dial } from '../src/board/config.ts';
import { boardOf, bootOut } from '../src/board/physics.ts';
import { DEFAULT_BOARD, makeOf } from '../src/physics/boards.ts';

const with_ = (o: Partial<BoardConfig>): BoardConfig => ({ ...DEFAULT_BOARD_CONFIG, ...o });

describe('a board from the workshop', () => {
  it('gives the board the feel was tuned on for the default design', () => {
    const b = boardOf(DEFAULT_BOARD_CONFIG);
    expect(b.sidecutRadius).toBe(DEFAULT_BOARD.sidecutRadius);
    expect(b.effectiveEdgeLength).toBeCloseTo(DEFAULT_BOARD.effectiveEdgeLength, 2);
    expect(b.camberStiffness).toBeCloseTo(1, 6);
    const m = makeOf(b);
    expect(m.roll).toBe(1);
    expect(m.float).toBeCloseTo(0, 6);
    expect(m.bootOut).toBeGreaterThan(68);
  });

  it('drags its boots sooner when narrow or with square feet', () => {
    expect(bootOut(with_({ waistWidthMm: 240 }))).toBeLessThan(bootOut(with_({ waistWidthMm: 270 })) - 5);
    expect(bootOut(with_({ frontBindingDeg: 0, rearBindingDeg: 0 }))).toBeLessThan(bootOut(with_({ frontBindingDeg: 36, rearBindingDeg: 24 })) - 5);
  });

  it('floats with a swallowtail and a set-back stance, and dives as a race board', () => {
    const f = (o: Partial<BoardConfig>) => boardOf(with_(o)).make!.float;
    expect(f({ shape: 'swallowtail', setbackMm: 45, taperMm: 18 })).toBeGreaterThan(0.3);
    expect(f({ shape: 'alpine_carve', waistWidthMm: 240 })).toBeLessThan(-0.1);
  });

  it('stays sound over the whole range of every slider', () => {
    for (const shape of SHAPES) for (const camberProfile of CAMBERS) for (const k of Object.keys(LIMITS) as Dial[]) for (const v of LIMITS[k].slice(0, 2)) {
      const b = boardOf(with_({ shape, camberProfile, [k]: v }));
      for (const n of [b.sidecutRadius, b.effectiveEdgeLength, b.camberStiffness, ...Object.values(b.make!)]) expect(Number.isFinite(n)).toBe(true);
      expect(b.effectiveEdgeLength).toBeGreaterThan(0.8);
      expect(b.make!.float).toBeLessThan(1);
      expect(b.make!.bootOut).toBeGreaterThan(40);
    }
  });

  it('makes a damaged or hostile file safe', () => {
    const c = sanitize({ name: '<img src=x onerror=1>'.repeat(9), lengthCm: 1e9, primary: 'url(evil)', shape: 'banana', id: '../x', flexRating: NaN });
    expect(c.lengthCm).toBe(LIMITS.lengthCm[1]);
    expect(c.primary).toBe(DEFAULT_BOARD_CONFIG.primary);
    expect(c.shape).toBe(DEFAULT_BOARD_CONFIG.shape);
    expect(c.id).toBe(DEFAULT_BOARD_CONFIG.id);
    expect(c.name.length).toBeLessThanOrEqual(40);
    expect(PRESETS.map((p) => sanitize(p))).toEqual(PRESETS);
  });
});
