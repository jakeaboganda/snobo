/**
 * Seed the run splines, neighbouring pistes and lift lines from OpenStreetMap, and stamp
 * run points with baked DEM elevations (used by the procedural fallback).
 * Run `npm run fetch-dem` first. Output is committed, so this is only needed to refresh data.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnuProjection } from '../src/geo/projection.ts';
import { REGIONS, type TerrainMeta } from '../src/geo/regions.ts';

net.setDefaultAutoSelectFamilyAttemptTimeout(5000); // Node's 250 ms default is too short for distant hosts
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
type P = [lat: number, lon: number];

/** A run is a chain of OSM ways, optionally clipped to the points nearest `from`/`to`, plus manual links. */
type Leg = { way: number; from?: P; to?: P } | { via: P[] };
const RUNS: Record<string, { region: string; legs: Leg[] }> = {
  // OSM's Joshi Kokutai ends at the Champion lift, not on Hotel Main. This follows upper Joshi Kokutai,
  // links across to Hotel B, and drops onto Hotel Main.
  'joshi-hotel-main': {
    region: 'akakura-kanko',
    legs: [
      { way: 455394449, to: [36.8891, 138.1563] },
      { way: 455394451, from: [36.8873, 138.158], to: [36.8871, 138.1589] },
      { way: 455394455, from: [36.8861, 138.1602] },
    ],
  },
  'champion-a': { region: 'akakura-kanko', legs: [{ way: 455394439 }] },
  'riesen-slalom': { region: 'hakuba-happo', legs: [{ way: 454576787 }, { way: 454576788 }, { way: 1560753385 }] },
  'madarao-giant': { region: 'madarao', legs: [{ way: 1558726968 }, { way: 993979194, to: [36.85065, 138.284] }] }, // stops short of the flat lift queue
};

interface OsmElement { type: string; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[] }

async function overpass(id: string): Promise<OsmElement[]> {
  const file = path.join(ROOT, '.cache/osm', `${id}.json`);
  const cached = await readFile(file, 'utf8').catch(() => null);
  if (cached) return JSON.parse(cached).elements;
  const b = REGIONS[id].bbox;
  const box = `(${b.south},${b.west},${b.north},${b.east})`;
  const q = `[out:json][timeout:60];(way["piste:type"="downhill"]${box};way["aerialway"]${box};);out tags geom;`;
  const res = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST', body: new URLSearchParams({ data: q }), headers: { 'User-Agent': 'snow-terrain-tool/1.0' },
  });
  if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
  const text = await res.text();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return JSON.parse(text).elements;
}

const round = (n: number, d: number) => Number(n.toFixed(d));
const out: { attribution: string; runs: Record<string, number[][]>; regions: Record<string, { pistes: P[][]; lifts: { name: string; type: string; points: P[] }[] }> } = {
  attribution: '© OpenStreetMap contributors (ODbL)', runs: {}, regions: {},
};

for (const id of Object.keys(REGIONS)) {
  const elements = await overpass(id);
  const byId = new Map(elements.map((e) => [e.id, e]));
  const pts = (e: OsmElement): P[] => (e.geometry ?? []).map((g) => [round(g.lat, 6), round(g.lon, 6)]);
  out.regions[id] = {
    pistes: elements.filter((e) => e.tags?.['piste:type'] && e.geometry && e.tags.area !== 'yes').map(pts)
      .filter((p) => p.length > 1 && p[0].join() !== p[p.length - 1].join()),
    lifts: elements.filter((e) => ['gondola', 'chair_lift'].includes(e.tags?.aerialway ?? '')).map((e) => ({
      name: e.tags?.['name:en'] ?? e.tags?.name ?? '', type: e.tags!.aerialway, points: pts(e),
    })),
  };

  const meta: TerrainMeta = JSON.parse(await readFile(path.join(ROOT, `public/terrain/${id}.meta.json`), 'utf8'));
  const raw = await readFile(path.join(ROOT, `public/terrain/${id}.f32`));
  const grid = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const proj = new EnuProjection(REGIONS[id].origin);
  const elevation = ([lat, lon]: P) => {
    const { x, z } = proj.toLocal(lat, lon);
    const c = Math.round((x - meta.originX) / meta.cellSize);
    const r = Math.round((z - meta.originZ) / meta.cellSize);
    return grid[Math.min(meta.height - 1, Math.max(0, r)) * meta.width + Math.min(meta.width - 1, Math.max(0, c))];
  };
  const dist = (a: P, b: P) => {
    const p = proj.toLocal(...a);
    const q = proj.toLocal(...b);
    return Math.hypot(p.x - q.x, p.z - q.z);
  };

  for (const [runId, run] of Object.entries(RUNS)) {
    if (run.region !== id) continue;
    const line: P[] = [];
    for (const leg of run.legs) {
      if ('via' in leg) { line.push(...leg.via); continue; }
      const way = byId.get(leg.way);
      if (!way) throw new Error(`OSM way ${leg.way} is missing`);
      let p = pts(way);
      const nearest = (t: P) => p.reduce((best, q, i) => (dist(q, t) < dist(p[best], t) ? i : best), 0);
      const from = leg.from ? nearest(leg.from) : 0;
      const to = leg.to ? nearest(leg.to) : p.length - 1;
      p = p.slice(from, to + 1);
      line.push(...p.filter((q) => !line.length || dist(line[line.length - 1], q) > 1));
    }
    // Even ~35 m control spacing removes hand-digitising kinks before the Catmull-Rom fit.
    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + dist(line[i - 1], line[i]));
    const total = cum[cum.length - 1];
    const n = Math.round(total / 35);
    out.runs[runId] = Array.from({ length: n + 1 }, (_, k) => {
      const s = (total * k) / n;
      let i = 1;
      while (i < cum.length - 1 && cum[i] < s) i++;
      const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1]);
      const p: P = [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
      return [round(p[0], 6), round(p[1], 6), round(elevation(p), 1)];
    });
    const r = out.runs[runId];
    console.log(`${runId}: ${total.toFixed(0)} m, ${r[0][2]} -> ${r[r.length - 1][2]} m`);
  }
}
await writeFile(path.join(ROOT, 'src/terrain/data/osm.json'), JSON.stringify(out) + '\n');
