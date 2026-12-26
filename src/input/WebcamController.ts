import { poseIsUsable, PoseFilter, PostureAnalyzer, type Calibration, type PoseSample, type PostureAnalysis } from './biomechanics.ts';
import { PoseTracker } from './PoseTracker.ts';
import { neutralFrame, type InputController, type RiderControlFrame } from './types.ts';

/** Rider control from the webcam. Results arrive asynchronously; `update` just returns the latest. */
export class WebcamController implements InputController {
  readonly kind = 'webcam' as const;
  readonly tracker = new PoseTracker();
  /** Latest filtered pose, or null when the rider is out of frame. */
  pose: PoseSample | null = null;
  analysis: PostureAnalysis | null = null;
  /** Every usable filtered pose, for the calibration wizard. */
  onSample: ((p: PoseSample) => void) | null = null;
  private readonly filter = new PoseFilter();
  private analyzer: PostureAnalyzer | null = null;
  private frame: RiderControlFrame = neutralFrame();
  private age = 0;
  private stamp = 0;

  constructor() {
    this.tracker.onPose = (raw) => {
      if (!raw || !poseIsUsable(raw)) return;
      // Another phone, or a long gap: what came before says nothing about now.
      if (raw.time <= this.stamp || raw.time - this.stamp > 0.6) this.filter.reset();
      this.stamp = raw.time;
      const p = this.filter.apply(raw);
      this.pose = p;
      this.age = 0;
      this.onSample?.(p);
      if (this.analyzer) {
        this.analysis = this.analyzer.analyze(p);
        this.frame = this.analysis.frame;
      }
    };
  }

  get calibrated(): boolean { return this.analyzer !== null; }
  get tracking(): boolean { return this.pose !== null; }

  /** Balance limits either side of the feet, signed along camera x, in leg lengths. */
  limits: { toe: number; heel: number } | null = null;

  calibrate(c: Calibration): void {
    const side = Math.sign(c.toeDrive);
    this.limits = { toe: c.toeLimit * side, heel: -c.heelLimit * side };
    this.analyzer = new PostureAnalyzer(c);
  }

  update(dt: number): RiderControlFrame {
    this.age += dt;
    if (this.age > 0.12) this.frame = { ...this.frame, verticalVelocity: 0, edgeInitiationLead: 0, balance: 0, lostBalance: null };
    if (this.age > 0.4) {
      // Lost the rider: ease to a flat, neutral stance instead of holding a stale edge.
      this.pose = null;
      this.analysis = null;
      const n = neutralFrame();
      const k = Math.min(1, dt / 0.25);
      for (const key of ['edgeAngleTarget', 'foreAftWeight', 'hipAngulation', 'shoulderTwist', 'kneeFlex', 'verticalVelocity', 'edgeInitiationLead', 'armSpread', 'look'] as const) {
        n[key] = this.frame[key] + (n[key] - this.frame[key]) * k;
      }
      n.ready = false; // nobody gets up while out of frame
      this.frame = n;
    }
    return this.frame;
  }

  reset(): void {
    this.frame = neutralFrame();
  }

  dispose(): void {
    this.tracker.dispose();
  }
}
