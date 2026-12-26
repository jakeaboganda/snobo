/**
 * Elementary functions built only from + - * / and square root, which every machine rounds the same way.
 * Library versions of sin or exp differ in the last digit between JavaScript and compiled code; these do
 * not, so the TypeScript and Blood simulations agree to the last bit. Mirrored by sim-core/src/exact.blood.
 * Polynomials after FreeBSD msun (Sun Microsystems, 1993).
 */
const kernelSin = (r: number): number => { const z = r * r; return r + r * z * (-0.16666666666666632 + z * (0.00833333333332249 + z * (-0.0001984126982985795 + z * (0.0000027557313707070068 + z * (-0.000000025050760253406863 + z * 0.000000000158969099521155))))); };
const kernelCos = (r: number): number => { const z = r * r; return 1 - 0.5 * z + z * z * (0.0416666666666666 + z * (-0.001388888888887411 + z * (0.00002480158728947673 + z * (-0.00000027557314351390663 + z * (0.000000002087572321298175 + z * -0.000000000011359647557788195))))); };

/** Quarter turns nearest to `x`, and what is left over. */
const quarters = (x: number): number => Math.floor(x * 0.6366197723675814 + 0.5);
const rest = (x: number, n: number): number => x - n * 1.5707963267341256 - n * 0.00000000006077100506506192;

export function sin(x: number): number {
  const n = quarters(x);
  const r = rest(x, n);
  const q = n - 4 * Math.floor(n / 4);
  return q === 0 ? kernelSin(r) : q === 1 ? kernelCos(r) : q === 2 ? -kernelSin(r) : -kernelCos(r);
}

export function cos(x: number): number {
  const n = quarters(x);
  const r = rest(x, n);
  const q = n - 4 * Math.floor(n / 4);
  return q === 0 ? kernelCos(r) : q === 1 ? -kernelSin(r) : q === 2 ? -kernelCos(r) : kernelSin(r);
}

export const tan = (x: number): number => sin(x) / cos(x);

export function atan(x: number): number {
  const a = Math.abs(x);
  let t = a;
  let base = 0;
  if (a >= 2.4375) { t = -1 / a; base = 1.5707963267948966; }
  else if (a >= 1.1875) { t = (a - 1.5) / (1 + 1.5 * a); base = 0.982793723247329; }
  else if (a >= 0.6875) { t = (a - 1) / (a + 1); base = 0.7853981633974483; }
  else if (a >= 0.4375) { t = (2 * a - 1) / (2 + a); base = 0.4636476090008061; }
  const z = t * t;
  const v = base + (t - t * z * (0.3333333333333293 + z * (-0.19999999999876483 + z * (0.14285714272503466 + z * (-0.11111110405462356 + z * (0.09090887133436507 + z * (-0.0769187620504483 + z * (0.06661073137387531 + z * (-0.058335701337905735 + z * (0.049768779946159324 + z * (-0.036531572744216916 + z * 0.016285820115365782)))))))))));
  return x < 0 ? -v : v;
}

export function atan2(y: number, x: number): number {
  if (x > 0) return atan(y / x);
  if (x < 0) return y < 0 ? atan(y / x) - 3.141592653589793 : atan(y / x) + 3.141592653589793;
  return y > 0 ? 1.5707963267948966 : y < 0 ? -1.5707963267948966 : 0;
}

export const asin = (x: number): number => atan2(x, Math.sqrt(Math.max(0, 1 - x * x)));

export function exp(x: number): number {
  if (x < -700) return 0;
  const n = Math.floor(x * 1.4426950408889634 + 0.5);
  const hi = x - n * 0.6931471803691238;
  const lo = n * 0.00000000019082149292705877;
  const r = hi - lo;
  const z = r * r;
  const c = r - z * (0.16666666666666602 + z * (-0.0027777777777015593 + z * (0.00006613756321437934 + z * (-0.0000016533902205465252 + z * 0.000000041381367970572385))));
  let y = 1 - (lo - (r * c) / (2 - c) - hi);
  for (let i = n; i > 0; i--) y *= 2;
  for (let i = n; i < 0; i++) y *= 0.5;
  return y;
}

/** Natural logarithm of a positive number. */
export function log(x: number): number {
  let m = x;
  let k = 0;
  while (m >= 1.4142135623730951) { m *= 0.5; k += 1; }
  while (m < 0.7071067811865476) { m *= 2; k -= 1; }
  const f = m - 1;
  const s = f / (2 + f);
  const z = s * s;
  const half = 0.5 * f * f;
  const r = z * (0.6666666666666735 + z * (0.3999999999940942 + z * (0.2857142874366239 + z * (0.22222198432149784 + z * (0.1818357216161805 + z * (0.15313837699209373 + z * 0.14798198605116586))))));
  return k * 0.6931471803691238 - (half - (s * (half + r) + k * 0.00000000019082149292705877) - f);
}

/** `base` to a power, for a base of zero or more. */
export const pow = (base: number, power: number): number => (base <= 0 ? 0 : exp(power * log(base)));
/** Length of a vector. Math.hypot rescales first and rounds differently. */
export const hyp = (a: number, b: number): number => Math.sqrt(a * a + b * b);
export const hyp3 = (a: number, b: number, c: number): number => Math.sqrt(a * a + b * b + c * c);
