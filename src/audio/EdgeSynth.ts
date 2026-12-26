import type { PhysicsEvent, RiderState } from '../physics/CarvingPhysics.ts';

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Procedural edge sound. A clean carve is a quiet, tight, high "zipper"; slip swaps it for a loud
 * low-mid scrape chopped at the chatter rate, so the ear knows about a skid before the eye does.
 */
export class EdgeSynth {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private carveGain!: GainNode;
  private carveA!: BiquadFilterNode;
  private carveB!: BiquadFilterNode;
  private zipOsc!: OscillatorNode;
  private skidGain!: GainNode;
  private skidBand!: BiquadFilterNode;
  private chatterOsc!: OscillatorNode;
  private chatterDepth!: GainNode;
  private glideGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private noise!: AudioBuffer;
  private _muted = false;

  /** Must be called from a user gesture. */
  start(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.noise = noiseBuffer(ctx, false);
    const pink = noiseBuffer(ctx, true);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 5;
    this.master = ctx.createGain();
    this.master.gain.value = this._muted ? 0 : 0.8;
    this.master.connect(comp).connect(ctx.destination);

    const loop = (buffer: AudioBuffer) => {
      const n = ctx.createBufferSource();
      n.buffer = buffer;
      n.loop = true;
      n.start(0, Math.random());
      return n;
    };
    const filter = (type: BiquadFilterType, f: number, q: number) => {
      const b = ctx.createBiquadFilter();
      b.type = type;
      b.frequency.value = f;
      b.Q.value = q;
      return b;
    };
    const gain = (v: number) => {
      const g = ctx.createGain();
      g.gain.value = v;
      return g;
    };

    // Carve: two resonant bands, amplitude-modulated by a "zipper" running along the corduroy.
    this.carveGain = gain(0);
    const zip = gain(0.65);
    this.zipOsc = ctx.createOscillator();
    this.zipOsc.type = 'sawtooth';
    this.zipOsc.frequency.value = 60;
    const zipDepth = gain(0.35);
    this.zipOsc.connect(zipDepth).connect(zip.gain);
    this.zipOsc.start();
    this.carveA = filter('bandpass', 2600, 9);
    this.carveB = filter('bandpass', 5200, 14);
    const src = loop(this.noise);
    src.connect(this.carveA).connect(zip);
    src.connect(this.carveB).connect(zip);
    zip.connect(this.carveGain).connect(this.master);

    // Skid: broad low-mid scrape through a square-ish chatter gate.
    this.skidGain = gain(0);
    this.skidBand = filter('bandpass', 620, 0.8);
    const gate = gain(0.6);
    this.chatterOsc = ctx.createOscillator();
    this.chatterOsc.type = 'square';
    this.chatterOsc.frequency.value = 18;
    this.chatterDepth = gain(0);
    const soften = filter('lowpass', 90, 0.5);
    this.chatterOsc.connect(soften).connect(this.chatterDepth).connect(gate.gain);
    this.chatterOsc.start();
    loop(pink).connect(this.skidBand).connect(gate).connect(this.skidGain).connect(this.master);

    // Flat-base glide and wind.
    this.glideGain = gain(0);
    loop(pink).connect(filter('lowpass', 420, 0.3)).connect(this.glideGain).connect(this.master);
    this.windGain = gain(0);
    this.windFilter = filter('bandpass', 500, 0.6);
    loop(pink).connect(this.windFilter).connect(this.windGain).connect(this.master);
  }

  /** Shared output for other instruments; null until sound has been allowed. */
  bus(): { ctx: AudioContext; out: AudioNode; white: AudioBuffer } | null {
    return this.ctx && { ctx: this.ctx, out: this.master, white: this.noise };
  }

