import type { RiderControlFrame } from '../input/types.ts';
import type { BoardParams } from '../physics/boards.ts';
import type { PhysicsEvent, RiderState } from '../physics/CarvingPhysics.ts';
import type { Meeting } from '../physics/CollisionResolver.ts';
import type { ReplayLog } from '../physics/ReplayLog.ts';
import type { LoopEvent, LoopView } from '../resort/ResortLoopState.ts';
import type { SimOptions } from '../resort/ResortSim.ts';
import type { PisteQuery } from '../terrain/PisteSpline.ts';
import type { AgentView } from '../traffic/riders.ts';

export type EngineKind = 'wasm' | 'ts';

/** Rides a recorded run again, at any speed, from any moment. */
export interface Player {
  readonly log: ReplayLog;
  tick: number;
  playing: boolean;
  rate: number;
  readonly done: boolean;
  /** One tick with the recorded input, which is returned for drawing the rider. */
  step(): RiderControlFrame;
  seek(tick: number, each: () => void, onJump: () => void, budget?: number): boolean;
}

/**
 * One session on the mountain, stepped at 120 Hz: the original TypeScript simulation, or the same one
 * written in Blood and compiled to WebAssembly.
 */
export interface SimEngine {
  readonly kind: EngineKind;
  readonly options: SimOptions;
  readonly state: RiderState;
  /** These three collect until `clear`, except meetings, which last one tick. */
  readonly events: PhysicsEvent[];
  readonly moments: LoopEvent[];
  readonly meetings: Meeting[];
  readonly loop: LoopView | null;
  readonly traffic: { readonly agents: readonly AgentView[] } | null;
  /** Position along the run. */
  readonly q: Readonly<PisteQuery>;
  readonly board: BoardParams;
  reset(x: number, z: number, yaw: number, speed: number): void;
  step(c: RiderControlFrame): void;
  clear(): void;
  /** Bring `traffic.agents` up to date before reading them. */
  sync(): void;
  save(): unknown;
  restore(saved: never): void;
  /** What a log starting now needs to find its way back here. */
  mark(): unknown;
  /** The run before this log will not be replayed again. */
  forgetBefore(log: ReplayLog): void;
  open(log: ReplayLog): Player;
}
