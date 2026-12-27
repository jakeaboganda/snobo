import { CAMBERS, FINISHES, LIMITS, SHAPES, TOPSHEETS, type BoardConfig, type Dial } from '../board/config.ts';
import type { Garage } from '../board/garage.ts';
import { meters } from '../board/meters.ts';
import { bootOut } from '../board/physics.ts';
import type { View } from '../render/Studio.ts';
import { BoardChart } from './BoardChart.ts';
import { h } from './dom.ts';

const NAMES: Record<string, string> = {
  true_twin: 'True twin', directional_twin: 'Directional twin', directional: 'Directional', swallowtail: 'Swallowtail', alpine_carve: 'Alpine carve',
  traditional_camber: 'Traditional camber', hybrid_camrock: 'Hybrid camrock', directional_s_rocker: 'S-rocker', flat: 'Flat', full_rocker: 'Full rocker',
  matte_minimal: 'Matte minimal', myoko_topo: 'Myoko contours', wood_veneer: 'Wood veneer', alpine_stripes: 'Alpine stripes', carbon_weave: 'Carbon weave',
  matte: 'Matte', gloss_clearcoat: 'Gloss', satin_carbon: 'Satin', radial: 'Radial', progressive: 'Progressive', regular: 'Regular', goofy: 'Goofy',
};
const TABS = ['Shape & Profile', 'Flex & Edge', 'Stance & Bindings', 'Design & Colors'] as const;
type Tab = (typeof TABS)[number];
const VIEW_NAMES: readonly [View, string][] = [['hero', '3/4 Hero'], ['side', 'Side Camber Profile'], ['top', 'Top-Down Shape & Stance'], ['base', 'Base & Edges']];
/** The view that best shows what a tab changes. */
const VIEW_OF: Record<Tab, View> = { 'Shape & Profile': 'side', 'Flex & Edge': 'hero', 'Stance & Bindings': 'top', 'Design & Colors': 'hero' };

const signed = (v: number) => (v > 0 ? `+${v}` : String(v));
const DIALS: Record<Dial, { label: string; unit: (v: number) => string; hint?: (c: BoardConfig) => string }> = {
  lengthCm: { label: 'Length', unit: (v) => `${v} cm` },
  waistWidthMm: { label: 'Waist width', unit: (v) => `${v} mm`, hint: (c) => { const b = bootOut(c); return b >= 72 ? 'Boots stay clear' : `Boots drag at ${Math.round(b)}°`; } },
  sidecutRadiusM: { label: 'Sidecut radius', unit: (v) => `${v.toFixed(1)} m` },
  taperMm: { label: 'Taper, nose over tail', unit: (v) => `${v} mm` },
  flexRating: { label: 'Flex', unit: (v) => `${v} / 10`, hint: (c) => (c.flexRating < 4 ? 'Soft and playful' : c.flexRating < 7 ? 'All-round' : c.flexRating < 9 ? 'Stiff, for speed' : 'Race stiff') },
  torsionalFlex: { label: 'Torsional stiffness', unit: (v) => `${v} / 10`, hint: () => 'More of it calms the edge on ice' },
  stanceWidthCm: { label: 'Stance width', unit: (v) => `${v} cm` },
  setbackMm: { label: 'Setback', unit: (v) => `${v} mm` },
  frontBindingDeg: { label: 'Front binding', unit: (v) => `${signed(v)}°` },
  rearBindingDeg: { label: 'Rear binding', unit: (v) => `${signed(v)}°` },
};

export interface WorkshopActions {
  /** The design changed: show it. */
  show(c: BoardConfig): void;
  look(v: View): void;
  /** Ride this board from now on. */
  equip(c: BoardConfig): void;
  close(): void;
}

/** The board workshop: controls on the right, the turntable shows through on the left. */
export class BoardCustomizer {
  readonly root = h('section.workshop', { hidden: true, attrs: { 'aria-label': 'Board workshop' } });
  private readonly chart = new BoardChart();
  private readonly shelf = h('div.shelf', { attrs: { role: 'listbox', 'aria-label': 'Boards' } });
  private readonly tabs = h('div.tabs', { attrs: { role: 'tablist' } });
  private readonly controls = h('div.controls', { attrs: { role: 'tabpanel' } });
  private readonly gauges = h('dl.meters');
  private readonly views = h('div.views', { attrs: { role: 'radiogroup', 'aria-label': 'View' } });
  private readonly buttons = h('div.actions');
  private readonly said = h('p.status', { attrs: { role: 'status' } });
  private readonly name = h('input.board-name', { type: 'text', maxLength: 40, attrs: { 'aria-label': 'Name of the board' } });
  private readonly file = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  private readonly note = h('p.view-note');
  private readonly readout = h('div.bench-readout', {}, this.chart.root, this.gauges);
  private tab: Tab = TABS[0];
  private view: View = 'hero';
  private equipped = '';
  /** The rider's own, whatever board is on the bench. */
  private stance: BoardConfig['stance'] = 'regular';
  design!: BoardConfig;

