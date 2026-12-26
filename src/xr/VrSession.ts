import * as THREE from 'three';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import { Idle } from '../render/armIk.ts';
import type { HandAt } from '../render/Avatar.ts';
import type { Stance } from '../input/types.ts';
import type { FirstPersonRig } from '../render/FirstPersonRig.ts';
import type { Pulse } from './haptics.ts';
import { neckOf, type P, type PicoInputController, type XrHand, type XrSample } from './PicoInputController.ts';
import { AlpineWatch, VisorBar, VrMenu, type Readings } from './panels.ts';

export type Vignette = 'off' | 'low' | 'medium' | 'strong';
export interface VrSettings {
  control: 'body' | 'controller';
  vignette: Vignette;
  /** `smooth` turns the world with the board, `free` leaves turning to the rider's own head. */
  yaw: 'smooth' | 'free';
  /** Resolution per eye, 0.75..1. */
  scale: number;
  visor: boolean;
}
export const VR_DEFAULTS: VrSettings = { control: 'body', vignette: 'medium', yaw: 'smooth', scale: 0.9, visor: false };
export const SCALES = [0.75, 0.8, 0.85, 0.9, 0.95, 1];
const SHADE: Record<Vignette, number> = { off: 0, low: 0.35, medium: 0.65, strong: 1 };
const FOVEATION = 0.85;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const follow = (tau: number, dt: number) => 1 - Math.exp(-dt / tau);

/** Whether this browser can show the app in a headset. Browsers hide WebXR from pages not served over HTTPS. */
export async function vrSupport(): Promise<'ready' | 'insecure' | 'none'> {
  if (!window.isSecureContext) return 'insecure';
  try { return (await navigator.xr?.isSessionSupported('immersive-vr')) ? 'ready' : 'none'; } catch { return 'none'; }
}

/** Yaw, pitch and roll of a headset or pointer. Yaw runs clockwise from -z, roll positive to the right. */
export function anglesOf(q: { x: number; y: number; z: number; w: number }): { yaw: number; pitch: number; roll: number } {
  const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w), 'YXZ');
  return { yaw: -e.y, pitch: e.x, roll: -e.z };
}

/** How dark the edges of the view get: with turning and speed, and most of all in a fall. */
export function vignetteFor(s: Pick<RiderState, 'speed' | 'yawRate' | 'fall'>, setting: Vignette): number {
  if (setting === 'off') return 0;
  if (s.fall) return Math.max(0.75, SHADE[setting]);
  return SHADE[setting] * Math.min(1, Math.max(0, s.speed - 5) / 22 + Math.min(0.6, Math.abs(s.yawRate) * 0.45));
}

/**
 * A visit through a headset. The floor the wearer stands on (`rig`) is moved and turned about the vertical
 * only; it is never tilted, whatever the slope, the turn or a fall does.
 */
/** How far the watch sits round the wrist toward the eyes. */
const WATCH_TILT = (20 * Math.PI) / 180;

export class VrSession {
  readonly rig = new THREE.Group();
  readonly watch = new AlpineWatch();
  readonly visor = new VisorBar();
  readonly menu = new VrMenu();
  session: XRSession | null = null;
  /** Row chosen with the pointer; `onSelect` when the trigger was pulled at nothing in particular. */
  onPick: ((id: string) => void) | null = null;
  onSelect: (() => void) | null = null;
  onButton: ((b: 'reset' | 'menu' | 'skip') => void) | null = null;
  onEnd: (() => void) | null = null;
  onRecenter: (() => void) | null = null;
  onHidden: (() => void) | null = null;
  /** Frames a second, and milliseconds of work in each. */
  readonly meter = { fps: 72, ms: 0, target: 72 };
  last: XrSample | null = null;

