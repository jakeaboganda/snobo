import * as THREE from 'three/webgpu';
import { abs, Fn, float, max, mix, positionWorld, shadow, smoothstep, uniform, vec4 } from '../rendering/tsl.ts';
import type { Node } from './atmosphere.ts';

/** Half width of each shadow square, texels a side, and how far off the light stands, metres. */
const RINGS = [
  { half: 9, size: 2048, back: 70, blur: 1.6 },
  { half: 37, size: 2048, back: 130, blur: 1.3 },
  { half: 130, size: 2048, back: 300, blur: 1.0 },
] as const;
/** Frames between refreshes of the widest square: at that distance nobody sees a shadow lag by 30 ms. */
const FAR_EVERY = 3;

/**
 * The sun, and shadows that are sharp under the board and still there at the trees. One light shines; its shadow
 * comes from the smallest of three squares that holds the point. A headset uses two.
 */
export class Sun {
  readonly light = new THREE.DirectionalLight();
  /** Never lit: these only hold the shadow cameras. */
  readonly lights = RINGS.map(({ half, size, back, blur }) => {
    const l = new THREE.DirectionalLight();
    l.castShadow = true;
    l.shadow.mapSize.set(size, size);
    const cam = l.shadow.camera;
    cam.left = cam.bottom = -half;
    cam.right = cam.top = half;
    cam.near = 5;
    cam.far = back * 2;
    const texel = (half * 2) / size;
    l.shadow.bias = (-1.6 * texel - 0.01) / cam.far;
    l.shadow.normalBias = 0.012 + texel * 1.2;
    l.shadow.radius = blur;
    return l;
  });
  private readonly centers = RINGS.map(() => uniform(new THREE.Vector3()));
  private readonly right = uniform(new THREE.Vector3(1, 0, 0));
  private readonly up = uniform(new THREE.Vector3(0, 0, 1));
  private readonly far = uniform(1);
  private frame = 0;
  private all = true;

  constructor() {
    this.light.castShadow = true;
    const maps: Node[] = this.lights.map((l) => shadow(l, l.shadow));
    const rim = (i: number): Node => {
      const d: Node = positionWorld.sub(this.centers[i]);
      const a = max(abs(d.dot(this.right)), abs(d.dot(this.up))).div(RINGS[i].half);
      return smoothstep(0.86, 0.98, a).oneMinus();
    };
    (this.light.shadow as unknown as { shadowNode: unknown }).shadowNode = Fn(() => {
      const [a, b, c] = [rim(0).toVar(), rim(1).toVar(), rim(2).mul(this.far).toVar()];
      // Every map is read whatever the branch: WebGPU allows no texture gradients inside one.
      const out = float(1).toVar();
      out.assign(mix(1, maps[2], c));
      out.assign(mix(out, maps[1], b));
      out.assign(mix(out, maps[0], a));
      return vec4(out, out, out, 1);
    })();
  }

  addTo(scene: THREE.Scene): void {
    scene.add(this.light, this.light.target);
    for (const l of this.lights) { l.updateMatrixWorld(); l.target.updateMatrixWorld(); }
  }

  set(color: THREE.ColorRepresentation, intensity: number): void { this.light.color.set(color); this.light.intensity = intensity; }

  /** In a headset the widest square is left out: trees then only have the shade baked into the snow. */
  set wide(on: boolean) { this.all = on; this.far.value = on ? 1 : 0; }

  /** `rider` is where detail matters, `ahead` the level direction the camera looks in. */
  follow(rider: THREE.Vector3, ahead: THREE.Vector3, sun: THREE.Vector3): void {
    this.frame++;
    const right = this.right.value.set(sun.z, 0, -sun.x).normalize();
    const up = this.up.value.crossVectors(sun, right);
    this.light.position.copy(rider).addScaledVector(sun, 100);
    this.light.target.position.copy(rider);
    this.lights.forEach((l, i) => {
      const { half, size, back } = RINGS[i];
      // A headset also saves every other refresh of the middle one.
      l.shadow.autoUpdate = i === 0 || (i === 1 ? this.all || this.frame % 2 === 0 : this.all && this.frame % FAR_EVERY === 0);
      if (!l.shadow.autoUpdate) return;
      const p = l.target.position.copy(rider).addScaledVector(ahead, [0.5, 16, 60][i]);
      // Move by whole texels, seen from the sun, so that edges do not crawl.
      const texel = (half * 2) / size;
      for (const axis of [right, up]) {
        const v = p.dot(axis);
        p.addScaledVector(axis, Math.round(v / texel) * texel - v);
      }
      this.centers[i].value.copy(p);
      l.position.copy(p).addScaledVector(sun, back);
      l.updateMatrixWorld();
      l.target.updateMatrixWorld();
    });
  }

  /** Draw every square on the next frame, whatever its turn. */
  refresh(): void { this.frame = 2 * FAR_EVERY - 1; }
}
