/**
 * Films the scripted tour in src/demo/director.ts and checks the film.
 *
 *   npm run record:demo              measure, film, join and check everything
 *   npm run record:demo -- snow      film these shots again and keep the others
 *   npm run record:demo -- join      only join and check what has been filmed
 *
 * Speed is measured first, in one uninterrupted run at the speed of the clock. The film itself is made frame by frame
 * on a clock of its own, so it is smooth on any computer and says nothing about speed: the performance overlay in it
 * shows the numbers from the live run. Needs Chrome or Chromium with WebGPU, and ffmpeg.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { availableMemory } from 'node:process';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer } from 'vite';
import type { AssetEntry } from '../assets/build-sculta-assets.ts';
import type { Shot } from '../../src/demo/director.ts';

const ROOT = join(import.meta.dirname, '../..');
const OUT = join(ROOT, 'artifacts');
const PARTS = join(ROOT, '.cache/demo');
const FPS = 60;
const SIZE = { width: 1920, height: 1080 };
/** Pages filming side by side. Each takes about 1.3 GB, and the computer keeps some memory for everybody else. */
const CREWS = Math.max(1, Math.min(3, Math.floor((availableMemory() - 1.2e9) / 1.3e9)));
const RATE = 48000;

interface Live { shot: string; cut: string; frames: number[]; tick: number; last: { fps: number; ms: number; worst: number; cpu: number; tick: number }; calls: number }
interface Still { file: string; label: string; spare?: boolean; blank: boolean }

const CHROME = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((f) => f && existsSync(f));
const has = (codec: string) => spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=1920x1080:d=0.1', '-c:v', codec, '-f', 'null', '-']).status === 0;
const ENCODER = ([['libx264', ['-preset', 'fast', '-crf', '17']], ['h264_nvenc', ['-preset', 'p5', '-profile:v', 'main', '-bf', '0', '-cq', '19', '-b:v', '0']], ['libopenh264', ['-b:v', '24M']]] as const).find(([c]) => has(c));

/** The shots are kept in high quality; the finished film is made to be sent to people. */
const SMALLER: Record<string, string[]> = { libx264: ['-crf', '22', '-maxrate', '14M', '-bufsize', '28M'], h264_nvenc: ['-cq', '26', '-maxrate', '14M', '-bufsize', '28M'], libopenh264: ['-b:v', '12M'] };

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args); let out = ''; let err = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('error', fail);
    p.on('close', (code) => (code ? fail(new Error(`${cmd}: ${err.slice(-800)}`)) : ok(out + err)));
  });
}

// Runs in the page, where these exist.
declare const window: any; declare const document: any; declare const OfflineAudioContext: any; 

async function open(browser: Browser, base: string, demo: string, trouble: string[], frames = 0): Promise<Page> {
  const page = await (await browser.newContext({ viewport: SIZE, deviceScaleFactor: 1 })).newPage();
  page.setDefaultTimeout(120_000);
  // The script runner wraps named functions in a helper that pages do not have.
  await page.addInitScript({ content: 'globalThis.__name = (f) => f;' });
  page.on('console', (m) => { if (m.type() === 'error' || (m.type() === 'warning' && /shader|wgsl|glsl|webgpu|THREE/i.test(m.text()))) trouble.push(`${m.type()}: ${m.text().slice(0, 400)}`); });
  page.on('pageerror', (e) => trouble.push(`error: ${(e.stack ?? String(e)).slice(0, 400)}`));
  if (frames) await page.addInitScript(([n, rate, fps]) => {
    const real = window.requestAnimationFrame.bind(window); const drop = window.cancelAnimationFrame.bind(window);
    window.__queue = []; window.__manual = false; let id = 1e6;
    const wait = (f: unknown) => { window.__queue.push([++id, f]); return id; };
    window.requestAnimationFrame = (f: (t: number) => void) => (window.__manual ? wait(f) : real((t: number) => { if (window.__manual) wait(f); else f(t); }));
    window.cancelAnimationFrame = (i: number) => { window.__queue = window.__queue.filter((q: [number]) => q[0] !== i); drop(i); };
    // Sound is worked out in step with the picture rather than in real time.
    window.AudioContext = function () { const c = new OfflineAudioContext({ numberOfChannels: 2, length: (n * rate) / fps, sampleRate: rate }); window.__resume = c.resume.bind(c); c.resume = () => Promise.resolve(); window.__sound = c; return c; };
  }, [frames, RATE, FPS]);
  await page.goto(`${base}?inspect&seed=5&gpu=webgpu&demo=${demo}`);
  await page.waitForFunction(() => window.__app?.director, null, { polling: 5 });
  return page;
}

