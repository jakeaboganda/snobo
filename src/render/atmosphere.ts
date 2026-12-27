import * as THREE from 'three/webgpu';
import { abs, cameraPosition, clamp, dot, exp, float, floor, Fn, fract, ivec2, length, max, mix, mrt, normalize, output, positionLocal, positionWorld, pow, select, sin, smoothstep, uint, uniform, uvec2, vec2, vec3, vec4 } from '../rendering/tsl.ts';

type N = THREE.Node<any>;
/** Shader nodes are built loosely typed: the published types cannot follow swizzles through `Fn`. */
export type Node = any;

/** Values every shader shares; `World` updates them once per frame. */
export const shared = {
  uSunDir: uniform(new THREE.Vector3(0, 1, 0)),
  uHaze: uniform(new THREE.Color('#ffffff')),
  /** Colour and thickness of the haze. */
  uFog: uniform(new THREE.Color('#ffffff')),
  uFogDensity: uniform(0.0001),
  /** 1 in a headset: leaves out the finest snow detail far away. */
  uLite: uniform(0),
  /** Trees closer than `uTreeNear` to `uTreeCenter` are drawn by the detailed pool instead. */
  uTreeCenter: uniform(new THREE.Vector3()),
  uTreeNear: uniform(0),
  /** 1 = clear sky (blue shadows, sun glints), 0 = overcast. */
  uClear: uniform(1),
  /** Brightness of the scattered sky: 1 by day, almost nothing at night. */
  uDay: uniform(1),
  uTime: uniform(0),
  /** Height of the valley floor, where the haze is thickest. */
  uHazeBase: uniform(0),
};

/**
 * Daylight sky from single scattering: air scatters blue in all directions, haze scatters white around the sun.
 * The same function colours the sky, the reflections and the distance, so mountains fade into the sky behind them.
 */
export const scattered: Node = Fn(([d, sun]: Node[]) => {
  const AIR = vec3(0.0464, 0.108, 0.265);
  const DUST = vec3(0.0085, 0.009, 0.0095);
  const both: Node = AIR.add(DUST);
  const up = max(d.y, 0).toVar();
  const c = dot(d, sun).toVar();
  const path = float(1).div(up.add(exp(up.mul(-6)).mul(0.1))).toVar();
  const sunPath = float(1).div(max(sun.y, 0.02).add(0.02));
  const toward = exp(both.mul(sunPath).mul(-0.42));
  const air = c.mul(c).add(1).mul(0.0597);
  const dust = float(0.0796 * 0.42 * 0.55).div(pow(float(1.578).sub(min985(c).mul(1.52)), 1.5));
  const once = AIR.mul(air).add(DUST.mul(dust)).div(both).mul(exp(both.mul(path).negate()).oneMinus());
  // Light scattered more than once fills in toward white near the horizon.
  const again = exp(both.mul(path).mul(-1.3)).oneMinus().mul(0.016).mul(vec3(0.80, 0.93, 1));
  return once.add(again).mul(toward).mul(17).mul(shared.uDay);
}).setLayout({ name: 'scattered', type: 'vec3', inputs: [{ name: 'd', type: 'vec3' }, { name: 'sun', type: 'vec3' }] });
function min985(c: Node): Node { return clamp(c, -1, 0.985); }

