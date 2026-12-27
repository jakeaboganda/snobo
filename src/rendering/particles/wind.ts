import type { Node } from '../../render/atmosphere.ts';
import { cos, Fn, sin, vec3 } from '../tsl.ts';

/**
 * Curling wind: the curl of a wavy potential, so air never piles up or thins out anywhere. Everything that
 * floats uses this same field, and drifts the same way in the same place.
 */
export const swirl = Fn(([p, t]: Node[]) => {
  const octave = (q: Node, s: Node): Node => {
    // Curl of (sin(y + z'), sin(z + x'), sin(x + y')) with a few unequal wave numbers.
    const a = q.y.mul(1.0).add(q.z.mul(0.63)).add(s);
    const b = q.z.mul(1.13).add(q.x.mul(0.57)).sub(s.mul(1.2));
    const c = q.x.mul(0.91).add(q.y.mul(0.71)).add(s.mul(0.8));
    return vec3(cos(c).mul(0.71).sub(cos(b).mul(1.13)), cos(a).mul(0.63).sub(cos(c).mul(0.91)), cos(b).mul(0.57).sub(cos(a)));
  };
  const bent = p.add(vec3(sin(p.z.mul(0.31)), 0, sin(p.x.mul(0.27))).mul(1.4)).toVar();
  return octave(bent.mul(0.42), t.mul(0.7)).mul(0.62).add(octave(bent.mul(1.35), t.mul(1.5)).mul(0.3));
}) as unknown as (p: Node, t: Node) => Node;
