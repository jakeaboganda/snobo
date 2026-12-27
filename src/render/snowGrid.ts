import * as THREE from 'three/webgpu';
import { distance, Fn, smoothstep, texture, uniform, vec2 } from '../rendering/tsl.ts';
import { patchTexture } from '../rendering/patchTexture.ts';
import type { Node } from './atmosphere.ts';
import { SNOW_CELL, SNOW_CELLS, SNOW_SPAN, type SnowSource } from '../snow/SnowField.ts';

/** Distance from the rider over which the live snow grid hands over to the long-lived track ribbon, metres. */
export const GRID_FADE = [18.5, 22.5] as const;

export const snowGridUniforms = (t: THREE.Texture) => ({
  uSnow: texture(t),
  /** Rider position (x, z). */
  uSnowCenter: uniform(new THREE.Vector2()),
  /** Snow time now, seconds, against which a track's own time tells its age. */
  uSnowNow: uniform(0),
  /** How icy the hard patches of this run get. */
  uIce: uniform(0),
});
export type SnowGridUniforms = ReturnType<typeof snowGridUniforms>;

/** The physics snow grid on the GPU. The texture wraps the very buffer the solver writes; only changed rectangles are sent. */
export class SnowGrid {
  readonly uniforms: SnowGridUniforms;
  private readonly texture: THREE.DataTexture;
  private sent = false;

  constructor(private readonly field: SnowSource, renderer: THREE.WebGPURenderer) {
    this.texture = new THREE.DataTexture(field.data, SNOW_CELLS, SNOW_CELLS, THREE.RGBAFormat, THREE.FloatType);
    this.texture.wrapS = this.texture.wrapT = THREE.RepeatWrapping;
    // Smooth float lookups are optional; without them the track is a little blockier.
    this.texture.magFilter = this.texture.minFilter = smoothFloats(renderer) ? THREE.LinearFilter : THREE.NearestFilter;
    this.texture.needsUpdate = true;
    this.uniforms = snowGridUniforms(this.texture);
  }

  /** Send what changed since the last frame. */
  sync(renderer: THREE.WebGPURenderer, x: number, z: number): void {
    this.uniforms.uSnowCenter.value.set(x, z);
    this.uniforms.uSnowNow.value = this.field.clock;
    const dirty = this.field.takeDirty();
    // The buffer moves when the engine is switched or its memory grows.
    if (this.texture.image.data !== this.field.data) this.texture.image.data = this.field.data as never;
    if (!this.sent) {
      this.sent = true;
      renderer.initTexture(this.texture);
      return;
    }
    for (const r of dirty) patchTexture(renderer, this.texture, r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
  }
}

export const smoothFloats = (renderer: THREE.WebGPURenderer): boolean => renderer.hasFeature('float32-filterable');

/** Lookups into the grid: trench depth, lip height, wear, time cut. No mip levels, so they may sit inside branches. */
export function snowLookup(g: SnowGridUniforms) {
  const at = (q: Node): Node => (g.uSnow as Node).sample(q).level(0);
  const o = 0.5 / SNOW_CELLS;
  return {
    /** Four offset lookups round off the cell pattern, so a diagonal groove has a clean edge. */
    snowAt: Fn(([p]: Node[]) => {
      const q = p.div(SNOW_SPAN).toVar();
      return at(q.add(vec2(o, o))).add(at(q.add(vec2(-o, o)))).add(at(q.add(vec2(o, -o)))).add(at(q.sub(vec2(o, o)))).mul(0.25);
    }) as unknown as (p: Node) => Node,
    gridFade: (p: Node): Node => smoothstep(GRID_FADE[0], GRID_FADE[1], distance(p, g.uSnowCenter as Node)).oneMinus(),
    /** Height of the ridden snow against the untouched surface, metres. */
    relief: (p: Node): Node => { const s = at(p.div(SNOW_SPAN)).toVar(); return s.y.sub(s.x); },
    CELL: SNOW_CELL,
  };
}
