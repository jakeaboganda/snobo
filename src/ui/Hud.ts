import type { Drill } from '../drills/drills.ts';
import { purityLevel } from '../drills/Telemetry.ts';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import { SURFACES } from '../terrain/surface.ts';
import { h } from './dom.ts';

const NS = 'http://www.w3.org/2000/svg';
const RAD = Math.PI / 180;
const SPREAD = 62; // half-sweep of the gauge arc, degrees
const R = 150;
const point = (edge: number, r: number) => {
  const a = (edge / 70) * SPREAD * RAD;
  return [180 + Math.sin(a) * r, 178 - Math.cos(a) * r] as const;
};
function arc(from: number, to: number, r: number): string {
  const [x0, y0] = point(from, r);
  const [x1, y1] = point(to, r);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
function svg(tag: string, attrs: Record<string, string>, text?: string): SVGElement {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text) el.textContent = text;
  return el;
}

export interface Cue { text: string; tone: 'warn' | 'good'; /** What physically let go. */ cause?: string }

/** Shown in place of the riding gauges while the rider is on or around a lift. */
export interface LiftPanel { title: string; hint: string; /** 0..1 up the lift, null on the ground. */ climbed: number | null; skippable: boolean; fast: boolean; report: boolean; /** Keep the edge gauge in view. */ gauge: boolean }

export class Hud {
  readonly root = h('div.hud');
  private readonly needle: SVGElement;
  private readonly fill: SVGElement;
  private readonly angle: SVGElement;
  /** Where a purely leaning rider balances at this speed, one per side. */
  private readonly natural: SVGElement[];
  private readonly naturalLabel: SVGElement;
  private readonly lean = h('b');
  private readonly angulation = h('b');
  private readonly load = h('b');
  private readonly cueCause = h('small');
  private readonly cueText = h('span');
  private readonly purity = h('i');
  private readonly purityLabel = h('span');
  private readonly speed = h('b');
  private readonly slope = h('b');
  private readonly snow = h('span');
  private readonly weight = h('i');
  private readonly cue = h('div.cue', { attrs: { role: 'status' } });
  private readonly drill = h('div.drill');
  private readonly drillPrompt = h('strong');
  private readonly drillDetail = h('span');
  private readonly progress = h('i');
  private readonly run = h('div.run-badge', { hidden: true, attrs: { role: 'status' } });
  private readonly toast = h('div.toast');
  private readonly badge = h('div.badge');
  private readonly bottom: HTMLElement;
  private readonly lift = h('div.lift', { hidden: true });
  private readonly climb = h('i');
  private readonly climbBar = h('div.bar', { attrs: { 'aria-hidden': 'true' } }, this.climb);
  private readonly fast: HTMLButtonElement;
  private readonly skip: HTMLButtonElement;
  private readonly lapReport: HTMLButtonElement;
  private toastTimer = 0;
  private shownPurity = 0;
  private readonly text = new Map<Element, string>();