/** The whole tour at the speed of the clock, timing every frame that would be in the film. */
async function measure(browser: Browser, base: string, trouble: string[]): Promise<{ live: Live[]; backend: string; gpu: string }> {
  const page = await open(browser, base, '1', trouble);
  return page.evaluate(async () => {
    const app = window.__app; const { director } = app;
    const live: Live[] = [];
    let was = performance.now();
    await new Promise<void>((over) => {
      const look = (t: number) => {
        const ms = t - was; was = t;
        if (!app.director) return over();
        if (director.rolling && director.shot) {
          const cut = director.shot.cuts[director.cut]; const key = `${director.shot.id}/${director.cut}`;
          let l = live.find((v) => `${v.shot}/${v.cut}` === key);
          if (!l) live.push((l = { shot: director.shot.id, cut: String(director.cut), frames: [], tick: 0, last: app.profiler.last, calls: 0 }));
          // The first frames after a cut are still those of loading.
          if (director.t > 0.4 && director.t < cut.length - 0.05) l.frames.push(ms);
          l.last = { ...app.profiler.last }; l.tick = Math.max(l.tick, director.t > 1.1 ? app.profiler.last.tick : 0); l.calls = app.world.renderer.info.render.drawCalls;
        }
        window.requestAnimationFrame(look);
      };
      window.requestAnimationFrame(look);
    });
    const info = app.world.renderer.backend.device?.adapterInfo;
    return { live, backend: app.world.backend as string, gpu: info ? [info.vendor, info.architecture].filter(Boolean).join(' ') : 'unknown' };
  });
}

