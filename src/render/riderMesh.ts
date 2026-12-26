import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { blob, BONES, cut, jacketShape, join, limb, mix3, pantsShape, REST, skin, surface, type P3, type Shape } from './body.ts';

/** Bones after those of the clothes: each carries one rigid thing, cut around the bone's own origin. */
export const RIG = { head: BONES, boot: BONES + 1, board: BONES + 3, ski: BONES + 4, pole: BONES + 6, count: BONES + 8 } as const;

/** What a surface is made of. The fragment shader paints by these numbers. */
export const M = { jacket: 1, pants: 2, hat: 3, deck: 4, boot: 5, glove: 6, lens: 7, dark: 8, skin: 9, wool: 10, pack: 11, metal: 12, hood: 13, ski: 14, knit: 15 } as const;
/** Things not everybody has, as bits of the rider's kit. */
export const KIT = { helmet: 1, beanie: 2, hoodUp: 3, hoodDown: 4, pack: 5, board: 6, skis: 7, poles: 8 } as const;

/** Mesh sizes, metres per cell, for riders close by, across the run and far off. */
export const DETAIL = [
  { cloth: 0.025, head: 0.0175, rigid: 0.02, fine: true },
  { cloth: 0.045, head: 0.036, rigid: 0.04, fine: false },
  { cloth: 0.08, head: 0.065, rigid: 0.075, fine: false },
] as const;

function tag(g: THREE.BufferGeometry, part: number | ((x: number, y: number, z: number) => number), kit: number, bone = -1): THREE.BufferGeometry {
  const p = g.getAttribute('position');
  const tags = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { tags[i * 2] = typeof part === 'number' ? part : part(p.getX(i), p.getY(i), p.getZ(i)); tags[i * 2 + 1] = kit; }
  g.setAttribute('aTag', new THREE.BufferAttribute(tags, 2));
  if (bone >= 0) {
    g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint8Array(p.count * 4).map((_, i) => (i % 4 ? 0 : bone)), 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(p.count * 4).map((_, i) => (i % 4 ? 0 : 1)), 4));
  }
  g.deleteAttribute('uv');
  g.deleteAttribute('color');
  if (!g.getIndex()) g.setIndex([...Array(p.count).keys()]);
  return g;
}

/** Rounded box as a shape. */
const box = (c: P3, h: P3, r: number): Shape => (x, y, z) => {
  const qx = Math.abs(x - c[0]) - h[0] + r; const qy = Math.abs(y - c[1]) - h[1] + r; const qz = Math.abs(z - c[2]) - h[2] + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(0, Math.max(qx, qy, qz)) - r;
};

/**
 * A board or ski lying along z, nose at -z, base at y = 0: sidecut, tips that curl up, and a steel edge.
 * `half` gives half the width at t = -1 (nose) .. 1 (tail).
 */
