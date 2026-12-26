import { describe, expect, it } from 'vitest';
import { decodeGsiElevation, decodeGsiTile, fillFromCoarser, fillVoids, TileMosaic, TILE_SIZE } from '../src/geo/gsi.ts';
import { EnuProjection, latLonToTile, metersPerDegLon } from '../src/geo/projection.ts';
import { DemTerrainField } from '../src/terrain/DemTerrainField.ts';
import { groomCorridor } from '../src/terrain/groom.ts';
import { PisteSpline } from '../src/terrain/PisteSpline.ts';
import { Mountain } from '../src/terrain/Mountain.ts';
import { COURSES } from '../src/terrain/courses.ts';

describe('GSI decoding', () => {
  it('decodes positive, negative and NoData pixels', () => {
    expect(decodeGsiElevation(0, 0, 0)).toBe(0);
    expect(decodeGsiElevation(1, 134, 160)).toBeCloseTo(1000, 6); // 100000 cm
    expect(decodeGsiElevation(255, 255, 255)).toBeCloseTo(-0.01, 6);
    expect(decodeGsiElevation(128, 0, 0)).toBeNaN();
    expect(decodeGsiElevation(127, 255, 255)).toBeCloseTo(83886.07, 2);
  });
  it('handles RGB and RGBA rasters', () => {
    expect(Array.from(decodeGsiTile([0, 0, 100, 128, 0, 0], 3))).toEqual([1, NaN]);
    expect(Array.from(decodeGsiTile([0, 0, 100, 255, 0, 0, 100, 0], 4))).toEqual([1, NaN]);
  });
  it('only fills voids from lower-priority layers', () => {
    const top = Float32Array.from([1, NaN, NaN]);
    expect(fillVoids(top, [9, 2, NaN])).toBe(1);
    expect(Array.from(top)).toEqual([1, 2, NaN]);
  });
  it('upsamples a zoom-14 tile into zoom-15 voids without shifting it', () => {
    const coarse = new TileMosaic(14, 10, 20, 1, 1);
    const ramp = new Float32Array(TILE_SIZE ** 2).map((_, i) => (i % TILE_SIZE) + 0.5); // value = pixel-space x
    coarse.fillTile(10, 20, ramp);
    const fine = new TileMosaic(15, 20, 40, 2, 2);
    fine.data[0] = 777;
    fillFromCoarser(fine, coarse);
    expect(fine.data[0]).toBe(777);
    // Fine pixel 200's centre lies at 200.5 / 2 coarse pixels.
    expect(fine.data[100 * fine.width + 200]).toBeCloseTo(100.25, 3);
  });
});

describe('ENU projection', () => {
  const origin = { lat: 36.8917, lon: 138.1568 };
  it('uses true metres, not Mercator metres', () => {
    expect(metersPerDegLon(36.8917)).toBeCloseTo(89030, -2);
    const p = new EnuProjection(origin).toLocal(36.9017, 138.1668);
    expect(p.x).toBeCloseTo(890.3, 0);
    expect(p.z).toBeCloseTo(-1109.7, 1); // north is -z
    const t0 = latLonToTile(origin.lat, origin.lon, 15);
    const t1 = latLonToTile(origin.lat, origin.lon + 0.01, 15);
    const mercator = (t1.x - t0.x) * (40075016.7 / 2 ** 15);
    expect(mercator / p.x).toBeCloseTo(1 / Math.cos((36.8917 * Math.PI) / 180), 2);
  });
  it('round-trips and is square on the ground', () => {
    const e = new EnuProjection(origin);
    const l = e.toLatLon(1234, -987);
    const b = e.toLocal(l.lat, l.lon);
    expect(b.x).toBeCloseTo(1234, 6);
    expect(b.z).toBeCloseTo(-987, 6);
  });
});

