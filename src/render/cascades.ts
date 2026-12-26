import * as THREE from 'three';

/** Half width of each shadow square, texels a side, and how far off the light stands, metres. */
const RINGS = [
  { half: 7, size: 2048, back: 70, blur: 1.6 },
  { half: 28, size: 2048, back: 130, blur: 1.3 },
  { half: 92, size: 2048, back: 240, blur: 1.0 },
] as const;
/** Frames between refreshes of the widest square: at that distance nobody sees a shadow lag by 30 ms. */
const FAR_EVERY = 3;

// three.js would light the scene once per directional light. Here three lights are one sun with three shadow
// squares: only the first shines, and its shadow comes from the smallest square that holds the point. A headset uses two.
{
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  const loop = 'for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {';
  const at = chunk.lastIndexOf('#pragma unroll_loop_start', chunk.indexOf(loop));
  const endMark = '#pragma unroll_loop_end';
  const end = chunk.indexOf(endMark, at) + endMark.length;
  if (at < 0 || end < at) throw new Error('three.js changed its light loop; see cascades.ts');
  THREE.ShaderChunk.lights_fragment_begin = `${chunk.slice(0, at)}
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS >= 2
    getDirectionalLightInfo( directionalLights[ 0 ], directLight );
    if ( receiveShadow ) directLight.color *= cascadeShadow();
    RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  #else
  ${chunk.slice(at, end)}
  #endif
  ${chunk.slice(end)}`;
  THREE.ShaderChunk.shadowmap_pars_fragment += `
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS >= 2
    float cascadeRim( vec4 c ) { vec2 a = abs( c.xy / c.w - 0.5 ) * 2.0; return 1.0 - smoothstep( 0.86, 0.98, max( a.x, a.y ) ); }
    #define CASCADE( i ) getShadow( directionalShadowMap[ i ], directionalLightShadows[ i ].shadowMapSize, directionalLightShadows[ i ].shadowIntensity, directionalLightShadows[ i ].shadowBias, directionalLightShadows[ i ].shadowRadius, vDirectionalShadowCoord[ i ] )
    float cascadeShadow() {
      float a = cascadeRim( vDirectionalShadowCoord[ 0 ] );
      if ( a >= 1.0 ) return CASCADE( 0 );
      float b = cascadeRim( vDirectionalShadowCoord[ 1 ] );
      float wide = 1.0;
      #if NUM_DIR_LIGHT_SHADOWS > 2
        if ( b < 1.0 ) wide = mix( 1.0, CASCADE( 2 ), cascadeRim( vDirectionalShadowCoord[ 2 ] ) );
      #endif
      if ( b > 0.0 ) wide = mix( wide, CASCADE( 1 ), b );
      return a > 0.0 ? mix( wide, CASCADE( 0 ), a ) : wide;
    }
  #endif`;
}

/** The sun, and shadows that are sharp under the board and still there at the trees. */
export class Sun {
  readonly lights = RINGS.map(({ half, size, back, blur }) => {
    const l = new THREE.DirectionalLight();
    l.castShadow = true;
    l.shadow.mapSize.set(size, size);
    const cam = l.shadow.camera;
    cam.left = cam.bottom = -half;
    cam.right = cam.top = half;
    cam.near = 5;
    cam.far = back * 2;
    const texel = (half * 2) / size;
    l.shadow.bias = (-1.6 * texel - 0.01) / cam.far;
    l.shadow.normalBias = 0.012 + texel * 1.2;
    l.shadow.radius = blur;
    return l;
  });
  private frame = 0;
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();

  addTo(scene: THREE.Scene): void { for (const l of this.lights) scene.add(l, l.target); }

  set(color: THREE.ColorRepresentation, intensity: number): void {
    for (const l of this.lights) l.color.set(color);
    this.lights[0].intensity = intensity;
  }

  /** In a headset the widest square is left out: trees then only have the shade baked into the snow. */
  set wide(on: boolean) { this.lights[2].castShadow = this.all = on; }
  private all = true;

  /** `rider` is where detail matters, `ahead` the level direction the camera looks in. */
  follow(rider: THREE.Vector3, ahead: THREE.Vector3, sun: THREE.Vector3): void {
    this.frame++;
    this.right.set(sun.z, 0, -sun.x).normalize();
    this.up.crossVectors(sun, this.right);
    this.lights.forEach((l, i) => {
      const { half, size, back } = RINGS[i];
      // A headset also saves every other refresh of the middle one.
      l.shadow.autoUpdate = i === 0 || (i === 1 ? this.all || this.frame % 2 === 0 : this.frame % FAR_EVERY === 0);
      if (!l.shadow.autoUpdate) return;
      const p = l.target.position.copy(rider).addScaledVector(ahead, [0.5, 12, 42][i]);
      // Move by whole texels, seen from the sun, so that edges do not crawl.
      const texel = (half * 2) / size;
      for (const axis of [this.right, this.up]) {
        const v = p.dot(axis);
        p.addScaledVector(axis, Math.round(v / texel) * texel - v);
      }
      l.position.copy(p).addScaledVector(sun, back);
    });
  }

  /** Draw every square on the next frame, whatever its turn. */
  refresh(): void { this.frame = 2 * FAR_EVERY - 1; }
}