  constructor(container: HTMLElement, act: { fast(): void; skip(): void; report(): void }) {
    // Buttons give focus back, so the next key press still rides the board.
    const button = (label: string, key: string, on: () => void) => {
      const b = h('button.secondary', { type: 'button', onclick: () => { b.blur(); on(); } }, label, h('kbd', {}, key));
      return b;
    };
    this.fast = button('Fast-forward 8×', 'Tab', act.fast);
    this.skip = button('Skip to unload ramp', 'Enter', act.skip);
    this.lapReport = button('Run report', 'T', act.report);
    this.lift.append(this.climbBar, h('div.lift-row', {}, this.fast, this.skip, this.lapReport));
    const gauge = svg('svg', { viewBox: '0 -8 360 156', class: 'gauge', role: 'img', 'aria-label': 'Edge angle' });
    gauge.append(
      svg('path', { d: arc(-70, 70, R), class: 'g-track' }),
      svg('path', { d: arc(-62, -40, R), class: 'g-sweet' }),
      svg('path', { d: arc(40, 62, R), class: 'g-sweet' }),
    );
    gauge.append(svg('path', { d: arc(-70, -66, R), class: 'g-danger' }), svg('path', { d: arc(67, 70, R), class: 'g-danger' }));
    for (let e = -60; e <= 60; e += 20) {
      const [x0, y0] = point(e, R - 13);
      const [x1, y1] = point(e, R - (e === 0 ? 26 : 20));
      gauge.append(svg('line', { x1: `${x0}`, y1: `${y0}`, x2: `${x1}`, y2: `${y1}`, class: 'g-tick' }));
    }
    this.fill = svg('path', { class: 'g-fill', d: '' });
    this.needle = svg('path', { class: 'g-needle', d: 'M180 32l8 19h-16z' });
    this.angle = svg('text', { x: '180', y: '122', class: 'g-value' }, '0°');
    this.natural = [-1, 1].map(() => svg('path', { class: 'g-natural', d: 'M180 26l-8 -17h16z' }));
    this.naturalLabel = svg('text', { x: '180', y: '143', class: 'g-note' });
    gauge.append(...this.natural, this.naturalLabel, this.fill, this.needle, this.angle, svg('text', { x: '40', y: '142', class: 'g-side' }, 'HEEL'), svg('text', { x: '320', y: '142', class: 'g-side' }, 'TOE'));

    this.cue.append(this.cueCause, this.cueText);
    const cell = (label: string, value: HTMLElement, title: string) => h('div', { title }, value, h('span', {}, label));
    this.drill.append(this.drillPrompt, this.drillDetail);
    this.root.append(
      h('div.top-left', {}, h('div.readout', {}, this.slope, this.snow), this.run, this.badge),
      h('div.run-progress', { attrs: { 'aria-hidden': 'true' } }, this.progress),
      this.drill, this.cue, this.toast, this.lift,
      this.bottom = h('div.bottom', {},
        h('div.speed', {}, this.speed, h('span', {}, 'km/h')),
        h('div.gauge-wrap', {}, gauge, h('div.purity', {}, h('div.bar', {}, this.purity), this.purityLabel),
          h('div.forces', {}, cell('Lean', this.lean, 'Inclination: body lean'), cell('Angulation', this.angulation, 'Extra edge from ankles, knees and hips'), cell('Effective g', this.load, 'Gravity plus pumping, pressing the board into the snow'))),
        h('div.weight', {}, h('span', {}, 'NOSE'), h('div.rail', {}, this.weight), h('span', {}, 'TAIL')),
      ),
    );
    container.append(this.root);
  }

  /** Write text only on change; layout is the expensive part of a DOM HUD. */
  private set(el: Element, value: string): void {
    if (this.text.get(el) === value) return;
    this.text.set(el, value);
    el.textContent = value;
  }

  private show(el: HTMLElement, on: boolean): void { if (el.hidden === on) el.hidden = !on; }

  /** Which run this is, on a mountain with many. */
  setRun(run: { ja: string; en: string; grade: string; color: string } | null): void {
    this.run.hidden = !run;
    if (!run) return;
    this.run.replaceChildren(h('i', { style: `background:${run.color}`, title: run.grade }, run.grade), h('span', {}, h('b', {}, run.en || run.ja), run.en && run.ja ? h('small', {}, run.ja) : null));
    this.run.classList.remove('new');
    void this.run.offsetWidth; // starts the animation again
    this.run.classList.add('new');
  }

  setBadge(text: string): void {
    this.badge.textContent = text;
    this.badge.hidden = !text;
  }

