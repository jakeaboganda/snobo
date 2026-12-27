import * as THREE from 'three/webgpu';
import { spendOf, type Quality } from '../rendering/quality.ts';
import type { RiderControlFrame, Stance } from '../input/types.ts';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import { ModelRegistry } from '../assets/ModelRegistry.ts';
import type { BoardConfig } from '../board/config.ts';
import type { SnowSource } from '../snow/SnowField.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import type { AgentView } from '../traffic/riders.ts';
import { airOf, blend, type Air, type Weather } from '../rendering/SkyPresets.ts';
import { loadPhoto } from '../rendering/terrain/aerial.ts';
import { openKit } from './kit.ts';
import { Floods } from './Floods.ts';
import { shadeFits } from './snowMaterial.ts';
import { SURFACES } from '../terrain/surface.ts';
import { aerialPerspective, createSky, shared } from './atmosphere.ts';
import { Avatar } from './Avatar.ts';
import { CameraRig } from './CameraRig.ts';
import { Sun } from './cascades.ts';
import { Crowd } from './Crowd.ts';
import { LiftScenery, type LiftView } from './LiftScenery.ts';
import { OpenTerrain } from './OpenTerrain.ts';
import { createSnowfall, SNOWFALL, Spray, type AirSnow } from './particles.ts';
import { ComputeSnowSystem } from '../rendering/particles/ComputeSnowSystem.ts';
import { PostPipeline } from '../rendering/PostPipeline.ts';
import type { Backend, Made } from '../rendering/RendererFactory.ts';
import { Props } from './props.ts';
import { SnowGrid } from './snowGrid.ts';
import { SnowTrack } from './SnowTrack.ts';
import type { Lighting } from '../terrain/courses.ts';
import { BLUEBIRD } from '../terrain/lighting.ts';
import { createBackdrop, TerrainMesh, type Ground } from './TerrainMesh.ts';
import { AlpineWatch, type Readings } from '../xr/panels.ts';
import type { VrSession } from '../xr/VrSession.ts';


/** What the renderer needs from the rest of the resort. */
export interface ResortView {
  lift: LiftView;
  agents: readonly AgentView[];
  /** Seconds the drawn moment lies behind the last tick. */
  behind: number;
}

/** Owns the renderer and everything drawn for the current mountain. */
export class World {
  readonly renderer: THREE.WebGPURenderer;
  readonly backend: Backend;
  readonly scene = new THREE.Scene();
  readonly rig = new CameraRig();
  readonly avatar = new Avatar();
  /** Worn in the first-person view. A headset brings its own. */
  private readonly watch = new AlpineWatch();
  readonly models: ModelRegistry;
  props: Props | null = null;
  private lifts: LiftScenery | null = null;
  private readonly crowd = new Crowd();
  private terrain: Ground | null = null;
  private track: SnowTrack | null = null;
  /** Everything thrown or blown through the air. */
  readonly air: AirSnow;
  private readonly snowfall = createSnowfall();
  private readonly sun = new Sun();
  private readonly hemi = new THREE.HemisphereLight('#cfe2fa', '#c9d8ea', 1);
  private readonly sky = createSky();
  private readonly pipeline: PostPipeline;
  private readonly pmrem: THREE.PMREMGenerator;
  /** What shiny things reflect. One map, drawn anew for each sky: with another texture every material would be built again. */
  private reflection: THREE.CubeRenderTarget | null = null;
  private backdrop: THREE.Mesh | null = null;
  private readonly sunDir = shared.uSunDir.value;
  private readonly pos = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  /** Where the picture is taken from, in the world: the camera itself, or the wearer of a headset. */
  private readonly seen = new THREE.Vector3();
  private vr: VrSession | null = null;
  private readonly ahead = new THREE.Vector3();
  /** How far the board tips off the smooth slope. */
  private tip = 0;
  private time = 0;
  private pixelRatio = Math.min(window.devicePixelRatio, 1.75);
  private slow = 0;
  private panelWidth = 0;
  private courseId = '';
  private readonly grid: SnowGrid;

