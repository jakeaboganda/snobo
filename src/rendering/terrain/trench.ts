import type { Node } from '../../render/atmosphere.ts';
import { shared } from '../../render/atmosphere.ts';
import { bool, Break, clamp, dot, float, Fn, If, int, length, Loop, max, normalize, select, vec4 } from '../tsl.ts';

/** Trenches are shown a little deeper than they are, or a 3 cm cut would vanish from three metres up. */
export const DEEPER = 1.7;
/** Heights between which the ray is followed, metres against the untouched snow. */
const TOP = 0.055;
const BOTTOM = -0.17;
const STEPS = 16;
const STEPS_LITE = 7;
const SUN_STEPS = 6;

/**
 * Parallax occlusion mapping of the ridden snow: follow the line of sight down into the height field until it
 * meets the wall or floor of a trench, then look from there to the sun. Answers (x, z, height, shade).
 * `relief(p)` is the height at a place in metres.
 */
export const trenchAt = (relief: (p: Node) => Node, near: Node) => Fn(([p, eye, n0]: Node[]) => {
  const height = (q: Node): Node => relief(q).mul(DEEPER).mul(near);
  // How far the ray moves over the snow for each metre it sinks. At a very flat angle it would run away.
  const sink = max(0.14, dot(eye, n0)).toVar();
  const run: Node = eye.negate().add(n0.mul(dot(eye, n0))).xz.div(sink).toVar();
  const steps = select(shared.uLite.greaterThan(0.5), int(STEPS_LITE), int(STEPS)).toVar();
  const each = float(TOP - BOTTOM).div(float(steps)).toVar();
  const z = float(TOP).toVar();
  const above = float(TOP).toVar();
  const hit = bool(false).toVar();
  Loop({ start: int(0), end: int(STEPS), type: 'int', condition: '<' }, ({ i }: { i: Node }) => {
    If(i.greaterThanEqual(steps), () => { Break(); });
    above.assign(z);
    z.subAssign(each);
    If(height(p.sub(run.mul(z))).greaterThanEqual(z), () => { hit.assign(true); Break(); });
  });
  // Halve the last step three times to find the wall.
  const lo = z.toVar();
  const hi = above.toVar();
  for (let k = 0; k < 3; k++) {
    const m = lo.add(hi).mul(0.5).toVar();
    const inside = height(p.sub(run.mul(m))).greaterThanEqual(m).toVar();
    lo.assign(select(inside, m, lo));
    hi.assign(select(inside, hi, m));
  }
  z.assign(select(hit, lo, 0));
  const at: Node = p.sub(run.mul(z)).toVar();
  // The lips and walls stand between the floor and a low sun.
  const shade = float(0).toVar();
  const flat = max(0.05, length(shared.uSunDir.xz));
  const toSun: Node = normalize(shared.uSunDir.xz.add(1e-5)).toVar();
  const climb = shared.uSunDir.y.div(flat).add(dot(n0.xz.div(n0.y), toSun)).toVar();
  If(climb.greaterThan(0.03).and(z.lessThan(TOP * 0.8)), () => {
    const reach = float(TOP).sub(z).div(climb).min(0.5).toVar();
    for (let k = 1; k <= SUN_STEPS; k++) {
      // Closely spaced at first, where a wall throws its sharp edge.
      const t = reach.mul((k / SUN_STEPS) ** 1.5);
      const over = height(at.add(toSun.mul(t))).sub(z.add(t.mul(climb))).sub(0.003);
      shade.assign(max(shade, over.div(0.012)));
    }
  });
  return vec4(at, z, clamp(shade, 0, 1));
});
