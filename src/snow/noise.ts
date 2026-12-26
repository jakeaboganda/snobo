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
