import { describe, expect, it } from 'vitest';
import { blendSeams, TileMosaic, TILE_SIZE } from '../../src/geo/gsi.ts';

/** A 24° slope with a wavy survey boundary: fine heights on the left, voids on the right. */
function world(step: number, wobble: number) {
  const m = new TileMosaic(15, 28900, 12700, 1, 1);
  const truth = new Float32Array(m.data.length);
  const old = new Float32Array(m.data.length);
  for (let i = 0; i < truth.length; i++) {
    const x = i % TILE_SIZE;
    const y = Math.floor(i / TILE_SIZE);
    truth[i] = 900 + y * 1.7 + Math.sin(x / 19) * 6;
    old[i] = truth[i] - step + Math.sin(y / 11) * wobble;
    if (x < 120 + 20 * Math.sin(y / 23)) m.data[i] = truth[i];
  }
  return { m, truth, old };
}

/** Largest departure of neighbouring height differences from the true ground's. */
function worstStep(a: Float32Array, truth: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    if (i % TILE_SIZE < TILE_SIZE - 1) worst = Math.max(worst, Math.abs(a[i + 1] - a[i] - (truth[i + 1] - truth[i])));
    if (i + TILE_SIZE < a.length) worst = Math.max(worst, Math.abs(a[i + TILE_SIZE] - a[i] - (truth[i + TILE_SIZE] - truth[i])));
  }
  return worst;
}

describe('joining 5 m and 10 m heights', () => {
  it('leaves a cliff if the sources are simply pasted together', () => {
    const { m, truth, old } = world(0.45, 0);
    for (let i = 0; i < old.length; i++) if (Number.isNaN(m.data[i])) m.data[i] = old[i];
    expect(worstStep(m.data, truth)).toBeGreaterThan(0.4);
  });

  it('removes a pure datum step exactly', () => {
    const { m, truth, old } = world(0.45, 0);
    const r = blendSeams(m, old);
    expect(r.shift).toBeCloseTo(0.45, 3);
    expect(Number.isNaN(m.data.find((v) => Number.isNaN(v)) ?? 0)).toBe(false);
    expect(worstStep(m.data, truth)).toBeLessThan(0.002);
  });

  it('eases local disagreement without a step, and leaves measured heights alone', () => {
    for (const [step, wobble] of [[0.45, 0.4], [-1.2, 1], [0.3, 6]]) {
      const { m, truth, old } = world(step, wobble);
      const before = m.data.slice();
      blendSeams(m, old);
      // The fallback's own wobble is a gentle slope; only what the seam adds counts. Pixels are 3.8 m apart.
      expect(worstStep(m.data, truth)).toBeLessThan(0.12 * 3.9 * 1.6 + wobble / 11);
      for (let i = 0; i < before.length; i++) if (!Number.isNaN(before[i])) expect(m.data[i]).toBe(before[i]);
    }
  });

  it('keeps the fallback, on the new datum, away from the seam', () => {
    const { m, truth, old } = world(0.45, 0.3);
    blendSeams(m, old);
    let worst = 0;
    for (let i = 0; i < old.length; i++) if (i % TILE_SIZE > 180) worst = Math.max(worst, Math.abs(m.data[i] - old[i] - 0.45));
    expect(worst).toBeLessThan(0.12);
    expect(truth.length).toBe(m.data.length);
  });

  it('fills an area with no survey at all from the fallback', () => {
    const m = new TileMosaic(15, 28900, 12700, 1, 1);
    const old = new Float32Array(m.data.length).fill(500);
    expect(blendSeams(m, old)).toEqual({ filled: old.length, shift: 0 });
    expect(m.data.every((v) => v === 500)).toBe(true);
  });
});
