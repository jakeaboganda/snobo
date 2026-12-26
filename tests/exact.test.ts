import { describe, expect, it } from 'vitest';
import * as M from '../src/math/exact.ts';

describe('shared maths', () => {
  const close = (mine: (x: number) => number, lib: (x: number) => number, from: number, to: number, scale = 0) => {
    let worst = 0;
    for (let i = 0; i <= 20000; i++) {
      const x = from + ((to - from) * i) / 20000;
      worst = Math.max(worst, Math.abs(mine(x) - lib(x)) / Math.max(scale, Math.abs(lib(x))));
    }
    return worst;
  };
  it('matches the library to about the last digit', () => {
    expect(close(M.sin, Math.sin, -40, 40, 1)).toBeLessThan(4e-16);
    expect(close(M.cos, Math.cos, -5000, 5000, 1)).toBeLessThan(4e-16);
    expect(close(M.tan, Math.tan, -1.4, 1.4, 1)).toBeLessThan(8e-16);
    expect(close(M.atan, Math.atan, -60, 60, 1e-9)).toBeLessThan(5e-16);
    expect(close(M.asin, Math.asin, -1, 1, 1)).toBeLessThan(2e-15);
    expect(close(M.exp, Math.exp, -30, 30)).toBeLessThan(5e-16);
    expect(close(M.log, Math.log, 1e-6, 50, 1e-3)).toBeLessThan(1e-14);
    expect(close((x) => M.pow(x, 1.6), (x) => x ** 1.6, 0, 3, 1e-9)).toBeLessThan(2e-15);
    for (let a = -3.1; a < 3.1; a += 0.01) expect(M.atan2(Math.sin(a), Math.cos(a))).toBeCloseTo(a, 13);
    expect([M.atan2(0, 1), M.atan2(1, 0), M.atan2(-1, 0), M.atan2(0, 0), M.exp(0), M.sin(0), M.cos(0)]).toEqual([0, Math.PI / 2, -Math.PI / 2, 0, 1, 0, 1]);
  });
});
