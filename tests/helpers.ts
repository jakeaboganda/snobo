import type { SurfaceSample } from '../src/terrain/DemTerrainField.ts';
import type { SurfaceType } from '../src/terrain/surface.ts';
import { relief, type Relief, type SlopeCondition } from '../src/terrain/micro.ts';
import { CarvingPhysics, DEFAULT_BOARD, PHYSICS_DT, type BoardParams } from '../src/physics/CarvingPhysics.ts';
import { neutralFrame, type RiderControlFrame } from '../src/input/types.ts';

/** The same plane with a day's traffic on it. The run is 48 m wide and points north. */
export function rough(pitchDeg: number, condition: SlopeCondition, surface: SurfaceType = 'firm_corduroy') {
  return { ...plane(pitchDeg, surface), relief: (x: number, z: number, out: Relief) => relief(condition, x, z, 500 - z, x, 24, pitchDeg, 1, out) };
}

/** Infinite plane descending toward -z (north) at `pitchDeg`. */
export function plane(pitchDeg: number, surface: SurfaceType = 'firm_corduroy') {
  const g = Math.tan((pitchDeg * Math.PI) / 180);
  return {
    sample: (_x: number, z: number, out: SurfaceSample) => { out.h = z * g; out.hx = 0; out.hz = g; return out; },
    getSurfaceAt: () => surface,
  };
}

export function rider(pitch: number, speed: number, surface?: SurfaceType, board: Partial<BoardParams> = {}): CarvingPhysics {
  const p = new CarvingPhysics(plane(pitch, surface), { ...DEFAULT_BOARD, ...board });
  p.reset(0, 0, 0, speed);
  return p;
}

export function run(p: CarvingPhysics, seconds: number, control: Partial<RiderControlFrame> | ((t: number) => Partial<RiderControlFrame>), each?: () => void): void {
  const base = neutralFrame();
  const n = Math.round(seconds / PHYSICS_DT);
  for (let i = 0; i < n; i++) {
    p.step({ ...base, ...(typeof control === 'function' ? control(i * PHYSICS_DT) : control) });
    each?.();
  }
}
