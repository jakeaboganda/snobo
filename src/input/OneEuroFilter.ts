const alpha = (cutoff: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));

/** One-Euro filter (Casiez et al. 2012): heavy smoothing at rest, almost none during fast motion. */
export class OneEuroFilter {
  private x = NaN;
  private dx = 0;
  private last = 0;

  constructor(private readonly minCutoff = 1.4, private readonly beta = 6, private readonly dCutoff = 1) {}

  /** `t` in seconds. */
  filter(v: number, t: number): number {
    if (Number.isNaN(this.x)) {
      this.x = v;
      this.last = t;
      return v;
    }
    const dt = t - this.last;
    if (dt <= 0) return this.x;
    this.last = t;
    if (dt > 0.5) { // tracking gap: restart rather than smear across it
      this.x = v;
      this.dx = 0;
      return v;
    }
    this.dx += alpha(this.dCutoff, dt) * ((v - this.x) / dt - this.dx);
    this.x += alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt) * (v - this.x);
    return this.x;
  }

  reset(): void {
    this.x = NaN;
    this.dx = 0;
  }
}
