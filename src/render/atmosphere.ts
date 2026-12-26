import * as THREE from 'three';

/** Uniforms every lit scenery material shares; `World` updates them once per frame. */
export const shared = {
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uHaze: { value: new THREE.Color('#ffffff') },
  /** Centre of the real-time shadow area; baked tree shade takes over beyond it. */
  uShadowCenter: { value: new THREE.Vector3() },
  /** Trees closer than `uTreeNear` to `uTreeCenter` are drawn by the detailed pool instead. */
  uTreeCenter: { value: new THREE.Vector3() },
  uTreeNear: { value: 0 },
  /** 1 = clear sky (blue shadows, sun glints), 0 = overcast. */
  uClear: { value: 1 },
};

export const NOISE = `
  // Integer hash: float versions round differently on each side of a cell and leave visible seams.
  float hash21(vec2 p){ uvec2 q = uvec2(ivec2(floor(p))) * uvec2(1597334673u, 3812015801u);
    uint n = (q.x ^ q.y) * 1597334673u; n ^= n >> 15; return float((n * 2246822519u) >> 8) / 16777216.0; }
  float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
    return mix(mix(hash21(i), hash21(i+vec2(1,0)), f.x), mix(hash21(i+vec2(0,1)), hash21(i+vec2(1,1)), f.x), f.y); }
  float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= 0.5; } return s; }`;

/** Winter forest from far away: dark firs among grey-brown bare beech, snow on the crowns and between them. */
export const WOODS = `
  float woodsMask(vec2 p, float cover, float px){
    float edge = 0.05 + 0.25 * smoothstep(4.0, 40.0, px);
    return smoothstep(0.5 - edge, 0.5 + edge, cover + (fbm(p * 0.012) - 0.5) * 1.5); }
  vec3 woodsColor(vec2 p, float px){
    float firs = smoothstep(0.38, 0.62, vnoise(p * 0.0042 + 3.0) * 0.7 + vnoise(p * 0.03) * 0.3);
    float crown = mix(0.5, vnoise(p * 0.21), 1.0 - smoothstep(2.0, 9.0, px));
    vec3 c = mix(vec3(0.25, 0.225, 0.22), vec3(0.055, 0.085, 0.09), firs) * (0.5 + crown);
    return mix(c, vec3(0.72, 0.79, 0.88), 0.12 + 0.35 * smoothstep(0.55, 0.85, crown)); }`;

type Shader = THREE.WebGLProgramParametersWithUniforms;

/** Give a material distance haze that warms toward the sun, plus an optional shader patch. */
export function atmospheric<M extends THREE.Material>(mat: M, key: string, patch?: (s: Shader) => void): M {
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared);
    s.vertexShader = s.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\nvarying vec3 vFogDir; uniform vec3 uTreeCenter; uniform float uTreeNear;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvFogDir = mvPosition.xyz * mat3(viewMatrix);');
    s.fragmentShader = s.fragmentShader
      .replace('#include <fog_pars_fragment>', '#include <fog_pars_fragment>\nvarying vec3 vFogDir; uniform vec3 uSunDir, uHaze, uShadowCenter; uniform float uClear;')
      .replace('#include <fog_fragment>', `{
        float haze = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        float toSun = pow(max(dot(normalize(vFogDir), uSunDir), 0.0), 6.0);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(fogColor, uHaze, toSun * 0.7), haze);
      }`);
    patch?.(s);
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

/** Sky dome with sun glow and drifting cloud: thin and broken on clear days, a low ceiling when overcast. */
export function createSky(): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const sky = new THREE.Mesh(new THREE.SphereGeometry(18000, 32, 20), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: {
      uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uSun: shared.uSunDir, uHaze: shared.uHaze,
      uGlow: { value: 1 }, uOvercast: { value: 0 }, uTime: { value: 0 },
    },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uTop, uHorizon, uSun, uHaze; uniform float uGlow, uOvercast, uTime; varying vec3 vDir;
      ${NOISE}
      void main(){
        vec3 d = normalize(vDir);
        float up = clamp(d.y, 0.0, 1.0);
        float s = max(0.0, dot(d, uSun));
        vec3 c = mix(uHorizon, uTop, pow(clamp(up * 1.5 + 0.03, 0.0, 1.0), 0.62));
        c = mix(c, uHaze, uGlow * pow(s, 6.0) * 0.45 * (1.0 - up));
        // Clouds on a flat layer, so they compress toward the horizon.
        vec2 p = d.xz / (up + 0.13);
        float wisps = fbm(p * vec2(0.8, 1.9) + vec2(uTime * 0.004, 0.0) + 0.35 * sin(p.yx * 1.7 + 2.1 * sin(p * 0.6)));
        float clear = smoothstep(0.50, 0.86, wisps) * 0.75 * smoothstep(0.015, 0.16, up);
        float grey = fbm(p * 0.9 + uTime * 0.008);
        vec3 lit = mix(vec3(0.80, 0.87, 0.96), vec3(1.0, 0.98, 0.94), 0.35 + 0.65 * pow(s, 3.0));
        c = mix(c, lit, clear * (1.0 - uOvercast));
        c *= 1.0 + uOvercast * (grey - 0.5) * 0.42 * smoothstep(0.0, 0.25, up);
        c += uGlow * vec3(1.0, 0.92, 0.78) * (smoothstep(0.99985, 0.99995, s) * 14.0 + pow(s, 700.0) * 1.6 + pow(s, 40.0) * 0.16);
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  return sky;
}
