import '@fontsource/barlow-semi-condensed/400.css';
import '@fontsource/barlow-semi-condensed/600.css';
import '@fontsource/barlow-semi-condensed/700.css';
import './ui/style.css';
import { EdgeSynth } from './audio/EdgeSynth.ts';
import { ResortSynth } from './audio/ResortSynth.ts';
import type { EngineKind, Player, SimEngine } from './engine/SimEngine.ts';
import { loadModule, WasmCore } from './engine/WasmCore.ts';
import { WasmSim } from './engine/WasmSim.ts';
import { DemoRider } from './drills/DemoRider.ts';
import { createDrill, DRILLS, type Drill } from './drills/drills.ts';
import { TelemetryRecorder, type RunReport } from './drills/Telemetry.ts';
import { GSI_ATTRIBUTION } from './geo/gsi.ts';
import type { Calibration } from './input/biomechanics.ts';
import { KeyboardController } from './input/KeyboardController.ts';
import { neutralFrame, type InputController, type RiderControlFrame } from './input/types.ts';
import { WebcamController } from './input/WebcamController.ts';
import { boardParams, type BoardParams } from './physics/boards.ts';
import { DEFAULT_BOARD, ONE_FOOT_EDGE, PHYSICS_DT, type FallKind, type RiderState } from './physics/CarvingPhysics.ts';
import { FAILURE_TEXT } from './physics/failures.ts';
import { ReplayLog } from './physics/ReplayLog.ts';
import { REPLAY_RATES } from './physics/ReplayPlayer.ts';
import { CAMERA_LABEL } from './render/CameraRig.ts';
import type { LiftView } from './render/LiftScenery.ts';
import { MAX_AGENTS } from './render/Crowd.ts';
import { World } from './render/World.ts';
import { loopPrompt, type UnloadGrade } from './resort/ResortLoopState.ts';
import { DENSITY } from './traffic/Traffic.ts';
import { ResortSim, type SimOptions } from './resort/ResortSim.ts';
import { SnowField, type Rect, type SnowSource } from './snow/SnowField.ts';
import { CONDITIONS, type SlopeCondition } from './terrain/micro.ts';
import { COURSES, type Course } from './terrain/courses.ts';
import { importTerrain } from './terrain/import.ts';
import { loadBaked } from './terrain/load.ts';
import { Mountain, type BakedTerrain } from './terrain/Mountain.ts';
import { CalibrationWizard } from './ui/CalibrationWizard.ts';
import { h } from './ui/dom.ts';
import { Hud, type Cue, type LiftPanel } from './ui/Hud.ts';
import { ReplayBar } from './ui/ReplayBar.ts';
import { askPngScale, renderMenu, renderPause, renderReport, type Settings, type VrSupport } from './ui/screens.ts';
import { drawPose } from './ui/WebcamPip.ts';
import { Haptics } from './xr/haptics.ts';
import type { Readings } from './xr/panels.ts';
import { PicoInputController } from './xr/PicoInputController.ts';
import { change, reportLines, samePlan, settingRows, stanceLines, type Plan } from './xr/screens.ts';
import { VR_DEFAULTS, VrSession, vrSupport } from './xr/VrSession.ts';

type Mode = 'menu' | 'countdown' | 'running' | 'paused' | 'report' | 'replay' | 'busy';
const STORE = 'carving-trainer';
const query = new URLSearchParams(location.search);

/** `?engine=ts` or `?engine=wasm` picks the simulation for this visit. */
const FORCED: { engine?: EngineKind } = query.get('engine') === 'ts' ? { engine: 'ts' } : query.get('engine') === 'wasm' ? { engine: 'wasm' } : {};
/** `?slope=fresh|chop|mogul|storm` picks the snow for this visit. */
const SLOPE: { slope?: SlopeCondition } = CONDITIONS.some((c) => c.id === query.get('slope')) ? { slope: query.get('slope') as SlopeCondition } : {};

function storedEngine(): EngineKind {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '{}').engine === 'ts' ? 'ts' : 'wasm'; } catch { return 'wasm'; }
}

function loadSettings(): Settings {
  const defaults: Settings = { course: COURSES[0].id, drill: 'free', garlandEdge: 'heel', stance: 'regular', board: 'carve', roll: true, flow: 'loop', traffic: true, crowd: 'normal', slope: 'chop', engine: 'wasm', vr: { ...VR_DEFAULTS } };
  try {
    const saved: Settings = { ...defaults, ...JSON.parse(localStorage.getItem(STORE) ?? '{}'), ...FORCED, ...SLOPE };
    if (!(saved.crowd in DENSITY)) saved.crowd = 'normal';
    saved.vr = { ...defaults.vr, ...saved.vr };
    return saved;
  } catch {
    return defaults;
  }
}

/** Everything the renderer reads that moves between ticks. */
const BLEND = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'fx', 'fy', 'fz', 'rx', 'ry', 'rz', 'nx', 'ny', 'nz', 'hop', 'compression', 'yawRate', 'edgeAngle', 'inclination', 'angulation', 'lateralAccel', 'gForce', 'normalLoad', 'gEff', 'kneeFlex', 'foreAft', 'balance', 'air', 'act'] as const;

const FALL_TEXT: Record<FallKind, string> = {
  'edge-catch': 'Edge catch! Flatten the board before switching',
  heel: 'Sat down. Too much heel for that speed',
  toe: 'Tipped over your toes',
  nose: 'Buried the nose',
  step: 'You lost your footing. Lean less',
  crash: 'Collision! Hold on until you stop',
};

const GRADE_TOAST: Record<UnloadGrade, string> = { clean: 'Clean unload', shaky: 'Off the ramp, but on edge. Flatter next time', stumble: 'Stumbled on the ramp' };
/** Simulated ticks per tick while fast-forwarding up the lift. */
const FAST = 8;
/** One finished trip down, kept so it can be looked at from the lift. */
interface Lap { report: RunReport; log: ReplayLog | null }

/** Whichever engine's snow is being ridden, for the renderer to hold on to. */
class LiveSnow implements SnowSource {
  source: SnowSource = new SnowField();
  get data(): Float32Array { return this.source.data; }
  takeDirty(): Rect[] { return this.source.takeDirty(); }
}

