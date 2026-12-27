import type { Node } from '../../render/atmosphere.ts';
import { vnoise } from '../../render/atmosphere.ts';
import { abs, clamp, cos, dot, Fn, mix, normalize, positionWorld, pow, property, smoothstep, vec2, vec3, vec4 } from '../tsl.ts';

/** Height of the rock face in one of the three projections: broken blocks, cracks and grain. */
const face = (q: Node): Node => {
  const warp = vnoise(q.mul(0.21)).toVar();
  const blocks = vnoise(vec2(q.x.mul(0.42).add(warp.mul(1.6)), q.y.mul(0.95)));
  const cracks = abs(vnoise(vec2(q.x.mul(1.3), q.y.mul(0.8)).add(warp)).sub(0.5)).mul(2);
  return blocks.mul(0.62).add(cracks.mul(0.26)).add(vnoise(q.mul(4.3)).mul(0.12));
};

/** Set by `cliff`: the bent normal of the rock. */
const rockNormal: Node = property('vec3', 'rock_normal');

/**
 * Bare andesite where the mountain is too steep to hold snow. Projected along all three axes, so no face is
 * smeared, with snow lying on the ledges. Answers (colour, how much of it is rock) and leaves the normal in `rockNormal`.
 */
export const cliff = Fn(([n0, amount]: Node[]) => {
  const p: Node = positionWorld;
  const w: Node = pow(abs(n0), vec3(5)).toVar();
  w.divAssign(w.x.add(w.y).add(w.z));
  const relief = (q: Node): Node => face(q.zy).mul(w.x).add(face(q.xz).mul(w.y)).add(face(q.xy).mul(w.z));
  const e = 0.12;
  const h = relief(p).toVar();
  const slope: Node = vec3(relief(p.add(vec3(e, 0, 0))), relief(p.add(vec3(0, e, 0))), relief(p.add(vec3(0, 0, e)))).sub(h).div(e).mul(0.75).toVar();
  // Only the part along the surface tilts it.
  const n: Node = normalize(n0.sub(slope.sub(n0.mul(dot(slope, n0))))).toVar();
  rockNormal.assign(n);
  // Lava beds a few metres thick, from blue-grey andesite to browner tuff, with lichen on the lighter ones.
  const bed = cos(p.y.mul(0.55).add(vnoise(p.xz.mul(0.06)).mul(7))).mul(0.5).add(0.5);
  const stone = mix(vec3(0.115, 0.118, 0.128), vec3(0.215, 0.198, 0.178), bed.mul(0.6).add(h.mul(0.35)));
  const hollow = smoothstep(0.18, 0.6, h).mul(0.75).add(0.25);
  // Ledges and gullies keep their snow.
  const ledge = smoothstep(0.62, 0.8, n.y.add(vnoise(p.xz.mul(0.9)).sub(0.5).mul(0.22)));
  return vec4(stone.mul(hollow).mul(1.25), clamp(amount.mul(1.5).sub(ledge.mul(0.95)), 0, 1));
});
export { rockNormal };