function plank(length: number, half: (t: number) => number, curl: (t: number) => number, thick: number, along: number, top: number): THREE.BufferGeometry {
  const pos: number[] = []; const index: number[] = []; const part: number[] = [];
  // Across: base, lower edge, upper edge, top sheet. Rings share no vertices between faces, so edges stay crisp.
  const rows: [number, number, number][][] = [];
  for (let i = 0; i <= along; i++) {
    const t = Math.cos(Math.PI * (1 - i / along)); // rows crowd toward the tips
    const w = Math.max(0.002, half(t)); const y = curl(t); const z = (t * length) / 2;
    rows.push([[-w, y, z], [w, y, z], [w, y + thick, z], [-w, y + thick, z]]);
  }
  const face = (a: number, b: number, m: number) => {
    for (let i = 0; i < along; i++) {
      const k = pos.length / 3;
      for (const v of [rows[i][a], rows[i][b], rows[i + 1][a], rows[i + 1][b]]) { pos.push(...v); part.push(m); }
      index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  };
  face(1, 0, M.dark); face(2, 1, M.metal); face(3, 2, top); face(0, 3, M.metal);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  let n = 0;
  return tag(g, () => part[n++], 0);
}
const round = (t: number, from: number) => Math.sqrt(Math.max(0, 1 - Math.max(0, (Math.abs(t) - from) / (1 - from)) ** 2));

/** One rider wearing everything there is; the shader folds away what an instance does not have. */
export function riderMesh(level: 0 | 1 | 2): THREE.BufferGeometry {
  const { cloth, head: hc, rigid, fine } = DETAIL[level];
  const out: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, part: Parameters<typeof tag>[1], kit = 0, bone = -1) => out.push(tag(g, part, kit, bone));

  // --- Clothes, bent by the bones ---------------------------------------------------------------
  add(skin(surface(jacketShape(fine, false), [-0.24, -0.2, -0.72], [0.24, 0.66, 0.72], cloth)), M.jacket);
  add(skin(surface(pantsShape(fine), [-0.2, -0.92, -0.32], [0.22, 0.19, 0.32], cloth)), M.pants);
  for (const r of REST) {
    // Mitten with a gauntlet over the cuff and a thumb.
    const a = mix3(r.elbow, r.hand, 0.86); const b = mix3(r.elbow, r.hand, 1.0); const tip = mix3(r.elbow, r.hand, 1.36);
    const thumb: P3 = [b[0] + 0.055, b[1] - 0.02, b[2]];
    const shape: Shape = (x, y, z) => join(join(limb(a, b, 0.063, 0.045)(x, y, z), limb(b, tip, 0.045, 0.036)(x, y, z), 0.012), limb(b, thumb, 0.02, 0.017)(x, y, z), 0.012);
    const lo = [0, 1, 2].map((k) => Math.min(a[k], tip[k]) - 0.09) as unknown as P3; const hi = [0, 1, 2].map((k) => Math.max(a[k], tip[k]) + 0.09) as unknown as P3;
    add(skin(surface(shape, lo, hi, rigid)), M.glove);
  }
  // Hood lying on the shoulders: an open bag behind the neck.
  const bag: Shape = (x, y, z) => cut(join(blob(x + 0.125, y - 0.5, z, 0.075, 0.1, 0.125), limb([-0.03, 0.57, -0.09], [-0.03, 0.57, 0.09], 0.04, 0.04)(x, y, z), 0.05), -blob(x + 0.1, y - 0.62, z, 0.05, 0.07, 0.085), 0.02);
  add(skin(surface(bag, [-0.24, 0.36, -0.2], [0.06, 0.68, 0.2], cloth)), M.hood, KIT.hoodDown);
  // Pack with a lid, a front pocket and side straps.
  const sack = box([-0.215, 0.3, 0], [0.075, 0.2, 0.13], 0.05); const pocket = box([-0.295, 0.24, 0], [0.03, 0.1, 0.1], 0.025); const lid = box([-0.21, 0.49, 0], [0.078, 0.03, 0.115], 0.028);
  add(skin(surface((x, y, z) => join(join(sack(x, y, z), pocket(x, y, z), 0.01), lid(x, y, z), 0.008), [-0.36, 0.05, -0.18], [-0.1, 0.56, 0.18], fine ? cloth : cloth * 1.1)), M.pack, KIT.pack);

  // --- Head, looking toward +x ------------------------------------------------------------------
  const lo: P3 = [-0.22, -0.3, -0.2]; const hi: P3 = [0.22, 0.26, 0.2];
  const skull: Shape = (x, y, z) => join(join(blob(x - 0.008, y + 0.03, z, 0.1, 0.13, 0.082), blob(x - 0.108, y + 0.042, z, 0.02, 0.026, 0.014), 0.02), limb([-0.035, -0.25, 0], [-0.005, -0.08, 0], 0.062, 0.072)(x, y, z), 0.03);
  add(surface(skull, lo, hi, hc), (x, y, z) => (y > -0.052 + 0.05 * Math.max(0, 0.05 - x) - 0.012 * Math.cos(z * 30) ? M.skin : M.wool), 0, RIG.head);
  const shell: Shape = (x, y, z) => blob(x + 0.008, y - 0.022, z, 0.146, 0.136, 0.124);
  add(surface((x, y, z) => {
    let d = join(shell(x, y, z), blob(x + 0.015, y + 0.06, Math.abs(z) - 0.09, 0.055, 0.07, 0.026), 0.02);
    d = cut(d, -Math.max(-(x - 0.035 + 0.25 * (y - 0.03)), y - 0.052), 0.014);
    d = join(d, blob(x - 0.122, y - 0.063, z, 0.035, 0.009, 0.085), 0.012);
    if (fine) for (const v of [-0.045, 0, 0.045]) d = cut(d, -blob(x, y - 0.152, z - v, 0.045, 0.018, 0.009), 0.006);
    return cut(d, -(y + 0.09 + 0.25 * x), 0.012);
  }, lo, hi, hc), M.hat, KIT.helmet, RIG.head);
  // Beanie: a loose knit cap with a turned-up brim and a bobble.
  add(surface((x, y, z) => {
    const cap = cut(blob(x + 0.022, y - 0.045, z, 0.122, 0.14, 0.104), 0.03 - y, 0.01);
    const brim = cut(blob(x + 0.012, y - 0.02, z, 0.126, 0.16, 0.107), Math.abs(y - 0.052) - 0.026, 0.012);
    return Math.min(join(cap, brim, 0.008), Math.hypot(x + 0.035, y - 0.2, z) - 0.036);
  }, lo, hi, hc), M.knit, KIT.beanie, RIG.head);
  // Hood pulled up over whatever is on the head, open at the face.
  add(surface((x, y, z) => {
    let d = join(blob(x + 0.022, y - 0.02, z, 0.172, 0.166, 0.148), blob(x + 0.09, y + 0.1, z, 0.09, 0.13, 0.12), 0.05);
    d = join(d, limb([-0.03, -0.24, -0.05], [-0.03, -0.24, 0.05], 0.08, 0.08)(x, y, z), 0.06);
    d = cut(d, -(blob(x + 0.022, y - 0.02, z, 0.156, 0.15, 0.132)), 0.006);
    return cut(d, -blob(x - 0.14, y + 0.015, z, 0.115, 0.118, 0.1), 0.02);
  }, lo, hi, Math.min(hc, 0.026)), M.hood, KIT.hoodUp, RIG.head);
  // Goggles: a soft frame, a curved lens standing proud of it, and the strap round the shell.
  const visor = (r: number, tall: number, wide: number): Shape => (x, y, z) => cut(blob(x + 0.02, y - 0.006, z, 0.142 + r, 0.2, 0.103 + r), Math.max(Math.abs(y - 0.006 + 0.012 * Math.exp(-((z / 0.018) ** 2))) - tall, wide - x), 0.012);
  if (fine) add(surface(visor(0, 0.046, 0.02), lo, hi, hc), M.dark, 0, RIG.head);
  add(surface(visor(0.007, fine ? 0.036 : 0.044, 0.035), lo, hi, fine ? 0.0095 : hc), M.lens, 0, RIG.head);
  if (fine) add(surface((x, y, z) => cut(Math.max(shell(x, y, z) - 0.008, -(shell(x, y, z) + 0.008)), Math.max(Math.abs(y - 0.012 + 0.12 * x) - 0.018, x - 0.09), 0.004), lo, hi, hc), M.dark, KIT.helmet, RIG.head);

  // --- Boots, toes toward +x, ankle at the origin and sole 10 cm below ----------------------------
  const foot = limb([-0.045, -0.04, 0], [0.125, -0.05, 0], 0.058, 0.049); const shaft = limb([-0.045, -0.01, 0], [-0.025, 0.12, 0], 0.066, 0.074);
  const boot = surface((x, y, z) => {
    let d = join(foot(x, y, z), shaft(x, y, z), 0.05);
    const sole = Math.max(Math.abs(y + 0.09) - 0.012, Math.hypot(Math.max(0, Math.abs(x - 0.035) - 0.09), z) - 0.058);
    d = join(d, sole, 0.006);
    // Two straps standing proud of the shell.
    for (const at of [0.02, 0.11]) d = Math.min(d, Math.max(Math.abs(x - at) - 0.018, d - 0.009, -(y + 0.06)));
    return cut(d, Math.max(-(y + 0.102), y - 0.125), 0.01);
  }, [-0.15, -0.13, -0.11], [0.22, 0.16, 0.11], rigid);
  for (const i of [0, 1]) add(boot.clone(), (x, y) => (y < -0.075 || Math.abs(x - 0.02) < 0.02 && y > -0.04 && y < 0.06 ? M.dark : M.boot), 0, RIG.boot + i);
  boot.dispose();

  // --- Board, skis, poles -------------------------------------------------------------------------
  const seg = [26, 12, 6][level];
  const board = plank(1.56, (t) => (0.126 + 0.022 * t * t) * round(t, 0.8), (t) => 0.10 * Math.max(0, (Math.abs(t) - 0.74) / 0.26) ** 2, 0.016, seg, M.deck);
  const keep = (g: THREE.BufferGeometry, kit: number, bone: number) => { const t = g.getAttribute('aTag'); let n = 0; const old = Float32Array.from(t.array); out.push(tag(g, () => old[n++ * 2], kit, bone)); };
  keep(board, KIT.board, RIG.board);
  if (level < 2) for (const z of [-0.26, 0.26]) {
    // Binding: a baseplate and a highback behind the heel.
    add(surface((x, y, w) => Math.min(box([0.01, 0.028, z], [0.13, 0.013, 0.062], 0.01)(x, y, w), cut(cut(Math.hypot(x + 0.02, w - z) - 0.088, -(Math.hypot(x + 0.02, w - z) - 0.074), 0.004), Math.max(x + 0.05, Math.abs(y - 0.13) - 0.1), 0.01)), [-0.16, 0, z - 0.12], [0.18, 0.27, z + 0.12], rigid), M.dark, KIT.board, RIG.board);
  }
  for (const i of [0, 1]) {
    keep(plank(1.7, (t) => (0.036 + 0.02 * t * t - 0.004 * t) * round(t, 0.88), (t) => (t < -0.74 ? 0.16 * ((-t - 0.74) / 0.26) ** 1.8 : t > 0.9 ? 0.03 * ((t - 0.9) / 0.1) ** 2 : 0), 0.014, seg, M.ski), KIT.skis, RIG.ski + i);
    if (level < 2) add(surface((x, y, z) => Math.min(box([0, 0.03, -0.09], [0.034, 0.024, 0.04], 0.01)(x, y, z), box([0, 0.032, 0.2], [0.032, 0.03, 0.05], 0.01)(x, y, z)), [-0.07, 0, -0.18], [0.07, 0.09, 0.3], rigid * 0.9), M.dark, KIT.skis, RIG.ski + i);
    // Pole: grip at the origin, tip 1.05 m down along -y.
    const sides = level ? 4 : 7;
    const rod = (r0: number, r1: number, from: number, to: number) => new THREE.CylinderGeometry(r0, r1, from - to, sides, 1).translate(0, (from + to) / 2, 0);
    if (level < 2) {
      add(rod(0.0085, 0.006, 0.0, -1.05), M.metal, KIT.poles, RIG.pole + i);
      add(rod(0.016, 0.014, 0.075, -0.06), M.dark, KIT.poles, RIG.pole + i);
      add(new THREE.CylinderGeometry(0.018, 0.045, 0.014, level ? 5 : 10, 1).translate(0, -0.985, 0), M.dark, KIT.poles, RIG.pole + i);
    }
  }
  const g = mergeGeometries(out);
  if (!g) throw new Error('Rider parts do not fit together');
  for (const o of out) o.dispose();
  return g;
}
