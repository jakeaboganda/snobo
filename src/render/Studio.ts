import * as THREE from 'three/webgpu';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { ModelRegistry } from '../assets/ModelRegistry.ts';
import { camberAt, type BoardConfig } from '../board/config.ts';
import { DECK_THICK, mounts } from '../board/deck.ts';
import { PostPipeline } from '../rendering/PostPipeline.ts';
import { float, Fn, length, mix, positionWorld, smoothstep, vec3, vec4 } from '../rendering/tsl.ts';
import { Deck, gearMaterials, meshes } from './gear.ts';

export type View = 'hero' | 'side' | 'top' | 'base';
/** A camber of a few millimetres is invisible at this distance; the side view says so and stretches it. */
export const SIDE_DRAMA = 4;

interface Seat { yaw: number; pitch: number; distance: number; roll: number; spin: boolean }
const VIEWS: Record<View, Seat> = {
  hero: { yaw: 0.75, pitch: 0.42, distance: 2.75, roll: 0, spin: true },
  side: { yaw: Math.PI / 2, pitch: 0, distance: 4, roll: 0, spin: false },
  top: { yaw: 0, pitch: Math.PI / 2 - 0.001, distance: 2.9, roll: 0, spin: false },
  base: { yaw: 0.6, pitch: 0.5, distance: 2.6, roll: Math.PI, spin: true },
};

/** The workbench: one board on a turntable, lit like a showroom. */
export class Studio {
  private readonly scene = new THREE.Scene();
  private readonly lens = new THREE.PerspectiveCamera(30, 1, 0.05, 40);
  /** Straight on, without perspective, for judging the camber. Kept in step with the lens by the same view code. */
  private readonly table = new THREE.Group();
  private readonly turner = new THREE.Group();
  private readonly deck: Deck;
  private readonly feet: THREE.Group[] = [];
  private readonly pipeline: PostPipeline;
  private readonly seat: Seat = { ...VIEWS.hero };
  private readonly goal: Seat = { ...VIEWS.hero };
  private view: View = 'hero';
  private drama = 1;
  private shown: BoardConfig | null = null;
  private target: BoardConfig | null = null;
  private readonly sun = new THREE.Vector3(0.4, 0.8, 0.45).normalize();
  private angle = 0;
  /** Share of the width at the right taken by the controls. */
  panel = 0.4;
  /** Share of the height at the bottom taken by the readings, and at the top by the row of views. */
  foot = 0.38;
  private readonly brow = 0.08;

