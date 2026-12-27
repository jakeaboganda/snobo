import type { DrillId } from '../drills/drills.ts';
import { DRILLS } from '../drills/drills.ts';
import { purityOf, type RunReport, type SideStats } from '../drills/Telemetry.ts';
import { GSI_ATTRIBUTION } from '../geo/gsi.ts';
import type { BoardConfig } from '../board/config.ts';
import { QUALITIES, type Quality } from '../rendering/quality.ts';
import { WEATHERS, type Weather } from '../rendering/SkyPresets.ts';
import { FAILURE_TEXT, type FailureCause } from '../physics/failures.ts';
import type { Stance } from '../input/types.ts';
import { OSM_ATTRIBUTION, type Course } from '../terrain/courses.ts';
import { CONDITIONS, type SlopeCondition } from '../terrain/micro.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import type { PngScale } from '../terrain/import.ts';
import type { Density } from '../traffic/Traffic.ts';
import type { EngineKind } from '../engine/SimEngine.ts';
import type { VrSettings } from '../xr/VrSession.ts';
import { CATALOG_ATTRIBUTION, type ResortArea, type ResortIndexEntry, type RunRecord } from '../resorts/types.ts';
import { COLOR_OF } from '../terrain/junctions.ts';
import { h } from './dom.ts';
import type { Explorer } from './Explorer.ts';
import { liftLabel, MAP_COLOR, runLabel, type Pick, type TrailMap } from './TrailMap.ts';

export interface Settings {
  course: string;
  drill: DrillId;
  garlandEdge: 'toe' | 'heel';
  stance: Stance;
  /** A ready-made board or one from the workshop. */
  board: string;
  sky: Weather;
  quality: Quality;
  roll: boolean;
  /** Ride the lifts between runs, or start each run at the top. */
  flow: 'loop' | 'quick';
  /** How many other riders share the run. */
  traffic: boolean;
  crowd: Density;
  /** What the day has done to the snow. */
  slope: SlopeCondition;
  /** Which build of the simulation runs: Blood compiled to WebAssembly, or the original TypeScript. */
  engine: EngineKind;
  vr: VrSettings;
}
/** `insecure`: WebXR is hidden because the page did not come over HTTPS. */
export type VrSupport = 'ready' | 'insecure' | 'none' | 'asking';

export interface MenuActions {
  change(s: Partial<Settings>): void;
  ride(mode: 'keyboard' | 'webcam' | 'phone' | 'vr'): void;
  importFiles(files: File[]): void;
  pick(p: Pick): void;
  workshop(): void;
}
/** The resort being looked at, whose heights may still be on their way. */
export interface ResortChoice { entry: ResortIndexEntry; area: ResortArea | null; pick: Pick }

const KEYS: [string, string][] = [
  ['A / D', 'Heel / toe edge'], ['W / S', 'Weight to nose / tail'], ['Space', 'Retract knees to unweight'], ['Shift', 'Crouch, release to pop'],
  ['Q / E', 'Twist shoulders'], ['V', 'Camera'], ['C', 'Keyboard or webcam'], ['R', 'Back to the top'], ['L', 'To the nearest lift (whole resorts)'], ['Tab', 'Fast-forward the lift'], ['Enter', 'Skip to the unload ramp'], ['T', 'Last run report'], ['H', 'Hide HUD'], ['G', 'Horizon roll'], ['M', 'Mute'], ['B', 'Board workshop'], ['N', 'Next sky'], ['P', 'Performance readout'], ['Esc', 'Pause'],
];

function radios<T extends string>(name: string, options: [T, string][], value: T, on: (v: T) => void): HTMLElement {
  return h('div.segmented', { attrs: { role: 'radiogroup', 'aria-label': name } }, ...options.map(([v, label]) =>
    h('button', { type: 'button', onclick: () => on(v), attrs: { role: 'radio', 'aria-checked': String(v === value) } }, label)));
}

