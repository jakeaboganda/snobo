import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

const vertexShader = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const VIEW = `uniform sampler2D tDepth; uniform mat4 uUnproject;
  vec3 viewAt(vec2 uv, float d){ vec4 p = uUnproject * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
  vec3 viewAt(vec2 uv){ return viewAt(uv, texture2D(tDepth, uv).r); }`;
/** Beyond this nothing is darkened, metres. */
const REACH = 90;

/** Soft darkening where things meet: boots in snow, trees in drifts, arms against a jacket. Worked out at half size from depth. */
export class ContactShade extends Pass {
  private readonly half = new THREE.WebGLRenderTarget(4, 4, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: false });
  private readonly find = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: { tDepth: { value: null }, uUnproject: { value: new THREE.Matrix4() }, uScale: { value: 1 }, uAspect: { value: 1 }, uTexel: { value: new THREE.Vector2() } },
    vertexShader,
    fragmentShader: `varying vec2 vUv; uniform float uScale, uAspect; uniform vec2 uTexel; ${VIEW}
      void main(){
        // A half-size pixel is centred on the border between depth texels. Snap to one of them, or rounding
        // makes a neighbour the same texel on some rows and draws dark bands across the snow.
        vec2 at = (floor(vUv / uTexel) + 0.5) * uTexel;
        float d = texture2D(tDepth, at).r;
        gl_FragColor = vec4(1.0);
        if (d >= 1.0) return;
        vec3 p = viewAt(at, d);
        float dist = -p.z;
        if (dist > ${REACH.toFixed(1)}) return;
        // Take the nearer neighbour on each side, so outlines do not smear the surface direction.
        vec3 l = p - viewAt(at - vec2(uTexel.x, 0.0)), r = viewAt(at + vec2(uTexel.x, 0.0)) - p;
        vec3 b = p - viewAt(at - vec2(0.0, uTexel.y)), t = viewAt(at + vec2(0.0, uTexel.y)) - p;
        vec3 n = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(b.z) < abs(t.z) ? b : t));
        float radius = min(0.42 + 0.02 * dist, 0.13 * dist); // tighter right at the camera
        float span = min(0.16, radius * uScale / dist);
        float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.28318;
        float sum = 0.0;
        for (int i = 0; i < 12; i++) {
          float k = (float(i) + 0.5) / 12.0;
          float a = turn + float(i) * 2.39996;
          vec2 q = at + vec2(cos(a) / uAspect, sin(a)) * span * k;
          vec3 v = viewAt(q) - p;
          float vv = dot(v, v);
          sum += max(0.0, dot(v, n) - 0.012 - 0.0012 * dist) / (vv + 0.01) * max(0.0, 1.0 - vv / (radius * radius));
        }
        float shade = clamp(1.0 - sum * radius * 0.30, 0.0, 1.0);
        gl_FragColor = vec4(mix(shade, 1.0, smoothstep(${(REACH * 0.6).toFixed(1)}, ${REACH.toFixed(1)}, dist)));
      }`,
  });
  private readonly apply = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: { tDepth: { value: null }, uUnproject: this.find.uniforms.uUnproject, tColor: { value: null }, tShade: { value: this.half.texture }, uTexel: { value: new THREE.Vector2() } },
    vertexShader,
    fragmentShader: `varying vec2 vUv; uniform sampler2D tColor, tShade; uniform vec2 uTexel; ${VIEW}
      void main(){
        vec4 c = texture2D(tColor, vUv);
        float d = texture2D(tDepth, vUv).r;
        float z = viewAt(vUv, d).z;
        if (d < 1.0 && z > -${REACH.toFixed(1)}) {
          float sum = 0.0, weight = 0.0;
          for (int i = -1; i <= 2; i++) for (int j = -1; j <= 2; j++) {
            vec2 q = vUv + (vec2(i, j) - 0.5) * uTexel;
            float w = exp(-abs(viewAt(q).z - z) * 6.0 / (0.4 - 0.05 * z)) + 1e-4;
            sum += texture2D(tShade, q).r * w; weight += w;
          }
          float s = sum / weight;
          // What light is left in a crease is mostly blue sky.
          c.rgb *= vec3(pow(s, 1.15), pow(s, 1.05), pow(s, 0.9));
        }
        gl_FragColor = c;
      }`,
  });
  private readonly quad = new FullScreenQuad(this.find);

  constructor(private readonly camera: THREE.PerspectiveCamera) { super(); }

  override setSize(w: number, h: number): void {
    const x = Math.max(1, w >> 1);
    const y = Math.max(1, h >> 1);
    this.half.setSize(x, y);
    this.find.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.apply.uniforms.uTexel.value.set(1 / x, 1 / y);
  }

  override render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void {
    const u = this.find.uniforms;
    u.tDepth.value = this.apply.uniforms.tDepth.value = read.depthTexture;
    u.uUnproject.value.copy(this.camera.projectionMatrixInverse);
    u.uScale.value = this.camera.projectionMatrix.elements[5] / 2;
    u.uAspect.value = this.camera.aspect;
    this.apply.uniforms.tColor.value = read.texture;
    this.quad.material = this.find;
    renderer.setRenderTarget(this.half);
    this.quad.render(renderer);
    this.quad.material = this.apply;
    renderer.setRenderTarget(write);
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.half.dispose(); this.find.dispose(); this.apply.dispose(); this.quad.dispose();
  }
}