  constructor(private readonly renderer: THREE.WebGPURenderer, models: ModelRegistry) {
    const mats = gearMaterials();
    this.deck = new Deck(models, mats);
    const { scene } = this;
    const back = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    back.colorNode = Fn(() => {
      const d = positionWorld.normalize();
      const glow = smoothstep(1.15, 0.1, length(d.sub(vec3(-0.2, -0.1, -1))));
      return vec4(mix(vec3(0.018, 0.036, 0.062), vec3(0.10, 0.17, 0.25), glow), 1);
    })();
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(18, 24, 16), back));
    const floor = new THREE.MeshStandardNodeMaterial({ roughness: 0.55, metalness: 0 });
    floor.colorNode = Fn(() => {
      const r = length(positionWorld.xz).toVar();
      const ring = smoothstep(0.012, 0, r.sub(1.12).abs()).mul(0.5);
      return vec4(mix(vec3(0.045, 0.07, 0.10), vec3(0.014, 0.028, 0.048), smoothstep(0.3, 3.4, r)).add(ring.mul(vec3(0.2, 0.3, 0.4))), float(1));
    })();
    const ground = new THREE.Mesh(new THREE.CircleGeometry(12, 64).rotateX(-Math.PI / 2), floor);
    ground.receiveShadow = true;
    scene.add(ground, this.turner);
    this.turner.add(this.table);
    this.table.add(this.deck.group);
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.3;
    const key = new THREE.SpotLight('#fff3e2', 9, 9, 0.5, 0.7, 1.7);
    key.position.set(1.9, 3.3, 2.0);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0002; key.shadow.normalBias = 0.004; key.shadow.radius = 5;
    key.shadow.camera.near = 1; key.shadow.camera.far = 8;
    const rim = new THREE.SpotLight('#9cc8ff', 7, 9, 0.6, 0.8, 1.7);
    rim.position.set(-2.4, 2.0, -2.2);
    scene.add(key, key.target, rim, rim.target, new THREE.HemisphereLight('#dcebfa', '#2a3b4d', 0.25));
    this.pipeline = new PostPipeline(renderer, scene, this.lens);
    void models.get('bindings_and_boots', ['binding_front', 'binding_rear']).then((m) => {
      for (const part of ['binding_front', 'binding_rear']) { const g = new THREE.Group(); g.add(...meshes(m, part, mats)); this.feet.push(g); this.table.add(g); }
      this.fit();
    }, () => undefined);
  }

  /** The board to show. Dimensions glide to their new values, so a slider bends the board rather than swapping it. */
  set(c: BoardConfig, now = false): void {
    this.target = c;
    if (now || !this.shown || this.shown.shape !== c.shape) { this.shown = c; this.fit(); }
  }

  look(v: View): void {
    this.view = v;
    Object.assign(this.goal, VIEWS[v]);
    if (v === 'side' || v === 'top') {
      // Come to rest at the nearest full turn, so the board does not spin round to face you.
      const turn = 2 * Math.PI;
      this.angle = ((this.angle + Math.PI) % turn + turn) % turn - Math.PI;
    }
  }
  get current(): View { return this.view; }

  orbit(dx: number, dy: number): void {
    this.goal.spin = false;
    this.goal.yaw -= dx * 0.008;
    this.goal.pitch = Math.max(-0.05, Math.min(Math.PI / 2 - 0.001, this.goal.pitch + dy * 0.006));
  }
  zoom(by: number): void { this.goal.distance = Math.max(0.9, Math.min(5, this.goal.distance * Math.exp(by * 0.001))); }

  private fit(): void {
    const c = this.shown;
    if (!c) return;
    void this.deck.set(c, this.drama);
    mounts(c).forEach(({ z, turn }, i) => {
      const g = this.feet[i];
      if (!g) return;
      const e = 0.04;
      g.position.set(0, camberAt(c, z) * this.drama + DECK_THICK, z);
      g.rotation.set(-Math.atan((camberAt(c, z + e) - camberAt(c, z - e)) / (2 * e) * this.drama), -turn, 0, 'YXZ');
      g.scale.x = c.stance === 'regular' ? 1 : -1;
    });
  }

  /** Move the numbers of the shown board toward the wanted one. */
  private glide(k: number): boolean {
    const a = this.shown; const b = this.target;
    if (!a || !b || a === b) return false;
    const next: Record<string, unknown> = { ...b };
    let far = false;
    for (const [key, to] of Object.entries(b)) {
      const from = (a as unknown as Record<string, unknown>)[key];
      if (typeof to !== 'number' || typeof from !== 'number' || Math.abs(to - from) < 0.02) continue;
      next[key] = from + (to - from) * k;
      far = true;
    }
    this.shown = far ? (next as unknown as BoardConfig) : b;
    return true;
  }

  render(dt: number): void {
    const k = 1 - Math.exp(-dt / 0.11);
    const { seat, goal, lens } = this;
    const drama = this.view === 'side' ? SIDE_DRAMA : 1;
    const bend = Math.abs(drama - this.drama) > 0.01;
    this.drama = bend ? this.drama + (drama - this.drama) * k : drama;
    if (this.glide(k) || bend) this.fit();
    if (goal.spin) this.angle += dt * 0.35; else if (this.view === 'side' || this.view === 'top') this.angle *= 1 - k;
    for (const f of ['yaw', 'pitch', 'distance', 'roll'] as const) seat[f] += (goal[f] - seat[f]) * k;
    this.turner.rotation.y = this.angle;
    // Belly up for the base view, and always clear of the floor.
    this.table.rotation.z = seat.roll;
    this.table.position.y = 0.06 + 0.42 * Math.sin(seat.roll / 2);
    const size = this.renderer.getSize(new THREE.Vector2());
    const wide = size.x * (1 - this.panel);
    // A long lens for the plan views comes close to a drawing without perspective.
    const flat = this.view === 'side' || this.view === 'top';
    const fov = flat ? 7 : 30;
    lens.fov += (fov - lens.fov) * k;
    const half = Math.tan((lens.fov * Math.PI) / 360);
    // Fit the whole length of the board into the free part of the window.
    const across = this.view === 'side' ? 0.98 : this.view === 'top' ? 0.55 : 0.9;
    const tall = this.view === 'top' ? 1.0 : this.view === 'side' ? 0.3 : 0.5;
    const need = Math.max(tall / (half * (1 - this.foot - this.brow)), across / (half * (wide / size.y)));
    const d = need * (seat.distance / (flat ? VIEWS[this.view].distance : 2.75));
    lens.aspect = size.x / size.y;
    lens.setViewOffset(size.x, size.y, (size.x * this.panel) / 2, (size.y * (this.foot - this.brow)) / 2, size.x, size.y);
    lens.near = Math.max(0.05, d - 4); lens.far = d + 30;
    const at = new THREE.Vector3(0, this.view === 'side' ? 0.1 : 0.12, 0);
    lens.position.set(Math.sin(seat.yaw) * Math.cos(seat.pitch), Math.sin(seat.pitch), Math.cos(seat.yaw) * Math.cos(seat.pitch)).multiplyScalar(d).add(at);
    lens.up.set(0, 1, 0);
    lens.lookAt(at);
    lens.updateProjectionMatrix();
    this.pipeline.shafts.value = 0;
    this.pipeline.rush.value = 0;
    // The room keeps its own light, whatever the hour on the mountain.
    const outside = this.renderer.toneMappingExposure;
    this.renderer.toneMappingExposure = 1;
    this.renderer.info.reset();
    this.pipeline.render(this.sun);
    this.renderer.toneMappingExposure = outside;
  }

  dispose(): void { this.deck.dispose(); this.pipeline.dispose(); }
}