class App {
  private readonly ui = document.querySelector<HTMLDivElement>('#ui')!;
  /** Snow of the TypeScript engine. */
  private readonly field = new SnowField();
  private readonly snow = new LiveSnow();
  private module: WebAssembly.Module | null = null;
  /** The current mountain in WebAssembly memory. */
  private core: WasmCore | null = null;
  private readonly world = new World(document.querySelector<HTMLCanvasElement>('#view')!, this.snow);
  private readonly audio = new EdgeSynth();
  private readonly resortAudio = new ResortSynth(this.audio);
  private readonly hud = new Hud(this.ui, { fast: () => this.fastForward(), skip: () => this.skipLift(), report: () => this.lapReport() });
  private readonly menuEl = h('div.menu');
  private readonly overlay = h('div.overlay', { hidden: true });
  private readonly pip = h('canvas.pip', { width: 520, height: 390, hidden: true });
  private readonly count = h('div.countdown', { hidden: true });
  private readonly bar = new ReplayBar();
  private readonly settings = loadSettings();
  private readonly courses: Course[] = [...COURSES];
  private readonly imported = new Map<string, BakedTerrain>();
  private readonly keyboard = new KeyboardController();
  private webcam: WebcamController | null = null;
  private calibration: Calibration | null = null;
  private input: InputController = this.keyboard;

  /** The rider's own choice, kept apart from one forced by the address or by a failure. */
  private engineChoice: EngineKind = storedEngine();

  private mode: Mode = 'menu';
  private mountain: Mountain | null = null;
  private sim: SimEngine | null = null;
  /** Where a run in the full loop starts: from the corral, or straight at the top. */
  private begin: 'corral' | 'top' = 'corral';
  private fast = false;
  /** Ticks between the two states being blended. */
  private stride = 1;
  private skip = false;
  private lap: Lap | null = null;
  /** The live resort, set aside while an earlier lap is replayed. */
  private aside: unknown = null;
  private readonly gaze = { yaw: 0, pitch: -0.12 };
  private dragging = false;
  private demo: DemoRider | null = null;
  private drill: Drill = createDrill('free', null as never, 'heel', 1);
  private telemetry = new TelemetryRecorder();
  private control: RiderControlFrame = neutralFrame();
  private readonly view = {} as RiderState;
  private readonly prev = Object.fromEntries(BLEND.map((k) => [k, 0])) as Record<(typeof BLEND)[number], number>;
  private log: ReplayLog | null = null;
  private player: Player | null = null;
  private seekTo: number | null = null;
  private acc = 0;
  private last = 0;
  private countdown = 0;
  private status = '';
  private loadToken = 0;
  private goodCue: { text: string; until: number } | null = null;
  private stoppedFor = 0;
  private waistBreak = false;
  private shown: Lap | null = null;
  private carryOn = false;
  private bankedFor = 0;
  private eyesDownFor = 0;

  private support: VrSupport = 'asking';
  private vr: VrSession | null = null;
  private readonly pico = new PicoInputController();
  private readonly haptics = new Haptics();
  /** Changes made in the headset's menu, waiting for the next run. */
  private plan: Plan = { course: '', slope: 'chop', crowd: 'normal' };
  /** Taking the neutral stance: seconds left of holding still, or null while waiting for the trigger. */
  private stance: { left: number | null; note: string | null; resume: boolean } | null = null;
  private notice: { text: string; until: number } | null = null;
  private readonly readings: Readings = { speed: 0, pitch: 0, elevation: 0, edge: 0, natural: null, purity: null, cue: null, fps: 72, target: 72, ms: 0 };

  constructor() {
    this.ui.append(this.pip, this.count, this.menuEl, this.overlay, this.bar.root, h('div.in-run-credit', {}, `${GSI_ATTRIBUTION} · © OpenStreetMap`));
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('blur', () => { if (this.mode === 'running' && this.input === this.keyboard && !query.has('demo')) this.pause(); });
    this.setupDrop();
    this.world.rig.rollStrength = this.settings.roll ? 0.42 : 0;
    this.setupGaze();
    this.showMenu();
    void this.selectCourse(this.settings.course);
    void vrSupport().then((v) => { this.support = v; this.menu(); });
    // The renderer's own loop, because a headset runs at its own pace. Physics keeps its 120 Hz either way.
    this.last = performance.now();
    this.world.renderer.setAnimationLoop(this.frame);
  }

  // --- Terrain ---

  private async selectCourse(id: string): Promise<void> {
    const course = this.courses.find((c) => c.id === id) ?? this.courses[0];
    const token = ++this.loadToken;
    this.settings.course = course.id;
    this.save();
    this.mountain = this.sim = this.core = null;
    this.menu();
    try {
      const baked = this.imported.get(course.id) ?? (await loadBaked(course.region));
      await new Promise((r) => setTimeout(r, 30)); // let the menu paint before the heavy work
      if (token !== this.loadToken) return;
      const mountain = Mountain.create(course, baked);
      this.world.load(mountain);
      this.mountain = mountain;
      await this.prepareEngine();
      if (token !== this.loadToken) return;
      this.hud.setBadge(mountain.procedural ? 'Procedural Fallback — run npm run fetch-dem for GSI 5m LiDAR' : '');
      this.startDemo();
    } catch (err) {
      console.error(err);
      this.status = `This slope could not be loaded: ${(err as Error).message}`;
    }
    this.menu();
  }

  /** Put the mountain into WebAssembly memory. If that fails the TypeScript engine carries on alone. */
  private async prepareEngine(): Promise<void> {
    if (this.settings.engine !== 'wasm' || this.core) return;
    const { mountain } = this;
    try {
      this.module ??= await loadModule(`${import.meta.env.BASE_URL}wasm/carve_sim.wasm`);
      if (this.mountain === mountain && mountain) this.core = new WasmCore(this.module, mountain);
    } catch (err) {
      console.error(err);
      this.settings.engine = 'ts';
      this.status = 'The WebAssembly simulation could not start, so the TypeScript one is running instead.';
    }
  }

  private async importFiles(files: File[]): Promise<void> {
    this.status = 'Reading terrain…';
    this.menu();
    try {
      const t = await importTerrain(files, (name) => askPngScale(this.ui, name));
      this.status = '';
      if (t) {
        this.imported.set(t.course.id, t.baked);
        const at = this.courses.findIndex((c) => c.id === t.course.id);
        if (at >= 0) this.courses[at] = t.course;
        else this.courses.push(t.course);
        await this.selectCourse(t.course.id);
        return;
      }
    } catch (err) {
      this.status = (err as Error).message;
    }
    this.menu();
  }