/** Film one shot frame by frame. */
async function film(browser: Browser, base: string, shot: Shot, pinned: Live['last'] | null, trouble: string[]): Promise<Still[]> {
  const total = shot.cuts.reduce((n, c) => n + Math.round(c.length * FPS), 0);
  const page = await open(browser, base, 'shots', trouble, total + FPS);
  await page.evaluate(async ([id, pin]) => {
    const app = window.__app;
    app.world.adapt = () => {};
    app.profiler.pinned = pin;
    await app.director.prepare(id);
    window.__manual = true;
    window.__now = app.last = performance.now();
    // Headless Chrome leaves WebGPU canvases out of its screenshots, and out of drawImage as well: each frame is
    // fetched from the graphics card and laid under the page on a plain canvas.
    const gl = app.world.renderer.domElement;
    const copy = document.createElement('canvas'); copy.width = gl.width; copy.height = gl.height;
    copy.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none';
    gl.after(copy);
    const c = copy.getContext('2d', { alpha: false });
    const { device, context } = app.world.renderer.backend;
    const row = Math.ceil((gl.width * 4) / 256) * 256;
    const buffer = device.createBuffer({ size: row * gl.height, usage: 1 | 8 }); // map for reading, copy into
    const image = c.createImageData(gl.width, gl.height); const out = new Uint32Array(image.data.buffer);
    const fetchFrame = async () => {
      const texture = context.getCurrentTexture(); const swap = texture.format.startsWith('bgra');
      const e = device.createCommandEncoder();
      e.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: row }, [gl.width, gl.height]);
      device.queue.submit([e.finish()]);
      await buffer.mapAsync(1);
      const from = new Uint32Array(buffer.getMappedRange());
      for (let y = 0; y < gl.height; y++) out.set(from.subarray((y * row) / 4, (y * row) / 4 + gl.width), y * gl.width);
      buffer.unmap();
      if (swap) for (let i = 0; i < out.length; i++) { const v = out[i]; out[i] = (v & 0xff00ff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff); }
      c.putImageData(image, 0, 0);
      // How much the picture varies: nothing at all when it is empty.
      let low = 255; let high = 0;
      for (let i = 0; i < out.length; i += 5003) { const g = (out[i] >>> 8) & 0xff; low = Math.min(low, g); high = Math.max(high, g); }
      return high - low;
    };
    window.__step = async (heard: number) => {
      if (heard) { const s = window.__sound; window.__at = s.suspend(heard / 60); await window.__resume(); await window.__at; }
      window.__now += 1000 / 60;
      const q = window.__queue; window.__queue = [];
      for (const [, f] of q) f(window.__now);
      const d = app.director;
      return [d.rolling, d.done, d.cut, d.t, d.rolling ? await fetchFrame() : 0];
    };
    app.audio.start();
  }, [shot.id, pinned] as const);
  // Aerial photo and other pictures still on their way.
  await page.waitForTimeout(2500);
  await page.evaluate(async () => { const c = window.__sound; window.__at = c.suspend(0); window.__whole = c.startRendering(); await window.__at; });

  const cdp = await page.context().newCDPSession(page);
  const [codec, options] = ENCODER!;
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-vf', 'scale=out_range=tv,format=yuv420p', '-c:v', codec, ...options, join(PARTS, `${shot.id}.mp4`)]);
  let wrong = ''; ff.stderr.on('data', (d) => (wrong += d));
  const closed = new Promise((r) => ff.on('close', r));
  const due = shot.cuts.flatMap((c, cut) => c.stills.map((s, i) => ({ ...s, cut, file: join(PARTS, `${shot.id}-${cut}-${i}.jpg`) })));
  const stills: Still[] = [];
  let n = 0;
  let heard = 0;
  const spent = { frame: 0, picture: 0, encoder: 0 }; let mark = performance.now();
  const lap = (k: keyof typeof spent) => { const now = performance.now(); spent[k] += now - mark; mark = now; };
  for (;;) {
    const [rolling, done, cut, t, range] = (await page.evaluate((h) => window.__step(h), heard)) as [boolean, boolean, number, number, number];
    lap('frame');
    if (done) break;
    heard = 0;
    if (!rolling) continue;
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true });
    const picture = Buffer.from(data, 'base64');
    lap('picture');
    if (!ff.stdin.write(picture)) await new Promise((r) => ff.stdin.once('drain', r));
    lap('encoder');
    for (const s of due.filter((s) => s.cut === cut && t >= s.at)) {
      due.splice(due.indexOf(s), 1);
      writeFileSync(s.file, picture);
      stills.push({ file: s.file, label: s.label, spare: s.spare, blank: range < 25 });
    }
    heard = ++n;
  }
  ff.stdin.end(); await closed;
  if (wrong) throw new Error(wrong);
  if (due.length) throw new Error(`${shot.id}: missed ${due.map((s) => s.label).join(', ')}`);
  const pcm = await page.evaluate(async (samples) => {
    await window.__resume(); const b = await window.__whole; const [l, r] = [b.getChannelData(0), b.getChannelData(1)];
    const o = new Int16Array(samples * 2);
    for (let i = 0; i < samples; i++) { o[i * 2] = Math.max(-1, Math.min(1, l[i])) * 32767; o[i * 2 + 1] = Math.max(-1, Math.min(1, r[i])) * 32767; }
    const u = new Uint8Array(o.buffer); let s = '';
    for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
    return btoa(s);
  }, Math.round((n * RATE) / FPS));
  writeFileSync(join(PARTS, `${shot.id}.pcm`), Buffer.from(pcm, 'base64'));
  await page.context().close();
  console.log(`  ${shot.name}: ${(n / FPS).toFixed(1)} s, per frame ${Object.entries(spent).map(([k, v]) => `${k} ${(v / n).toFixed(0)} ms`).join(', ')}`);
  return stills;
}

async function sheet(browser: Browser, stills: Still[]): Promise<number> {
  const picks = stills.filter((s) => !s.spare);
  const page = await browser.newPage({ viewport: { width: 1920, height: 100 } });
  const cell = (s: Still) => `<figure><img src="data:image/jpeg;base64,${readFileSync(s.file).toString('base64')}"><figcaption>${s.label}</figcaption></figure>`;
  await page.setContent(`<style>body{margin:0;padding:16px;background:#0c1826;color:#e8f1fa;font:600 20px "Barlow Semi Condensed",sans-serif;display:grid;grid-template-columns:repeat(4,1fr);gap:14px}figure{margin:0}img{width:100%;display:block;border-radius:4px}figcaption{padding:7px 2px 0}</style>${picks.map(cell).join('')}`);
  await page.screenshot({ path: join(OUT, 'demo-contact-sheet.png'), fullPage: true });
  return picks.length;
}

const mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / Math.max(1, l.length);
const p95 = (l: number[]) => [...l].sort((a, b) => a - b)[Math.floor(l.length * 0.95)] ?? 0;

