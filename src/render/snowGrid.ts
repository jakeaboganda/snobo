import * as THREE from 'three';
import { SNOW_CELL, SNOW_CELLS, SNOW_SPAN, type SnowSource } from '../snow/SnowField.ts';
import { ICE_GLSL } from '../snow/noise.ts';

/** Distance from the rider over which the live snow grid hands over to the long-lived track ribbon, metres. */
export const GRID_FADE = [18.5, 22.5] as const;

export interface SnowGridUniforms {
  uSnow: { value: THREE.Texture };
  /** Rider position (x, z). */
  uSnowCenter: { value: THREE.Vector2 };
  /** How icy the hard patches of this run get. */
  uIce: { value: number };
}

/** The physics snow grid on the GPU. The texture wraps the very buffer the solver writes; only changed rectangles are sent. */
export class SnowGrid {
  readonly uniforms: SnowGridUniforms;
  private readonly texture: THREE.DataTexture;
  private readonly source: THREE.DataTexture;
  private readonly region = new THREE.Box2();
  private readonly at = new THREE.Vector2();
  private sent = false;

  constructor(private readonly field: SnowSource, renderer: THREE.WebGLRenderer) {
    const make = () => new THREE.DataTexture(field.data, SNOW_CELLS, SNOW_CELLS, THREE.RGBAFormat, THREE.FloatType);
    this.texture = make();
    this.source = make();
    this.texture.wrapS = this.texture.wrapT = THREE.RepeatWrapping;
    // Smooth float lookups are optional in WebGL2; without them the track is a little blockier.
    const filter = renderer.extensions.has('OES_texture_float_linear') ? THREE.LinearFilter : THREE.NearestFilter;
    this.texture.magFilter = this.texture.minFilter = filter;
    this.texture.needsUpdate = true;
    this.uniforms = { uSnow: { value: this.texture }, uSnowCenter: { value: new THREE.Vector2() }, uIce: { value: 0 } };
  }

  /** Send what changed since the last frame. After a GPU reset three.js uploads the whole live buffer again. */
  sync(renderer: THREE.WebGLRenderer, x: number, z: number): void {
    this.uniforms.uSnowCenter.value.set(x, z);
    const dirty = this.field.takeDirty();
    // The buffer moves when the engine is switched or its memory grows.
    if (this.source.image.data !== this.field.data) this.texture.image.data = this.source.image.data = this.field.data;
    if (!this.sent) {
      this.sent = true;
      renderer.initTexture(this.texture);
      return;
    }
    for (const r of dirty) {
      this.region.min.set(r.x0, r.z0);
      this.region.max.set(r.x1, r.z1);
      renderer.copyTextureToTexture(this.source, this.texture, this.region, this.at.set(r.x0, r.z0));
    }
  }
}

export const SNOW_GRID_GLSL = `
  uniform sampler2D uSnow; uniform vec2 uSnowCenter; uniform float uIce;
  ${ICE_GLSL}
  // loose, compaction, trench, scrape
  // Four offset lookups round off the cell pattern, so a diagonal groove has a clean edge.
  vec4 snowAt(vec2 p){ vec2 q = p * ${(1 / SNOW_SPAN).toFixed(8)}; const float o = ${(0.5 / SNOW_CELLS).toFixed(8)};
    return 0.25 * (texture2D(uSnow, q + vec2(o, o)) + texture2D(uSnow, q + vec2(-o, o)) + texture2D(uSnow, q + vec2(o, -o)) + texture2D(uSnow, q - vec2(o, o))); }
  float gridFade(vec2 p){ return 1.0 - smoothstep(${GRID_FADE[0].toFixed(1)}, ${GRID_FADE[1].toFixed(1)}, distance(p, uSnowCenter)); }
  float relief(vec2 p){ vec4 s = texture2D(uSnow, p * ${(1 / SNOW_SPAN).toFixed(8)}); return s.x - s.z; }
  const float CELL = ${SNOW_CELL.toFixed(3)};`;
