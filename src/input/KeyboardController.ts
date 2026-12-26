import { FLEX_TRAVEL } from '../physics/CarvingPhysics.ts';
import { neutralFrame, type InputController, type RiderControlFrame } from './types.ts';

const HOLD_EDGE = 64;
/** Where the edge keeps creeping if the key is held on: past the point of balance. */
const OVER_HOLD_EDGE = 76;
const NEUTRAL_FLEX = 0.35;

/** Exponential approach with a slew limit, so keys behave like a body rather than a switch. */
export function approach(v: number, target: number, tau: number, maxRate: number, dt: number): number {
  const d = (target - v) * (1 - Math.exp(-dt / tau));
  const m = maxRate * dt;
  return v + Math.max(-m, Math.min(m, d));
}

export class KeyboardController implements InputController {
  readonly kind = 'keyboard' as const;
  private readonly frame: RiderControlFrame = neutralFrame();
  private readonly down = new Set<string>();
  private retract = 0;
  private deep = 0;

  constructor(private readonly target: EventTarget | null = typeof window === 'undefined' ? null : window) {
    target?.addEventListener('keydown', this.onDown);
    target?.addEventListener('keyup', this.onUp);
    target?.addEventListener('blur', this.onBlur);
  }

  private onDown = (e: Event) => this.press((e as KeyboardEvent).code, (e as KeyboardEvent).repeat);
  private onUp = (e: Event) => this.release((e as KeyboardEvent).code);
  private onBlur = () => this.down.clear();

  press(code: string, repeat = false): void {
    if (code === 'Space' && !repeat) this.retract = 0.2;
    this.down.add(code);
  }
  release(code: string): void {
    this.down.delete(code);
  }
  private held(...codes: string[]): boolean {
    return codes.some((c) => this.down.has(c));
  }

  update(dt: number): RiderControlFrame {
    const f = this.frame;
    if (dt <= 0) return f;
    const edge = (this.held('KeyD', 'ArrowRight') ? 1 : 0) - (this.held('KeyA', 'ArrowLeft') ? 1 : 0);
    const before = f.edgeAngleTarget;
    // Crossing over is quicker than building angle from neutral.
    const crossing = edge !== 0 && Math.sign(before) === -edge;
    this.deep = edge !== 0 && before * edge > 55 ? this.deep + dt : 0;
    f.edgeAngleTarget = approach(before, edge * (this.deep > 1 ? OVER_HOLD_EDGE : HOLD_EDGE), edge === 0 ? 0.24 : crossing ? 0.3 : 0.42, crossing ? 260 : 170, dt);
    f.edgeInitiationLead = Math.min(1, Math.abs(f.edgeAngleTarget - before) / dt / 200);

    const weight = (this.held('KeyW', 'ArrowUp') ? 1 : 0) - (this.held('KeyS', 'ArrowDown') ? 1 : 0);
    f.foreAftWeight = approach(f.foreAftWeight, weight === 0 ? 0.05 : weight * 0.85, 0.35, 2.4, dt);
    const twist = (this.held('KeyE') ? 1 : 0) - (this.held('KeyQ') ? 1 : 0);
    f.shoulderTwist = approach(f.shoulderTwist, twist * 45, 0.12, 320, dt);

    this.retract = Math.max(0, this.retract - dt);
    const crouch = this.held('ShiftLeft', 'ShiftRight');
    const flexTarget = this.retract > 0 ? 1 : crouch ? 0.9 : NEUTRAL_FLEX;
    const prev = f.kneeFlex;
    // Sinking into a crouch is slow; retraction and extension are explosive.
    f.kneeFlex = this.retract > 0 ? approach(prev, flexTarget, 0.06, 9, dt)
      : flexTarget > prev ? approach(prev, flexTarget, 0.25, 1.5, dt)
      : approach(prev, flexTarget, 0.1, prev > 0.6 && !crouch ? 5 : 2, dt);
    f.verticalVelocity = (-(f.kneeFlex - prev) / dt) * FLEX_TRAVEL;
    return f;
  }

  reset(): void {
    Object.assign(this.frame, neutralFrame());
    this.retract = this.deep = 0;
  }

  dispose(): void {
    this.target?.removeEventListener('keydown', this.onDown);
    this.target?.removeEventListener('keyup', this.onUp);
    this.target?.removeEventListener('blur', this.onBlur);
  }
}
