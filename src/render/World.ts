import * as THREE from 'three';
import type { RiderControlFrame, Stance } from '../input/types.ts';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import type { BoardParams } from '../physics/boards.ts';
import type { SnowSource } from '../snow/SnowField.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import type { AgentView } from '../traffic/riders.ts';
import { SURFACES } from '../terrain/surface.ts';
import { createSky, shared } from './atmosphere.ts';
import { Avatar } from './Avatar.ts';
import { CameraRig } from './CameraRig.ts';
import { Sun } from './cascades.ts';
import { Crowd } from './Crowd.ts';
import { LiftScenery, type LiftView } from './LiftScenery.ts';
import { OpenTerrain } from './OpenTerrain.ts';
import { createSnowfall, Spray } from './particles.ts';
import { Pipeline } from './Pipeline.ts';
import { Props } from './props.ts';
import { SnowGrid } from './snowGrid.ts';
import { SnowTrack } from './SnowTrack.ts';
import { createBackdrop, TerrainMesh, type Ground } from './TerrainMesh.ts';
import type { VrSession } from '../xr/VrSession.ts';

const RAD = Math.PI / 180;

/** What the renderer needs from the rest of the resort. */
export interface ResortView {
  lift: LiftView;
  agents: readonly AgentView[];
  /** Seconds the drawn moment lies behind the last tick. */
  behind: number;
}

/** Owns the renderer and everything drawn for the current mountain. */
export class World {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig = new CameraRig();
  readonly avatar = new Avatar();
  props: Props | null = null;
  private lifts: LiftScenery | null = null;
  private readonly crowd = new Crowd();
  private terrain: Ground | null = null;
  private track: SnowTrack | null = null;
  private readonly spray = new Spray();
  /** Snow thrown up by everyone else. */
  private readonly thrown = new Spray();
  private readonly snowfall = createSnowfall();
  private readonly sun = new Sun();
  private readonly hemi = new THREE.HemisphereLight('#cfe2fa', '#c9d8ea', 1);
  private readonly fog = new THREE.FogExp2('#ffffff', 0.0001);
  private readonly sky = createSky();
  private readonly pipeline: Pipeline;
  private readonly pmrem: THREE.PMREMGenerator;
  /** One small reflection map per course, reused when the rider comes back to it. */
  private readonly skies = new Map<string, THREE.Texture>();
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

