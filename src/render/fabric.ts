import * as THREE from 'three/webgpu';
import { abs, float, Fn, fract, max, normalize, pow, sin, smoothstep, step, uv, vec2, vec3, vec4 } from '../rendering/tsl.ts';
import type { Node } from './atmosphere.ts';

/** Texels a side. One tile covers a third of a metre of cloth, so a texel is a sixth of a millimetre. */
const SIZE = 2048;
const TILE = 1 / 3;
const TAU = Math.PI * 2;

/** Height of shell cloth above its plain, metres: ripstop grid, soft creases and one taped, double-stitched seam a tile. */
function height(p: Node): Node {
  const u: Node = p.x.mul(TAU); const v: Node = p.y.mul(TAU);
  // Creases: sharp along the top, running mostly across the limb, bent so that no two are alike.
  const bend = sin(u.mul(2).add(sin(v.mul(3)).mul(1.3))).mul(1.1);
  const one = float(1).sub(abs(sin(v.mul(2).add(bend).add(sin(u.add(v)).mul(0.8)))));
  const two = float(1).sub(abs(sin(v.mul(3).sub(u).add(sin(u.mul(3).add(v)).mul(0.9)))));
  const three = sin(u.mul(5).sub(sin(u.add(v.mul(2))).mul(2)).add(v.mul(2)));
  const crease = pow(max(one, 0), 3).mul(0.0024).add(pow(max(two, 0), 4).mul(0.0014)).add(three.mul(0.0003));
  // Thicker threads every 5 mm both ways, and the weave between them.
  const cell = abs(fract(p.mul(64)).sub(0.5));
  const rip = max(smoothstep(0.41, 0.48, cell.x), smoothstep(0.41, 0.48, cell.y)).mul(0.00009);
  const weave = sin(u.mul(320)).mul(sin(v.mul(320))).mul(0.000012);
  // The tape stands a little proud; the stitches on both sides of it pull in.
  const from = abs(fract(p.y.add(0.37)).sub(0.5)).mul(TILE);
  const tape = smoothstep(0.0052, 0.0045, from).mul(0.0003);
  const stitch = smoothstep(0.0007, 0.0002, abs(from.sub(0.0032))).mul(step(0.3, fract(p.x.mul(110)))).mul(0.00025);
  return crease.add(rip).add(weave).add(tape).sub(stitch);
}

/** The cloth as a tiling normal map, drawn once on the graphics card with all its smaller sizes. */
export function fabricNormal(renderer: THREE.WebGPURenderer): THREE.Texture {
  const target = new THREE.RenderTarget(SIZE, SIZE, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
  target.texture.anisotropy = 8;
  target.texture.colorSpace = THREE.NoColorSpace;
  const mat = new THREE.MeshBasicNodeMaterial({ toneMapped: false, fog: false, depthTest: false, depthWrite: false });
  mat.fragmentNode = Fn(() => {
    const p = uv().toVar();
    const e = 1 / SIZE;
    const d = (a: Node) => height(p.add(a)).sub(height(p.sub(a))).div(2 * e * TILE);
    const n = normalize(vec3(d(vec2(e, 0)).negate(), d(vec2(0, e)).negate(), 1));
    return vec4(n.mul(0.5).add(0.5), 1);
  })() as never;
  const quad = new THREE.QuadMesh(mat);
  const before = renderer.getRenderTarget();
  const { enabled } = renderer.xr;
  renderer.xr.enabled = false;
  renderer.setRenderTarget(target);
  quad.render(renderer);
  renderer.setRenderTarget(before);
  renderer.xr.enabled = enabled;
  mat.dispose();
  return target.texture;
}