  constructor(private readonly garage: Garage, private readonly act: WorkshopActions) {
    this.root.append(
      h('div.stage', {}, this.views, this.note, this.readout),
      h('div.bench', {},
        h('header', {}, h('h2', {}, 'Board workshop'), h('button.quiet', { type: 'button', onclick: () => act.close() }, 'Back')),
        this.shelf, this.name, this.tabs, this.controls,
        this.said, this.buttons, this.file));
    this.name.addEventListener('input', () => { this.design = { ...this.design, name: this.name.value }; });
    this.file.addEventListener('change', () => void this.take());
  }

  open(id: string, stance: BoardConfig['stance']): void {
    this.stance = stance;
    this.equipped = this.garage.get(id).id;
    this.root.hidden = false;
    this.load(this.garage.get(id));
    this.look('hero');
    this.root.querySelector<HTMLElement>('[role=tab]')?.focus({ preventScroll: true });
  }
  close(): void { this.root.hidden = true; }
  /** Share of the window's height under the board taken by the readings. */
  get foot(): number { return (window.innerHeight - this.readout.getBoundingClientRect().top) / window.innerHeight; }

  /** Change the design from outside, as the sliders do. */
  set(part: Partial<BoardConfig>): void { this.stance = part.stance ?? this.stance; if (part.name !== undefined) this.name.value = part.name; this.design = { ...this.design, ...part }; this.refresh(); }
  pickTab(t: Tab): void { this.tab = t; this.look(VIEW_OF[t]); this.draw(); }
  look(v: View): void { this.view = v; this.act.look(v); this.drawViews(); }

  private load(c: BoardConfig): void {
    this.design = { ...c, stance: this.stance };
    this.name.value = c.name;
    this.said.textContent = '';
    this.draw();
    this.refresh();
  }

  private get changed(): boolean { return JSON.stringify({ ...this.garage.get(this.design.id), stance: this.stance }) !== JSON.stringify(this.design); }