  constructor(canvas: HTMLCanvasElement, field: SnowSource) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.grid = new SnowGrid(field, this.renderer);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.86;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false;
    this.pipeline = new Pipeline(this.renderer, this.scene, this.rig.camera);
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.fog = this.fog;
    this.sun.addTo(this.scene);
    this.scene.add(this.sky, this.hemi, this.avatar.root, this.crowd.group, this.spray.points, this.thrown.points, this.snowfall);
    window.addEventListener('resize', () => this.resize());
    // three.js re-uploads everything else after the GPU resets, but rendered reflections must be redrawn.
    canvas.addEventListener('webglcontextrestored', () => {
      this.skies.clear();
      this.props?.forest.capture(this.renderer);
      if (this.courseId) this.reflectSky(this.courseId);
    });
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
    this.pipeline.resize(w, h, this.pixelRatio);
    this.rig.camera.aspect = w / h;
    // Centre the scene in the space beside the menu panel.
    if (this.panelWidth > 0 && w - this.panelWidth > 200) this.rig.camera.setViewOffset(w, h, -this.panelWidth / 2, 0, w, h);
    else this.rig.camera.clearViewOffset();
    this.rig.camera.updateProjectionMatrix();
    const scale = (h * this.pixelRatio) / (2 * Math.tan((this.rig.camera.fov * RAD) / 2));
    this.grains(scale);
  }

  /** Pixels a one metre wide snowflake covers one metre away. */
  private grains(scale: number): void {
    for (const p of [this.spray, this.thrown]) p.material.uniforms.uScale.value = scale;
    (this.snowfall.material as THREE.ShaderMaterial).uniforms.uScale.value = scale;
  }

  private thin(): void {
    const on = !!this.vr;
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
    this.sun.wide = !vr;
    this.crowd.stereo = !!vr;
    shared.uLite.value = vr ? 1 : 0;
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
    const l = m.course.lighting;
    this.fog.color.set(l.fog);
    this.fog.density = l.fogDensity;
    this.sky.material.uniforms.uTop.value.set(l.skyTop);
    this.sky.material.uniforms.uHorizon.value.set(l.skyHorizon);
    this.sky.material.uniforms.uGlow.value = l.snowfall ? 0 : 1;
    this.sky.material.uniforms.uOvercast.value = l.snowfall ? 1 : 0;
    shared.uClear.value = l.snowfall ? 0 : 1;
    shared.uHaze.value.set(l.snowfall ? l.fog : l.sunColor);
    shared.uHazeBase.value = m.network ? Math.min(...m.network.pieces.map((p) => m.field.getHeightAt(m.spline.xs[p.hi], m.spline.zs[p.hi]))) : m.field.getHeightAt(m.spline.xs[m.spline.count - 1], m.spline.zs[m.spline.count - 1]);
    this.sun.set(l.sunColor, l.sunIntensity * (l.snowfall ? 0.92 : 1.3));
    this.hemi.intensity = l.ambient * (l.snowfall ? 0.5 : 0.2);
    // Under cloud the light is neutral; under clear sky it is blue from above.
    this.hemi.color.set(l.snowfall ? '#e9ecee' : '#cfe2fa');
    this.hemi.groundColor.set(l.snowfall ? '#dde1e6' : '#c9d8ea');
    const az = l.sunAzimuth * RAD;
    const el = l.sunElevation * RAD;
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    this.snowfall.visible = l.snowfall > 0;

    this.terrain = new (m.network ? OpenTerrain : TerrainMesh)(m, this.grid.uniforms, this.renderer);
    this.grid.uniforms.uIce.value = SURFACES[m.course.surface].ice;
    this.backdrop = createBackdrop(m);
    this.props = new Props(m, this.renderer, this.sunDir);
    this.lifts = new LiftScenery(m);
    this.track = new SnowTrack((x, z) => this.terrain!.renderedHeight(x, z), this.fog, this.grid.uniforms);
    this.scene.add(this.terrain.group, this.backdrop, this.props.group, this.lifts.group, this.track.mesh);
    if (this.vr) this.thin();
    this.terrain.setShade(this.props.shade);
    // The sky is the same over all runs of a resort.
    this.courseId = m.area?.slug ?? m.course.id;
    this.reflectSky(this.courseId);
    this.pipeline.compile(this.scene, this.rig.camera);
  }

  /** Helmet, goggles and board reflect the current sky. */
  private reflectSky(id: string): void {
    const known = this.skies.get(id);
    if (known) return this.mirror(known);
    const scene = new THREE.Scene();
    this.sky.position.set(0, 0, 0);
    scene.add(this.sky);
    this.sky.material.uniforms.uPhoto.value = 1;
    const { texture } = this.pmrem.fromScene(scene, 0.02, 1, 30000);
    this.scene.add(this.sky);
    this.sky.material.uniforms.uPhoto.value = 0;
    this.skies.set(id, texture);
    this.mirror(texture);
  }

  private mirror(sky: THREE.Texture): void {
    this.avatar.setEnvironment(sky);
    // Everything outdoors is lit by the sky it stands under: blue from above, snow-white from below.
    this.scene.environment = sky;
    this.scene.environmentIntensity = this.sky.material.uniforms.uOvercast.value ? 0.55 : 0.5;
  }

  setBoard(b: BoardParams): void { this.avatar.setBoard(b); }

  resetRun(): void {
    this.avatar.reset();
    this.terrain?.resurface();
    this.track?.reset();
    this.spray.reset();
    this.thrown.reset();
    this.rig.cut();
    this.sun.refresh();
  }

  /** Record the track at physics rate so fast skids stay smooth. */
  trackStep(s: RiderState, edgeLength: number, stance: Stance): void {
    this.track?.update(s, edgeLength, stance === 'regular' ? 1 : -1);
  }

  render(s: RiderState, c: RiderControlFrame, stance: Stance, waistFold: number, dt: number, resort: ResortView | null = null): void {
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
      const eye = this.renderer.xr.getCamera().cameras[0];
      this.grains(eye?.viewport ? (eye.viewport.w * eye.projectionMatrix.elements[5]) / 2 : 900);
    } else { this.rig.eyes.front.copy(this.avatar.facing); this.avatar.holdHands([null, null], dt); this.rig.update(s, this.pos, this.eye, height, dt, first); }
    this.rig.camera.getWorldPosition(this.seen);
    this.avatar.setFirstPerson(first);
    this.spray.update(s, dt, SURFACES[s.surface].depth);
    this.props?.update(this.time, this.seen);
    this.people(resort, height, dt);
    this.sky.position.copy(this.seen);
    shared.uTime.value = this.time;
    this.sun.follow(this.pos, this.ahead, this.sunDir);
    if (this.snowfall.visible) {
      const u = (this.snowfall.material as THREE.ShaderMaterial).uniforms;
      u.uTime.value = this.time;
      u.uCam.value.copy(this.seen);
    }
    this.grid.sync(this.renderer, s.x, s.z);
    this.renderer.info.reset();
    // Post-processing works on one flat picture. A headset is drawn straight to its two eyes.
    if (vr) this.renderer.render(this.scene, this.rig.camera); else this.pipeline.render();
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
        this.thrown.puff(x, y + a.lift, z, a.vx, a.vz, a.act === 'tumble' && a.t < 0.5 ? 2.2 : thrown, a.id % 2 ? 1 : -1, a.lift > 0.05 ? 0 : dt);
      }
    }
    this.lifts?.update(resort?.lift ?? { time: 600 + this.time, seed: 1, leg: -1, chair: 0, aboard: false, bar: 0, swingA: 0, swingB: 0, gate: 0 }, eye, crowd, height);
    crowd.end(agents.length);
    this.thrown.advance(dt);
  }

  /** A burst of snow where two riders meet. */
  burst(x: number, z: number, vx: number, vz: number, strength: number): void {
    const y = this.terrain?.renderedHeight(x, z) ?? 0;
    for (let i = 0; i < 10; i++) this.thrown.puff(x, y, z, vx, vz, strength, i % 2 ? 1 : -1, 0.05);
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