/** Side profile of the run drawn from the live terrain. */
function profile(m: Mountain): HTMLElement {
  const n = 90;
  const run = m.runEnd - m.runStart;
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const p = m.spline.at(m.runStart + (run * i) / n);
    return m.field.getHeightAt(p.x, p.z);
  });
  const hi = Math.max(...pts);
  const lo = Math.min(...pts);
  const d = pts.map((y, i) => `${((i / n) * 300).toFixed(1)} ${(8 + ((hi - y) / (hi - lo || 1)) * 62).toFixed(1)}`).join('L');
  const wrap = h('div.profile');
  wrap.innerHTML = `<svg viewBox="0 0 300 76" preserveAspectRatio="none" aria-hidden="true"><path class="p-fill" d="M0 76L${d}L300 76Z"/><path class="p-line" d="M${d}"/></svg>`;
  const pitches: number[] = [];
  const step = 40;
  for (let s = m.runStart; s + step <= m.runEnd; s += step) {
    const a = m.spline.at(s);
    const b = m.spline.at(s + step);
    pitches.push((Math.atan((m.field.getHeightAt(a.x, a.z) - m.field.getHeightAt(b.x, b.z)) / step) * 180) / Math.PI);
  }
  const mean = (Math.atan((pts[0] - pts[n]) / run) * 180) / Math.PI;
  wrap.append(h('dl.facts', {},
    ...([['Length', `${(run / 1000).toFixed(2)} km`], ['Vertical', `${Math.round(pts[0] - pts[n])} m`], ['Average', `${mean.toFixed(0)}°`], ['Steepest', `${Math.max(...pitches).toFixed(0)}°`]] as const)
      .map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))));
  return wrap;
}

/** Height along a run as the catalog has it, for before the terrain itself is here. */
function sketch(r: RunRecord): HTMLElement {
  const hi = Math.max(...r.profileM);
  const lo = Math.min(...r.profileM);
  const n = r.profileM.length - 1;
  const d = r.profileM.map((y, i) => `${((i / n) * 300).toFixed(1)} ${(8 + ((hi - y) / (hi - lo || 1)) * 62).toFixed(1)}`).join('L');
  const wrap = h('div.profile');
  wrap.innerHTML = `<svg viewBox="0 0 300 76" preserveAspectRatio="none" aria-hidden="true"><path class="p-fill" d="M0 76L${d}L300 76Z"/><path class="p-line" d="M${d}"/></svg>`;
  wrap.append(h('dl.facts', {}, ...([['Length', `${(r.lengthM / 1000).toFixed(2)} km`], ['Vertical', `${Math.round(r.topM - r.bottomM)} m`], ['Steepest', `${Math.round(r.maxPitchDeg)}°`], ['Width', `${Math.round(r.estimatedWidthM)} m`]] as const)
    .map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))));
  return wrap;
}

function resortDetail(c: ResortChoice, m: Mountain | null, map: TrailMap, act: MenuActions): HTMLElement[] {
  const { entry: e, area, pick } = c;
  const head = [h('p.jp', {}, `${e.nameJa}, ${e.prefecture}`), h('h2', {}, e.nameEn),
    h('p.focus', {}, `${e.runCount} runs and ${e.liftCount} lifts, ${e.totalPisteKm.toFixed(0)} km in all, from ${e.maxElevM} m down to ${e.minElevM} m.`)];
  if (!area) return [...head, h('div.profile.loading', {}, 'Opening the trail map…')];
  map.show(area);
  map.select(pick);
  if (m?.area === area) map.relief(m);
  const run = area.runs.find((r) => r.id === pick.run);
  const lift = area.lifts.find((l) => l.id === pick.lift);
  const runs = area.runs.filter((r) => !r.connector && (r.nameEn || r.nameJa) && !r.neighbour).sort((a, b) => b.lengthM - a.lengthM);
  const lifts = area.lifts.filter((l) => l.liftType !== 'drag_lift').sort((a, b) => b.topM - a.topM);
  const select = h('select', { onchange: (ev) => { const [k, id] = (ev.target as HTMLSelectElement).value.split('|'); act.pick(k === 'run' ? { run: id } : { lift: id }); }, attrs: { 'aria-label': 'Start' } },
    h('optgroup', { label: 'Runs, longest first' }, ...(run && !runs.includes(run) ? [run, ...runs] : runs).map((r) => h('option', { value: `run|${r.id}`, selected: r === run }, `${runLabel(r)}, ${(r.lengthM / 1000).toFixed(1)} km`))),
    h('optgroup', { label: 'Lifts, highest first' }, ...lifts.map((l) => h('option', { value: `lift|${l.id}`, selected: l === lift }, liftLabel(l)))));
  select.dataset.key = 'start';
  return [...head, map.root,
    h('div.start', {}, run ? h('i.dot', { style: `background:${MAP_COLOR[COLOR_OF[run.difficulty]]}` }) : null, h('label', {}, h('span', {}, 'Start at'), select)),
    run ? sketch(run) : h('p.focus', {}, lift ? 'Ride up this lift, or drop in from its top.' : 'Choose a run or a lift on the map.')];
}

