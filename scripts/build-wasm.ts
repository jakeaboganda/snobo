// Compiles sim-core/ (Blood) to public/wasm/carve_sim.wasm. Usage: npm run build:wasm
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

/** The language is young and changes between releases, so the version is pinned. */
export const BLOOD_VERSION = '0.0.23';
export const CORE = fileURLToPath(new URL('../sim-core', import.meta.url));
export const WASM = fileURLToPath(new URL('../public/wasm/carve_sim.wasm', import.meta.url));
const env = { ...process.env, PATH: `${join(homedir(), '.blood', 'bin')}${delimiter}${process.env.PATH ?? ''}` };
const run = promisify(execFile);

/** The installed compiler's version, or null. */
export async function bloodVersion(): Promise<string | null> {
  try { return (await run('blood', ['--version'], { env })).stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null; } catch { return null; }
}

/** True when a source file is newer than the module. */
export function stale(): boolean {
  if (!existsSync(WASM)) return true;
  const built = statSync(WASM).mtimeMs;
  const files = [join(CORE, 'package.blood'), ...readdirSync(join(CORE, 'src')).map((f) => join(CORE, 'src', f))];
  return files.some((f) => statSync(f).mtimeMs > built);
}

export async function buildWasm(): Promise<string> {
  mkdirSync(join(WASM, '..'), { recursive: true });
  // Only a finished build replaces the module that is being served.
  const next = `${WASM}.${process.pid}.tmp`;
  await run('blood', ['build', 'carve.root', '--release', '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib', '-o', next], { cwd: CORE, env }).catch((e: { stdout?: string; stderr?: string; message: string }) => {
    throw new Error(`${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message);
  });
  renameSync(next, WASM);
  return `${(statSync(WASM).size / 1024).toFixed(0)} KB`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const v = await bloodVersion();
  if (!v) {
    console.error('Blood is not installed. Run:\n  curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh && sh install.sh\nthen add $HOME/.blood/bin to PATH. It also needs wasm-ld (package "lld") and clang.');
    process.exit(1);
  }
  if (v !== BLOOD_VERSION) console.warn(`Built and tested with Blood ${BLOOD_VERSION}; this is ${v}.`);
  try { console.log(`public/wasm/carve_sim.wasm, ${await buildWasm()}`); } catch (e) { console.error((e as Error).message); process.exit(1); }
}
