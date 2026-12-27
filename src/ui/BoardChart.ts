import type { BoardConfig } from '../board/config.ts';
import { SPEEDS, turnAt } from '../board/meters.ts';
import { h } from './dom.ts';

const W = 372; const L = 30; const R = 84; const H = 92; const T = 8;
const x = (kmh: number) => L + ((kmh - SPEEDS.from) / (SPEEDS.to - SPEEDS.from)) * (W - L - R);
const PLOTS = [
  { key: 'radius', title: 'Radius of a balanced carve', unit: 'm', max: 16, ticks: [0, 5, 10, 15] },
  { key: 'lean', title: 'Natural lean θ', unit: '°', max: 80, ticks: [0, 30, 60] },
] as const;

/**
 * How a board turns over speed: two small charts side by side, on the same speeds. The design is
 * the coloured line; the board now under the rider's feet is the grey one. A line ends where no lean balances any more.
 */
export class BoardChart {
  readonly root: HTMLElement;
  private readonly plots: { mine: SVGPathElement; other: SVGPathElement; end: SVGGElement; dots: SVGGElement; label: SVGTextElement; ghost: SVGTextElement }[] = [];
  private readonly tip = h('p.chart-tip', { attrs: { 'aria-live': 'polite' } });
  private readonly table = h('tbody');
  private a!: BoardConfig;
  private b!: BoardConfig;
  private at = 35;

  constructor() {
    this.root = h('div.board-chart', { tabIndex: 0, attrs: { role: 'group', 'aria-label': 'Turn radius and lean over speed. Arrow keys move the reading.' } });
    const pair = h('div.plots');
    for (const p of PLOTS) {
      const y = (v: number) => T + H - (v / p.max) * H;
      const wrap = h('div.plot', {}, h('h4', {}, `${p.title}, ${p.unit}`));
      const box = document.createElement('div');
      box.innerHTML = `<svg viewBox="0 0 ${W} ${T + H + 22}" aria-hidden="true">
        ${p.ticks.map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="tick" x="${L - 7}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('')}
        ${[10, 20, 30, 40, 50, 60].map((v) => `<text class="tick" x="${x(v)}" y="${T + H + 18}" text-anchor="middle">${v}${v === 60 ? ' km/h' : ''}</text>`).join('')}
        <path class="other"/><path class="mine"/>
        <text class="ghost"/><text class="name"/>
        <g class="end"></g><g class="dots"><line class="cross" y1="${T}" y2="${T + H}"/><circle class="d-other" r="4"/><circle class="d-mine" r="4.5"/></g></svg>`;
      const svg = box.firstElementChild as SVGSVGElement;
      wrap.append(svg);
      const q = <E extends SVGElement>(s: string) => svg.querySelector<E>(s)!;
      this.plots.push({ mine: q('.mine'), other: q('.other'), end: q('.end'), dots: q('.dots'), label: q('.name'), ghost: q('.ghost') });
      svg.addEventListener('pointermove', (e) => {
        const r = svg.getBoundingClientRect();
        const v = SPEEDS.from + ((((e.clientX - r.left) / r.width) * W - L) / (W - L - R)) * (SPEEDS.to - SPEEDS.from);
        this.read(v);
      });
      pair.append(wrap);
    }
    this.root.append(pair);
    this.root.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (d) { e.preventDefault(); this.read(this.at + d); }
    });
    this.root.append(this.tip, h('details', {}, h('summary', {}, 'Show as a table'), h('table', {}, h('thead', {}, h('tr', {}, ...['km/h', 'Radius', 'Lean', 'Riding: radius', 'Riding: lean'].map((t) => h('th', {}, t)))), this.table)));
  }

  /** `mine` is the design, `other` the board being ridden. */
  set(mine: BoardConfig, other: BoardConfig): void {
    this.a = mine; this.b = other;
    PLOTS.forEach((p, i) => {
      const y = (v: number) => T + H - (Math.min(p.max, v) / p.max) * H;
      const line = (c: BoardConfig) => {
        const pts: [number, number][] = [];
        for (let v: number = SPEEDS.from; v <= SPEEDS.to; v += 0.5) { const t = turnAt(c, v); if (!t) break; pts.push([x(v), y(t[p.key])]); }
        return { d: `M${pts.map(([a, b]) => `${a.toFixed(1)} ${b.toFixed(1)}`).join('L')}`, last: pts[pts.length - 1] ?? [L, T + H] };
      };
      const m = line(mine); const o = line(other); const g = this.plots[i];
      g.mine.setAttribute('d', m.d); g.other.setAttribute('d', o.d);
      const same = mine.sidecutRadiusM === other.sidecutRadiusM;
      g.other.style.display = same ? 'none' : '';
      g.ghost.textContent = same ? '' : 'Riding now'; g.label.textContent = same ? '' : 'This design';
      // Labels sit past the line ends and step apart when those come close.
      const apart = Math.abs(m.last[1] - o.last[1]) < 15 ? 8 : 0;
      const up = m.last[1] <= o.last[1] ? -1 : 1;
      const put = (t: SVGTextElement, at: readonly number[], shift: number) => { t.setAttribute('x', String(W - R + 10)); t.setAttribute('y', String(Math.max(T + 10, Math.min(T + H, at[1] + 4 + shift)))); };
      put(g.label, m.last, up * apart); put(g.ghost, o.last, -up * apart);
    });
    this.table.replaceChildren(...[15, 20, 25, 30, 35, 40, 45].map((v) => {
      const cells = [mine, other].flatMap((c) => { const t = turnAt(c, v); return t ? [`${t.radius.toFixed(1)} m`, `${t.lean.toFixed(0)}°`] : ['none', 'none']; });
      return h('tr', {}, h('th', {}, String(v)), ...cells.map((t) => h('td', {}, t)));
    }));
    this.read(this.at);
  }

  private read(v: number): void {
    this.at = Math.round(Math.min(SPEEDS.to, Math.max(SPEEDS.from, v)));
    const a = turnAt(this.a, this.at); const b = turnAt(this.b, this.at);
    PLOTS.forEach((p, i) => {
      const { dots } = this.plots[i];
      const [cross, two, one] = [...dots.children] as SVGElement[];
      cross.setAttribute('x1', String(x(this.at))); cross.setAttribute('x2', String(x(this.at)));
      for (const [el, t] of [[one, a], [two, b]] as const) {
        el.style.display = t && (el === one || this.a.sidecutRadiusM !== this.b.sidecutRadiusM) ? '' : 'none';
        if (t) { el.setAttribute('cx', String(x(this.at))); el.setAttribute('cy', String(T + H - (t[p.key] / p.max) * H)); }
      }
    });
    this.tip.replaceChildren(h('b', {}, `${this.at} km/h: `), a ? `leans ${a.lean.toFixed(0)}° on a ${a.radius.toFixed(1)} m arc` : 'too fast to balance by leaning alone, so it takes angulation or a drift',
      b && a && this.a.sidecutRadiusM !== this.b.sidecutRadiusM ? h('span', {}, `. Riding now: ${b.lean.toFixed(0)}°, ${b.radius.toFixed(1)} m`) : '');
  }
}