/** The slope list stays in place; everything beside it is drawn afresh. */
export function renderMenu(root: HTMLElement, courses: Course[], s: Settings, m: Mountain | null, status: string, vr: VrSupport, act: MenuActions, explorer: Explorer, map: TrailMap, resort: ResortChoice | null, progress: HTMLElement | null, board: BoardConfig): void {
  const course = courses.find((c) => c.id === s.course) ?? courses[0];
  const focusKey = (document.activeElement as HTMLElement | null)?.dataset.key;
  if (explorer.root.parentElement !== root) root.replaceChildren(h('header.menu-head', {}, h('h1', {}, 'Snobo ', h('span', { lang: 'ja' }, 'スノボー')), h('p', {}, 'Real Japanese slopes, steered only by your edges.')), explorer.root);
  explorer.select(resort?.entry.slug ?? course.id);
  while (root.children.length > 2) root.lastElementChild!.remove();
  root.append(
    h('section.detail', {},
      ...(resort ? resortDetail(resort, m, map, act) : [h('p.jp', {}, course.titleJp), h('h2', {}, course.title), h('p.focus', {}, course.focus), m ? profile(m) : h('div.profile.loading', {}, 'Shaping the terrain…')]),
      progress,
      resort && status ? h('p.status', { attrs: { role: 'alert' } }, status) : null,
      m?.procedural ? h('p.notice', {}, 'Procedural Fallback — run npm run fetch-dem for GSI 5m LiDAR') : null,
      h('div.modes', { attrs: { role: 'radiogroup', 'aria-label': 'Training mode' } }, ...DRILLS.map((d) =>
        h('button', { type: 'button', onclick: () => act.change({ drill: d.id }), attrs: { role: 'radio', 'aria-checked': String(d.id === s.drill) } }, h('b', {}, d.title), h('small', {}, d.summary)))),
      h('div.options', {},
        m && !m.route.length ? h('p.board-note', {}, 'No lift data for this terrain, so runs start at the top.')
          : radios('Resort flow', [['loop', 'Full Lift Loop'], ['quick', 'Quick Drop-In Drill']], s.flow, (v) => act.change({ flow: v })),
        radios('Snow', CONDITIONS.map((c): [SlopeCondition, string] => [c.id, c.name]), s.slope, (v) => act.change({ slope: v })),
        h('p.board-note', {}, CONDITIONS.find((c) => c.id === s.slope)!.note),
        radios('Slope traffic', [['off', 'Empty'], ['quiet', 'Quiet Weekday'], ['normal', 'Normal'], ['busy', 'Busy Weekend'], ['benchmark', 'Benchmark (250)']], s.traffic ? s.crowd : 'off', (v) => act.change(v === 'off' ? { traffic: false } : { traffic: true, crowd: v })),
        s.drill === 'garland' ? radios('Garland edge', [['heel', 'Heel only'], ['toe', 'Toe only']], s.garlandEdge, (v) => act.change({ garlandEdge: v })) : null,
        radios('Stance', [['regular', 'Regular'], ['goofy', 'Goofy']], s.stance, (v) => act.change({ stance: v })),
        radios('Sky', WEATHERS.map((w): [Weather, string] => [w.id, w.name]), s.sky, (v) => act.change({ sky: v })),
        radios('Picture quality', QUALITIES.map((q): [Quality, string] => [q.id, q.name]), s.quality, (v) => act.change({ quality: v })),
        h('div.board-card', {}, h('i', { style: `background:linear-gradient(90deg, ${board.primary} 72%, ${board.accent} 72%)` }),
          h('div', {}, h('b', {}, board.name), h('p.board-note', {}, `${board.lengthCm} cm, ${board.sidecutRadiusM.toFixed(1)} m sidecut, flex ${board.flexRating}`)),
          h('button.secondary', { type: 'button', onclick: act.workshop }, 'Board workshop'))),
      h('div.go', {},
        h('button.primary', { type: 'button', disabled: !m, onclick: () => act.ride('keyboard') }, 'Ride with keyboard'),
        h('button.secondary', { type: 'button', disabled: !m, onclick: () => act.ride('webcam') }, 'Ride with webcam'),
        h('button.secondary', { type: 'button', disabled: !m, onclick: () => act.ride('phone') }, 'Use phone camera (LAN)'),
        vr === 'ready' ? h('button.secondary', { type: 'button', disabled: !m, onclick: () => act.ride('vr') }, 'Enter VR (Pico 4 / WebXR)') : null),
      vr === 'insecure' || vr === 'none' ? h('p.board-note', {}, 'No headset here. For VR, run npm run dev:vr on this PC and open the address it prints in the headset\'s browser.') : null,
      h('p.status', { attrs: { role: 'status' } }, resort ? '' : status)),
    h('footer.credits', {},
      h('div.engine', {}, h('span', {}, 'Simulation'), radios('Simulation', [['wasm', 'Blood (WebAssembly)'], ['ts', 'TypeScript']], s.engine, (v) => act.change({ engine: v }))),
      h('dl.keys', {}, ...KEYS.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
      h('p', {}, `${GSI_ATTRIBUTION}. Pistes and lifts ${OSM_ATTRIBUTION}. ${CATALOG_ATTRIBUTION}. Webcam and phone video never leaves your own network.`)),
  );
  if (focusKey) root.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

export function renderPause(root: HTMLElement, act: { resume(): void; restart(): void; recalibrate: (() => void) | null; workshop(): void; finish(): void; menu(): void }): void {
  root.replaceChildren(h('div.panel', {}, h('h2', {}, 'Paused'), h('div.actions', {},
    h('button.primary', { onclick: act.resume }, 'Resume'),
    h('button.secondary', { onclick: act.restart }, 'Quick reset to the top'),
    act.recalibrate ? h('button.secondary', { onclick: act.recalibrate }, 'Recalibrate webcam') : null,
    h('button.secondary', { onclick: act.workshop }, 'Change or build a board'),
    h('button.secondary', { onclick: act.finish }, 'End run and see report'),
    h('button.quiet', { onclick: act.menu }, 'Choose another slope'))));
  root.querySelector('button')!.focus();
}

/** The run waits here until the phone's pictures come again; nothing needs pressing. */
export function renderPhoneLost(root: HTMLElement, act: { pair(): void; keyboard(): void; menu(): void }): void {
  root.replaceChildren(h('div.panel', { attrs: { role: 'alert' } }, h('h2', {}, 'Tracking Lost — Reconnecting Phone...'), h('p', {}, 'The run is paused and carries on by itself once the phone is back.'), h('div.actions', {},
    h('button.primary', { onclick: act.pair }, 'Show the QR code'),
    h('button.secondary', { onclick: act.keyboard }, 'Use the keyboard'),
    h('button.quiet', { onclick: act.menu }, 'Choose another slope'))));
  root.querySelector('button')!.focus();
}

export function renderReport(root: HTMLElement, r: RunReport, act: { again(): void; /** Back to the resort waiting behind the report. */ carryOn: (() => void) | null; menu(): void; replay: (() => void) | null }): void {
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const sideRow = (name: string, s: SideStats) => {
    const p = purityOf(s);
    return h('div.side', {}, h('h3', {}, name),
      h('div.side-purity', {}, h('b', {}, s.time > 0.5 ? pct(p) : '–'), h('span', {}, 'pure carve')),
      h('div.bar', { attrs: { 'aria-hidden': 'true' } }, h('i', { style: `transform:scaleX(${p.toFixed(3)})` })),
      h('p', {}, `Max edge ${Math.round(s.maxEdge)}°, ${s.turns} turn${s.turns === 1 ? '' : 's'}`));
  };
  const time = `${Math.floor(r.duration / 60)}:${String(Math.floor(r.duration % 60)).padStart(2, '0')}`;
  const facts: [string, string][] = [
    ['Vertical drop', `${Math.round(r.verticalDrop)} m`], ['Distance', `${(r.distance / 1000).toFixed(2)} km`], ['Time', time],
    ['Top speed', `${Math.round(r.topSpeed * 3.6)} km/h`], ['Peak load', `${r.maxG.toFixed(1)} g`],
    ['Longest pure carve', `${r.streakSeconds.toFixed(1)} s, ${Math.round(r.streakMeters)} m`],
    ['Counter-rotations', `${r.counterRotations}`], ['Waist breaks', `${r.waistBreaks}`], ['Edge catches', `${r.edgeCatches}`], ['Falls', `${r.fallCount}`],
  ];
  const e = r.etiquette;
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const worst = r.unloads.includes('stumble') ? 'Ramp stumble' : r.unloads.includes('shaky') ? 'Shaky' : 'Clean';
  const flat = r.unloads.filter((u) => u === 'clean').length;
  const resort = [
    r.unloads.length ? h('div', {}, h('h3', {}, 'Lift Unload Grade'), h('b', {}, worst),
      h('p', {}, r.unloads.length > 1 ? `${flat} of ${r.unloads.length} lifts left flat and clean` : worst === 'Clean' ? 'Flat base all the way off the ramp' : worst === 'Shaky' ? 'Close to the 12° limit on one foot' : 'Keep the board under 12° of edge')) : null,
    e ? h('div', {}, h('h3', {}, 'Mountain Etiquette'), h('b', {}, e.score === null ? '–' : `${e.score}`),
      h('p', {}, e.score === null ? 'You met nobody on the way down' : [count(e.passes, 'clean pass', 'clean passes'), count(e.closeCalls, 'close call'), count(e.bumps + e.collisions, 'collision'), ...(e.struck ? [`hit from behind ${e.struck}×`] : [])].join(', '))) : null,
  ].filter((x) => x !== null);
  const causes = (Object.entries(r.causes) as [FailureCause, number][]).sort((a, b) => b[1] - a[1]).slice(0, 4);
  root.replaceChildren(h('div.panel.report', {},
    h('p.eyebrow', {}, `${r.course}, ${r.mode}`),
    h('h2', {}, r.finished ? 'Run complete' : 'Run ended early'),
    r.score !== null ? h('p.score', {}, `${r.score.toLocaleString('en-US')} points`) : null,
    h('div.sides', {}, sideRow('Heel side', r.heel), sideRow('Toe side', r.toe)),
    resort.length ? h('div.resort-facts', {}, ...resort) : null,
    h('h3', {}, 'Work on next'),
    h('ol.tips', {}, ...r.tips.map((t) => h('li', {}, t))),
    causes.length ? h('p.causes', {}, h('b', {}, 'Where it let go: '), causes.map(([k, n]) => `${FAILURE_TEXT[k]} ×${n}`).join(', ')) : null,
    h('dl.report-facts', {}, ...facts.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    h('div.actions', {}, act.carryOn ? h('button.primary', { onclick: act.carryOn }, 'Back to the lift') : h('button.primary', { onclick: act.again }, 'Ride again'), act.replay ? h('button.secondary', { onclick: act.replay }, 'Watch replay') : null, h('button.secondary', { onclick: act.menu }, 'Choose another slope'))));
  root.querySelector<HTMLElement>('button.primary')!.focus({ preventScroll: true });
  root.scrollTop = 0;
}

/** Ask for the scale a PNG heightmap does not carry. */
export function askPngScale(container: HTMLElement, name: string): Promise<PngScale | null> {
  return new Promise((resolve) => {
    const field = (label: string, key: string, value: string, min?: string) => h('label', {}, label, h('input', { name: key, type: 'number', step: 'any', required: true, value, ...(min ? { min } : {}) }));
    const error = h('p.notice', { hidden: true });
    const done = (v: PngScale | null) => { dialog.close(); dialog.remove(); resolve(v); };
    const form: HTMLFormElement = h('form', { onsubmit: (e: SubmitEvent) => {
      e.preventDefault();
      const d = new FormData(form);
      const v = { cellSize: Number(d.get('cell')), minElevation: Number(d.get('min')), maxElevation: Number(d.get('max')) };
      if (v.maxElevation <= v.minElevation) { error.textContent = 'White elevation must be higher than black elevation.'; error.hidden = false; return; }
      done(v);
    } }, h('h2', {}, 'Heightmap scale'), h('p', {}, `${name} has no scale of its own.`),
    field('Metres per pixel', 'cell', '5', '0.1'), field('Elevation at black, m', 'min', '700'), field('Elevation at white, m', 'max', '1500'), error,
    h('div.actions', {}, h('button.primary', { type: 'submit' }, 'Import'), h('button.quiet', { type: 'button', onclick: () => done(null) }, 'Cancel')));
    const dialog = h('dialog', { oncancel: (e) => { e.preventDefault(); done(null); } }, form);
    container.append(dialog);
    dialog.showModal();
  });
}