async function main(): Promise<void> {
  if (!CHROME) throw new Error('No Chrome or Chromium found. Set CHROME to its path.');
  if (!ENCODER) throw new Error('ffmpeg is missing, or has no H.264 encoder.');
  mkdirSync(OUT, { recursive: true }); mkdirSync(PARTS, { recursive: true });
  const { SHOTS } = (await import('../../src/demo/director.ts')) as { SHOTS: readonly Shot[] };
  const only = process.argv.slice(2);
  const bad = only.filter((o) => o !== 'join' && !SHOTS.some((s) => s.id === o));
  if (bad.length) throw new Error(`No shot called ${bad.join(', ')}. There are: ${SHOTS.map((s) => s.id).join(', ')}`);

  const server = await createServer({ root: ROOT, logLevel: 'error', server: { host: 'localhost', port: 5190, hmr: false, watch: null } });
  await server.listen();
  const base = server.resolvedUrls!.local[0];
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, ignoreDefaultArgs: ['--disable-gpu', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader'],
    args: ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required', ...(process.platform === 'linux' ? ['--disable-gpu-sandbox', '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan', '--use-angle=vulkan', '--disable-vulkan-surface'] : [])] });
  const trouble: string[] = [];
  const LOG = join(PARTS, 'measured.json'); const STILLS = join(PARTS, 'stills.json');
  try {
    let result: Awaited<ReturnType<typeof measure>>;
    if (only.length && existsSync(LOG)) result = JSON.parse(readFileSync(LOG, 'utf8'));
    else { console.log('Measuring one live run'); result = await measure(browser, base, trouble); writeFileSync(LOG, JSON.stringify(result)); }
    const { live, backend, gpu } = result;
    if (!live.length) throw new Error('The live run timed no frames.');
    const crowd = live.find((l) => l.shot === 'traffic')!;
    const pinned = { fps: 1000 / mean(crowd.frames), ms: mean(crowd.frames), worst: Math.max(...crowd.frames), cpu: crowd.last.cpu, tick: crowd.tick };

    console.log('Filming');
    const kept: Record<string, Still[]> = existsSync(STILLS) ? JSON.parse(readFileSync(STILLS, 'utf8')) : {};
    const todo = [...SHOTS].filter((s) => !only.length || only.includes(s.id)).sort((a, b) => b.cuts.reduce((n, c) => n + c.length, 0) - a.cuts.reduce((n, c) => n + c.length, 0));
    await Promise.all(Array.from({ length: CREWS }, async () => { for (let s = todo.shift(); s; s = todo.shift()) kept[s.id] = await film(browser, base, s, s.id === 'traffic' ? pinned : null, trouble); }));
    writeFileSync(STILLS, JSON.stringify(kept));

    const lengths = SHOTS.map((s) => s.cuts.reduce((n, c) => n + Math.round(c.length * FPS), 0) / FPS);
    const [codec, options] = ENCODER;
    const film1 = join(OUT, 'demo-showcase.mp4');
    const reel = join(PARTS, 'reel.txt'); const sound = join(PARTS, 'sound.wav');
    writeFileSync(reel, SHOTS.map((s) => `file '${s.id}.mp4'\n`).join(''));
    // Sound and picture apart, one shot after another: opening every shot at once takes gigabytes.
    await run('ffmpeg', ['-y', '-loglevel', 'error', ...SHOTS.flatMap((s) => ['-f', 's16le', '-ar', String(RATE), '-ac', '2', '-i', join(PARTS, `${s.id}.pcm`)]), '-filter_complex',
      `${SHOTS.map((_, i) => `[${i}:a]atrim=0:${lengths[i]},afade=t=in:d=0.15,afade=t=out:st=${lengths[i] - 0.2}:d=0.2[a${i}];`).join('')}${SHOTS.map((_, i) => `[a${i}]`).join('')}concat=n=${SHOTS.length}:v=0:a=1,loudnorm=I=-20:TP=-2,aresample=${RATE}[a]`, '-map', '[a]', sound]);
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', reel, '-i', sound, '-map', '0:v', '-map', '1:a', '-c:v', codec, ...options, ...SMALLER[codec], '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', film1]);

    const stills = SHOTS.flatMap((s) => kept[s.id]);
    const cells = await sheet(browser, stills);
    const probe = JSON.parse(await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,avg_frame_rate,pix_fmt:format=duration,size', '-of', 'json', film1]));
    const v = probe.streams.find((s: { width?: number }) => s.width);
    const seconds = Number(probe.format.duration);
    const dark = (await run('ffmpeg', ['-hide_banner', '-hwaccel', 'auto', '-i', film1, '-vf', 'blackdetect=d=0.1:pix_th=0.06', '-an', '-f', 'null', '-'])).split('\n').filter((l) => l.includes('black_start'));
    const assets = Object.entries((JSON.parse(readFileSync(join(ROOT, 'public/assets/assets.manifest.json'), 'utf8')) as { models: Record<string, AssetEntry> }).models);
    const lintErrors = assets.reduce((n, [, a]) => n + a.lint.errors, 0);
    const frames = live.flatMap((l) => l.frames);
    const checks: [string, boolean, string][] = [
      ['Film is 1920 × 1080, H.264, yuv420p, 60 fps', v.width === 1920 && v.height === 1080 && v.codec_name === 'h264' && v.pix_fmt === 'yuv420p' && v.avg_frame_rate === '60/1', `${v.width} × ${v.height}, ${v.codec_name}, ${v.pix_fmt}, ${v.avg_frame_rate}`],
      ['Film lasts 60 to 90 s', seconds >= 60 && seconds <= 90, `${seconds.toFixed(1)} s, ${(probe.format.size / 1e6).toFixed(0)} MB`],
      ['No black or empty pictures', !dark.length && !stills.some((s) => s.blank), dark.length ? dark.join('; ') : 'none found'],
      ['Contact sheet has 12 pictures', cells === 12, `${cells}`],
      ['Drawn with WebGPU', backend === 'WebGPU', `${backend}, ${gpu}`],
      ['No console or shader errors', !trouble.length, trouble.length ? `${trouble.length}, listed below` : 'none'],
      ['60 FPS on average in the live run', 1000 / mean(frames) >= 59, `${(1000 / mean(frames)).toFixed(1)} FPS`],
      ['95% of frames within 17.5 ms in the live run', p95(frames) <= 17.5, `${p95(frames).toFixed(1)} ms`],
      ['Blood tick under 0.45 ms with 250 riders, live', crowd.tick > 0 && crowd.tick < 0.45, `${crowd.tick.toFixed(3)} ms`],
      ['Sculta lint finds no errors', lintErrors === 0, `${assets.length} models, ${lintErrors} errors, ${assets.reduce((n, [, a]) => n + Object.values(a.lint.warnings).reduce((x, y) => x + y, 0), 0)} warnings`],
    ];
    writeFileSync(join(OUT, 'demo-validation-report.md'), [
      '# Demo film: validation report', '',
      `Made ${new Date().toISOString().slice(0, 10)} on ${cpus()[0].model.trim()}, GPU ${gpu}, headless Chrome ${browser.version()}.`, '',
      'Speed was measured in one live run of the same tour at 1920 × 1080, ultra quality. The film was made afterwards, frame by frame, and says nothing about speed. The overlay in the last shot shows the numbers of the live run. Headless Chrome shows at most 60 frames a second.', '',
      '| Check | Result | Measured |', '| --- | --- | --- |', ...checks.map(([n, ok, m]) => `| ${n} | ${ok ? 'pass' : '**FAIL**'} | ${m} |`), '',
      '## Live run, cut by cut', '', '| Shot | Cut | Average FPS | 95% of frames within | Longest frame | Draw calls |', '| --- | --- | --- | --- | --- | --- |',
      ...live.map((l) => `| ${SHOTS.find((s) => s.id === l.shot)!.name} | ${SHOTS.find((s) => s.id === l.shot)!.cuts[Number(l.cut)].title} | ${(1000 / mean(l.frames)).toFixed(1)} | ${p95(l.frames).toFixed(1)} ms | ${Math.max(...l.frames).toFixed(1)} ms | ${l.calls} |`), '',
      '## Models', '', '| Model | Triangles | Lint errors | Lint warnings |', '| --- | --- | --- | --- |',
      ...assets.map(([n, a]) => `| ${n} | ${a.triangles} | ${a.lint.errors} | ${Object.entries(a.lint.warnings).map(([k, c]) => `${k}: ${c}`).join(', ') || 'none'} |`), '',
      ...(trouble.length ? ['## Console', '', ...[...new Set(trouble)].map((t) => `- \`${t.replaceAll('`', "'").replaceAll('\n', ' ')}\``), ''] : []),
    ].join('\n'));
    for (const [n, ok, m] of checks) console.log(`${ok ? 'pass' : 'FAIL'}  ${n}: ${m}`);
    if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
  } finally {
    await browser.close();
    await server.close();
  }
}
await main();
