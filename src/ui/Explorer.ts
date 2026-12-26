import { findResorts, REGIONS_SHOWN, SORTS, type Find, type RegionFilter, type Sort } from '../resorts/search.ts';
import type { ResortIndexEntry } from '../resorts/types.ts';
import { GRADE_LABEL, type Course } from '../terrain/courses.ts';
import { h } from './dom.ts';

/** The list on the left: the tuned training slopes, then every resort in Japan, with search, region and order. */
export class Explorer {
  readonly root: HTMLElement;
  private readonly find: Find = { query: '', region: 'All Japan', sort: 'featured' };
  private readonly list = h('div.resort-list', { attrs: { role: 'group', 'aria-label': 'Resorts' } });
  private readonly count = h('p.count-line', { attrs: { role: 'status' } });
  private resorts: readonly ResortIndexEntry[] = [];
  private courses: readonly Course[] = [];
  private cached: ReadonlySet<string> = new Set();
  private chosen = '';
  private readonly buttons = new Map<string, HTMLButtonElement>();

  constructor(private readonly act: { course(id: string): void; resort(slug: string): void; importFiles(files: File[]): void }) {
    const select = <T extends string>(label: string, options: readonly (readonly [T, string])[], on: (v: T) => void) => h('label.pick', {}, h('span', {}, label),
      h('select', { onchange: (e) => { on((e.target as HTMLSelectElement).value as T); this.fill(); } }, ...options.map(([v, t]) => h('option', { value: v }, t))));
    const search = h('input.search', { type: 'search', placeholder: 'Niseko, 白馬, Zao…', autocomplete: 'off', spellcheck: false, attrs: { 'aria-label': 'Search resorts' }, oninput: () => { this.find.query = search.value; this.fill(); } });
    const picker = h('input', { type: 'file', multiple: true, accept: '.f32,.json,.tif,.tiff,.png', hidden: true, onchange: () => { if (picker.files?.length) act.importFiles([...picker.files]); picker.value = ''; } });
    this.root = h('nav.explorer', { attrs: { 'aria-label': 'Resorts and slopes' } }, search,
      h('div.picks', {}, select<RegionFilter>('Region', REGIONS_SHOWN.map((r) => [r, r] as const), (v) => { this.find.region = v; }), select<Sort>('Sort by', Object.entries(SORTS) as [Sort, string][], (v) => { this.find.sort = v; })),
      this.count, this.list,
      h('button.import', { type: 'button', onclick: () => picker.click() }, 'Import terrain…', h('small', {}, 'Drop .f32 + .meta.json, GeoTIFF or 16-bit PNG')), picker);
  }

  set(resorts: readonly ResortIndexEntry[], courses: readonly Course[], cached: ReadonlySet<string>): void {
    if (resorts === this.resorts && courses.length === this.courses.length && cached === this.cached) return;
    this.resorts = resorts;
    this.courses = [...courses];
    this.cached = cached;
    this.fill();
  }

  /** `id` is a course id or a resort's slug. */
  select(id: string): void {
    this.buttons.get(this.chosen)?.setAttribute('aria-pressed', 'false');
    this.chosen = id;
    this.buttons.get(id)?.setAttribute('aria-pressed', 'true');
  }

  private row(id: string, on: () => void, ...inside: Node[]): HTMLElement {
    const b = h('button.course', { type: 'button', onclick: on, attrs: { 'aria-pressed': String(id === this.chosen) } }, ...inside);
    this.buttons.set(id, b);
    return b;
  }

  private fill(): void {
    this.buttons.clear();
    const rows: HTMLElement[] = [];
    const { query, region } = this.find;
    if (!query && region === 'All Japan') {
      rows.push(h('h3', {}, 'Training slopes'));
      for (const c of this.courses) rows.push(this.row(c.id, () => this.act.course(c.id),
        h('span.grade', { style: `background:${GRADE_LABEL[c.grade].color}`, title: GRADE_LABEL[c.grade].en }, GRADE_LABEL[c.grade].jp), h('span.course-name', {}, h('b', {}, c.title), h('small', {}, c.resort))));
      rows.push(h('h3', {}, 'Whole resorts'));
    }
    const found = findResorts(this.resorts, this.find, this.cached);
    for (const r of found) rows.push(this.row(r.slug, () => this.act.resort(r.slug), h('span.course-name', {},
      h('b', {}, r.nameEn, r.nameJa && r.nameJa !== r.nameEn ? h('span.ja', {}, r.nameJa) : null),
      h('small', {}, `${r.verticalDropM} m drop, ${r.runCount} runs, longest ${(r.longestRunM / 1000).toFixed(1)} km`, this.cached.has(r.slug) ? h('span.offline', { title: 'Heights are stored on this computer' }, 'Offline') : null))));
    this.count.textContent = this.resorts.length ? `${found.length} ${found.length === 1 ? 'resort' : 'resorts'}` : 'The resort list could not be loaded';
    if (!found.length && this.resorts.length) rows.push(h('p.empty', {}, 'No resort matches. Try a shorter name, or All Japan.'));
    this.list.replaceChildren(...rows);
    this.list.scrollTop = 0;
  }
}