describe('DemTerrainField', () => {
  const w = 40;
  const h = 30;
  const data = new Float32Array(w * h).map((_, i) => 100 + 20 * Math.sin((i % w) * 0.4) + 12 * Math.cos(Math.floor(i / w) * 0.5));
  const f = new DemTerrainField({ data, width: w, height: h, cellSize: 5, originX: -50, originZ: 20 });

  it('interpolates every sample, including the borders', () => {
    for (let r = 0; r < h; r += 1) for (let c = 0; c < w; c += 1) expect(f.getHeightAt(-50 + c * 5, 20 + r * 5)).toBeCloseTo(data[r * w + c], 2);
  });
  it('reproduces a plane and its normal exactly in the interior', () => {
    const p = new DemTerrainField({ data: new Float32Array(900).map((_, i) => 0.3 * (i % 30) * 5 - 0.2 * Math.floor(i / 30) * 5), width: 30, height: 30, cellSize: 5, originX: 0, originZ: 0 });
    const s = p.sample(71.3, 66.6, { h: 0, hx: 0, hz: 0 });
    expect(s.hx).toBeCloseTo(0.3, 3);
    expect(s.hz).toBeCloseTo(-0.2, 3);
    expect(p.getNormalAt(71.3, 66.6).y).toBeCloseTo(1 / Math.hypot(0.3, 0.2, 1), 4);
  });
  it('has analytic slopes matching finite differences', () => {
    const s = { h: 0, hx: 0, hz: 0 };
    for (const [x, z] of [[3.3, 77.7], [20, 60], [44.9, 101]]) {
      f.sample(x, z, s);
      expect(s.hx).toBeCloseTo((f.getHeightAt(x + 0.05, z) - f.getHeightAt(x - 0.05, z)) / 0.1, 1);
      expect(s.hz).toBeCloseTo((f.getHeightAt(x, z + 0.05) - f.getHeightAt(x, z - 0.05)) / 0.1, 1);
    }
  });
  it('has a C1 normal: slope and curvature are continuous across cell boundaries', () => {
    const a = { h: 0, hx: 0, hz: 0 };
    const slope = (x: number) => f.sample(x, 61.7, a).hx;
    const e = 0.02;
    for (let c = 4; c < 30; c++) {
      const x = -50 + c * 5;
      const left = (slope(x) - slope(x - e)) / e;
      const right = (slope(x + e) - slope(x)) / e;
      expect(Math.abs(slope(x + 1e-6) - slope(x - 1e-6))).toBeLessThan(1e-4);
      expect(Math.abs(left - right)).toBeLessThan(0.02);
    }
  });
});

describe('piste corridor', () => {
  const spline = new PisteSpline([{ x: 100, z: 20 }, { x: 100, z: 100 }, { x: 100, z: 180 }], 20);
  it('reports arc length and signed lateral offset', () => {
    const q = spline.nearest(93, 60, { s: 0, d: 0, tx: 0, tz: 0 });
    expect(q.s).toBeCloseTo(40, 1);
    expect(q.d).toBeCloseTo(7, 2); // heading south, west is on the right
    const p = spline.at(40, 7);
    expect(p.x).toBeCloseTo(93, 2);
    expect(p.z).toBeCloseTo(60, 2);
  });
  it('removes micro-noise inside the corridor, keeps the grade, and leaves the rest alone', () => {
    const w = 41;
    let k = 1;
    const rnd = () => ((k = (k * 16807) % 2147483647) / 2147483647 - 0.5) * 0.6;
    const noise = new Float32Array(w * w).map(rnd);
    const grid = { data: noise.map((n, i) => n - Math.floor(i / w) * 5 * 0.3), width: w, height: w, cellSize: 5, originX: 0, originZ: 0 };
    const g = groomCorridor(grid, spline);
    const rms = (d: Float32Array) => {
      let s = 0; let n = 0;
      for (let r = 8; r < 32; r++) for (let c = 18; c < 23; c++) { s += (d[r * w + c] + r * 1.5) ** 2; n++; }
      return Math.sqrt(s / n);
    };
    expect(rms(g.data)).toBeLessThan(rms(grid.data) * 0.6);
    expect((g.data[10 * w + 20] - g.data[30 * w + 20]) / 100).toBeCloseTo(0.3, 1);
    expect(g.data[20 * w + 2]).toBe(grid.data[20 * w + 2]);
  });
});

describe('procedural fallback', () => {
  it.each(COURSES.map((c) => [c.id, c] as const))('%s keeps the surveyed drop and classifies snow', (_id, course) => {
    const m = Mountain.create(course, null);
    expect(m.procedural).toBe(true);
    const a = m.spline.at(m.runStart + 10);
    const b = m.spline.at(m.runEnd);
    const drop = m.field.getHeightAt(a.x, a.z) - m.field.getHeightAt(b.x, b.z);
    const survey = course.points[0][2] - course.points[course.points.length - 1][2];
    expect(Math.abs(drop - survey)).toBeLessThan(survey * 0.08 + 6);
    const mid = m.spline.length / 2;
    const at = (d: number) => { const p = m.spline.at(mid, d); return m.getSurfaceAt(p.x, p.z); };
    expect(at(0)).toBe(course.surface);
    expect(at(course.halfWidth)).toBe('chopped_shoulder');
  });
});