  /** What depends on the numbers; the sliders themselves stay put, or they would slip out of the hand. */
  private refresh(): void {
    const c = this.design;
    this.act.show(c);
    this.chart.set(c, this.garage.get(this.equipped));
    this.gauges.replaceChildren(...meters(c).map((m) => h('div', { title: m.note }, h('dt', {}, m.name), h('dd', {}, h('b', {}, String(m.value)), h('span.meter', { attrs: { role: 'meter', 'aria-valuenow': String(m.value), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': m.name } }, h('i', { style: `width:${m.value}%` }))))));
    for (const el of this.controls.querySelectorAll<HTMLElement>('[data-dial]')) {
      const d = el.dataset.dial as Dial;
      el.querySelector('output')!.textContent = DIALS[d].unit(c[d]);
      const input = el.querySelector('input')!;
      if (Number(input.value) !== c[d]) input.value = String(c[d]);
      const hint = el.querySelector('small');
      if (hint) hint.textContent = DIALS[d].hint!(c);
    }
    for (const el of this.controls.querySelectorAll<HTMLElement>('[data-choice]')) el.setAttribute('aria-checked', String((c as unknown as Record<string, unknown>)[el.dataset.choice!] === el.dataset.value));
  }

  private dial(d: Dial): HTMLElement {
    const [min, max, step] = LIMITS[d];
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(this.design[d]), attrs: { 'aria-label': DIALS[d].label } });
    input.addEventListener('input', () => this.set({ [d]: Number(input.value) }));
    const row = h('label.dial', {}, h('span', {}, DIALS[d].label), h('output'), input, DIALS[d].hint ? h('small') : null);
    row.dataset.dial = d;
    return row;
  }

  private choice<K extends 'shape' | 'camberProfile' | 'sidecutType' | 'topsheetPattern' | 'finish' | 'stance'>(label: string, key: K, options: readonly BoardConfig[K][]): HTMLElement {
    return h('div.choice', {}, h('span', {}, label), h('div.chips', { attrs: { role: 'radiogroup', 'aria-label': label } }, ...options.map((v) => {
      const b = h('button', { type: 'button', onclick: () => this.set({ [key]: v } as Partial<BoardConfig>), attrs: { role: 'radio' } }, NAMES[v]);
      b.dataset.choice = key; b.dataset.value = v;
      return b;
    })));
  }

  private colour(label: string, key: 'primary' | 'accent' | 'base' | 'binding' | 'boot'): HTMLElement {
    const input = h('input', { type: 'color', value: this.design[key] });
    input.addEventListener('input', () => this.set({ [key]: input.value }));
    return h('label.colour', {}, input, h('span', {}, label));
  }

  private draw(): void {
    const { garage, design } = this;
    this.shelf.replaceChildren(...garage.all.map((b) => h('button', { type: 'button', onclick: () => this.load(b), attrs: { role: 'option', 'aria-selected': String(b.id === design.id) } },
      h('i', { style: `background:linear-gradient(90deg, ${b.primary} 72%, ${b.accent} 72%)` }), h('b', {}, b.name), h('small', {}, b.id === this.equipped ? 'Riding now' : `${b.lengthCm} cm, ${b.sidecutRadiusM.toFixed(1)} m`))));
    this.shelf.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.tabs.replaceChildren(...TABS.map((t) => h('button', { type: 'button', onclick: () => this.pickTab(t), attrs: { role: 'tab', 'aria-selected': String(t === this.tab) } }, t)));
    const rows: Record<Tab, () => HTMLElement[]> = {
      'Shape & Profile': () => [this.choice('Outline', 'shape', SHAPES), this.choice('Profile', 'camberProfile', CAMBERS), this.dial('lengthCm'), this.dial('waistWidthMm'), this.dial('taperMm')],
      'Flex & Edge': () => [this.dial('sidecutRadiusM'), this.choice('Sidecut', 'sidecutType', ['radial', 'progressive']), this.dial('flexRating'), this.dial('torsionalFlex')],
      'Stance & Bindings': () => [this.choice('Front foot', 'stance', ['regular', 'goofy']), this.dial('stanceWidthCm'), this.dial('setbackMm'), this.dial('frontBindingDeg'), this.dial('rearBindingDeg')],
      'Design & Colors': () => [this.choice('Topsheet', 'topsheetPattern', TOPSHEETS), this.choice('Finish', 'finish', FINISHES), h('div.colours', {}, this.colour('Main', 'primary'), this.colour('Accent', 'accent'), this.colour('Base', 'base'), this.colour('Bindings', 'binding'), this.colour('Boots', 'boot'))],
    };
    this.controls.replaceChildren(...rows[this.tab]());
    const own = !garage.fixed(design.id);
    this.buttons.replaceChildren(
      h('button.primary', { type: 'button', onclick: () => this.equip() }, 'Save and ride this board'),
      h('button.secondary', { type: 'button', onclick: () => { this.load(garage.save(this.design)); this.said.textContent = `Saved as ${this.design.name}`; } }, 'Save'),
      h('button.secondary', { type: 'button', onclick: () => { this.load(garage.add(this.design)); this.said.textContent = `Made ${this.design.name}`; } }, 'Duplicate'),
      h('button.secondary', { type: 'button', onclick: () => this.export() }, 'Export'),
      h('button.secondary', { type: 'button', onclick: () => this.file.click() }, 'Import'),
      ...(own ? [h('button.quiet', { type: 'button', onclick: () => this.scrap() }, 'Delete')] : []));
    this.refresh();
  }

  private drawViews(): void {
    this.views.replaceChildren(...VIEW_NAMES.map(([v, label]) => h('button', { type: 'button', onclick: () => this.look(v), attrs: { role: 'radio', 'aria-checked': String(v === this.view) } }, label)));
    this.note.textContent = this.view === 'side' ? 'Camber drawn four times as high as it is' : 'Drag to turn, scroll to zoom';
  }

  equip(): void {
    const c = this.changed ? this.garage.save(this.design) : this.garage.get(this.design.id);
    this.equipped = c.id;
    this.load(c);
    this.act.equip({ ...c, stance: this.stance });
  }

  private scrap(): void {
    const { name, id } = this.design;
    this.garage.remove(id);
    if (this.equipped === id) { this.equipped = this.garage.get('').id; this.act.equip({ ...this.garage.get(''), stance: this.stance }); }
    this.load(this.garage.get(this.equipped));
    this.said.textContent = `Deleted ${name}`;
  }

  private export(): void {
    const url = URL.createObjectURL(new Blob([JSON.stringify(this.design, null, 2)], { type: 'application/json' }));
    h('a', { href: url, download: `${this.design.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'board'}.snobo.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private async take(): Promise<void> {
    const f = this.file.files?.[0];
    this.file.value = '';
    if (!f) return;
    try {
      if (f.size > 100_000) throw new Error('That file is not a board: it is far too large');
      this.load(this.garage.import(await f.text()));
      this.said.textContent = `Imported ${this.design.name}`;
    } catch (e) { this.said.textContent = (e as Error).message; }
  }
}
