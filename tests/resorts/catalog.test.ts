import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildCatalog, capacityOf, difficultyFrom, fromOverpass, slugify, splitName, translate, type Source } from '../../src/resorts/catalog.ts';
import { FEATURED } from '../../src/resorts/featured.ts';
import type { ResortArea, ResortIndex } from '../../src/resorts/types.ts';
import { demStamp } from '../../src/resorts/dem.ts';
import { readDem } from '../../src/terrain/ResortDemLoader.ts';

const jp = [{ iso3166_1Alpha2: 'JP', iso3166_2: 'JP-20' }];
/** A straight run down a north-facing hill near Nagano, `from`..`to` in metres north of the origin. */
const line = (east: number, from: number, to: number, grade = 0.3) =>
  Array.from({ length: 11 }, (_, i) => { const n = from + ((to - from) * i) / 10; return [138 + east / 88900, 36.8 + n / 110970, 1500 - n * grade]; });
const run = (id: string, coordinates: number[][], more = {}) => ({
  geometry: { type: 'LineString', coordinates }, properties: { id, name: null, difficulty: null, grooming: null, uses: ['downhill'], skiAreas: ['a'], places: jp, ...more },
});
const lift = (id: string, coordinates: number[][], more = {}) => ({
  geometry: { type: 'LineString', coordinates }, properties: { id, name: null, liftType: 'chair_lift', skiAreas: ['a'], places: jp, ...more },
});
const source = (runs: Source['runs'], lifts: Source['lifts'] = []): Source => ({ areas: [{ geometry: { type: 'Point', coordinates: [138, 36.8] }, properties: { id: 'a', name: '試験スキー場, Test Ski Area', places: jp } }], runs, lifts });
const only = (s: Source) => [...buildCatalog(s).areas.values()][0];

describe('names', () => {
  it('separates Japanese from English and skips readings', () => {
    expect(splitName('ニセコユナイテッド, Niseko United')).toEqual({ ja: 'ニセコユナイテッド', en: 'Niseko United' });
    expect(splitName('白馬乗鞍スキー場, Hakuba Norikura Onsen Ski Resort, はくばのりくらスキーじょう').ja).toBe('白馬乗鞍スキー場');
    expect(splitName('新穂高ロープウェイ, Shin-hotaka rōpuwei, Shinhotaka Ropeway').en).toBe('Shinhotaka Ropeway');
    expect(splitName('Niseko Weiss (ニセコワイス スキー場)')).toEqual({ ja: 'ニセコワイス スキー場', en: 'Niseko Weiss' });
    expect(splitName(null)).toEqual({ ja: '', en: '' });
  });
  it('translates only names it fully knows', () => {
    expect(translate('パノラマコース')).toBe('Panorama Course');
    expect(translate('第３ゲレンデ')).toBe('No. 3 Slope');
    expect(translate('銀嶺コース')).toBe('');
  });
  it('makes address-safe slugs', () => expect(slugify('Ryūō Ski Park')).toBe('ryuo'));
});

describe('runs and lifts', () => {
  it('joins pieces of one run and turns it downhill', () => {
    const a = only(source([run('1', line(0, 0, 400), { name: 'Aコース' }), run('2', line(0, 400, 900), { name: 'Aコース' }), run('3', line(200, 700, 100))]));
    expect(a.runs).toHaveLength(2);
    expect(a.runs[0].lengthM).toBeGreaterThan(890);
    for (const r of a.runs) expect(r.topM).toBeGreaterThan(r.bottomM);
  });
  it('does not guess at a fork', () => {
    expect(only(source([run('1', line(0, 0, 400)), run('2', line(0, 400, 900)), run('3', line(4, 400, 900))])).runs).toHaveLength(3);
  });
  it('keeps neighbouring runs from overlapping', () => {
    for (const r of only(source([run('1', line(0, 0, 900)), run('2', line(24, 0, 900))])).runs) expect(r.estimatedWidthM).toBeLessThanOrEqual(24);
  });
  it('grades unlabelled runs by steepness and finds the steepest 50 m', () => {
    const steep = only(source([run('1', line(0, 0, 900, Math.tan((28 * Math.PI) / 180)))])).runs[0];
    expect(steep.maxPitchDeg).toBeCloseTo(28, 0);
    expect(steep.difficulty).toBe('advanced');
    expect(difficultyFrom('extreme', 10)).toBe('freeride');
  });
  it('gives an outlined run a centreline and a measured width', () => {
    const w = 30 / 88900;
    const l = line(0, 0, 600);
    const ring = [...l.map(([x, y, z]) => [x - w, y, z]), ...l.slice().reverse().map(([x, y, z]) => [x + w, y, z])];
    const s = source([run('1', [...ring, ring[0]])]);
    s.runs[0].geometry = { type: 'Polygon', coordinates: [[...ring, ring[0]]] };
    const r = only(s).runs[0];
    expect(r.estimatedWidthM).toBeGreaterThan(52);
    expect(r.estimatedWidthM).toBeLessThan(68);
    expect(r.lengthM).toBeGreaterThan(560);
  });
  it('points lifts uphill, drops railways and closed lifts, and keeps towers', () => {
    const a = only(source([run('1', line(0, 0, 900))], [lift('1', line(60, 0, 900)), lift('2', line(90, 900, 0), { liftType: 'funicular' }), lift('3', line(90, 900, 0), { status: 'disused' })]));
    expect(a.lifts).toHaveLength(1);
    expect(a.lifts[0].polylineLatLon[0][0]).toBeGreaterThan(a.lifts[0].polylineLatLon[1][0]);
    expect(a.lifts[0].towerCoords).toHaveLength(9);
    expect(capacityOf('chair_lift', null, '第2クワッドリフト')).toBe(4);
  });
  it('reads the same shapes from OpenStreetMap', () => {
    const geometry = line(0, 0, 600).map(([lon, lat]) => ({ lat, lon }));
    const s = fromOverpass([
      { type: 'way', id: 7, tags: { 'piste:type': 'downhill', name: '第1コース' }, geometry },
      { type: 'way', id: 8, tags: { aerialway: 'chair_lift', 'aerialway:occupancy': '2' }, geometry },
      { type: 'way', id: 9, tags: { highway: 'path' }, geometry },
    ], (lat) => 1500 - (lat - 36.8) * 30000, { id: 'a', name: 'X', pref: '20' });
    const { index } = buildCatalog(s);
    expect(index[0]).toMatchObject({ runCount: 1, liftCount: 1, region: 'Hakuba/Nagano' });
  });
});

