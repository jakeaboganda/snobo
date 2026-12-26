import type { Camera } from 'three';
import type { Meeting } from '../physics/CollisionResolver.ts';
import type { LiftLine } from '../resort/LiftSystem.ts';
import type { LoopEvent } from '../resort/ResortLoopState.ts';
import type { AgentView } from '../traffic/riders.ts';
import type { EdgeSynth } from './EdgeSynth.ts';

const VOICES = 5;
const EARSHOT = 48;

interface Voice { id: number; gain: GainNode; band: BiquadFilterNode; chop: GainNode; lfo: OscillatorNode; pan: PannerNode }

/** Lifts, ticket gates, bindings and other riders. Every rider is placed in space, so one closing from behind sounds behind. */
export class ResortSynth {
  private voices: Voice[] = [];
  private hum: { gain: GainNode; pan: PannerNode } | null = null;
  private cable: { gain: GainNode; band: BiquadFilterNode } | null = null;
  private ctx: AudioContext | null = null;
  private out!: AudioNode;
  private white!: AudioBuffer;

  constructor(private readonly edge: EdgeSynth) {}

  private ready(): boolean {
    if (this.ctx) return true;
    const bus = this.edge.bus();
    if (!bus) return false;
    const { ctx, out, white } = bus;
    this.ctx = ctx;
    this.out = out;
    this.white = white;
    const source = (level: number) => {
      const n = ctx.createBufferSource();
      n.buffer = white;
      n.loop = true;
      const g = ctx.createGain();
      g.gain.value = level;
      n.connect(g);
      n.start(0, Math.random());
      return g;
    };
    const noise = source(1);
    for (let i = 0; i < VOICES; i++) {
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.Q.value = 1.1;
      const chop = ctx.createGain();
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      depth.gain.value = 0.35;
      lfo.frequency.value = 12 + i;
      lfo.connect(depth).connect(chop.gain);
      lfo.start();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const pan = this.panner();
      noise.connect(band).connect(chop).connect(gain).connect(pan).connect(out);
      this.voices.push({ id: -1, gain, band, chop, lfo, pan });
    }
    // Drive motor: two low saws through a dark filter.
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const low = ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 230;
    for (const f of [49, 98.7, 147]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(low);
      o.start();
    }
    const pan = this.panner();
    pan.refDistance = 7;
    low.connect(gain).connect(pan).connect(out);
    this.hum = { gain, pan };
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 7;
    band.frequency.value = 700;
    const wind = ctx.createGain();
    wind.gain.value = 0;
    noise.connect(band).connect(wind).connect(out);
    this.cable = { gain: wind, band };
    return true;
  }

  private panner(): PannerNode {
    const p = this.ctx!.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 3.5;
    p.rolloffFactor = 1.3;
    return p;
  }

  private static place(p: PannerNode, x: number, y: number, z: number, t: number): void {
    p.positionX.setTargetAtTime(x, t, 0.02);
    p.positionY.setTargetAtTime(y, t, 0.02);
    p.positionZ.setTargetAtTime(z, t, 0.02);
  }

  /** `chair` is null on the ground, otherwise how far up the lift the rider is, 0..1. */
  update(camera: Camera, ears: { x: number; y: number; z: number }, agents: readonly AgentView[], route: readonly LiftLine[], chair: number | null, time: number): void {
    if (!this.ready()) return;
    const { ctx } = this;
    const t = ctx!.currentTime;
    const l = ctx!.listener;
    const e = camera.matrixWorld.elements;
    // Hear from where the rider is, facing the way the screen does.
    if (l.positionX) {
      const set = (p: AudioParam, v: number) => p.setTargetAtTime(v, t, 0.02);
      set(l.positionX, ears.x); set(l.positionY, ears.y + 1.5); set(l.positionZ, ears.z);
      set(l.forwardX, -e[8]); set(l.forwardY, -e[9]); set(l.forwardZ, -e[10]);
      set(l.upX, e[4]); set(l.upY, e[5]); set(l.upZ, e[6]);
    }
    const near = agents.filter((a) => a.speed > 0.8).map((a) => ({ a, d: Math.hypot(a.x - ears.x, a.z - ears.z) }))
      .filter((n) => n.d < EARSHOT).sort((p, q) => p.d - q.d).slice(0, VOICES);
    // Keep a rider on the same voice from frame to frame, or their sound would jump about.
    for (const v of this.voices) if (!near.some((n) => n.a.id === v.id)) v.id = -1;
    for (const { a } of near) if (!this.voices.some((v) => v.id === a.id)) { const free = this.voices.find((v) => v.id === -1); if (free) free.id = a.id; }
    for (const v of this.voices) {
      const n = near.find((x) => x.a.id === v.id);
      if (!n) { v.gain.gain.setTargetAtTime(0, t, 0.08); continue; }
      const { a } = n;
      const skid = a.act === 'tumble' ? 1 : Math.min(1, a.slip / 30);
      v.gain.gain.setTargetAtTime(Math.min(1, a.speed / 9) * (0.12 + 0.55 * skid + 0.25 * Math.max(0, a.skill - 0.6)), t, 0.05);
      // A clean edge hisses high, a skid scrapes low.
      v.band.frequency.setTargetAtTime(a.act === 'tumble' ? 260 : 620 + 2300 * (1 - skid) * Math.min(1, a.speed / 13), t, 0.05);
      v.chop.gain.setTargetAtTime(0.65, t, 0.05);
      v.lfo.frequency.setTargetAtTime(9 + a.speed * 1.3, t, 0.05);
      ResortSynth.place(v.pan, a.x, ears.y + 0.3, a.z, t);
    }
    let best = Infinity;
    let at = { x: 0, z: 0 };
    for (const r of route) for (const s of [r.base, r.top]) { const d = Math.hypot(s.x - ears.x, s.z - ears.z); if (d < best) { best = d; at = s; } }
    this.hum!.gain.gain.setTargetAtTime(best < 90 ? 0.5 : 0, t, 0.2);
    if (best < 120) ResortSynth.place(this.hum!.pan, at.x, ears.y + 4, at.z, t);
    const high = chair === null ? 0 : Math.max(0, Math.sin(Math.PI * Math.min(1, chair * 0.72)));
    this.cable!.gain.gain.setTargetAtTime(high * (0.09 + 0.05 * Math.sin(time * 0.6)), t, 0.3);
    this.cable!.band.frequency.setTargetAtTime(620 + 520 * high + 130 * Math.sin(time * 0.43) + 60 * Math.sin(time * 1.7), t, 0.3);
  }

