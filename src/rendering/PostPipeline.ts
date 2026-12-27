import * as THREE from 'three/webgpu';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import type { Node } from '../render/atmosphere.ts';
import { clamp, dot, float, Fn, fract, getScreenPosition, getViewPosition, If, length, mix, mrt, normalView, output, pass, pow, renderOutput, screenCoordinate, screenUV, smoothstep, uniform, vec2, vec3, vec4, packNormalToRGB, unpackRGBToNormal, sample } from './tsl.ts';

/** One pass that draws colour and surface direction together, then shade in the creases, bloom, tone mapping and a gentle grade. */
export class PostPipeline {
  private readonly pipeline: THREE.RenderPipeline;
  private readonly scene: Node;
  private readonly crease: Node;
  private readonly glow: Node;
  private shade = true;
  private blooming = true;
  /** Exposure on top of the renderer's own. */
  readonly lift = uniform(1);
  /** Speed blur, 0..1, for everything further off than the rider. Never in a headset, which does not come through here. */
  readonly rush = uniform(0);
  /** Strength of the light shafts, and how far away the rider is. */
  readonly shafts = uniform(0);
  readonly rider = uniform(6);
  /** The sun on the screen; z is 0 when it is behind the camera. */
  private readonly sunAt = uniform(new THREE.Vector3());
  private readonly invProjection = uniform(new THREE.Matrix4());
  private readonly projection = uniform(new THREE.Matrix4());
  /** From this frame's view space to the last frame's. */
  private readonly before = uniform(new THREE.Matrix4());
  private readonly lastView = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();

  constructor(private readonly renderer: THREE.WebGPURenderer, scene: THREE.Scene, private readonly camera: THREE.PerspectiveCamera) {
    this.scene = pass(scene, camera, { samples: 4 });
    // Extra outputs are not blended unless asked; without this, see-through sprites stamp their squares into the directions.
    this.scene.setMRT(mrt({ output, normal: packNormalToRGB(normalView) }).setBlendMode('normal', new THREE.BlendMode(THREE.MaterialBlending)));
    this.scene.getTexture('normal').type = THREE.UnsignedByteType;
    const normals = this.scene.getTextureNode('normal');
    this.crease = ao(this.scene.getTextureNode('depth'), sample((at: Node) => unpackRGBToNormal(normals.sample(at))) as never, camera);
    this.crease.resolutionScale = 0.5;
    this.crease.radius.value = 0.5;
    this.glow = bloom(this.scene.getTextureNode('output'), 0.18, 0.45, 1.15);
    this.pipeline = new THREE.RenderPipeline(renderer);
    this.pipeline.outputColorTransform = false;
    this.wire();
  }

  private wire(): void {
    const { scene, crease, glow, shade, blooming, lift } = this;
    this.pipeline.outputNode = Fn(() => {
      const picture = scene.getTextureNode('output');
      const depths = scene.getTextureNode('depth');
      const c = picture.sample(screenUV).level(0).rgb.toVar();
      const noise = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189)).toVar();
      if (shade) {
        const s = crease.getTextureNode().sample(screenUV).r.toVar();
        // What light is left in a crease is mostly blue sky.
        c.mulAssign(vec3(pow(s, 1.15), pow(s, 1.05), pow(s, 0.9)));
      }
      // Speed: smear along the way each point has moved since the last frame, but never the rider, nor over them.
      const viewAt = (at: Node): Node => getViewPosition(at, depths.sample(at).level(0).r, this.invProjection);
      If(this.rush.greaterThan(0.01), () => {
        const here: Node = viewAt(screenUV).toVar();
        const beyond = (z: Node): Node => smoothstep(this.rider.add(1.2), this.rider.add(4), z.negate());
        const gone: Node = getScreenPosition((this.before as Node).mul(vec4(here, 1)).xyz, this.projection);
        const way: Node = screenUV.sub(gone).mul(this.rush).mul(beyond(here.z)).toVar();
        way.mulAssign(clamp(float(0.022).div(length(way).max(1e-5)), 0, 1));
        If(length(way).greaterThan(0.0006), () => {
          const sum: Node = vec4(c, 1).toVar();
          for (let k = 0; k < 7; k++) {
            const at: Node = screenUV.add(way.mul(noise.add(k).div(7).sub(0.5))).toVar();
            const w = beyond(viewAt(at).z).toVar();
            sum.addAssign(vec4(picture.sample(at).level(0).rgb.mul(w), w));
          }
          c.assign(sum.rgb.div(sum.w));
        });
      });
      // Light shafts: count how much open sky lies between here and the sun.
      If(this.shafts.mul(this.sunAt.z).greaterThan(0.01), () => {
        const toward: Node = (this.sunAt as Node).xy.sub(screenUV).toVar();
        const open = float(0).toVar();
        for (let k = 0; k < 12; k++) {
          const at: Node = screenUV.add(toward.mul(noise.add(k).div(12).mul(0.85)));
          open.addAssign(smoothstep(14000, 19000, viewAt(clamp(at, 0.001, 0.999)).z.negate()));
        }
        const close = smoothstep(0.05, 0.75, length(toward.mul(vec2(1.6, 1)))).oneMinus();
        c.addAssign(vec3(1, 0.84, 0.62).mul(open.div(12)).mul(close.mul(close)).mul(this.shafts).mul(this.sunAt.z).mul(0.3));
      });
      if (blooming) c.addAssign(glow.rgb);
      c.assign(renderOutput(vec4(c.mul(lift), 1)).rgb);
      // AgX leaves white snow at a light grey; give it back its white and the picture its bite.
      c.assign(clamp(c.sub(0.018).mul(1.17), 0, 1));
      c.assign(mix(c, c.mul(c).mul(float(3).sub(c.mul(2))), 0.32));
      c.assign(mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.16));
      const q = screenUV.sub(0.5);
      c.mulAssign(dot(q, q).mul(0.22).oneMinus());
      // Interleaved gradient noise hides banding in the sky and on smooth snow.
      c.addAssign(noise.sub(0.5).div(255));
      return vec4(c, 1);
    })();
    this.pipeline.needsUpdate = true;
  }

  get shadeOn(): boolean { return this.shade; }
  set shadeOn(on: boolean) { if (on !== this.shade) { this.shade = on; this.wire(); } }
  get bloomOn(): boolean { return this.blooming; }
  set bloomOn(on: boolean) { if (on !== this.blooming) { this.blooming = on; this.wire(); } }

  /** `sun` points toward the sun. */
  render(sun: THREE.Vector3): void {
    const { camera, v } = this;
    camera.updateMatrixWorld();
    this.projection.value.copy(camera.projectionMatrix);
    this.invProjection.value.copy(camera.projectionMatrixInverse);
    this.before.value.multiplyMatrices(this.lastView, camera.matrixWorld);
    this.lastView.copy(camera.matrixWorldInverse);
    v.copy(sun).transformDirection(camera.matrixWorldInverse);
    const ahead = -v.z;
    v.applyMatrix4(camera.projectionMatrix);
    this.sunAt.value.set(v.x * 0.5 + 0.5, 0.5 - v.y * 0.5, Math.min(1, Math.max(0, (ahead - 0.15) / 0.35)));
    this.pipeline.render();
  }
  dispose(): void { this.pipeline.dispose(); this.scene.dispose(); void this.renderer; }
}
