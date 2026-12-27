/** Height grids for catalog resorts: ready-made, cached, or baked now. Answers `/api/resort-dem/:slug`. */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Region, TerrainMeta } from '../../src/geo/regions.ts';
import { demStamp } from '../../src/resorts/dem.ts';
import type { ResortIndex, ResortIndexEntry } from '../../src/resorts/types.ts';
import { bake, describe, photoTile, ROOT, save } from './bake.ts';

export const SHIPPED = path.join(ROOT, 'public/terrain/resorts');
export const CACHED = path.join(ROOT, '.cache/resorts');

let index: { at: number; list: Map<string, ResortIndexEntry> } | null = null;
export async function catalog(): Promise<Map<string, ResortIndexEntry>> {
  const file = path.join(ROOT, 'public/resorts/index.json');
  const at = (await stat(file)).mtimeMs;
  if (index?.at !== at) index = { at, list: new Map((JSON.parse(await readFile(file, 'utf8')) as ResortIndex).resorts.map((r) => [r.slug, r])) };
  return index.list;
}

const regionOf = (r: ResortIndexEntry): Region => ({ id: r.slug, name: r.nameEn, bbox: r.bbox, origin: { lat: r.lat, lon: r.lon } });

/** The folder holding a finished, current grid for this resort, if there is one. */
export async function findBaked(r: ResortIndexEntry): Promise<{ dir: string; meta: TerrainMeta } | null> {
  for (const dir of [SHIPPED, CACHED]) {
    const meta = await readFile(path.join(dir, `${r.slug}.meta.json`), 'utf8').then((s) => JSON.parse(s) as TerrainMeta, () => null);
    if (meta?.stamp !== demStamp(r)) continue;
    const size = await stat(path.join(dir, `${r.slug}.f32`)).then((s) => s.size, () => -1);
    if (size === meta.width * meta.height * 4) return { dir, meta };
  }
  return null;
}

type Listener = (done: number, total: number) => void;
const running = new Map<string, { job: Promise<{ dir: string; meta: TerrainMeta }>; listeners: Set<Listener>; last: [number, number] }>();

/** Bake a resort unless that is already done or under way. */
export async function ensureBaked(r: ResortIndexEntry, dir = CACHED, listen?: Listener): Promise<{ dir: string; meta: TerrainMeta }> {
  const ready = await findBaked(r);
  if (ready) return ready;
  let run = running.get(r.slug);
  if (!run) {
    const listeners = new Set<Listener>();
    const started = { listeners, last: [0, 1] as [number, number], job: null as unknown as Promise<{ dir: string; meta: TerrainMeta }> };
    started.job = (async () => {
      const b = await bake(regionOf(r), (done, total) => { started.last = [done, total]; for (const l of listeners) l(done, total); });
      b.meta.stamp = demStamp(r);
      await save(dir, b);
      console.log(describe(b));
      return { dir, meta: b.meta };
    })().finally(() => running.delete(r.slug));
    running.set(r.slug, started);
    run = started;
  }
  if (listen) { run.listeners.add(listen); listen(...run.last); }
  try { return await run.job; } finally { if (listen) run.listeners.delete(listen); }
}

/**
 * One streamed reply: lines of JSON progress, then a line with the metadata, then the raw heights and the backdrop.
 * Returns false when the address is not ours.
 */
export async function answerDem(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  // Aerial pictures around the resorts: zoom 13 over Japan and nothing else.
  const p = /^\/api\/resort-dem\/photo\/13\/(\d{4})\/(\d{4})\.jpg$/.exec(req.url ?? '');
  if (p) {
    const [x, y] = [Number(p[1]), Number(p[2])];
    const ok = req.method === 'GET' && x >= 6890 && x <= 7450 && y >= 2850 && y <= 3600;
    const bytes = ok ? await photoTile(13, x, y).catch(() => null) : null;
    if (bytes?.length) res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': bytes.length, 'cache-control': 'public, max-age=604800', 'x-content-type-options': 'nosniff' }).end(bytes);
    else res.writeHead(ok && !bytes ? 502 : 404).end();
    return true;
  }
  const m = /^\/api\/resort-dem(?:\/([^/?]*))?\/?(?:\?.*)?$/.exec(req.url ?? '');
  if (!m) return false;
  const refuse = (code: number, error: string) => { res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({ error })); return true; };
  if (req.method !== 'GET') return refuse(405, 'GET only');
  const list = await catalog().catch(() => null);
  if (!list) return refuse(503, 'No resort catalog. Run: npm run sync-resorts');
  if (!m[1]) {
    // Which resorts need no download.
    const ready = (await Promise.all([...list.values()].map(async (r) => ((await findBaked(r)) ? r.slug : '')))).filter(Boolean);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ready }));
    return true;
  }
  const r = /^[a-z0-9-]+$/.test(m[1]) ? list.get(m[1]) : undefined;
  if (!r) return refuse(404, 'Unknown resort');
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  let shown = -1;
  try {
    const { dir, meta } = await ensureBaked(r, CACHED, (done, total) => {
      const pct = Math.floor((100 * done) / total);
      if (pct !== shown && !res.destroyed) { shown = pct; res.write(`${JSON.stringify({ done, total })}\n`); }
    });
    if (res.destroyed) return true;
    res.write(`${JSON.stringify({ meta })}\n`);
    await pipeline(createReadStream(path.join(dir, `${r.slug}.f32`)), res, { end: false });
    await pipeline(createReadStream(path.join(dir, meta.context!.file)), res);
  } catch (e) {
    if (!res.destroyed) res.end(`${JSON.stringify({ error: (e as Error).message })}\n`);
  }
  return true;
}
