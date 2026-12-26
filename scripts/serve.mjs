// Serves the built app from dist/. Usage: node scripts/serve.mjs [port] [host]
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

// The height service is TypeScript; tsx lets plain `node` load it.
import { register } from 'tsx/esm/api';

register();
const { answerDem } = await import('./dem/resorts.ts');
const root = fileURLToPath(new URL('../dist', import.meta.url));
const port = Number(process.argv[2] ?? 8788);
const host = process.argv[3] ?? '127.0.0.1';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.svg': 'image/svg+xml',
};
const SQUASH = new Set(['.html', '.js', '.mjs', '.css', '.json', '.wasm', '.f32']);

http.createServer(async (req, res) => {
  if (req.url?.startsWith('/api/resort-dem')) {
    try { if (await answerDem(req, res)) return; } catch { return void res.destroy(); }
  }
  const fail = (code) => { res.writeHead(code).end(); };
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405);
  let path;
  try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return fail(400); }
  if (path.includes('\0')) return fail(400);
  const file = join(root, path.endsWith('/') ? `${path}index.html` : path);
  if (!file.startsWith(root + sep)) return fail(404);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return fail(404);
  const ext = extname(file);
  const etag = `"${info.size}-${Math.round(info.mtimeMs)}"`;
  const headers = {
    'content-type': TYPES[ext] ?? 'application/octet-stream', etag, vary: 'accept-encoding', 'x-content-type-options': 'nosniff',
    // Names in assets/ change with their contents; everything else is checked each time.
    'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
  if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
  const gzip = SQUASH.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
  res.writeHead(200, { ...headers, ...(gzip ? { 'content-encoding': 'gzip' } : { 'content-length': info.size }) });
  if (req.method === 'HEAD') return res.end();
  const body = createReadStream(file).on('error', () => res.destroy());
  res.on('close', () => body.destroy());
  if (gzip) body.pipe(createGzip({ level: 5 })).pipe(res);
  else body.pipe(res);
}).listen(port, host, () => console.log(`http://${host}:${port}`));