  private readonly grips = { left: new THREE.Group(), right: new THREE.Group() };
  private readonly rays: Record<'left' | 'right', THREE.Mesh>;
  private readonly dot: THREE.Mesh;
  private readonly shade: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly held = { reset: 0, menu: false, skip: false };
  private readonly caster = new THREE.Raycaster();
  private heading = 0;
  private fixed: number | null = null;
  private readonly at = new THREE.Vector3();
  /** Slow part of the wearer's own head movement, already shown by the rider's lean and crouch. */
  private readonly own = new THREE.Vector3();
  private fresh = true;
  private dark = 0;
  /** The menu opened before the headset had said where it is. */
  private unplaced = false;
  private pointing: 'left' | 'right' = 'right';

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly camera: THREE.PerspectiveCamera, private readonly input: PicoInputController, readonly settings: VrSettings) {
    const beam = () => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.0015, 0.0025, 1, 6, 1, true).rotateX(-Math.PI / 2).translate(0, 0, -0.5), new THREE.MeshBasicMaterial({ color: '#bfeed3', transparent: true, opacity: 0.75, toneMapped: false, fog: false, depthTest: false }));
      m.renderOrder = 21; m.visible = false; m.frustumCulled = false; return m;
    };
    this.rays = { left: beam(), right: beam() };
    this.dot = new THREE.Mesh(new THREE.SphereGeometry(0.011, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false, fog: false, depthTest: false }));
    this.dot.renderOrder = 22; this.dot.visible = false;
    this.shade = new THREE.Mesh(new THREE.SphereGeometry(0.5, 32, 24), new THREE.ShaderMaterial({
      side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, uniforms: { uDark: { value: 0 } },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      // Measured by angle from straight ahead, so both eyes agree on where it is.
      fragmentShader: 'uniform float uDark; varying vec3 vP; void main(){ float a = degrees(acos(clamp(-normalize(vP).z, -1.0, 1.0))); float r = mix(62.0, 24.0, uDark); gl_FragColor = vec4(0.0, 0.0, 0.0, smoothstep(r, r + 16.0, a) * min(1.0, uDark * 2.5)); }',
    }));
    this.shade.renderOrder = 18; this.shade.frustumCulled = false; this.shade.visible = false;
    this.rig.add(this.watch.mesh, this.grips.left, this.grips.right, this.rays.left, this.rays.right, this.dot, this.menu.mesh);
    this.visor.mesh.visible = false;
  }

  get presenting(): boolean { return this.session !== null; }

  /** Must be called straight from a click: browsers insist on it. */
  async enter(): Promise<void> {
    const xr = navigator.xr;
    if (!xr) throw new Error('This browser has no WebXR');
    const { renderer } = this;
    // Hands and body trackers are a bonus. Without them everything works from the controllers.
    const session = await xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking', 'body-tracking', 'bounded-floor'] });
    try {
      renderer.xr.enabled = true;
      renderer.xr.setReferenceSpaceType('local-floor');
      renderer.xr.setFoveation(FOVEATION);
      renderer.xr.setFramebufferScaleFactor(this.settings.scale);
      // The page's own canvas needs no smoothing, as it goes through post-processing; the headset does.
      // three.js copies the setting from the canvas, so answer that one question differently while it asks.
      const gl = renderer.getContext();
      const asked = gl.getContextAttributes.bind(gl);
      gl.getContextAttributes = () => { const a = asked(); return a && { ...a, antialias: true }; };
      try { await renderer.xr.setSession(session); } finally { gl.getContextAttributes = asked; }
    } catch (err) {
      renderer.xr.enabled = false;
      await session.end().catch(() => {});
      throw err;
    }
    this.session = session;
    this.meter.target = Math.round(session.frameRate ?? 72);
    this.camera.clearViewOffset();
    this.camera.near = 0.06;
    this.rig.add(this.camera);
    this.camera.add(this.visor.mesh, this.shade);
    this.fresh = true; this.fixed = null;
    session.addEventListener('end', () => this.left());
    session.addEventListener('visibilitychange', () => { if (session.visibilityState !== 'visible') this.onHidden?.(); });
    session.addEventListener('frameratechange', () => { this.meter.target = Math.round(session.frameRate ?? 72); });
    // Trigger on a controller, or a pinch with a tracked hand.
    session.addEventListener('select', (e) => {
      if (e.inputSource.handedness !== 'none') this.pointing = e.inputSource.handedness;
      this.pick();
    });
    renderer.xr.getReferenceSpace()?.addEventListener('reset', () => { this.fresh = true; this.onRecenter?.(); });
  }

  exit(): void { void this.session?.end().catch(() => {}); }

  private left(): void {
    this.session = null;
    this.last = null;
    this.menu.hide();
    this.camera.remove(this.visor.mesh, this.shade);
    this.rig.remove(this.camera);
    this.camera.near = 0.12;
    this.renderer.xr.enabled = false;
    this.onEnd?.();
  }

  // --- Reading the devices ---

  /** Read head, hands and buttons for this frame and pass them to the input controller. */
  sample(frame: XRFrame, now: number, dt: number): void {
    const space = this.renderer.xr.getReferenceSpace();
    const view = space && frame.getViewerPose(space);
    if (!space || !view) return;
    const { position: p, orientation: o } = view.transform;
    const hand = (which: 'left' | 'right'): XrHand | null => {
      const source = [...frame.session.inputSources].find((i) => i.handedness === which);
      const grip = source && (source.gripSpace ? frame.getPose(source.gripSpace, space) : source.hand ? frame.getJointPose?.(source.hand.get('wrist')!, space) : null);
      const g = this.grips[which];
      g.visible = !!grip;
      this.rays[which].visible = false;
      if (!source || !grip) return null;
      const at = grip.transform.position; const turn = grip.transform.orientation;
      g.position.set(at.x, at.y, at.z); g.quaternion.set(turn.x, turn.y, turn.z, turn.w);
      const aim = frame.getPose(source.targetRaySpace, space)?.transform ?? grip.transform;
      this.rays[which].position.set(aim.position.x, aim.position.y, aim.position.z);
      this.rays[which].quaternion.set(aim.orientation.x, aim.orientation.y, aim.orientation.z, aim.orientation.w);
      const d = new THREE.Vector3(0, 0, -1).applyQuaternion(this.rays[which].quaternion);
      const pad = source.gamepad;
      const b = (i: number) => pad?.buttons[i]?.value ?? 0;
      // Standard XR layout: trigger, squeeze, touchpad, stick, then A/X and B/Y. Sticks are axes 2 and 3.
      const stick = (i: number) => (pad && pad.axes.length >= 4 ? pad.axes[i + 2] : pad?.axes[i]) ?? 0;
      return { pos: { x: at.x, y: at.y, z: at.z }, aim: { x: aim.position.x, y: aim.position.y, z: aim.position.z }, dir: { x: d.x, y: d.y, z: d.z }, stickX: stick(0), stickY: stick(1), trigger: b(0), grip: b(1), lower: b(4), upper: b(5) };
    };
    const left = hand('left'); const right = hand('right');
    const s: XrSample = { t: now, head: { x: p.x, y: p.y, z: p.z, ...anglesOf(o) }, left, right, hips: this.hips(frame, space) };
    this.last = s;
    if (!left && right) this.pointing = 'right'; else if (left && !right) this.pointing = 'left';
    // The camera is needed before three.js places it, to choose what is drawn in detail.
    this.camera.position.set(p.x, p.y, p.z); this.camera.quaternion.set(o.x, o.y, o.z, o.w);
    this.input.feed(s);
    this.buttons(left, right, dt);
  }

  /** Waist from body trackers, where the browser offers the Body Tracking module; null everywhere else. */
  private hips(frame: XRFrame, space: XRReferenceSpace): P | null {
    try {
      const body = (frame as unknown as { body?: Map<string, XRSpace> }).body;
      const joint = body?.get('hips');
      const at = joint && frame.getPose(joint, space)?.transform.position;
      return at ? { x: at.x, y: at.y, z: at.z } : null;
    } catch { return null; }
  }

  private buttons(l: XrHand | null, r: XrHand | null, dt: number): void {
    const { held } = this;
    // A moment's hold for the reset, so that brushing the button does not end a run.
    const reset = (r?.upper ?? 0) > 0.5;
    if (reset && held.reset >= 0) { held.reset += dt; if (held.reset > 0.5) { held.reset = -1; this.onButton?.('reset'); } } else if (!reset) held.reset = 0;
    const menu = (l?.upper ?? 0) > 0.5;
    if (menu && !held.menu) this.onButton?.('menu');
    held.menu = menu;
    const skip = (l?.lower ?? 0) > 0.5;
    if (skip && !held.skip) this.onButton?.('skip');
    held.skip = skip;
  }

  buzz(p: Pulse | null): void {
    if (!p || !this.session) return;
    for (const s of this.session.inputSources) {
      const motor = s.gamepad?.hapticActuators?.[0] as { pulse?(intensity: number, ms: number): Promise<unknown> } | undefined;
      motor?.pulse?.(Math.min(1, p.intensity), p.ms)?.catch?.(() => {});
    }
  }

  // --- Moving the wearer ---

  cut(): void { this.fresh = true; }

  /** Carry the wearer along with the rider. Only ever moves and turns the floor, never tilts it. */
  place(eyes: FirstPersonRig, s: RiderState, dt: number): void {
    const { neutral } = this.input;
    const head = this.last?.head;
    const { settings, rig } = this;
    const snap = this.fresh;
    this.fresh = false;
    if (this.fixed === null || snap) this.fixed = eyes.yaw;
    const want = settings.yaw === 'free' ? this.fixed : eyes.yaw;
    if (snap) this.heading = want;
    // Turning stops altogether during a fall, and is never quicker than a slow look round.
    else if (!s.fall) this.heading = wrap(this.heading + Math.max(-1.6 * dt, Math.min(1.6 * dt, wrap(want - this.heading) * follow(0.35, dt))));
    const turn = this.heading - (neutral?.yaw ?? 0);
    rig.rotation.set(0, -turn, 0);

    const neck = head ? neckOf(head) : { x: 0, y: 1.5, z: 0 };
    const still = neutral?.neck ?? neck;
    // Quick movements of the head always show one to one. Leaning and crouching to steer also moves the rider,
    // so once that has happened the wearer's own share is let go, or it would count twice.
    const share = settings.control === 'body' && neutral && !s.fall ? 1 : 0;
    if (snap) this.own.set(neck.x, neck.y, neck.z);
    this.own.lerp(this.at.set(still.x + (neck.x - still.x) * share, still.y + (neck.y - still.y) * share, still.z + (neck.z - still.z) * share), snap && !share ? 1 : follow(0.5, dt));
    const c = Math.cos(turn); const n = Math.sin(turn);
    rig.position.set(eyes.eye.x - (this.own.x * c - this.own.z * n), eyes.eye.y - this.own.y, eyes.eye.z - (this.own.x * n + this.own.z * c));
    rig.updateMatrixWorld(true);

    this.dark += (vignetteFor(s, settings.vignette) - this.dark) * follow(s.fall ? 0.12 : 0.3, dt);
    this.shade.material.uniforms.uDark.value = this.dark;
    this.shade.visible = this.dark > 0.02;
  }

  private readonly idle = { left: new Idle(), right: new Idle() };

  /** Lead and trail hand in the world. Null when not tracked or lying on a table. */
  hands(stance: Stance, dt: number): [HandAt | null, HandAt | null] {
    const one = (which: 'left' | 'right'): HandAt | null => {
      const h = this.last?.[which];
      if (!h || this.idle[which].step(h.pos, dt)) return null;
      const g = this.grips[which];
      return { at: this.rig.localToWorld(new THREE.Vector3(h.pos.x, h.pos.y, h.pos.z)), turn: this.rig.getWorldQuaternion(new THREE.Quaternion()).multiply(g.quaternion) };
    };
    return stance === 'regular' ? [one('left'), one('right')] : [one('right'), one('left')];
  }

  /**
   * Strap the watch to the drawn cuff. It sits up to 20 degrees round toward the wearer's eyes, and its figures turn
   * a quarter to stay upright when the forearm lies across the body.
   */
  wear(w: { at: THREE.Vector3; along: THREE.Vector3; out: THREE.Vector3 }): void {
    const turn = this.rig.getWorldQuaternion(new THREE.Quaternion());
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).applyQuaternion(turn);
    const lying = w.along.dot(right);
    this.across = Math.abs(lying) > (this.across ? 0.6 : 0.8) ? Math.sign(lying) : 0;
    const eye = this.rig.localToWorld(this.camera.position.clone()).sub(w.at);
    eye.addScaledVector(w.along, -eye.dot(w.along)).normalize();
    const round = Math.atan2(w.out.clone().cross(eye).dot(w.along), w.out.dot(eye));
    const out = w.out.clone().applyAxisAngle(w.along, Math.max(-WATCH_TILT, Math.min(WATCH_TILT, round)));
    const m = this.watch.mesh;
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(w.along.clone().cross(out), w.along, out)).premultiply(turn.invert());
    m.position.copy(this.rig.worldToLocal(w.at.clone()));
    this.watch.quarter = this.across;
  }
  private across = 0;

  // --- Panels ---

  readouts(r: Readings, now: number, notice: string | null): void {
    r.fps = this.meter.fps; r.ms = this.meter.ms; r.target = this.meter.target;
    this.watch.show(r, now);
    // Notices are shown even to those who ride without the bar.
    const on = !this.menu.open && (this.settings.visor || notice !== null);
    this.visor.mesh.visible = on;
    if (on) this.visor.show(r, now, notice);
    this.placeMenu();
    this.point();
    this.menu.paint(now);
  }

  /** Put the menu in front of wherever the wearer looks now. */
  openMenu(...what: Parameters<VrMenu['show']>): void {
    if (!this.menu.open) this.unplaced = true;
    this.menu.show(...what);
    this.placeMenu();
  }

  private placeMenu(): void {
    const h = this.last?.head;
    if (!this.unplaced || !h) return;
    this.unplaced = false;
    this.menu.mesh.position.set(h.x, h.y - 0.12, h.z);
    this.menu.mesh.rotation.y = -h.yaw;
  }

  private point(): void {
    const { menu, dot } = this;
    const h = this.last?.[this.pointing];
    dot.visible = false;
    menu.over = -1;
    if (!menu.open || !h) return;
    this.rig.updateMatrixWorld(true);
    const from = new THREE.Vector3(h.aim.x, h.aim.y, h.aim.z).applyMatrix4(this.rig.matrixWorld);
    this.caster.set(from, new THREE.Vector3(h.dir.x, h.dir.y, h.dir.z).transformDirection(this.rig.matrixWorld));
    const hit = this.caster.intersectObject(menu.mesh, false)[0];
    const ray = this.rays[this.pointing];
    ray.visible = true;
    ray.scale.z = hit?.distance ?? 1.4;
    if (!hit?.uv) return;
    dot.visible = true;
    dot.position.copy(this.rig.worldToLocal(hit.point.clone()));
    menu.over = menu.rowAt(hit.uv.x, hit.uv.y);
  }

  private pick(): void {
    this.point();
    const row = this.menu.open ? this.menu.rows[this.menu.over] : undefined;
    if (row) this.onPick?.(row.id); else this.onSelect?.();
  }

  dispose(): void {
    for (const s of [this.watch, this.visor, this.menu]) s.dispose();
    for (const m of [this.rays.left, this.rays.right, this.dot, this.shade]) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
  }
}