describe('the shipped catalog', () => {
  const text = readFileSync('public/resorts/index.json', 'utf8');
  const index = JSON.parse(text) as ResortIndex;
  it('covers Japan within its size budget and credits its sources', () => {
    expect(index.resorts.length).toBeGreaterThan(350);
    expect(index.resorts.reduce((s, r) => s + r.runCount, 0)).toBeGreaterThan(3000);
    expect(gzipSync(text).length).toBeLessThan(300 * 1024);
    expect(index.attribution).toMatch(/OpenStreetMap/);
    expect(new Set(index.resorts.map((r) => r.slug)).size).toBe(index.resorts.length);
  });
  it('has every featured resort with sensible runs, lifts and pitches', () => {
    for (const f of FEATURED) {
      const r = index.resorts.find((q) => q.slug === f.slug)!;
      expect(r, f.slug).toBeDefined();
      expect(r.featuredTier).toBe(1);
      expect(r.runCount, f.slug).toBeGreaterThanOrEqual(5);
      expect(r.liftCount, f.slug).toBeGreaterThanOrEqual(1);
      expect(r.verticalDropM, f.slug).toBeGreaterThan(200);
      const a = JSON.parse(readFileSync(`public/resorts/areas/${f.slug}.json`, 'utf8')) as ResortArea;
      for (const q of a.runs) {
        expect(q.maxPitchDeg, `${f.slug} ${q.id}`).toBeGreaterThan(0);
        expect(q.maxPitchDeg, `${f.slug} ${q.id}`).toBeLessThan(55);
        expect(q.estimatedWidthM).toBeGreaterThanOrEqual(10);
        expect(q.topM).toBeGreaterThan(q.bottomM);
      }
      for (const l of a.lifts) expect(l.topM).toBeGreaterThanOrEqual(l.bottomM);
    }
  });
  it('places snow monsters on Zao, Hakkoda and Moriyoshi', () => {
    const rimed = index.resorts.filter((r) => r.biome === 'juhyo').map((r) => r.nameJa).join();
    for (const n of ['蔵王', '八甲田', '森吉']) expect(rimed).toContain(n);
  });
});

describe('streamed heights', () => {
  const meta = { id: 'x', name: 'x', width: 3, height: 2, cellSize: 5, originX: 0, originZ: 0, minElevation: 0, maxElevation: 5, source: '', attribution: '' };
  const bytes = Buffer.concat([Buffer.from('{"done":1,"total":4}\n{"done":4,"total":4}\n'), Buffer.from(`${JSON.stringify({ meta })}\n`), Buffer.from(Float32Array.of(0, 10, 2, 3, 4, 5).buffer)]);
  async function* cut(b: Buffer, n: number) { for (let i = 0; i < b.length; i += n) yield new Uint8Array(b.subarray(i, i + n)); }
  it('reads any chunking', async () => {
    for (const n of [1, 7, 64, 1000]) {
      const seen: number[] = [];
      const s = await readDem(cut(bytes, n), (stage, f) => { if (stage === 'tiles') seen.push(f); });
      expect([...new Float32Array(s.grid)]).toEqual([0, 10, 2, 3, 4, 5]);
      expect(seen).toEqual([0.25, 1]);
    }
  });
  it('rejects a cut-off reply and passes on server errors', async () => {
    await expect(readDem(cut(bytes.subarray(0, -3), 50))).rejects.toThrow(/cut off/);
    await expect(readDem(cut(Buffer.from('{"error":"no tiles"}\n'), 50))).rejects.toThrow('no tiles');
  });
  it('knows an outdated grid by its box', () => {
    const b = { south: 1, west: 2, north: 3, east: 4 };
    expect(demStamp({ bbox: b })).not.toBe(demStamp({ bbox: { ...b, east: 4.1 } }));
  });
});