  showToast(text: string, seconds = 1.6): void {
    this.toast.textContent = text;
    this.toast.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('on'), seconds * 1000);
  }

  update(s: RiderState, drill: Drill, cue: Cue | null, progress: number, dt: number, lift: LiftPanel | null = null): void {
    const e = Math.max(-70, Math.min(70, s.edgeAngle));
    this.fill.setAttribute('d', Math.abs(e) < 0.6 ? '' : e > 0 ? arc(0, e, R) : arc(e, 0, R));
    this.needle.setAttribute('transform', `rotate(${((e / 70) * SPREAD).toFixed(2)} 180 178)`);
    this.set(this.angle, `${Math.round(Math.abs(e))}°`);

    const n = s.naturalEdge;
    const fast = n === null;
    this.natural.forEach((el, i) => {
      const side = i ? 1 : -1;
      // On a flat base both sides show the angle that is waiting; on an edge only that side matters.
      const on = !s.fall && s.speed > 1.5 && (s.turnSide === 0 || Math.sign(s.edgeAngle) === side);
      el.setAttribute('transform', `rotate(${((side * Math.max(0, Math.min(70, n ?? 70)) / 70) * SPREAD).toFixed(2)} 180 178)`);
      const cls = `g-natural${on ? '' : ' off'}${fast ? ' over' : ''}`;
      if (el.getAttribute('class') !== cls) el.setAttribute('class', cls);
    });
    this.set(this.naturalLabel, s.fall || s.speed <= 1.5 ? '' : fast ? 'too fast to balance' : `balance ${Math.round(Math.max(0, n))}°`);
    this.set(this.lean, `${Math.round(Math.abs(s.inclination))}°`);
    this.set(this.angulation, `${Math.round(s.angulation * Math.sign(s.edgeAngle || 1))}°`);
    this.set(this.load, `${(s.gEff / 9.81).toFixed(2)}`);

    const engaged = s.turnSide !== 0 && s.speed > 1.5;
    const level = engaged ? purityLevel(s.slip) : 'idle';
    const target = engaged ? Math.max(0.06, 1 - s.slip / 20) : 0;
    this.shownPurity += (target - this.shownPurity) * (1 - Math.exp(-dt / 0.05));
    this.purity.style.transform = `scaleX(${this.shownPurity.toFixed(3)})`;
    const tipping = String(!!s.fall || Math.abs(s.balance) > 0.35);
    if (this.root.dataset.tipping !== tipping) this.root.dataset.tipping = tipping;
    if (this.root.dataset.level !== level) this.root.dataset.level = level;
    this.set(this.purityLabel, level === 'pure' ? 'Pure carve' : level === 'feather' ? 'Feathering' : level === 'skid' ? 'Skidding' : s.fall ? 'Down' : 'Flat base');

    this.set(this.speed, `${Math.round(s.speed * 3.6)}`);
    this.set(this.slope, `${Math.round(s.y).toLocaleString('en-US')} m | ${s.pitch.toFixed(1)}° Pitch`);
    this.set(this.snow, SURFACES[s.surface].label);
    this.weight.style.transform = `translateX(${(-s.foreAft * 36).toFixed(1)}px)`;
    this.progress.style.transform = `scaleY(${Math.min(1, Math.max(0, progress)).toFixed(4)})`;

    this.cue.classList.toggle('on', cue !== null);
    if (cue) {
      this.set(this.cueText, cue.text);
      this.set(this.cueCause, cue.cause ?? '');
      this.cue.dataset.tone = cue.tone;
    }
    this.show(this.bottom, !lift || lift.gauge);
    this.show(this.lift, !!lift && (lift.climbed !== null || lift.report));
    if (lift) {
      this.show(this.climbBar, lift.climbed !== null);
      this.show(this.fast, lift.climbed !== null);
      this.show(this.skip, lift.climbed !== null);
      this.show(this.lapReport, lift.report);
      if (this.skip.disabled === lift.skippable) this.skip.disabled = !lift.skippable;
      const on = String(lift.fast);
      if (this.fast.getAttribute('aria-pressed') !== on) this.fast.setAttribute('aria-pressed', on);
      this.climb.style.transform = `scaleX(${(lift.climbed ?? 0).toFixed(4)})`;
    }
    const active = !!lift || drill.id !== 'free';
    this.show(this.drill, active);
    if (lift) {
      this.set(this.drillPrompt, lift.title);
      this.set(this.drillDetail, lift.hint);
    } else if (active) {
      this.set(this.drillPrompt, drill.prompt);
      this.set(this.drillDetail, `${drill.detail}${drill.score !== null ? `  ·  ${drill.score.toLocaleString('en-US')} pts` : ''}`);
    }
  }
}
