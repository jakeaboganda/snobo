/**
 * Build every .sculta script into public/assets/models/<name>.glb, with a preview picture of each and a manifest.
 *
 *   npm run build:assets              everything that changed
 *   npm run build:assets -- --force   everything
 *   npm run build:assets -- helmet    only scripts with "helmet" in the name
 *
 * A line `include name.lib` is replaced by that library from the same folder. Models from elsewhere go in assets/external/.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FROM = join(ROOT, 'assets/sculta');
const EXTERNAL = join(ROOT, 'assets/external');
const OUT = join(ROOT, 'public/assets/models');
const CACHE = join(ROOT, '.cache/asset-previews');
const MANIFEST = join(ROOT, 'public/assets/assets.manifest.json');
const SCULTA = join(ROOT, 'node_modules/sculta-3d/bin/sculta.mjs');
/** Models drawn in place of another when far away: near first. */
const LODS: Record<string, string[]> = { cedar: ['cedar_lod0', 'cedar_lod1'], birch: ['birch_lod0'], juhyo: ['juhyo_lod0'] };
/** Largest sane size of each kind of thing, metres. */
const LIMIT: Record<string, number> = { gear: 2.2, resort: 80, foliage: 20, external: 80 };

interface Finding { severity?: string; code?: string; rule?: string; message?: string }
export interface AssetEntry { file: string; kind: string; triangles: number; meshes: number; min: number[]; max: number[]; materials: string[]; bytes: number; source: string; watertight: boolean; lint: { errors: number; warnings: Record<string, number> } }

const run = (args: string[], cwd = ROOT): Promise<{ code: number; out: string }> => new Promise((done) => {
  execFile(process.execPath, [SCULTA, ...args], { cwd, maxBuffer: 1 << 26 }, (e, out, err) => done({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: out + err }));
});

export function expand(file: string): string {
  return readFileSync(file, 'utf8').replace(/^include (\S+)$/gm, (_, lib: string) => readFileSync(join(dirname(file), `${lib}.sculta`), 'utf8'));
}

type Mat = number[];
const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function times(a: Mat, b: Mat): Mat {
  return Array.from({ length: 16 }, (_, i) => { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + (i % 4)] * b[(i >> 2) * 4 + k]; return s; });
}
interface Node { mesh?: number; children?: number[]; matrix?: Mat; translation?: number[]; rotation?: number[]; scale?: number[] }
function local(n: Node): Mat {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], [a, b, c] = n.scale ?? [1, 1, 1], t = n.translation ?? [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0, 2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0,
    2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0, t[0], t[1], t[2], 1];
}

/** Triangle count, box and materials straight from the file that ships. */
export function readGlb(bytes: Buffer): Pick<AssetEntry, 'triangles' | 'meshes' | 'min' | 'max' | 'materials'> {
  if (bytes.toString('ascii', 0, 4) !== 'glTF') throw new Error('not a .glb');
  const g = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let triangles = 0, meshes = 0;
  const visit = (i: number, parent: Mat): void => {
    const n: Node = g.nodes[i], m = times(parent, local(n));
    if (n.mesh !== undefined) for (const p of g.meshes[n.mesh].primitives) {
      const at = g.accessors[p.attributes.POSITION];
      meshes++;
      triangles += (p.indices === undefined ? at.count : g.accessors[p.indices].count) / 3;
      for (let c = 0; c < 8; c++) {
        const v = [0, 1, 2].map((k) => ((c >> k) & 1 ? at.max[k] : at.min[k]));
        for (let k = 0; k < 3; k++) { const w = m[k] * v[0] + m[4 + k] * v[1] + m[8 + k] * v[2] + m[12 + k]; min[k] = Math.min(min[k], w); max[k] = Math.max(max[k], w); }
      }
    }
    n.children?.forEach((c) => visit(c, m));
  };
  for (const r of g.scenes[g.scene ?? 0].nodes) visit(r, IDENTITY);
  const round = (v: number[]) => v.map((x) => +x.toFixed(4));
  return { triangles, meshes, min: round(min), max: round(max), materials: [...new Set<string>((g.materials ?? []).map((m: { name?: string }) => m.name ?? 'unnamed'))].sort() };
}