  silence(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const g of [...this.voices.map((v) => v.gain), this.hum!.gain, this.cable!.gain]) g.gain.setTargetAtTime(0, t, 0.05);
  }

  loop(events: readonly LoopEvent[]): void {
    if (!events.length || !this.ready()) return;
    for (const e of events) {
      if (e === 'gate') { this.beep(2093, 0, 0.09); this.beep(2637, 0.11, 0.14); }
      else if (e === 'sheave') for (let i = 0; i < 4; i++) this.clank(i * 0.115, 0.3 - i * 0.03, 190 + (i % 2) * 45);
      else if (e === 'load') { this.clank(0, 0.32, 120); this.scrape(0, 0.16, 380, 0.25); }
      else if (e === 'bar') { this.clank(0, 0.22, 310); this.clank(0.07, 0.12, 460); }
      else if (e === 'click') for (let i = 0; i < 5; i++) this.tick(i * 0.052);
      else if (e === 'kick') this.scrape(0, 0.28, 760, 0.26);
      else if (e === 'unload' || e === 'drop-in') this.scrape(0, 0.2, 420, 0.3);
    }
  }

  meet(events: readonly Meeting[]): void {
    if (!events.length || !this.ready()) return;
    for (const e of events) {
      if (e.type === 'close') this.whoosh();
      else if (e.type === 'bump') { this.thud(0.45); this.scrape(0.02, 0.25, 520, 0.22); }
      else if (e.type === 'crash') { this.thud(1); this.scrape(0.05, 0.6, 330, 0.7); }
    }
  }

  private beep(f: number, delay: number, length: number): void {
    const t = this.ctx!.currentTime + delay;
    const o = this.ctx!.createOscillator();
    const g = this.ctx!.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.16, t + 0.006);
    g.gain.setValueAtTime(0.16, t + length * 0.8);
    g.gain.exponentialRampToValueAtTime(0.0005, t + length);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + length + 0.02);
  }

  /** Steel on steel: a few inharmonic partials with a fast decay. */
  private clank(delay: number, level: number, f: number): void {
    const t = this.ctx!.currentTime + delay;
    [1, 2.76, 5.4, 8.9].forEach((k, i) => {
      const o = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      o.frequency.value = f * k;
      g.gain.setValueAtTime(level / (i + 1), t);
      g.gain.exponentialRampToValueAtTime(0.0006, t + 0.22 / (1 + i * 0.6));
      o.connect(g).connect(this.out);
      o.start(t);
      o.stop(t + 0.24);
    });
  }

  private burst(delay: number, length: number, type: BiquadFilterType, from: number, to: number, q: number, level: number, attack: number): void {
    const t = this.ctx!.currentTime + delay;
    const n = this.ctx!.createBufferSource();
    n.buffer = this.white;
    const f = this.ctx!.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + length);
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0006, t + length);
    n.connect(f).connect(g).connect(this.out);
    n.start(t, Math.random());
    n.stop(t + length + 0.02);
  }
  private tick(delay: number): void { this.burst(delay, 0.022, 'bandpass', 3600, 2600, 5, 0.6, 0.002); }
  private scrape(delay: number, level: number, f: number, length: number): void { this.burst(delay, length, 'bandpass', f, f * 0.6, 0.9, level, length * 0.2); }
  private whoosh(): void { this.burst(0, 0.42, 'bandpass', 420, 1500, 1.4, 0.4, 0.16); }
  private thud(level: number): void {
    const t = this.ctx!.currentTime;
    const o = this.ctx!.createOscillator();
    const g = this.ctx!.createGain();
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.16);
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.36);
    this.burst(0, 0.12, 'lowpass', 700, 160, 0.7, level * 0.6, 0.004);
  }
}
