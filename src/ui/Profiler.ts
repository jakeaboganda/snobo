import { h } from './dom.ts';

export interface Reading { backend: string; engine: string; calls: number; triangles: number; particles: number; onGpu: boolean; riders: number; board: string }
const mean = (l: readonly number[]) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);

/** What a frame costs, for whoever wants to know. Redrawn twice a second so that it can be read. */
export class Profiler {
  readonly root = h('dl.profiler', { hidden: true, attrs: { 'aria-label': 'Performance' } });
  private frames: number[] = [];
  private work: number[] = [];
  private spent = 0;
  private ticks = 0;
  private since = 0;
  /** Shown in place of what this page takes: a recording made frame by frame has no speed of its own. */
  pinned: Profiler['last'] | null = null;
  /** Averages of the last half second. */
  last = { fps: 0, ms: 0, worst: 0, cpu: 0, tick: 0 };

  toggle(on = this.root.hidden): void { this.root.hidden = !on; }
  /** One step of the simulation took this long. Browser clocks are coarse, so only the average over many means anything. */
  ticked(ms: number): void { this.spent += ms; this.ticks++; }

  frame(ms: number, cpu: number, read: () => Reading): void {
    this.frames.push(ms); this.work.push(cpu); this.since += ms;
    if (this.since < 500) return;
    const all = mean(this.frames);
    this.last = { fps: 1000 / all, ms: all, worst: Math.max(...this.frames), cpu: mean(this.work), tick: this.ticks ? this.spent / this.ticks : this.last.tick };
    this.frames = []; this.work = []; this.since = this.spent = this.ticks = 0;
    if (this.root.hidden) return;
    const r = read();
    const { fps, ms: avg, worst, cpu: own, tick } = this.pinned ?? this.last;
    const rows: [string, string][] = [
      ['Picture', r.backend], ['Frames', `${fps.toFixed(0)} FPS`], ['Frame', `${avg.toFixed(1)} ms, worst ${worst.toFixed(1)}`], ['Script', `${own.toFixed(1)} ms`],
      ['Draw calls', r.calls.toLocaleString('en-US')], ['Triangles', r.triangles.toLocaleString('en-US')], ['Snow particles', `${r.particles.toLocaleString('en-US')} on ${r.onGpu ? 'GPU' : 'CPU'}`],
      [`${r.engine} tick`, `${tick.toFixed(3)} ms, ${r.riders} riders`], ['Board', r.board],
    ];
    if (this.pinned) rows.unshift(['Measured', 'in a live run of this scene']);
    this.root.replaceChildren(...rows.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
  }
}