async function build(file: string, kind: string): Promise<AssetEntry> {
  const name = basename(file, '.sculta'), glb = join(OUT, `${name}.glb`), script = join(CACHE, `${name}.sculta`);
  const text = expand(file);
  writeFileSync(script, text);
  const made = await run(['eval', '--strict', '--critique', '--profile', 'visual', '--scene', '--out', glb, '--render', join(CACHE, `${name}_quad.png`), '--view', 'quad', '--size', '1024', script]);
  if (made.code) throw new Error(`${name}: ${made.out.split('\n').find((l) => l.startsWith('ERR')) ?? made.out.slice(0, 400)}`);
  // Every part has to come back closed: WT=ok, no non-manifold edges (NM) and no open borders (B).
  const parts = [...made.out.matchAll(/WT=(\S+) NM=(\d+) B=(\d+)/g)];
  const watertight = parts.length > 0 && parts.every((p) => p[1] === 'ok' && p[2] === '0' && p[3] === '0');
  if (!watertight) throw new Error(`${name}: a part is not watertight`);
  const linted = await run(['lint', '--json', '--profile', 'visual', '--scene', script]);
  const warnings: Record<string, number> = {};
  let errors = 0;
  for (const f of findings(linted.out)) {
    const code = f.code ?? f.rule ?? 'OTHER';
    if (/err/i.test(f.severity ?? '')) errors++;
    else if (/warn/i.test(f.severity ?? '')) warnings[code] = (warnings[code] ?? 0) + 1;
  }
  if (errors) throw new Error(`${name}: lint found ${errors} errors\n${linted.out.slice(0, 800)}`);
  return entry(glb, kind, createHash('sha256').update(text).digest('hex').slice(0, 16), watertight, { errors, warnings });
}

function findings(out: string): Finding[] {
  const json = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  const list = json.findings ?? json.lint?.findings ?? json.lint;
  if (!Array.isArray(list)) throw new Error(`sculta lint changed its output: ${Object.keys(json)}`);
  return list;
}

function entry(glb: string, kind: string, source: string, watertight: boolean, lint: AssetEntry['lint']): AssetEntry {
  const bytes = readFileSync(glb), info = readGlb(bytes), size = Math.max(...info.max.map((v, k) => v - info.min[k]));
  if (!(size > 0.02 && size < LIMIT[kind])) throw new Error(`${basename(glb)} is ${size.toFixed(2)} m across, which cannot be right`);
  return { file: `assets/models/${basename(glb)}`, kind, ...info, bytes: bytes.length, source, watertight, lint };
}

async function convert(file: string): Promise<AssetEntry> {
  const glb = join(OUT, `${basename(file, extname(file))}.glb`);
  const r = await run(['convert', file, '-o', glb, '--to-unit', 'm', '--to-up', 'y', '--repair']);
  if (r.code) throw new Error(`${basename(file)}: ${r.out.slice(0, 400)}`);
  return entry(glb, 'external', createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16), false, { errors: 0, warnings: {} });
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force'), only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  for (const d of [OUT, CACHE]) mkdirSync(d, { recursive: true });
  const old: Record<string, AssetEntry> = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')).models : {};
  const models: Record<string, AssetEntry> = {}, failed: string[] = [];
  const jobs: { name: string; work: () => Promise<AssetEntry>; hash: string }[] = [];
  for (const kind of readdirSync(FROM)) for (const f of readdirSync(join(FROM, kind))) {
    if (!f.endsWith('.sculta') || f.endsWith('.lib.sculta')) continue;
    const path = join(FROM, kind, f);
    jobs.push({ name: basename(f, '.sculta'), work: () => build(path, kind), hash: createHash('sha256').update(expand(path)).digest('hex').slice(0, 16) });
  }
  if (existsSync(EXTERNAL)) for (const f of readdirSync(EXTERNAL)) if (/\.(glb|gltf|obj|stl|3mf|step|ply)$/i.test(f)) {
    const path = join(EXTERNAL, f);
    jobs.push({ name: basename(f, extname(f)), work: () => convert(path), hash: createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16) });
  }
  const queue = [...jobs];
  await Promise.all(Array.from({ length: Math.min(6, availableParallelism()) }, async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      const kept = old[j.name], fresh = kept?.source === j.hash && existsSync(join(OUT, `${j.name}.glb`));
      if (kept && ((fresh && !force) || (only.length && !only.some((o) => j.name.includes(o))))) { models[j.name] = kept; continue; }
      try {
        const e = (models[j.name] = await j.work());
        console.log(`${j.name.padEnd(24)} ${String(e.triangles).padStart(6)} triangles ${(e.bytes / 1024).toFixed(0).padStart(5)} KB  ${e.max.map((v, k) => (v - e.min[k]).toFixed(2)).join(' x ')} m`);
      } catch (e) { failed.push((e as Error).message); }
    }
  }));
  const sorted = Object.fromEntries(Object.entries(models).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(MANIFEST, `${JSON.stringify({ tool: 'sculta-3d 0.5.1', lods: LODS, models: sorted }, null, 1)}\n`);
  console.log(`${Object.keys(models).length} models, ${(Object.values(models).reduce((s, e) => s + e.bytes, 0) / 1048576).toFixed(2)} MB. Previews are in .cache/asset-previews.`);
  if (failed.length) { console.error(failed.join('\n')); process.exitCode = 1; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
