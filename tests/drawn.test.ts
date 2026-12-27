import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { ReliefMap, reliefUniforms } from '../src/render/reliefMap.ts';
import { ELBOW, figure, memory, Poser, stageOf, wedgeOf, type Act, type Figure } from '../src/render/figure.ts';
import { RIG } from '../src/render/riderMesh.ts';
import { COURSES } from '../src/terrain/courses.ts';
import { Mountain } from '../src/terrain/Mountain.ts';
import { noRelief } from '../src/terrain/micro.ts';

describe('snow as drawn', () => {
  it.each(['chop', 'mogul', 'storm'] as const)('stands as high as the snow that is ridden: %s', (condition) => {
    const mountain = Mountain.create(COURSES[1], null);
    mountain.condition = condition;
    // Only the scrolling copy needs a real renderer, and it moves pictures, not numbers.
    const renderer = { hasFeature: () => true, backend: { isWebGPUBackend: true, get: () => ({}) } } as unknown as THREE.WebGPURenderer;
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
    // The deepest snow is half a metre high and drawn on a 25 cm grid.
    expect(worst).toBeLessThan(condition === 'storm' ? 0.045 : 0.035);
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

  const DEG = Math.PI / 180;
  const column = (bone: number, k: number) => new THREE.Vector3().setFromMatrixColumn(poser.bones[bone], k).normalize();
  /** Angle each elbow is bent from straight. Forearm and upper arm bones run along their own y. */
  const elbows = () => [0, 1].map((i) => column(7 + i, 1).angleTo(column(9 + i, 1)));
  /** Any rider the traffic can produce. */
  const some = (i: number, ski: boolean, over: Partial<Figure> = {}): Figure => {
    const v = (k: number) => Math.sin(i * 12.9 + k * 7.7);
    const skill = (i % 21) / 20;
    return figure({ x: 0, y: 0, z: 0, yaw: v(0) * 3, act: 'ride', ski, hue: 0.3, t: i * 0.07, pitch: v(1) * 0.5, roll: v(2) * 0.4, lean: v(3) * 1.05 * skill, hip: v(3) * 0.5 * skill, knee: 0.4 + v(5) * 0.35, twist: v(6) * 0.6, armL: 0.4 + v(8) * 0.9, armR: 0.4 + v(9) * 0.9, side: v(10) > 0 ? 1 : -1, wedge: ski ? wedgeOf(skill) : 0, stoop: 0.8 * Math.max(0, 1 - skill * 2) ** 2, ...over });
  };

  it('keep both elbows bent between 45 and 105 degrees on their feet, however wild it gets', () => {
    for (const ski of [true, false]) for (const act of ['ride', 'rest'] as Act[]) {
      const mem = memory();
      for (let i = 0; i < 400; i++) {
        poser.strike(some(i, ski, { act, yaw: 0 }), mem, 0.016, false, null, new THREE.Vector3());
        for (const e of elbows()) { expect(e).toBeGreaterThan(ELBOW.least - 0.01); expect(e).toBeLessThan(ELBOW.most + 0.01); }
      }
    }
  });
  it('hold their hands in front of the hips on skis, elbows near a right angle', () => {
    for (const lean of [-0.7, 0, 0.7]) {
      poser.strike(figure({ x: 0, y: 0, z: 0, yaw: 0, act: 'ride', ski: true, hue: 0.3, lean, knee: 0.35, armL: 0.35, armR: 0.35 }), memory(), 0.016, false, null, new THREE.Vector3());
      for (const e of elbows()) { expect(e).toBeGreaterThan(80 * DEG); expect(e).toBeLessThan(102 * DEG); }
      for (const i of [0, 1]) { const hand = at(RIG.pole + i); expect(hand.z).toBeLessThan(at(0).z - 0.15); expect(hand.y).toBeLessThan(at(2).y); }
    }
  });
  it('trail their poles 25 to 45 degrees behind the wrist, and flick one forward to plant it', () => {
    const angle = (i: number) => { const down = column(RIG.pole + i, 1).negate(); return Math.atan2(down.z, -down.y) / DEG; };
    const set = (pole: number) => poser.strike(figure({ x: 0, y: 0, z: 0, yaw: 0, act: 'ride', ski: true, hue: 0.3, lean: 0.2, knee: 0.2, armL: 0.35, armR: 0.35, pole, side: 1 }), memory(), 0.016, false, null, new THREE.Vector3());
    set(0);
    for (const i of [0, 1]) { expect(angle(i)).toBeGreaterThan(25); expect(angle(i)).toBeLessThan(45); }
    const quiet = angle(0);
    set(0.5);
    expect(angle(1)).toBeLessThan(0);
    expect(angle(0)).toBeCloseTo(quiet, 0);
  });

  /** Tip, boot and tail of a ski on the ground plan of the rider: x to the right, z back. */
  const plan = (i: number) => [-0.85, 0, 0.85].map((z) => new THREE.Vector3(0, 0, z).applyMatrix4(poser.bones[RIG.ski + i]));
  it('never cross their skis, and point them the way they go', () => {
    const bumpy = (x: number, z: number) => 0.12 * Math.sin(x * 1.9) * Math.cos(z * 1.7);
    for (const height of [null, bumpy]) for (const act of ['ride', 'rest', 'sit'] as Act[]) for (let i = 0; i < 210; i++) {
      poser.strike(some(i, true, { yaw: 0, act }), memory(), 0.016, true, height, new THREE.Vector3());
      const [l, r] = [plan(0), plan(1)];
      for (const k of [0, 1, 2]) expect(r[k].x - l[k].x, `${act} ${i}`).toBeGreaterThan(0.12);
      for (const s of [l, r]) expect(Math.abs(Math.atan2(s[0].x - s[2].x, s[2].z - s[0].z))).toBeLessThan(15 * DEG); // twelve, seen from above on a tilted slope
    }
  });
  it('open a snowplough for beginners and ski parallel later, the inside ski ahead', () => {
    const go = (skill: number, lean: number) => { poser.strike(figure({ x: 0, y: 0, z: 0, yaw: 0, act: 'ride', ski: true, hue: 0.3, lean, wedge: wedgeOf(skill) }), memory(), 0.016, false, null, new THREE.Vector3()); return [plan(0), plan(1)]; };
    const heading = (s: THREE.Vector3[]) => Math.atan2(s[0].x - s[2].x, s[2].z - s[0].z) / DEG;
    const [a, b] = go(0.1, 0);
    expect(heading(a)).toBeCloseTo(12, 0);
    expect(heading(b)).toBeCloseTo(-12, 0);
    expect(b[0].x - a[0].x).toBeGreaterThan(0.15);
    for (const lean of [0.5, 0.9]) {
      const [l, r] = go(0.8, lean);
      expect(Math.abs(heading(l) - heading(r))).toBeLessThan(0.5);
      expect(l[1].z - r[1].z).toBeGreaterThan(0.15);
      expect(l[1].z - r[1].z).toBeLessThan(0.285);
      // Both on the same edge angle.
      expect(column(RIG.ski, 1).angleTo(column(RIG.ski + 1, 1))).toBeLessThan(1 * DEG);
    }
  });
  it('lay every ski on the snow under it', () => {
    const hill = (x: number, z: number) => 0.3 * z + 0.15 * x + 0.05 * Math.sin(z * 1.3);
    for (let i = 5; i < 21; i++) {
      poser.strike(some(i, true, { yaw: 0.4, pitch: 0, roll: 0, lean: 0, wedge: 0 }), memory(), 0.016, true, hill, new THREE.Vector3());
      for (const k of [0, 1]) for (const z of [-0.5, 0, 0.5]) { const p = new THREE.Vector3(0, 0, z).applyMatrix4(poser.bones[RIG.ski + k]); expect(Math.abs(p.y - hill(p.x, p.z))).toBeLessThan(0.035); }
    }
  });
  it('get up from a fall in stages without any jump', () => {
    const stages: string[] = [];
    for (const ski of [true, false]) {
      const mem = memory();
      let was: THREE.Vector3[] | null = null;
      let fastest = 0;
      const acts: [Act, number, number][] = [['ride', 0.5, 1], ['tumble', 2.4, 6], ['sit', 1.6, 1.6], ['rise', 1.1, 1.1], ['dust', 1.6, 1.6], ['ride', 1, 4]];
      for (const [act, long, until] of acts) for (let t = 0; t < long; t += 1 / 60) {
        const stage = stageOf(act, t);
        if (stage && stages.at(-1) !== stage) stages.push(stage);
        poser.strike(figure({ x: 0, y: 0, z: 0, yaw: 0, act, ski, hue: 0.3, t, phase: Math.min(1, t / until), pitch: -0.25 }), mem, 1 / 60, true, () => 0, new THREE.Vector3());
        const now = [0, 2, 5, 6, RIG.head, RIG.board].map(at);
        if (was) now.forEach((p, k) => { fastest = Math.max(fastest, p.distanceTo(was![k]) * 60); });
        was = now;
      }
      // Quicker than this would look like a cut: limbs in a tumble reach about 6 m/s.
      expect(fastest).toBeLessThan(9);
    }
    expect(stages.slice(0, 4)).toEqual(['impact_tuck', 'slide', 'sit_recover', 'edge_roll_standup']);
  });
});
