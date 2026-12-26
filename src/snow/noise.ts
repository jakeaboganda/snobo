/** The same integer-hash value noise as the snow shader, so ice you can see is ice you can feel. */
function hash(ix: number, iz: number): number {
  let n = Math.imul(Math.imul(ix, 1597334673) ^ Math.imul(iz, 3812015801), 1597334673);
  n ^= n >>> 15;
  return (Math.imul(n, 2246822519) >>> 8) / 16777216;
}

export function vnoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  let u = x - ix;
  let v = z - iz;
  u = u * u * (3 - 2 * u);
  v = v * v * (3 - 2 * v);
  const a = hash(ix, iz) + (hash(ix + 1, iz) - hash(ix, iz)) * u;
  const b = hash(ix, iz + 1) + (hash(ix + 1, iz + 1) - hash(ix, iz + 1)) * u;
  return a + (b - a) * v;
}

/** Wind-scoured hard patches on groomed snow, 0..1. Mirrored by ICE_GLSL. */
export function icePatch(x: number, z: number): number {
  const n = vnoise(x * 0.07, z * 0.07) * 0.65 + vnoise(x * 0.23 + 40, z * 0.23) * 0.35;
  const t = Math.min(1, Math.max(0, (n - 0.62) / 0.14));
  return t * t * (3 - 2 * t);
}

export const ICE_GLSL = `
  float icePatch(vec2 p){ float n = vnoise(p * 0.07) * 0.65 + vnoise(p * 0.23 + vec2(40.0, 0.0)) * 0.35; return smoothstep(0.62, 0.76, n); }`;