  constructor({ renderer, backend }: Made, field: SnowSource) {
    this.renderer = renderer;
    this.backend = backend;
    this.grid = new SnowGrid(field, renderer);
    this.air = backend === 'WebGPU' ? new ComputeSnowSystem(renderer) : new Spray();
    this.models = new ModelRegistry(import.meta.env.BASE_URL, renderer);
    this.ready = openKit(this.models);
    // The plain shapes stay if a model cannot be fetched.
    this.avatar.wear(this.models).catch((e: Error) => console.warn(`Riding with the simple gear: ${e.message}`));
    this.pipeline = new PostPipeline(renderer, this.scene, this.rig.camera);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.fogNode = aerialPerspective();
    this.sun.addTo(this.scene);
    this.scene.add(this.sky.mesh, this.hemi, this.avatar.root, this.watch.mesh, this.crowd.group, ...this.air.objects, this.snowfall);
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  /** Pixels on the left covered by an opaque panel. */
  setPanel(width: number): void {
    if (width === this.panelWidth) return;
    this.panelWidth = width;
    this.resize();
  }

  resize(): void {
    if (this.vr) return; // the headset sets its own size
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.rig.camera.aspect = w / h;
    // Centre the scene in the space beside the menu panel.
    if (this.panelWidth > 0 && w - this.panelWidth > 200) this.rig.camera.setViewOffset(w, h, -this.panelWidth / 2, 0, w, h);
    else this.rig.camera.clearViewOffset();
    this.rig.camera.updateProjectionMatrix();
  }

  private thin(): void {
    const on = !!this.vr || this.lite;
    this.sun.wide = !on;
    shared.uLite.value = on ? 1 : 0;
    if (this.terrain) this.terrain.lite = on;
    if (this.props) this.props.lite = on;
    if (this.lifts) this.lifts.lite = on;
    this.backdrop?.geometry.userData.lite(on);
  }

  /** The scene as it stands, for a headset while there is nobody to follow. */
  renderIdle(): void { this.renderer.render(this.scene, this.rig.camera); }

  /** Lighter settings while a headset draws everything twice, and back again afterwards. */
  setVr(vr: VrSession | null): void {
    if (this.vr === vr) return;
    if (this.vr) this.scene.remove(this.vr.rig);
    this.vr = vr;
    if (vr) this.scene.add(vr.rig);
    this.crowd.stereo = !!vr;
    this.thin();
    this.sun.refresh();
    this.rig.cut();
    if (!vr) { this.rig.camera.scale.setScalar(1); this.resize(); }
  }

  load(m: Mountain): void {
    if (this.terrain) {
      this.scene.remove(this.terrain.group);
      this.terrain.dispose();
    }
    if (this.props) {
      this.scene.remove(this.props.group);
      this.props.dispose();
    }
    if (this.lifts) {
      this.scene.remove(this.lifts.group);
      this.lifts.dispose();
    }
    if (this.track) {
      this.scene.remove(this.track.mesh);
      this.track.dispose();
    }
    if (this.backdrop) {
      this.scene.remove(this.backdrop);
      this.backdrop.geometry.dispose();
      (this.backdrop.material as THREE.Material).dispose();
    }
    shared.uHazeBase.value = m.network ? Math.min(...m.network.pieces.map((p) => m.field.getHeightAt(m.spline.xs[p.hi], m.spline.zs[p.hi]))) : m.field.getHeightAt(m.spline.xs[m.spline.count - 1], m.spline.zs[m.spline.count - 1]);
    this.lighting = m.course.lighting;
    this.weather ??= m.course.lighting.snowfall ? 'storm' : 'bluebird';
    this.from = this.to = airOf(this.weather, this.lighting);
    this.turn = 1;
    this.breathe(this.to);
    this.baked.copy(this.sunDir);
    shadeFits.value = 1;
    if (this.floods) { this.scene.remove(this.floods.group, this.floods.lamps); this.floods.dispose(); }
    this.floods = new Floods(m);
    this.scene.add(this.floods.group, this.floods.lamps);

    this.terrain = new (m.network ? OpenTerrain : TerrainMesh)(m, this.grid.uniforms, this.renderer);
    this.grid.uniforms.uIce.value = SURFACES[m.course.surface].ice;
    this.backdrop = createBackdrop(m);
    void loadPhoto(m.procedural ? undefined : m.projection?.origin, { x: (m.field.minX + m.field.maxX) / 2, z: (m.field.minZ + m.field.maxZ) / 2 }, this.renderer);
    this.props = new Props(m, this.renderer, this.sunDir);
    this.lifts = new LiftScenery(m);
    this.track = new SnowTrack((x, z) => this.terrain!.renderedHeight(x, z), this.grid.uniforms);
    this.scene.add(this.terrain.group, this.backdrop, this.props.group, this.lifts.group, this.track.mesh);
    this.thin();
    this.terrain.setShade(this.props.shade);
    // The sky is the same over all runs of a resort.
    this.courseId = m.area?.slug ?? m.course.id;
    this.reflectSky();
  }

  private lite = false;

  /** Set what the picture may cost. */
  setQuality(q: Quality): void {
    const s = spendOf(q);
    this.pixelRatio = Math.min(window.devicePixelRatio, s.pixels);
    this.pipeline.shadeOn = s.shade;
    this.pipeline.bloomOn = s.bloom;
    this.speedBlur = s.blur;
    this.lite = s.lite;
    this.slow = 0;
    this.thin();
    this.resize();
  }

  /** Off for people it makes queasy, and at low quality. */
  speedBlur = true;

  /** Settled once the models of lifts and buildings are here, or known to be missing. */
  readonly ready: Promise<void>;

  // --- Weather
  private weather: Weather | null = null;
  private lighting: Lighting = BLUEBIRD;
  private from: Air = airOf('bluebird', BLUEBIRD);
  private to: Air = this.from;
  /** How far the sky has slid from `from` to `to`, and how long that takes in all, seconds. */
  private turn = 1;
  private slide = 1;
  private halfway = false;
  private power = 0;
  private floods: Floods | null = null;
  private readonly baked = new THREE.Vector3();

  get weatherNow(): Weather { return this.weather ?? 'bluebird'; }

  /** Change the sky, at once or over some seconds. */
  setWeather(w: Weather, seconds = 0): void {
    if (w === this.weather && this.turn >= 1) return;
    this.weather = w;
    this.from = this.turn >= 1 ? this.to : blend(this.from, this.to, this.turn);
    this.to = airOf(w, this.lighting);
    this.turn = seconds > 0 ? 0 : 1;
    this.slide = Math.max(0.01, seconds);
    this.halfway = false;
    if (this.turn === 1) { this.breathe(this.to); if (this.courseId) this.reflectSky(); }
  }

  private age(dt: number): void {
    if (this.turn >= 1) return;
    this.turn = Math.min(1, this.turn + dt / this.slide);
    const k = this.turn * this.turn * (3 - 2 * this.turn);
    this.breathe(blend(this.from, this.to, k));
    // Reflections cost a few milliseconds to redraw: once on the way, once at the end.
    if (!this.halfway && k > 0.5) { this.halfway = true; this.reflectSky(); }
    if (this.turn === 1) this.reflectSky();
  }

  private breathe(a: Air): void {
    const u = this.sky.uniforms;
    shared.uFog.value.copy(a.fog); shared.uFogDensity.value = a.density;
    shared.uClear.value = a.clear; shared.uDay.value = a.day;
    shared.uHaze.value.copy(a.clear > 0.5 ? a.sunColor : a.fog);
    u.uTop.value.copy(a.top); u.uHorizon.value.copy(a.horizon); u.uGlow.value = a.glow; u.uOvercast.value = a.overcast; u.uNight.value = a.night;
    this.sunDir.copy(a.sun);
    this.sun.set(a.sunColor, a.sunPower);
    this.hemi.intensity = a.ambient; this.hemi.color.copy(a.sky); this.hemi.groundColor.copy(a.ground);
    this.scene.environmentIntensity = a.reflect;
    this.renderer.toneMappingExposure = a.exposure;
    this.snowfall.count = Math.round(SNOWFALL * a.snowing);
    this.snowfall.visible = a.snowing > 0.01;
    this.power = a.floods;
    if (this.air instanceof ComputeSnowSystem) this.air.wind.value = 0.22 + 0.68 * a.overcast;
    shadeFits.value = Math.min(1, Math.max(0, (this.baked.dot(a.sun) - 0.985) / 0.012));
  }

  /** Helmet, goggles and board reflect the current sky. */
  private reflectSky(): void {
    const scene = new THREE.Scene();
    this.sky.mesh.position.set(0, 0, 0);
    scene.add(this.sky.mesh);
    this.sky.uniforms.uPhoto.value = 1;
    const target = this.pmrem.fromScene(scene, 0.02, 1, 30000, { renderTarget: this.reflection }) as THREE.CubeRenderTarget;
    this.scene.add(this.sky.mesh);
    this.sky.uniforms.uPhoto.value = 0;
    if (target === this.reflection) return;
    this.reflection = target;
    this.avatar.setEnvironment(target.texture);
    // Everything outdoors is lit by the sky it stands under: blue from above, snow-white from below.
    this.scene.environment = target.texture;
  }

  setBoard(b: BoardConfig): void { this.avatar.setBoard(b); }

  resetRun(): void {
    this.avatar.reset();
    this.terrain?.resurface();
    this.track?.reset();
    this.air.reset();
    this.rig.cut();
    this.sun.refresh();
  }

  /** Record the track at physics rate so fast skids stay smooth. */
  trackStep(s: RiderState, edgeLength: number, stance: Stance): void {
    this.track?.update(s, edgeLength, stance === 'regular' ? 1 : -1);
  }

  render(s: RiderState, c: RiderControlFrame, stance: Stance, waistFold: number, dt: number, resort: ResortView | null = null, readings: Readings | null = null): void {
    if (!this.terrain) return;
    this.time += dt;
    const height = (x: number, z: number) => this.terrain!.renderedHeight(x, z);
    // Detail is worth most in front of the camera, where the next turn goes.
    const { vr } = this;
    this.rig.camera.getWorldDirection(this.ahead).setY(0).normalize();
    this.terrain.focus(this.renderer, s.x + this.ahead.x * 13, s.z + this.ahead.z * 13);
    this.pos.set(s.x, height(s.x, s.z) + s.air + s.hop, s.z);
    if (!s.air && !s.fall) {
      // The board tips over the bumps with the snow it is standing on.
      const rise = (height(s.x + s.fx * 0.5, s.z + s.fz * 0.5) - height(s.x - s.fx * 0.5, s.z - s.fz * 0.5)) * (s.hop > 0.03 ? 0.4 : 1);
      this.tip += (rise - s.fy - this.tip) * (1 - Math.exp(-dt / 0.03));
      s = { ...s, fy: s.fy + this.tip };
    }
    this.avatar.update(s, c, stance, waistFold, this.pos.y, dt, height);
    this.avatar.eye(this.eye);
    if (s.fall) this.avatar.center(this.pos);
    // On a flat screen a tumbling first-person view is nauseating, so falls are watched from behind.
    // In a headset it is watched from above instead, without turning or tilting the wearer.
    const first = !!vr || (this.rig.mode === 'first' && !s.fall);
    if (vr) {
      if (s.fall) this.eye.copy(this.pos).y += 1.15;
      // Eyes are in front of the spine, over the toes, not inside the coat.
      else this.eye.addScaledVector(this.avatar.facing, 0.06);
      this.rig.eyes.update(s, this.eye, this.pos.y, dt, !!s.fall);
      vr.place(this.rig.eyes, s, dt);
      this.avatar.holdHands(vr.hands(stance, dt), dt);
      vr.wear(this.avatar.wrist());
    } else { this.rig.eyes.front.copy(this.avatar.facing); this.avatar.holdHands([null, null], dt); this.rig.update(s, this.pos, this.eye, height, dt, first); }
    this.rig.camera.getWorldPosition(this.seen);
    this.avatar.setFirstPerson(first);
    const { watch } = this;
    watch.mesh.visible = first && !vr && !!readings;
    if (watch.mesh.visible) {
      watch.strap(this.avatar.wrist(), this.seen, new THREE.Vector3(1, 0, 0).applyQuaternion(this.rig.camera.quaternion));
      watch.show(readings!, this.time);
    }
    this.air.ride(s, dt, SURFACES[s.surface].depth);
    this.props?.update(this.time, this.seen);
    this.people(resort, height, dt);
    this.sky.mesh.position.copy(this.seen);
    shared.uTime.value = this.time;
    this.age(dt);
    this.floods?.update(this.pos, this.power);
    this.props?.glow(this.power);
    this.sun.follow(this.pos, this.ahead, this.sunDir);
    this.grid.sync(this.renderer, s.x, s.z);
    this.renderer.info.reset();
    // Post-processing works on one flat picture. A headset is drawn straight to its two eyes.
    if (vr) this.renderer.render(this.scene, this.rig.camera); else {
      const { pipeline } = this;
      // From 55 km/h the world begins to streak past. Nothing streaks while the picture stands still.
      const fast = Math.min(1, Math.max(0, (s.speed - 15.3) / 14));
      pipeline.rush.value = dt > 0 && this.speedBlur ? fast * 0.85 : 0;
      pipeline.rider.value = first ? 1.2 : this.seen.distanceTo(this.pos);
      pipeline.shafts.value = shared.uClear.value * Math.max(0, 1 - this.sunDir.y * 1.7);
      pipeline.render(this.sunDir);
    }
    this.track?.flushed();
  }

  /** Riders, chairs and the snow they kick up. */
  private people(resort: ResortView | null, height: (x: number, z: number) => number, dt: number): void {
    const { crowd } = this;
    const eye = this.seen;
    crowd.begin(eye, this.ahead, this.time, height);
    const agents = resort?.agents ?? [];
    for (const a of agents) {
      const x = a.x - a.vx * resort!.behind;
      const z = a.z - a.vz * resort!.behind;
      const distance = Math.hypot(x - eye.x, z - eye.z);
      if (!crowd.due(a.id, distance)) continue;
      const y = height(x, z);
      crowd.agent(a, x, z, y);
      if (dt > 0 && distance < 60 && a.speed > 1) {
        const thrown = a.act === 'tumble' ? 1 : Math.min(1, a.slip / 40 + a.crud * 0.4) * Math.min(1, a.speed / 5);
        // Going down throws up a burst; sliding afterwards only a trail.
        this.air.puff(x, y + a.lift, z, a.vx, a.vz, a.act === 'tumble' && a.t < 0.5 ? 2.2 : thrown, a.id % 2 ? 1 : -1, a.lift > 0.05 ? 0 : dt);
      }
    }
    this.lifts?.update(resort?.lift ?? { time: 600 + this.time, seed: 1, leg: -1, chair: 0, aboard: false, bar: 0, swingA: 0, swingB: 0, gate: 0 }, eye, crowd, height);
    crowd.end(agents.length);
    this.air.step(dt, eye, height);
  }

  /** A burst of snow where two riders meet. */
  burst(x: number, z: number, vx: number, vz: number, strength: number): void {
    const y = this.terrain?.renderedHeight(x, z) ?? 0;
    for (let i = 0; i < 10; i++) this.air.puff(x, y, z, vx, vz, strength, i % 2 ? 1 : -1, 0.05);
  }

  /** Trade contact shading, bloom, then resolution, for frame rate when the GPU cannot hold 60 FPS. */
  adapt(frameMs: number): void {
    if (frameMs > 100 || this.vr) return; // a stall, not a trend
    this.slow = Math.max(0, this.slow + (frameMs > 18.5 ? 1 : -1.5));
    if (this.slow > 50 && this.pipeline.shadeOn) {
      this.pipeline.shadeOn = false;
      this.slow = 0;
    } else if (this.slow > 50 && this.pipeline.bloomOn) {
      this.pipeline.bloomOn = false;
      this.slow = 0;
    } else if (this.slow > 50 && this.pixelRatio > 0.7) {
      this.pixelRatio = Math.max(0.7, this.pixelRatio * 0.85);
      this.slow = 0;
      this.resize();
    }
  }
}
