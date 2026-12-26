import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { ContactShade } from './ContactShade.ts';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

/** HDR render, light bloom on sun and glints only, tone mapping, then a gentle grade with dither. */
export class Pipeline {
  private readonly composer: EffectComposer;
  private readonly shade: ContactShade;
  private readonly bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.22, 0.55, 1.25);
  private readonly grade = new ShaderPass({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
      void main(){
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        c = mix(c, c * c * (3.0 - 2.0 * c), 0.16);
        c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.06);
        vec2 q = vUv - 0.5;
        c *= 1.0 - dot(q, q) * 0.22;
        // Interleaved gradient noise hides banding in the sky and on smooth snow.
        c += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
        gl_FragColor = vec4(c, 1.0);
      }`,
  });

  constructor(private readonly renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(4, 4, THREE.FloatType) });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    this.shade = new ContactShade(camera);
    this.composer.addPass(this.shade);
    // The scene is always drawn into the second target; the first only ever holds flat passes.
    this.composer.renderTarget1.samples = 0;
    this.composer.renderTarget1.depthTexture = null;
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.composer.addPass(this.grade);
  }

  get shadeOn(): boolean { return this.shade.enabled; }
  set shadeOn(on: boolean) { this.shade.enabled = on; }
  get bloomOn(): boolean { return this.bloom.enabled; }
  set bloomOn(on: boolean) { this.bloom.enabled = on; }

  resize(w: number, h: number, ratio: number): void {
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(w, h);
  }

  /** Compile for the off-screen target; shaders differ from those that draw straight to the canvas. */
  compile(scene: THREE.Scene, camera: THREE.Camera): void {
    this.renderer.setRenderTarget(this.composer.renderTarget2);
    this.renderer.compile(scene, camera);
    this.renderer.setRenderTarget(null);
  }

  render(): void {
    this.composer.readBuffer = this.composer.renderTarget2;
    this.composer.writeBuffer = this.composer.renderTarget1;
    this.composer.render();
  }
}