  private setupDrop(): void {
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (this.mode === 'menu') document.body.classList.add('dropping');
    });
    window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      document.body.classList.remove('dropping');
      const files = [...(e.dataTransfer?.files ?? [])];
      if (this.mode === 'menu' && files.length) void this.importFiles(files);
    });
  }

  /** Drag the mountain to look around, from the chair or in first person. */
  private setupGaze(): void {
    const canvas = this.world.renderer.domElement;
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); this.dragging = true; });
    for (const end of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(end, () => { this.dragging = false; });
    canvas.addEventListener('pointermove', (e) => {
      if (!canvas.hasPointerCapture(e.pointerId)) return;
      this.turnGaze(-e.movementX * 0.005, e.movementY * 0.004);
    });
  }

  private turnGaze(yaw: number, pitch: number): void {
    this.gaze.yaw = Math.max(-2.8, Math.min(2.8, this.gaze.yaw + yaw));
    this.gaze.pitch = Math.max(this.world.rig.mode === 'first' ? -1.4 : -1, Math.min(0.6, this.gaze.pitch + pitch));
  }

  // --- Screens ---

  private save(): void {
    if (this.imported.has(this.settings.course)) return; // imports do not survive a reload
    localStorage.setItem(STORE, JSON.stringify({ ...this.settings, engine: this.engineChoice }));
  }

  private menu(): void {
    if (this.mode !== 'menu') return;
    renderMenu(this.menuEl, this.courses, this.settings, this.mountain, this.status, this.support, {
      change: (s) => {
        this.status = '';
        const { course, ...rest } = s;
        Object.assign(this.settings, rest);
        if (rest.engine) this.engineChoice = rest.engine;
        this.save();
        if (course && course !== this.settings.course) void this.selectCourse(course);
        else if (rest.engine) void this.prepareEngine().then(() => { if (this.mode === 'menu') { this.startDemo(); this.menu(); } });
        else {
          if (rest.slope) this.startDemo();
          this.menu();
        }
      },
      ride: (kind) => {
        this.audio.start();
        this.begin = 'corral';
        if (kind === 'webcam') void this.useWebcam();
        else if (kind === 'vr') void this.enterVr();
        else { this.input = this.keyboard; this.startRun(); }
      },
      importFiles: (f) => void this.importFiles(f),
    });
  }

  private setScreen(mode: Mode): void {
    this.mode = mode;
    this.menuEl.hidden = mode !== 'menu';
    this.world.setPanel(mode === 'menu' ? this.menuEl.offsetWidth : 0);
    this.overlay.hidden = mode !== 'paused' && mode !== 'report';
    this.hud.root.hidden = mode === 'menu' || mode === 'report' || mode === 'busy';
    this.pip.hidden = this.input.kind !== 'webcam' || this.hud.root.hidden;
    this.count.hidden = mode !== 'countdown';
    this.bar.root.hidden = mode !== 'replay';
    if (mode === 'replay') this.pip.hidden = true;
    if (mode !== 'running') { this.audio.silence(); this.resortAudio.silence(); }
  }

  private showMenu(): void {
    this.vr?.exit();
    this.releaseWebcam();
    this.setScreen('menu');
    this.startDemo();
    this.menu();
  }

  /** A scripted rider carves behind the menu so the chosen slope is always in view. */
  private startDemo(): void {
    if (!this.mountain) return;
    this.newSim({ ...DEFAULT_BOARD }, 'quick', true);
    this.demo = new DemoRider(this.mountain.spline, 58, 1, this.sim!.traffic?.agents);
    this.world.props?.setGates([]);
    this.place();
    this.log = null;
    this.world.rig.mode = 'chase';
    this.world.rig.cut();
  }

  private newSim(board: BoardParams, flow: Settings['flow'], traffic: boolean): void {
    // Every run meets different people; the seed is all a replay needs to meet the same ones.
    const seed = Number(query.get('seed')) || 1 + Math.floor(Math.random() * 1e6);
    const riders = Number(query.get('riders')) || DENSITY[this.settings.crowd] || DENSITY.normal;
    const options: SimOptions = { flow, traffic, seed, begin: this.begin, riders: Math.min(MAX_AGENTS, riders), slope: this.settings.slope };
    this.sim = this.settings.engine === 'wasm' && this.core ? new WasmSim(this.mountain!, board, this.core, options) : new ResortSim(this.mountain!, board, this.field, options);
    this.snow.source = this.sim.kind === 'wasm' ? this.core! : this.field;
    this.world.setBoard(board);
    this.player = null;
    this.lap = this.aside = null;
    this.fast = this.skip = false;
  }

  private place(): void {
    const at = this.mountain!.spline.at(this.mountain!.runStart + 10);
    const start = { x: at.x, z: at.z, yaw: Math.atan2(at.tx, -at.tz), speed: 4 };
    this.sim!.reset(start.x, start.z, start.yaw, start.speed);
    this.log = new ReplayLog(start, { ...this.sim!.board }, this.sim!.mark());
    this.sim!.clear();
    this.snapshot();
    this.acc = 0;
    this.stoppedFor = 0;
    this.goodCue = null;
    this.control = neutralFrame();
    Object.assign(this.gaze, { yaw: 0, pitch: -0.12 });
    this.world.resetRun();
  }

  /** Fresh score sheet for the next trip down. */
  private newLap(): void {
    const { drill, garlandEdge, stance } = this.settings;
    const m = this.mountain!;
    this.drill = createDrill(drill, m.spline, garlandEdge, stance === 'regular' ? 1 : -1, m.runStart, m.runEnd);
    this.world.props!.setGates(this.drill.gates);
    this.telemetry = new TelemetryRecorder();
    this.telemetry.shared = !!this.sim!.traffic;
  }

  private startRun(): void {
    if (!this.mountain) return;
    const { stance, board, flow, traffic } = this.settings;
    if (this.world.rig.mode === 'chase' && this.mode === 'menu') this.world.rig.mode = 'low';
    this.newSim(boardParams(board, stance), flow, traffic);
    this.demo = query.has('demo') ? new DemoRider(this.mountain.spline, 58, stance === 'regular' ? 1 : -1, this.sim!.traffic?.agents) : null;
    this.newLap();
    this.input.reset();
    this.place();
    (document.activeElement as HTMLElement | null)?.blur();
    this.countdown = this.getSet;
    this.setScreen(this.countdown ? 'countdown' : 'running');
    this.vr?.cut();
  }

  /** Seconds to get into position. Those who steer with their body need them. */
  private get getSet(): number { return this.input.kind === 'webcam' || (this.input.kind === 'vr' && this.pico.control === 'body') ? 3.99 : 0; }

  /** Straight back to the start of the run, without the lift. */
  private quickReset(): void { this.begin = 'top'; this.startRun(); }

  private pause(): void {
    if (this.mode !== 'running' && this.mode !== 'countdown') return;
    this.setScreen('paused');
    renderPause(this.overlay, {
      resume: () => this.resume(),
      restart: () => this.quickReset(),
      recalibrate: this.webcam ? () => void this.calibrate() : null,
      finish: () => this.finish(false),
      menu: () => this.showMenu(),
    });
    this.vrPause();
  }

  private resume(): void {
    this.keyboard.reset();
    this.countdown = this.getSet;
    this.setScreen(this.countdown ? 'countdown' : 'running');
  }

  private lapNow(done: boolean): Lap {
    const mode = DRILLS.find((d) => d.id === this.drill.id)!.title;
    return { report: this.telemetry.report(this.mountain!.course.title, mode, done, this.drill.score), log: this.log && this.log.ticks > 60 ? this.log : null };
  }

  private finish(done: boolean): void {
    const loop = this.sim!.loop;
    // Stopping on the lift: the last trip down is worth reading, half a chair ride is not.
    if (loop && !loop.riding && this.lap) this.showReport(this.lap, false);
    else this.showReport(this.lapNow(done), false);
  }

  /** `carryOn` when the resort is only paused behind the report. */
  private showReport(lap: Lap, carryOn: boolean): void {
    this.shown = lap;
    this.setScreen('report');
    renderReport(this.overlay, lap.report, {
      again: () => this.startRun(),
      carryOn: carryOn ? () => this.resume() : null,
      menu: () => this.showMenu(),
      replay: lap.log ? () => this.startReplay(lap.log!, carryOn) : null,
    });
    this.carryOn = carryOn;
    this.vrReport();
  }

  /** Look at the trip just finished while the lift waits. */
  private lapReport(): void {
    if (this.mode === 'running' && this.lap && !this.sim!.loop?.riding) this.showReport(this.lap, true);
  }

  // --- Replay ---

  /** Ride the recorded input again through the solver: same terrain, snow, board, people and lifts, so the same result. */
  private startReplay(log: ReplayLog, carryOn: boolean): void {
    const { sim } = this;
    if (!sim) return;
    this.aside = carryOn ? sim.save() : null;
    this.player = sim.open(log);
    this.fast = false;
    this.world.resetRun();
    this.snapshot();
    this.acc = 0;
    this.goodCue = null;
    this.seekTo = null;
    this.bar.open(log, {
      toggle: () => this.toggleReplay(),
      rate: (v) => { this.player!.rate = v; },
      seek: (t) => { this.seekTo = Math.max(0, t); },
      close: () => this.closeReplay(),
    });
    this.setScreen('replay');
    this.vr?.cut();
    if (this.presenting) this.say('Trigger plays and pauses. Y opens the controls', 4);
    (document.activeElement as HTMLElement | null)?.blur();
  }

  private closeReplay(): void {
    this.player = null;
    const carryOn = this.aside !== null;
    if (this.aside) {
      this.sim!.restore(this.aside as never);
      this.aside = null;
      this.world.resetRun();
      this.snapshot();
      this.acc = 0;
    }
    this.showReport(this.shown!, carryOn);
  }

  private toggleReplay(): void {
    const p = this.player!;
    if (p.done) this.seekTo = 0;
    p.playing = p.done || !p.playing;
  }

  private replayStep(): void {
    const p = this.player!;
    this.snapshot();
    const tick = p.tick;
    this.control = p.step();
    this.waistBreak = p.log.waistBreakAt(tick);
    this.trackStep();
    this.audio.events(this.sim!.events, this.sim!.state);
    this.happenings();
    this.sim!.clear();
    if (p.done) p.playing = false;
  }

  /** Only a board on the snow leaves a line in it. */
  private trackStep(): void {
    const { state, board } = this.sim!;
    if (state.binding === 'strapped' || state.binding === 'one-foot') this.world.trackStep(state, board.effectiveEdgeLength, board.stance);
  }

  /** Sound and picture for what the lifts and the other riders just did, live or replayed. */
  private happenings(): void {
    const sim = this.sim!;
    const { moments, meetings, state } = sim;
    if (this.mode !== 'menu') { this.resortAudio.loop(moments); this.resortAudio.meet(meetings); }
    if (this.presenting) this.haptics.hit(sim.events, meetings, state);
    if (moments.includes('skip') || moments.includes('transfer')) { this.snapshot(); this.world.rig.cut(); this.vr?.cut(); }
    if (moments.includes('load')) Object.assign(this.gaze, { yaw: 0, pitch: -0.12 });
    for (const m of meetings) {
      if (m.type === 'crash' || m.type === 'bump') this.world.burst(m.x, m.z, state.vx, state.vz, m.type === 'crash' ? 1 : 0.4);
    }
  }

  // --- Webcam ---

  private async useWebcam(): Promise<void> {
    if (!this.webcam) {
      const cam = new WebcamController();
      this.webcam = cam;
      const inMenu = this.mode === 'menu';
      if (inMenu) { this.status = 'Starting the camera and pose model…'; this.menu(); }
      else { this.setScreen('busy'); }
      try {
        await cam.tracker.start();
      } catch (err) {
        cam.dispose();
        if (this.webcam === cam) this.webcam = null;
        this.status = (err as Error).message;
        if (inMenu) this.menu();
        else this.fallToKeyboard(this.status);
        return;
      }
      if (this.webcam !== cam) { cam.dispose(); return; }
      cam.tracker.onError = (message) => this.fallToKeyboard(`Pose tracking stopped: ${message}`);
      this.status = '';
    }
    await this.calibrate();
  }

  private async calibrate(): Promise<void> {
    const cam = this.webcam!;
    this.setScreen('busy');
    const result = this.calibration && !cam.calibrated ? this.calibration
      : await new CalibrationWizard(this.ui, cam, this.audio, this.settings.stance).run();
    if (this.webcam !== cam) return;
    if (!result) {
      if (cam.calibrated) { this.startRun(); return; } // keep the previous calibration
      this.releaseWebcam();
      this.startRun();
      return;
    }
    cam.calibrate(result);
    this.calibration = result;
    this.settings.stance = result.stance;
    this.save();
    this.input = cam;
    this.startRun();
  }

  private releaseWebcam(): void {
    this.webcam?.dispose();
    this.webcam = null;
    this.input = this.keyboard;
  }

  private fallToKeyboard(message: string): void {
    this.releaseWebcam();
    if (this.mode === 'running') this.setScreen('running');
    else this.startRun();
    this.say(message, 5);
  }

  // --- Headset ---

  private get presenting(): boolean { return this.vr?.presenting ?? false; }

  /** A short message, wherever the rider is looking. */
  private say(text: string, seconds = 1.6): void {
    this.hud.showToast(text, seconds);
    this.notice = { text, until: performance.now() + seconds * 1000 };
  }

  private async enterVr(): Promise<void> {
    if (!this.vr) {
      const vr = new VrSession(this.world.renderer, this.world.rig.camera, this.pico, this.settings.vr);
      this.vr = vr;
      vr.onPick = (id) => this.vrPick(id);
      vr.onSelect = () => {
        if (this.stance) { if (this.stance.left === null) this.holdStill(); }
        else if (this.mode === 'replay' && !vr.menu.open) this.toggleReplay();
      };
      vr.onButton = (b) => this.vrButton(b);
      vr.onHidden = () => this.pause();
      vr.onRecenter = () => { if (this.mode !== 'replay' && this.mode !== 'report') this.askStance(true, 'The headset was recentred, so your stance is needed again.'); };
      vr.onEnd = () => this.leftVr();
    }
    const { vr } = this;
    try {
      await vr.enter();
    } catch (err) {
      this.status = `VR could not start: ${(err as Error).message}`;
      this.menu();
      return;
    }
    this.world.setVr(vr);
    this.input = this.pico;
    this.startRun();
    this.askStance(false, null);
  }

  /** Back on the flat screen, with the run waiting where it was. */
  private leftVr(): void {
    const { mode } = this;
    this.world.setVr(null);
    this.stance = null;
    this.haptics.reset();
    this.input = this.keyboard;
    if (mode === 'running' || mode === 'countdown') this.pause();
    else if (mode === 'busy') { this.setScreen('running'); this.pause(); }
    this.vr!.menu.hide();
  }

  private askStance(resume: boolean, note: string | null): void {
    this.stance = { left: null, note, resume };
    this.setScreen('busy');
    this.showStance();
  }

  private showStance(): void {
    const { stance, vr, settings } = this;
    if (!stance || !vr) return;
    if (stance.left !== null) { vr.openMenu('Hold still', [`${Math.ceil(stance.left)}`], []); return; }
    vr.openMenu('Set your stance', stanceLines(settings.vr.control, settings.stance, stance.note), [
      { id: 'set', label: 'Set neutral stance' },
      { id: 'stance', label: 'Stance', value: settings.stance === 'regular' ? 'Regular' : 'Goofy' },
      { id: 'control', label: 'Control', value: settings.vr.control === 'body' ? 'Lean your body' : 'Sticks and triggers' },
      { id: 'exit', label: 'Exit VR' },
    ]);
  }

  private holdStill(): void {
    const { stance, settings } = this;
    if (!stance) return;
    // Leaning needs a careful average; sticks only need to know which way is ahead.
    stance.left = settings.vr.control === 'body' ? 5 : 1;
    this.pico.control = settings.vr.control;
    this.pico.begin(settings.stance);
  }

  private takeStance(dt: number): void {
    const { stance } = this;
    if (!stance || stance.left === null) return;
    const before = Math.ceil(stance.left);
    stance.left -= dt;
    if (stance.left > 0) { if (Math.ceil(stance.left) !== before) this.audio.tone('tick'); this.showStance(); return; }
    const neutral = this.pico.settle();
    if (!neutral) { this.askStance(stance.resume, 'The headset lost track of you. Try again.'); return; }
    this.stance = null;
    this.audio.tone('go');
    this.vr!.menu.hide();
    this.vr!.cut();
    const turned = neutral.stance !== this.settings.stance;
    this.settings.stance = neutral.stance;
    this.save();
    if (stance.resume && !turned) this.resume(); else this.startRun();
  }

  private vrPause(): void {
    if (!this.presenting) return;
    const { course, slope, traffic, crowd } = this.settings;
    this.plan = { course, slope, crowd: traffic ? crowd : 'off' };
    this.vrPauseRows();
  }

  private vrPauseRows(): void {
    const { settings, plan } = this;
    const same = samePlan(plan, { course: settings.course, slope: settings.slope, crowd: settings.traffic ? settings.crowd : 'off' });
    this.vr!.openMenu('Paused', [], [
      same ? { id: 'resume', label: 'Resume' } : { id: 'go', label: 'Start with these' },
      ...settingRows(plan, this.courses, settings.vr),
      ...(this.log && this.log.ticks > 60 ? [{ id: 'finish', label: 'Report and replay' }] : []),
      { id: 'restart', label: 'Restart from the top' }, { id: 'recalibrate', label: 'Set stance again' }, { id: 'exit', label: 'Exit VR' },
    ]);
  }

  private vrReport(): void {
    if (!this.presenting || !this.shown) return;
    const { report, log } = this.shown;
    this.vr!.openMenu(report.finished ? 'Run complete' : 'Run ended early', reportLines(report), [
      this.carryOn ? { id: 'resume', label: 'Back to the lift' } : { id: 'again', label: 'Ride again' },
      ...(log ? [{ id: 'replay', label: 'Slow-motion replay' }] : []),
      { id: 'exit', label: 'Exit VR' },
    ]);
  }

  private vrReplayRows(): void {
    const p = this.player!;
    this.vr!.openMenu('Replay', [], [
      { id: 'play', label: p.playing ? 'Pause' : 'Play' }, { id: 'rate', label: 'Speed', value: `${p.rate}×` },
      { id: 'back', label: 'Back 3 seconds' }, { id: 'ahead', label: 'Forward 3 seconds' }, { id: 'close', label: 'Close replay' },
    ]);
  }

  private vrPick(id: string): void {
    const vr = this.vr!;
    const { settings } = this;
    if (id === 'exit') { vr.exit(); return; }
    if (this.stance) {
      if (id === 'set') this.holdStill();
      else if (id === 'stance') { settings.stance = settings.stance === 'regular' ? 'goofy' : 'regular'; this.showStance(); }
      else if (id === 'control') { change(id, this.plan, this.courses, settings.vr); this.save(); this.showStance(); }
      return;
    }
    if (this.mode === 'paused' && change(id, this.plan, this.courses, settings.vr)) { this.pico.control = settings.vr.control; this.save(); this.vrPauseRows(); return; }
    const p = this.player;
    if (this.mode === 'replay' && p) {
      if (id === 'play') this.toggleReplay();
      else if (id === 'rate') p.rate = REPLAY_RATES[(REPLAY_RATES.indexOf(p.rate as never) + 1) % REPLAY_RATES.length];
      else if (id === 'back') this.seekTo = Math.max(0, p.tick - 360);
      else if (id === 'ahead') this.seekTo = p.tick + 360;
      else if (id === 'close') { vr.menu.hide(); this.closeReplay(); return; }
      this.vrReplayRows();
      return;
    }
    vr.menu.hide();
    if (id === 'resume') this.resume();
    else if (id === 'go') void this.vrGo();
    else if (id === 'restart') this.quickReset();
    else if (id === 'recalibrate') this.askStance(true, null);
    else if (id === 'finish') this.finish(false);
    else if (id === 'again') this.startRun();
    else if (id === 'replay' && this.shown?.log) this.startReplay(this.shown.log, this.carryOn);
  }

  /** Start again on another slope, other snow or with other company. */
  private async vrGo(): Promise<void> {
    const { plan, settings } = this;
    settings.slope = plan.slope;
    settings.traffic = plan.crowd !== 'off';
    if (plan.crowd !== 'off') settings.crowd = plan.crowd;
    this.save();
    this.setScreen('busy');
    if (plan.course !== settings.course) {
      this.vr!.openMenu('One moment', ['Shaping the terrain…'], []);
      await this.selectCourse(plan.course);
      this.vr!.menu.hide();
      if (!this.mountain) { this.vr!.exit(); this.showMenu(); return; }
    }
    if (!this.presenting) { this.showMenu(); return; }
    this.begin = 'corral';
    this.startRun();
  }

  private vrButton(b: 'reset' | 'menu' | 'skip'): void {
    const vr = this.vr!;
    const riding = this.mode === 'running' || this.mode === 'countdown';
    if (this.stance) return;
    if (b === 'reset') { if (riding || this.mode === 'paused') { vr.menu.hide(); this.quickReset(); } }
    else if (b === 'skip') this.fastForward();
    else if (riding) this.pause();
    else if (this.mode === 'paused') { vr.menu.hide(); this.resume(); }
    else if (this.mode === 'replay') { if (vr.menu.open) vr.menu.hide(); else this.vrReplayRows(); }
  }

  /** What the wrist and the goggles show. */
  private vrReadouts(now: number): void {
    const { readings: r, telemetry: t } = this;
    const s = this.view;
    r.speed = s.speed * 3.6; r.pitch = s.pitch; r.elevation = s.y; r.edge = s.edgeAngle;
    r.natural = s.fall || s.speed <= 1.5 ? null : s.naturalEdge;
    const engaged = t.toe.time + t.heel.time;
    r.purity = engaged > 1 ? (t.toe.pureTime + t.heel.pureTime) / engaged : null;
    const cue = this.mode === 'running' ? this.cue() : null;
    r.cue = cue && { text: cue.text, good: cue.tone === 'good' };
    const lift = this.mode === 'running' ? this.liftPanel() : null;
    const said = this.notice && now < this.notice.until ? this.notice.text : null;
    const body = this.pico.control === 'body';
    const prompt = lift && (this.sim!.loop!.data.phase === 'BASE_CORRAL_SKATE' ? `${lift.title}: ${body ? 'dip toward the nose' : 'flick the left stick'}`
      : lift.fast ? 'Fast-forward' : lift.skippable && lift.climbed !== null && lift.climbed < 0.12 ? 'X fast-forwards the lift' : lift.title);
    this.vr!.readouts(r, now / 1000, this.mode === 'countdown' ? String(Math.max(1, Math.floor(this.countdown))) : said ?? (cue ? null : prompt || null));
  }

  // --- Keys ---

  private onKey(e: KeyboardEvent): void {
    const riding = this.mode === 'running' || this.mode === 'countdown';
    if (this.mode === 'replay' && this.player) {
      const p = this.player;
      const onScrub = e.target instanceof HTMLInputElement;
      if (e.code === 'Escape') this.closeReplay();
      else if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) this.toggleReplay(); }
      else if (!onScrub && e.code === 'ArrowLeft') this.seekTo = Math.max(0, p.tick - 360);
      else if (!onScrub && e.code === 'ArrowRight') this.seekTo = p.tick + 360;
      else if (e.code === 'KeyV' && !e.repeat) this.say(CAMERA_LABEL[this.world.rig.cycle()]);
      else if (/^Digit[1-4]$/.test(e.code)) p.rate = REPLAY_RATES[Number(e.code[5]) - 1];
      if (e.code !== 'KeyM') return;
    }
    if (e.code === 'Escape') {
      if (riding) this.pause();
      else if (this.mode === 'paused') this.resume();
      return;
    }
    if (e.code === 'KeyM' && this.mode !== 'busy') {
      this.audio.muted = !this.audio.muted;
      this.say(this.audio.muted ? 'Sound off' : 'Sound on');
    }
    if (!riding) return;
    if (e.code === 'Tab' && this.sim?.loop?.onChair) { e.preventDefault(); if (!e.repeat) this.fastForward(); return; }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    switch (e.code) {
      case 'KeyR': this.quickReset(); break;
      case 'KeyT': this.lapReport(); break;
      case 'Enter': case 'NumpadEnter': this.skipLift(); break;
      case 'KeyV': this.say(CAMERA_LABEL[this.world.rig.cycle()]); break;
      case 'KeyH': this.hud.root.style.opacity = this.hud.root.style.opacity === '0' ? '1' : '0'; break;
      case 'KeyG':
        this.settings.roll = !this.settings.roll;
        this.world.rig.rollStrength = this.settings.roll ? 0.42 : 0;
        this.save();
        this.say(this.settings.roll ? 'Horizon roll on' : 'Horizon roll off');
        break;
      case 'KeyC':
        if (this.input.kind === 'webcam') { this.releaseWebcam(); this.setScreen('running'); this.say('Keyboard control'); }
        else { this.begin = 'top'; void this.useWebcam(); }
        break;
    }
  }

  private fastForward(): void {
    if (this.mode !== 'running' || !this.sim?.loop?.onChair) return;
    this.fast = !this.fast;
  }
  private skipLift(): void {
    if (this.mode === 'running' && this.sim?.loop?.data.phase === 'LIFT_RIDE') this.skip = true;
  }

  // --- Simulation ---

  private snapshot(): void {
    const s = this.sim!.state;
    for (const k of BLEND) this.prev[k] = s[k];
  }

  private step(): void {
    this.snapshot();
    const n = this.fast && this.sim!.loop?.onChair ? FAST : 1;
    this.stride = n;
    for (let i = 0; i < n; i++) {
      this.tick();
      if (this.mode !== 'running' || !this.sim!.loop?.onChair) { this.stride = i + 1; this.fast = false; break; }
    }
  }

  private tick(): void {
    const sim = this.sim!;
    const { loop } = sim;
    const s = sim.state;
    if (this.demo) sim.sync();
    this.control = this.demo ? this.demo.update(s, PHYSICS_DT) : this.input.update(PHYSICS_DT);
    this.control.skip = this.skip;
    this.skip = false;
    sim.step(this.control);
    this.waistBreak = this.webcam?.analysis?.waistBreak ?? false;
    this.log?.record(this.control, s, this.waistBreak);
    this.trackStep();
    this.happenings();
    const { q } = sim;

    if (this.mode === 'menu') {
      sim.clear();
      if (q.s > this.lastMetre || s.time > 400 || Math.abs(q.d) > this.mountain!.spline.widthAt(q.s) + 20) this.startDemo();
      return;
    }
    for (const m of sim.meetings) if ('outcome' in m && m.outcome !== 'fall') this.log?.contact(m.cause);
    this.telemetry.meet(sim.meetings);
    if (loop) this.loopMoments();
    if (loop && !loop.riding) {
      this.audio.events(sim.events, s);
      this.stoppedFor = 0;
      sim.clear();
      return;
    }
    const heading = (Math.atan2(q.tx * s.fz - q.tz * s.fx, q.tx * s.fx + q.tz * s.fz) * 180) / Math.PI;
    this.drill.update({ state: s, control: this.control, events: sim.events, s: q.s, d: q.d, heading, dt: PHYSICS_DT });
    if (this.drill.cue) this.audio.tone(this.drill.cue);
    this.telemetry.record(s, this.control, sim.events, this.waistBreak, PHYSICS_DT);
    this.audio.events(sim.events, s);
    const now = s.time;
    if (sim.events.includes('nose-dive')) this.goodCue = { text: 'Nose diving. Ease back', until: now + 1.4 };
    else if (sim.events.includes('transition') && s.unweight > 0.25) this.goodCue = { text: 'Great Unweight!', until: now + 0.8 };
    sim.clear();

    this.bankedFor = this.control.bank > 16 && Math.abs(s.edgeAngle) > 15 ? this.bankedFor + PHYSICS_DT : 0;
    this.eyesDownFor = (this.control.body?.headPitch ?? 0) < -28 ? this.eyesDownFor + PHYSICS_DT : 0;
    this.stoppedFor = s.speed < 0.4 && !s.fall ? this.stoppedFor + PHYSICS_DT : 0;
    if (!loop && q.s > this.lastMetre) this.finish(true);
    else if (!this.mountain!.field.contains(s.x, s.z, 25)) this.finish(false);
  }

  /** Where a run without lifts ends. */
  private get lastMetre(): number { return Math.min(this.mountain!.runEnd, this.mountain!.spline.length - 25); }

  /** Bookkeeping as the rider goes round the resort. */
  private loopMoments(): void {
    const sim = this.sim!;
    const loop = sim.loop!;
    for (const e of sim.moments) {
      if (e === 'load') this.log?.chapter(loop.line.lift.name);
      else if (e === 'unload') this.log?.chapter('Unload');
      else if (e === 'drop-in') { this.log?.chapter('Drop in'); this.stoppedFor = 0; }
      else if (e === 'transfer') this.say(`Across to ${loop.line.lift.name}`, 2.5);
      else if (e === 'unloaded') {
        const grade = loop.data.grades[loop.data.grades.length - 1];
        this.telemetry.unloads.push(grade);
        this.say(GRADE_TOAST[grade], 2.5);
      } else if (e === 'arrive') {
        this.lap = this.lapNow(true);
        this.newLap();
        this.sim!.forgetBefore(this.log!);
        this.log = new ReplayLog(this.log!.start, { ...sim.board }, sim.save());
        this.say('Run complete. Press T for the report', 5);
      }
    }
  }

  private liftPanel(): LiftPanel | null {
    const loop = this.sim?.loop;
    if (!loop || loop.riding) return null;
    const { phase } = loop.data;
    return { ...loopPrompt(loop), climbed: loop.onChair ? loop.climbed : null, skippable: phase === 'LIFT_RIDE', fast: this.fast, report: !!this.lap && this.mode === 'running', gauge: phase === 'LIFT_UNLOAD_ONE_FOOT' };
  }

  /** The active alert, with the physical reason whenever an edge or the balance has let go. */
  private cue(): Cue | null {
    const s = this.sim!.state;
    const loop = this.sim!.loop;
    if (loop && !loop.riding) return this.loopCue();
    const cue = this.advice();
    const cause = s.failure ? FAILURE_TEXT[s.failure] : undefined;
    if (cue?.tone === 'warn') return { ...cue, cause };
    if (cue || !cause || s.slip < 8) return cue;
    return { text: s.failure === 'outside' ? 'Too fast for that arc. Finish the turn across the hill' : 'Ease the edge until it bites', tone: 'warn', cause };
  }

  /** On the lift nothing needs correcting until the ramp. */
  private loopCue(): Cue | null {
    const s = this.sim!.state;
    if (this.input.kind === 'webcam' && this.webcam && !this.webcam.tracking) return { text: 'Step back into frame', tone: 'warn' };
    if (this.sim!.loop!.data.phase !== 'LIFT_UNLOAD_ONE_FOOT') return null;
    const cause = s.failure ? FAILURE_TEXT[s.failure] : undefined;
    if (s.fall) return { text: 'Stay low, then stand up over the board', tone: 'warn', cause };
    if (Math.abs(s.edgeAngle) > ONE_FOOT_EDGE * 0.65) return { text: 'Flatten the board', tone: 'warn', cause };
    return null;
  }

  /** Only the most important one; a wall of corrections teaches nothing. */
  private advice(): Cue | null {
    const s = this.sim!.state;
    const c = this.control;
    const posture = this.webcam?.analysis;
    if (this.input.kind === 'webcam' && this.webcam && !this.webcam.tracking) return { text: 'Step back into frame', tone: 'warn' };
    if (s.fall) {
      if (s.fall.phase === 'down' && s.fall.t > 1.8 && !c.ready) return { text: 'Stand tall over your board to get up', tone: 'warn' };
      return { text: FALL_TEXT[s.fall.kind], tone: 'warn' };
    }
    if (Math.abs(s.balance) > 0.35) return { text: s.balance < 0 ? 'Falling back! Ease off your heels' : 'Tipping forward! Ease off your toes', tone: 'warn' };
    if (this.waistBreak) return { text: s.edgeAngle <= 0 ? "Don't break at the waist — drop hips" : 'Stand taller. Drive from the knees', tone: 'warn' };
    if (Math.abs(c.shoulderTwist) > 20) return { text: 'Counter-Rotating', tone: 'warn' };
    if (posture && this.bankedFor > 0.35) return { text: 'Level your shoulders. Tip from the hips and knees', tone: 'warn' };
    if (this.stoppedFor > 1.5) return { text: 'Flatten the board to start sliding', tone: 'warn' };
    if (this.goodCue && s.time < this.goodCue.until) return { text: this.goodCue.text, tone: this.goodCue.text.startsWith('Great') ? 'good' : 'warn' };
    if (s.surface === 'off_piste_trees') return { text: 'Off piste. Carve back to the poles', tone: 'warn' };
    if (s.washing && s.foreAft < -0.3) return { text: 'Too far back. Weight over the front foot', tone: 'warn' };
    if (s.washing && s.slip > 12) return { text: s.edgeAngle < 0 ? 'Drop Hips on Heel-Side' : 'Press Shins on Toe-Side', tone: 'warn' };
    if (posture && this.eyesDownFor > 1.5) return { text: 'Eyes up. Look where you want to go', tone: 'warn' };
    return null;
  }

  private frame = (now: number, xrFrame?: XRFrame): void => {
    const began = performance.now();
    const ms = now - this.last;
    this.last = now;
    const real = Math.min(0.1, Math.max(0, ms / 1000));
    const player = this.mode === 'replay' ? this.player : null;
    // Slow motion slows everything drawn, not just the solver.
    const dt = player ? (player.playing ? real * player.rate : 0) : real;
    const vr = this.presenting ? this.vr! : null;
    if (vr && xrFrame) {
      vr.meter.fps += (1000 / Math.max(1, ms) - vr.meter.fps) * 0.05;
      vr.sample(xrFrame, now / 1000, real);
      this.takeStance(real);
    }
    if (!this.sim || !this.mountain) {
      // Between two slopes the headset still needs a picture, or its wearer is left in the dark.
      if (vr) { vr.readouts(this.readings, now / 1000, null); this.world.renderIdle(); }
      return;
    }
    this.world.adapt(ms);

    if (this.mode === 'countdown') {
      const before = Math.floor(this.countdown);
      this.countdown -= dt;
      const left = Math.floor(this.countdown);
      if (left !== before) this.audio.tone(left > 0 ? 'tick' : 'go');
      if (left <= 0) this.setScreen('running');
      else this.count.textContent = String(left);
    }
    if (player) {
      if (this.seekTo !== null) {
        const at = player.tick;
        if (player.seek(this.seekTo, () => { this.sim!.clear(); this.trackStep(); }, () => this.world.resetRun(), 60)) this.seekTo = null;
        if (player.tick !== at) { this.world.rig.cut(); this.vr?.cut(); this.control = player.log.inputAt(Math.max(0, player.tick - 1)); }
        this.snapshot();
        this.acc = 0;
      } else if (player.playing) {
        this.acc += dt;
        while (this.acc >= PHYSICS_DT && !player.done) { this.acc -= PHYSICS_DT; this.replayStep(); }
      }
      this.bar.update(player.tick, player.log.ticks, player.playing, player.rate);
    }
    const live = this.mode === 'running' || this.mode === 'menu';
    if (live) {
      this.acc += dt;
      while (this.acc >= PHYSICS_DT && (this.mode === 'running' || this.mode === 'menu')) {
        this.acc -= PHYSICS_DT;
        this.step();
      }
    }
    const { sim } = this;
    const { loop } = sim;
    sim.sync();
    if (loop?.onChair && this.mode === 'running' && this.input === this.keyboard && !this.demo) this.turnGaze((this.control.edgeAngleTarget / 64) * 1.5 * dt, (this.control.foreAftWeight - 0.05) * -0.9 * dt);
    // In first person the head comes back to the line of travel once nobody is dragging it about.
    if (this.world.rig.mode === 'first' && !loop?.onChair && !this.dragging) { const back = Math.exp(-real / 0.35); this.gaze.yaw *= back; this.gaze.pitch *= back; }
    // Turning your head looks further round than the head itself turns: the screen stays in front of you.
    this.world.rig.gaze.yaw = this.gaze.yaw + (this.control.look * 2.2 * Math.PI) / 180;
    this.world.rig.gaze.pitch = this.gaze.pitch;

    // Draw between the last two physics states so 120 Hz steps never beat against the display.
    const v = Object.assign(this.view, sim.state);
    let behind = 0;
    if (live || player) {
      const a = Math.min(1, this.acc / PHYSICS_DT);
      behind = (1 - a) * PHYSICS_DT * (player ? 1 : this.stride);
      for (const k of BLEND) v[k] = this.prev[k] + (v[k] - this.prev[k]) * a;
    }
    const fold = this.webcam?.analysis ? Math.max(0, this.webcam.analysis.foldAngle - 8) : 0;
    // Mirror the rider before the start too, so they can see they are being tracked.
    const waiting = this.mode === 'countdown' && this.input.kind !== 'keyboard';
    if (waiting) this.control = this.input.update(dt);
    if (vr) this.vrReadouts(now);
    this.world.render(v, this.control, sim.board.stance, fold, live || waiting || player ? dt : 0, { lift: this.liftView(behind), agents: sim.traffic?.agents ?? [], behind });
    if (this.mode === 'running' || player?.playing) {
      this.audio.update(sim.state);
      this.resortAudio.update(this.world.rig.camera, v, sim.traffic?.agents ?? [], this.mountain.route, loop?.onChair ? loop.climbed : null, loop?.data.time ?? v.time);
    } else if (player) { this.audio.silence(); this.resortAudio.silence(); }
    if (this.mode === 'running') this.world.props?.updateGates(this.drill.gates);
    if (vr) {
      if (this.mode === 'running') vr.buzz(this.haptics.next(v, real));
      vr.meter.ms += (performance.now() - began - vr.meter.ms) * 0.05;
    } else if (!this.hud.root.hidden) this.hud.update(v, this.drill, this.cue(), (sim.q.s - this.mountain.runStart) / (this.lastMetre - this.mountain.runStart), dt, this.liftPanel());
    if (!this.pip.hidden && this.webcam) drawPose(this.pip, this.webcam, true);
  };

  private liftView(behind: number): LiftView {
    const { loop, options, state } = this.sim!;
    // With no lift ride going on the chairs still turn, on the run's own clock so a replay shows the same ones.
    if (!loop) return { time: 600 + state.time - behind, seed: options.seed, leg: -1, chair: 0, aboard: false, bar: 0, swingA: 0, swingB: 0, gate: 0 };
    const d = loop.data;
    return { time: d.time - behind, seed: options.seed, leg: d.leg, chair: d.chair, aboard: loop.onChair, bar: d.bar, swingA: d.swing.a, swingB: d.swing.b, gate: d.gate };
  }

  /** Advance the run without waiting for real time (automated checks only). */
  simulate(seconds: number): void {
    for (let i = 0; i < seconds / PHYSICS_DT && this.mode === 'running'; i++) this.step();
  }

  /** Advance until the lift loop reaches a phase (automated checks only). */
  until(phase: string, limit = 900): boolean {
    for (let i = 0; i < limit / PHYSICS_DT && this.mode === 'running'; i++) {
      if (this.sim!.loop?.data.phase === phase) return true;
      this.step();
    }
    return false;
  }

  /** Read-only snapshot for automated checks. */
  inspect() {
    const s = this.sim?.state;
    const info = this.world.renderer.info.render;
    return { mode: this.mode, input: this.input.kind, ready: !!this.mountain, engine: this.sim?.kind, riders: this.sim?.traffic?.agents.length ?? 0, procedural: this.mountain?.procedural, state: s && { ...s }, triangles: info.triangles, calls: info.calls, vr: this.presenting ? { ...this.vr!.meter, neutral: this.pico.neutral, menu: this.vr!.menu.open ? this.vr!.menu.rows.map((r) => r.id) : null } : null,
      pose: this.webcam && { tracking: this.webcam.tracking, latency: this.webcam.tracker.latency, fps: this.webcam.tracker.fps, delegate: this.webcam.tracker.delegate, frame: this.webcam.analysis?.frame } };
  }
}

// Try VR without a headset while developing: http://localhost:5173/?xr=emulate
if (import.meta.env.DEV && query.get('xr') === 'emulate') {
  const { XRDevice, metaQuest3 } = await import('iwer');
  const device = new XRDevice(metaQuest3);
  device.installRuntime({ forceInstall: true });
  (window as unknown as { __xr: unknown }).__xr = device;
}
const app = new App();
if (import.meta.env.DEV || query.has('inspect')) (window as unknown as { __app: App }).__app = app;
