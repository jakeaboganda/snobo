import { abs, add, atan, cos, float, Fn, fract, If, int, length, max, mix, mul, select, sin, smoothstep, sqrt, step, sub, vec2, vec3, property } from '../rendering/tsl.ts';
import type { Node } from './atmosphere.ts';
import { KIT, M } from './riderMesh.ts';

/** What the vertex stage hands on: material number, six texels of outfit, place in the uncut cloth, and the rider's seed. */
export interface Cut { vPart: Node; look: Node[]; vCut: Node; vHue: Node; uWeave: Node }

/** Everything painted onto a rider, worked out from where the cloth lay before it was bent. */
export function crowdPaint({ vPart, look, vCut, vHue, uWeave }: Cut) {
  const roughOf: Node = property('float', 'roughOf'), metalOf: Node = property('float', 'metalOf'), sheenOf: Node = property('float', 'sheenOf'), coatOf: Node = property('float', 'coatOf');
  const hashOf: Node = Fn(([ k ]: Node[]) => {
    return fract(sin(vHue.mul(91.7).add(k.mul(17.3))).mul(4373.1));
  });
  const ink: Node = Fn(([ d, w, px ]: Node[]) => {
    return sub(1.0, smoothstep(w, w.add(px), abs(d)));
  });
  const painted: Node = Fn(([ px ]: Node[]) => {
    const main: Node = look[1].rgb, second: Node = look[2].rgb, pants: Node = look[3].rgb, hat: Node = look[4].rgb, gear: Node = look[5].rgb;
    const dark: Node = vec3(0.022, 0.024, 0.028);
    const a: Node = abs(vCut.z), y: Node = vCut.y;
    const style: Node = look[1].w;
    const c: Node = vec3(dark).toVar();
    roughOf.assign(0.86);
    metalOf.assign(0.0);
    sheenOf.assign(0.0);
    coatOf.assign(0.0);
    const arm: Node = smoothstep(0.2, 0.24, a);
    If(vPart.equal(M.jacket).or(vPart.equal(M.hood)), () => {
      sheenOf.assign(0.6);
      roughOf.assign(0.74);
      c.assign(main);
      If(vPart.equal(M.jacket), () => {
        // 0 yoke, 1 diagonal block, 2 quilted, 3 smock with a chest pocket, 4 plain with taped seams.
        const line: Node = sub(0.40, mul(0.35, max(0.0, a.sub(0.2))));
        If(style.lessThan(0.5), () => {
          c.assign(mix(c, second, smoothstep(px.negate(), px, y.sub(line))));
        }).ElseIf(style.lessThan(1.5), () => {
          c.assign(mix(c, second, smoothstep(px.negate(), px, y.sub(0.24).sub(vCut.z.mul(0.45)).add(arm.mul(0.12)))));
        }).ElseIf(style.lessThan(2.5), () => {
          roughOf.assign(0.62);
        }).ElseIf(style.lessThan(3.5), () => {
          const q: Node = abs(vec2(y.sub(0.27), vCut.z)).sub(vec2(0.075, 0.105));
          If(vCut.x.greaterThan(0.05), () => {
            c.assign(mix(c, second, step(max(q.x, q.y), 0.0)));
          });
          c.assign(mix(c, second, step(0.5, a).mul(0.9)));
        });
        const trim: Node = mix(second, dark, 0.35);
        If(vCut.x.greaterThan(0.05).and(a.lessThan(0.2)), () => {
          // Storm zip and taped hand pockets.
          c.assign(mix(c, trim, ink(vCut.z.add(select(style.greaterThan(2.5).and(style.lessThan(3.5)), 0.0, 0.012)), 0.0065, px).mul(select(style.greaterThan(2.5).and(style.lessThan(3.5)), step(0.3, y), 1.0))));
          const slot: Node = max(abs(y.sub(0.04).sub(a.sub(0.1).mul(0.9))).sub(0.006), abs(a.sub(0.11)).sub(0.042));
          c.assign(mix(c, trim, sub(1.0, smoothstep(0.0, px, slot))));
          const chestSlot: Node = max(abs(vCut.z.sub(0.085)).sub(0.005), abs(y.sub(0.33)).sub(0.045));
          c.assign(mix(c, trim, mul(0.9, sub(1.0, smoothstep(0.0, px, chestSlot)))));
        });
        // Cuffs, elastic hem, and pack straps where a pack is worn.
        // Raglan seam from the collar to the armpit; three panels on a raised hood.
        c.assign(mix(c, trim, mul(0.55, ink(a.sub(0.085).sub(max(0.0, sub(0.56, y)).mul(0.5)), 0.0022, px)).mul(smoothstep(0.3, 0.34, y))));
        c.assign(mix(c, trim, smoothstep(px.negate(), px, a.sub(0.53))));
        c.assign(mix(c, trim, sub(1.0, smoothstep(float(-0.058).sub(px), float(-0.058).add(px), y))));
        const pack: Node = int(look[0].w).shiftRight(KIT.pack - 1).bitAnd(1).equal(1);
        If(pack, () => {
          const web: Node = look[0].rgb.mul(0.7);
          c.assign(mix(c, web, ink(a.sub(0.105), 0.021, px).mul(step(0.12, y)).mul(step(y, 0.53))));
          If(vCut.x.greaterThan(0.0), () => {
            c.assign(mix(c, web, ink(y.sub(0.34), 0.009, px).mul(step(a, 0.11))));
          });
        });
      }).Else(() => {
        c.assign(mix(c, mix(second, dark, 0.35), mul(0.6, ink(a.sub(0.052), 0.0025, px))));
      });
    }).ElseIf(vPart.equal(M.pants), () => {
      sheenOf.assign(0.5);
      roughOf.assign(0.8);
      c.assign(pants);
      const panel: Node = mix(pants, dark, 0.65);
      const knee: Node = length(vec2(y.add(0.42).mul(0.8), a.sub(0.115).mul(1.3)));
      If(hashOf(3.0).greaterThan(0.45).and(vCut.x.greaterThan(0.02)), () => {
        c.assign(mix(c, panel, mul(0.75, sub(1.0, smoothstep(sub(0.075, px), add(0.075, px), knee)))));
      });
      c.assign(mix(c, panel, sub(1.0, smoothstep(float(-0.745).sub(px), float(-0.745).add(px), y.add(mul(0.03, sin(vCut.x.mul(30.0))))))));
      c.assign(mix(c, panel, mul(0.8, ink(vCut.x.sub(0.01), 0.003, px)).mul(step(0.15, a))));
      // Thigh pockets with a flap.
      const q: Node = abs(vec2(y.add(0.2), vCut.x)).sub(vec2(0.055, 0.048));
      const box: Node = max(q.x, q.y);
      c.assign(mix(c, panel, mul(0.7, ink(box, 0.0025, px)).mul(step(0.17, a))));
      c.assign(mix(c, panel, mul(0.5, step(max(abs(y.add(0.155)).sub(0.014), q.y), 0.0)).mul(step(0.17, a))));
    }).ElseIf(vPart.equal(M.hat), () => {
      c.assign(mix(hat, dark, mul(0.9, ink(vCut.z, 0.009, px)).mul(step(0.05, y)).mul(step(0.5, hashOf(5.0)))));
      roughOf.assign(0.42);
      coatOf.assign(0.5);
    }).ElseIf(vPart.equal(M.knit), () => {
      c.assign(mix(hat, second, step(0.45, hashOf(6.0)).mul(step(0.5, fract(y.mul(22.0)))).mul(step(0.08, y))));
      roughOf.assign(0.95);
      sheenOf.assign(0.75);
    }).ElseIf(vPart.equal(M.lens), () => {
      c.assign(vec3(0.02));
      roughOf.assign(0.07);
      metalOf.assign(0.0);
      coatOf.assign(1.0);
    }).ElseIf(vPart.equal(M.skin).and(y.lessThan(float(-0.05).add(mul(0.05, max(0.0, sub(0.05, vCut.x)))).sub(mul(0.010, cos(vCut.z.mul(30.0)))))), () => {
      c.assign(mix(second, dark, 0.4).mul(add(0.92, mul(0.08, sin(y.mul(260.0))).mul(sub(1.0, smoothstep(0.001, 0.006, px))))));
      roughOf.assign(0.95);
      sheenOf.assign(0.6);
    }).ElseIf(vPart.equal(M.skin), () => {
      c.assign(mix(vec3(0.56, 0.33, 0.22), vec3(0.42, 0.22, 0.14), hashOf(8.0)));
      roughOf.assign(0.6);
    }).ElseIf(vPart.equal(M.wool), () => {
      c.assign(mix(second, dark, 0.4).mul(add(0.92, mul(0.08, sin(y.mul(260.0))).mul(sub(1.0, smoothstep(0.001, 0.006, px))))));
      roughOf.assign(0.95);
      sheenOf.assign(0.6);
    }).ElseIf(vPart.equal(M.glove), () => {
      c.assign(mix(dark.mul(1.4), vec3(0.30, 0.17, 0.08), step(0.6, hashOf(9.0))));
      roughOf.assign(0.7);
    }).ElseIf(vPart.equal(M.boot), () => {
      c.assign(mix(dark.mul(1.6), hat, mul(0.85, step(0.6, hashOf(10.0)))));
      roughOf.assign(0.5);
      coatOf.assign(0.25);
    }).ElseIf(vPart.equal(M.pack), () => {
      c.assign(look[0].rgb);
      roughOf.assign(0.85);
      sheenOf.assign(0.45);
      c.assign(mix(c, dark, mul(0.7, max(ink(y.sub(0.435), 0.004, px), ink(y.sub(0.33), 0.003, px).mul(step(vCut.x, - 0.28))))));
    }).ElseIf(vPart.equal(M.deck), () => {
      // Graphic on the board: bands, a split, or a fade, and a pale bar near the nose.
      const k: Node = hashOf(11.0);
      const other: Node = mix(second, vec3(0.8), step(0.5, hashOf(12.0)));
      const t: Node = select(k.lessThan(0.33), step(0.5, fract(vCut.z.mul(3.2).add(vCut.x.mul(2.0)))), select(k.lessThan(0.66), smoothstep(px.negate(), px, vCut.x.add(vCut.z.mul(0.12))), smoothstep(- 0.6, 0.6, vCut.z)));
      c.assign(mix(gear, other, t));
      c.assign(mix(c, vec3(0.85), ink(vCut.z.add(0.55), 0.02, px)));
      roughOf.assign(0.3);
      coatOf.assign(0.8);
    }).ElseIf(vPart.equal(M.ski), () => {
      c.assign(mix(gear, dark, smoothstep(px.negate(), px, abs(vCut.z.add(0.1)).sub(0.45)).mul(step(0.5, hashOf(13.0)))));
      c.assign(mix(c, vec3(0.85), ink(vCut.z.add(0.6), 0.05, px).mul(step(0.4, hashOf(14.0)))));
      roughOf.assign(0.3);
      coatOf.assign(0.8);
    }).ElseIf(vPart.equal(M.metal), () => {
      c.assign(vec3(0.62, 0.64, 0.67));
      metalOf.assign(0.9);
      roughOf.assign(0.34);
    });
    return c;
  });
  // Height of the cloth, metres: weave and rumples, quilted chambers, seams and zips standing proud.
  const clothHeight: Node = Fn(() => {
    const uv: Node = vec2(vCut.x.add(vCut.z), vCut.y).mul(3.0);
    const h: Node = uWeave.sample(uv).r.sub(0.5).mul(0.0062).toVar();
    const a: Node = abs(vCut.z);
    If(vPart.equal(M.jacket).and(look[1].w.greaterThan(1.5)).and(look[1].w.lessThan(2.5)), () => {
      h.addAssign(mul(0.010, sqrt(abs(sin(mix(vCut.y.mul(48.0), a.mul(0.9).sub(vCut.y.mul(0.45)).mul(52.0), step(0.21, a)))))));
    });
    If(vPart.equal(M.jacket).and(vCut.x.greaterThan(0.05)).and(a.lessThan(0.2)), () => {
      h.addAssign(mul(0.0022, smoothstep(0.006, 0.011, abs(vCut.z.add(0.012))).oneMinus()));
    });
    If(vPart.equal(M.jacket).and(look[1].w.lessThan(0.5)), () => {
      h.subAssign(mul(0.0014, smoothstep(0.0, 0.004, abs(vCut.y.sub(0.40).add(mul(0.35, max(0.0, a.sub(0.2)))))).oneMinus()));
    });
    If(vPart.equal(M.knit), () => {
      h.addAssign(mul(0.0016, sin(atan(vCut.z, vCut.x).mul(44.0))));
    });
    return h.mul(step(0.001, sheenOf));
  });
  return { painted, clothHeight, hashOf, roughOf, metalOf, sheenOf, coatOf };
}
