import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ReliefMap, reliefUniforms } from '../src/render/reliefMap.ts';
import { figure, memory, Poser, type Act } from '../src/render/figure.ts';
import { RIG } from '../src/render/riderMesh.ts';
import { COURSES } from '../src/terrain/courses.ts';
import { Mountain } from '../src/terrain/Mountain.ts';
import { noRelief } from '../src/terrain/micro.ts';

describe('snow as drawn', () => {
  it.each(['chop', 'mogul', 'storm'] as const)('stands as high as the snow that is ridden: %s', (condition) => {
    const mountain = Mountain.create(COURSES[1], null);
    mountain.condition = condition;
    // Only the scrolling copy needs a real renderer, and it moves pictures, not numbers.
    const renderer = { extensions: { has: () => true }, copyTextureToTexture: () => {} } as unknown as THREE.WebGLRenderer;
    const map = new ReliefMap(mountain, reliefUniforms(), renderer);
    const { spline } = mountain;
    const r = noRelief();
    let worst = 0; let highest = 0; let n = 0;
    // Ride along, so that the window has to scroll and wrap.
    for (let k = 300; k < 420; k++) {
      const x = spline.xs[k]; const z = spline.zs[k];
      map.update(renderer, x, z);
      for (let i = 0; i < 25; i++) {
        const px = x + ((i % 5) - 2) * 7.3 + k * 0.011; const pz = z + (Math.floor(i / 5) - 2) * 7.1;
        const felt = mountain.relief(px, pz, r).h;
        worst = Math.max(worst, Math.abs(map.drawn(px, pz) - felt)); highest = Math.max(highest, felt); n++;
      }
    }
    expect(n).toBe(3000);
    expect(highest).toBeGreaterThan(0.12);
    expect(worst).toBeLessThan(0.035);
  });
});

describe('figures', () => {
  const poser = new Poser();
  const at = (bone: number) => new THREE.Vector3().setFromMatrixPosition(poser.bones[bone]);
  const acts: Act[] = ['ride', 'rest', 'sit', 'tumble', 'rise', 'dust', 'chair', 'stand'];
  it('stay whole in every act, whatever they are asked to do', () => {
    for (const act of acts) for (const ski of [true, false]) for (let i = 0; i < 60; i++) {
      const v = (k: number) => Math.sin(i * 12.9 + k * 7.7);
      const f = figure({ x: 5, y: 900, z: -3, yaw: v(0) * 3, act, ski, hue: 0.3, t: i * 0.07, phase: i / 60, pitch: v(1) * 0.6, roll: v(2) * 0.5, lean: v(3) * 1.15, hip: v(4) * 0.6, knee: 0.5 + v(5) / 2, twist: v(6), look: v(7), armL: v(8), armR: v(9), side: v(10) > 0 ? 1 : -1, pole: Math.abs(v(11)), wedge: 0.2, stoop: 0.4 });
      poser.strike(f, memory(), 0.016, false, null, new THREE.Vector3());
      for (const b of poser.bones) for (const e of b.elements) expect(Number.isFinite(e)).toBe(true);
      // Shin and forearm bones start at ankle and elbow; nothing is further from the hips than a leg can reach.
      for (const b of [5, 6]) expect(at(b).distanceTo(at(0))).toBeLessThan(1.05);
      expect(at(RIG.head).distanceTo(at(0))).toBeLessThan(0.8);
      // Limbs keep their length: the y axis of a limb bone carries its stretch.
      for (const b of [3, 4, 5, 6]) expect(new THREE.Vector3().setFromMatrixColumn(poser.bones[b], 1).length()).toBeCloseTo(1, 0);
    }
  });
  it('keep their boots on the board', () => {
    for (let i = 0; i < 40; i++) {
      const f = figure({ x: 0, y: 0, z: 0, yaw: i, act: 'ride', ski: false, hue: 0.3, lean: Math.sin(i) * 1.1, pitch: 0.3, knee: 0.5, side: i % 2 ? 1 : -1 });
      poser.strike(f, memory(), 0.016, false, null, new THREE.Vector3());
      const inverse = poser.bones[RIG.board].clone().invert();
      const feet = [0, 1].map((k) => at(RIG.boot + k).applyMatrix4(inverse));
      for (const p of feet) { expect(p.x).toBeCloseTo(0, 2); expect(p.y).toBeCloseTo(0.128, 2); expect(Math.abs(p.z)).toBeCloseTo(0.26, 2); }
      expect(feet[0].z * feet[1].z).toBeLessThan(0);
    }
  });
});