/** Integer hash: float versions round differently on each side of a cell and leave visible seams. */
export const hash21: Node = Fn(([p]: Node[]) => {
  const q = uvec2(ivec2(floor(p) as Node) as Node).mul(uvec2(1597334673, 3812015801)).toVar();
  const n = q.x.bitXor(q.y).mul(uint(1597334673)).toVar();
  n.assign(n.bitXor(n.shiftRight(uint(15))));
  return float(n.mul(uint(2246822519)).shiftRight(uint(8))).div(16777216);
}).setLayout({ name: 'hash21', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

export const vnoise: Node = Fn(([p]: Node[]) => {
  const i = floor(p).toVar();
  const f0 = fract(p).toVar();
  const f = f0.mul(f0).mul(vec2(3).sub(f0.mul(2))).toVar();
  return mix(mix(hash21(i), hash21(i.add(vec2(1, 0))), f.x), mix(hash21(i.add(vec2(0, 1))), hash21(i.add(vec2(1, 1))), f.x), f.y);
}).setLayout({ name: 'vnoise', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

export const fbm: Node = Fn(([p0]: Node[]) => {
  const p = vec2(p0).toVar();
  const s = float(0).toVar();
  for (let i = 0, a = 0.5; i < 5; i++, a *= 0.5) {
    s.addAssign(vnoise(p).mul(a));
    if (i < 4) p.assign(vec2(p.x.mul(1.6).sub(p.y.mul(1.2)), p.x.mul(1.2).add(p.y.mul(1.6))).add(7.3));
  }
  return s;
}).setLayout({ name: 'fbm', type: 'float', inputs: [{ name: 'p0', type: 'vec2' }] });

/** Winter forest from far away: dark firs among grey-brown bare beech, snow on the crowns and between them. */
export const woodsMask: Node = Fn(([p, cover, px]: Node[]) => {
  const edge = smoothstep(4, 40, px).mul(0.25).add(0.05);
  return smoothstep(float(0.5).sub(edge), float(0.5).add(edge), cover.add(fbm(p.mul(0.012)).sub(0.5).mul(1.5)));
}).setLayout({ name: 'woodsMask', type: 'float', inputs: [{ name: 'p', type: 'vec2' }, { name: 'cover', type: 'float' }, { name: 'px', type: 'float' }] });

export const woodsColor: Node = Fn(([p, px]: Node[]) => {
  const firs = smoothstep(0.38, 0.62, vnoise(p.mul(0.0042).add(3)).mul(0.7).add(vnoise(p.mul(0.03)).mul(0.3)));
  const crown = mix(float(0.5), vnoise(p.mul(0.21)), smoothstep(2, 9, px).oneMinus()).toVar();
  const c = mix(vec3(0.25, 0.225, 0.22), vec3(0.055, 0.085, 0.09), firs).mul(crown.add(0.5));
  return mix(c, vec3(0.72, 0.79, 0.88), smoothstep(0.55, 0.85, crown).mul(0.35).add(0.12));
}).setLayout({ name: 'woodsColor', type: 'vec3', inputs: [{ name: 'p', type: 'vec2' }, { name: 'px', type: 'float' }] });

/** Goes on `scene.fogNode`: haze that warms toward the sun and thins out with height, so valleys fill up while the summits stay clear. */
export const aerialPerspective = (): N => Fn(() => {
  const s = shared;
  const ray = positionWorld.sub(cameraPosition).toVar();
  const far = length(ray).toVar();
  const way = ray.div(max(far, 1e-3)).toVar();
  const H = 750;
  const climb = clamp(ray.y.div(H), -6, 6).toVar();
  const safe = select(abs(climb).lessThan(1e-3), float(1e-3), climb);
  const thick = exp(cameraPosition.y.sub(s.uHazeBase).div(-H)).mul(exp(safe.negate()).oneMinus().div(safe));
  const depth = s.uFogDensity.mul(far).toVar();
  const through = mix(vec3(exp(depth.mul(depth).negate())), exp(vec3(0.72, 0.92, 1.25).mul(depth.mul(thick).mul(-1.15))), s.uClear);
  const air = mix(s.uFog, scattered(normalize(vec3(way.x, max(way.y, 0.03), way.z)), s.uSunDir), s.uClear);
  return vec4(output.rgb.mul(through).add(air.mul(through.oneMinus())), output.a);
})() as unknown as N;

export interface Sky { mesh: THREE.Mesh; uniforms: ReturnType<typeof skyUniforms> }
const skyUniforms = () => ({
  uTop: uniform(new THREE.Color()), uHorizon: uniform(new THREE.Color()), uGlow: uniform(1), uOvercast: uniform(0),
  /** 1 after dark: stars, and a faint glow over the valley. */
  uNight: uniform(0),
  /** 1 while the sky is photographed for reflections: snow below the horizon, and no blinding disc. */
  uPhoto: uniform(0),
});

/** Sky dome with sun glow and drifting cloud: thin and broken on clear days, a low ceiling when overcast. */
export function createSky(): Sky {
  const u = skyUniforms();
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  mat.colorNode = Fn(() => {
    const d = normalize(positionLocal).toVar();
    const up = clamp(d.y, 0, 1).toVar();
    const s = max(0, dot(d, shared.uSunDir)).toVar();
    const c = mix(u.uHorizon, u.uTop, pow(clamp(up.mul(1.5).add(0.03), 0, 1), 0.62)).toVar();
    c.assign(mix(c, scattered(vec3(d.x, up, d.z), shared.uSunDir), u.uGlow));
    // Clouds on a flat layer, so they compress toward the horizon.
    const p = d.xz.div(up.add(0.13)).toVar();
    const t = shared.uTime;
    const wisps = fbm(p.mul(vec2(0.8, 1.9)).add(vec2(t.mul(0.004), 0)).add(sin(p.yx.mul(1.7).add(sin(p.mul(0.6)).mul(2.1))).mul(0.35)));
    const clear = smoothstep(0.50, 0.86, wisps).mul(0.75).mul(smoothstep(0.015, 0.16, up));
    const grey = fbm(p.mul(0.9).add(t.mul(0.008)));
    // Cloud takes the colour of the light that reaches it.
    const lit = mix(vec3(0.78, 0.84, 0.93), vec3(1.25, 1.2, 1.12), pow(s, 3).mul(0.7).add(0.3)).mul(mix(vec3(1), shared.uHaze, 0.8)).mul(shared.uDay.mul(0.97).add(0.03));
    c.assign(mix(c, lit, clear.mul(u.uOvercast.oneMinus())));
    c.mulAssign(u.uOvercast.mul(grey.sub(0.5)).mul(0.42).mul(smoothstep(0, 0.25, up)).add(1));
    const disc = smoothstep(0.99985, 0.99995, s).mul(30).mul(u.uPhoto.oneMinus()).add(pow(s, 900).mul(2)).add(pow(s, 60).mul(0.10));
    c.addAssign(shared.uHaze.mul(disc).mul(u.uGlow).mul(shared.uDay));
    // Stars sit in cells of a cube around the viewer, so none of them stretch.
    const cell = d.xz.div(up.add(1)).mul(170).toVar();
    const star = smoothstep(0.988, 1, hash21(cell)).mul(smoothstep(0.05, 0.32, length(fract(cell).sub(0.5))).oneMinus());
    c.addAssign(vec3(0.85, 0.92, 1).mul(star).mul(u.uNight).mul(u.uPhoto.oneMinus()).mul(clear.oneMinus()).mul(smoothstep(0.04, 0.3, up)).mul(0.7));
    c.addAssign(vec3(0.10, 0.075, 0.055).mul(u.uNight).mul(exp(up.mul(-9))));
    const ground = vec3(0.62, 0.68, 0.76).mul(mix(float(0.9), float(1), u.uGlow)).mul(mix(vec3(1), shared.uHaze, 0.5)).mul(shared.uDay.mul(0.96).add(0.04));
    return mix(c, ground, u.uPhoto.mul(smoothstep(-0.06, 0.01, d.y).oneMinus()));
  })();
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(18000, 32, 20), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return { mesh, uniforms: u };
}

/** See-through things tint what is behind them but must not claim its surface direction, or the crease shading outlines them. */
export function sheer<M extends THREE.NodeMaterial>(m: M): M { m.mrtNode = mrt({ normal: vec4(0) }) as never; return m; }

/** Cables far off. Lines take no light, so they dim with the day themselves or they would glow at night. */
export function wire(color: string): THREE.LineBasicNodeMaterial {
  const mat = new THREE.LineBasicNodeMaterial();
  mat.colorNode = uniform(new THREE.Color(color)).mul(shared.uDay.mul(0.95).add(0.05));
  return mat;
}
