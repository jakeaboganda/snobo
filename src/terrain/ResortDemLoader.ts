import type { TerrainMeta } from '../geo/regions.ts';
import { demStamp } from '../resorts/dem.ts';
import type { ResortIndexEntry } from '../resorts/types.ts';
import { gridFromBuffer } from './load.ts';
import type { BakedTerrain } from './Mountain.ts';

/** `tiles`: the server is collecting height tiles. `copy`: the finished grid is on its way here. */
export type DemProgress = (stage: 'tiles' | 'copy', fraction: number) => void;

interface Stored { meta: TerrainMeta; grid: ArrayBuffer; context: ArrayBuffer }

const DB = 'resort-dem';
const STORE = 'grids';

function open(): Promise<IDBDatabase> {
  return new Promise((ok, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
    r.onblocked = () => fail(new Error('blocked'));
  });
}

async function query<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((ok, fail) => {
      const t = db.transaction(STORE, mode);
      const r = run(t.objectStore(STORE));
      t.oncomplete = () => ok(r.result);
      t.onerror = t.onabort = () => fail(t.error ?? r.error);
    });
  } finally { db.close(); }
}

/** Resorts whose heights are stored in this browser. */
export async function storedResorts(): Promise<string[]> {
  if (typeof indexedDB === 'undefined') return [];
  return query('readonly', (s) => s.getAllKeys()).then((k) => k.map(String), () => []);
}

const baked = (s: Stored): BakedTerrain => ({
  meta: s.meta, grid: gridFromBuffer(s.grid, s.meta),
  context: s.meta.context && s.context.byteLength === s.meta.context.width * s.meta.context.height * 4 ? gridFromBuffer(s.context, s.meta.context) : null,
});

/**
 * Read the server's reply: JSON lines while it works, one line of metadata, then raw heights.
 * Separate from fetching so it can be tested with any chunking.
 */
export async function readDem(chunks: AsyncIterable<Uint8Array>, progress?: DemProgress): Promise<Stored> {
  const text = new TextDecoder();
  let head: Uint8Array[] = [];
  let meta: TerrainMeta | null = null;
  let body = new Uint8Array(0);
  let got = 0;
  for await (let chunk of chunks) {
    while (!meta && chunk.length) {
      const end = chunk.indexOf(10);
      if (end < 0) { head.push(chunk); break; }
      head.push(chunk.subarray(0, end));
      const line = text.decode(join(head));
      head = [];
      chunk = chunk.subarray(end + 1);
      const m = JSON.parse(line) as { done?: number; total?: number; meta?: TerrainMeta; error?: string };
      if (m.error) throw new Error(m.error);
      if (m.meta) {
        meta = m.meta;
        body = new Uint8Array(meta.width * meta.height * 4 + (meta.context ? meta.context.width * meta.context.height * 4 : 0));
      } else if (m.total) progress?.('tiles', m.done! / m.total);
    }
    if (!meta || !chunk.length) continue;
    if (got + chunk.length > body.length) throw new Error('More height data than expected');
    body.set(chunk, got);
    got += chunk.length;
    progress?.('copy', got / body.length);
  }
  if (!meta || got !== body.length) throw new Error('The height data was cut off');
  const n = meta.width * meta.height * 4;
  return { meta, grid: body.buffer.slice(0, n), context: body.buffer.slice(n) };
}

function join(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const r = body.getReader();
  try {
    for (;;) {
      const { done, value } = await r.read();
      if (done) return;
      yield value;
    }
  } finally { void r.cancel().catch(() => undefined); }
}

/** Heights for a resort: from this browser if it has them, otherwise from the server. */
export async function loadResortDem(r: ResortIndexEntry, progress?: DemProgress, signal?: AbortSignal): Promise<BakedTerrain> {
  const stamp = demStamp(r);
  const has = typeof indexedDB !== 'undefined';
  if (has) {
    const s = await query<Stored | undefined>('readonly', (o) => o.get(r.slug)).catch(() => undefined);
    if (s?.meta.stamp === stamp) { try { return baked(s); } catch { /* damaged copy: fetch again */ } }
  }
  const res = await fetch(`${import.meta.env.BASE_URL}api/resort-dem/${r.slug}`, { signal }).catch((e: Error) => { throw e.name === 'AbortError' ? e : new Error('the height server cannot be reached. Resorts marked Offline still work'); });
  if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('octet-stream')) throw new Error('this server could not provide its heights');
  const s = await readDem(chunksOf(res.body), progress);
  const terrain = baked(s);
  if (has) void query('readwrite', (o) => o.put(s, r.slug)).catch(() => undefined); // private windows may refuse; riding still works
  return terrain;
}