  get muted(): boolean { return this._muted; }
  set muted(v: boolean) {
    this._muted = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v ? 0 : 0.8, this.ctx.currentTime, 0.02);
  }

  update(s: RiderState): void {
    const { ctx } = this;
    if (!ctx) return;
    const t = ctx.currentTime;
    const set = (p: AudioParam, v: number, tau = 0.012) => p.setTargetAtTime(v, t, tau);
    // In the air or pushing on foot, the board says nothing about an edge.
    const v = s.air > 0.05 ? 0 : clamp01(s.speed / 16);
    const down = s.fall ? clamp01(s.speed / 7) : 0;
    const edge = clamp01((Math.abs(s.edgeAngle) - 5) / 55);
    const engaged = s.turnSide !== 0 && s.speed > 0.8;
    const skid = engaged ? clamp01((s.slip - 3.5) / 16) : 0;
    const clean = engaged ? (1 - clamp01((s.slip - 3) / 6)) * (1 - s.unweight * 0.8) : 0;
    const pitch = 1700 + 2300 * v + 1500 * edge;
    set(this.carveA.frequency, pitch);
    set(this.carveB.frequency, pitch * 1.93);
    set(this.zipOsc.frequency, 30 + s.speed * 11);
    set(this.carveGain.gain, clean * (0.12 + 0.4 * edge) * clamp01(s.speed / 5));
    set(this.skidBand.frequency, (down ? 210 : 340) + 520 * v + 120 * edge);
    set(this.chatterOsc.frequency, 11 + 17 * v);
    set(this.chatterDepth.gain, 0.1 + 0.55 * s.chatter);
    set(this.skidGain.gain, down * 0.7 + skid * (0.5 + 1.5 * v) * (1 - s.unweight * 0.6));
    set(this.glideGain.gain, (engaged ? 0.05 : 0.2) * v, 0.04);
    set(this.windGain.gain, 0.22 * v * v, 0.1);
    set(this.windFilter.frequency, 350 + 700 * v, 0.1);
  }

  silence(): void {
    if (!this.ctx) return;
    for (const g of [this.carveGain, this.skidGain, this.glideGain, this.windGain]) g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
  }

  events(list: readonly PhysicsEvent[], s: RiderState): void {
    if (!this.ctx) return;
    for (const e of list) {
      if (e === 'transition') this.thump(68, 0.16 + 0.3 * s.unweight, 0.09);
      else if (e === 'fall') {
        this.thump(44, 0.9, 0.25);
        setTimeout(() => this.thump(58, 0.45, 0.16), 170);
      }
      else if (e === 'nose-dive') this.thump(52, 0.5, 0.2);
    }
  }

  private thump(freq: number, level: number, length: number): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(freq * 2.2, t);
    o.frequency.exponentialRampToValueAtTime(freq, t + length * 0.6);
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + length * 1.6);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + length * 1.7);
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 900;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(level * 0.35, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    n.connect(f).connect(ng).connect(this.master);
    n.start(t, Math.random());
    n.stop(t + 0.06);
  }

  /** Short pitched cue for rhythm beats, drill results and the calibration wizard. */
  tone(kind: 'beat' | 'success' | 'fail' | 'tick' | 'go'): void {
    if (!this.ctx) return;
    const notes = { beat: [620], success: [660, 990], fail: [240, 180], tick: [520], go: [780, 1040] }[kind];
    const t0 = this.ctx.currentTime;
    notes.forEach((f, i) => {
      const o = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      const t = t0 + i * 0.09;
      o.type = kind === 'beat' ? 'triangle' : 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.28, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.17);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 0.2);
    });
  }
}

function noiseBuffer(ctx: AudioContext, pink: boolean): AudioBuffer {
  const n = ctx.sampleRate * 2;
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let a = 0; let b = 0; let c = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (!pink) { d[i] = w; continue; }
    // Paul Kellet's economy pink filter.
    a = 0.99765 * a + w * 0.099046;
    b = 0.963 * b + w * 0.2965164;
    c = 0.57 * c + w * 1.0526913;
    d[i] = (a + b + c + w * 0.1848) * 0.22;
  }
  return buf;
}
