import type { PoseSample } from './biomechanics.ts';
import type { PoseRequest, PoseResponse } from './pose.worker.ts';
import type { PhoneLink } from '../phone/PhoneLink.ts';
import { turnFor } from '../phone/protocol.ts';

const VERSION = __POSE_VERSION__;
const CDN_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const CDN_MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

/** Where the picture comes from: a camera on this machine, a stream somebody else opened, or a phone on the same network. */
export type PoseSource = { deviceId?: string } | { stream: MediaStream } | { phone: PhoneLink };

/** Camera capture plus pose inference in a worker, so neither rendering nor physics ever waits on it. */
export class PoseTracker {
  phone: PhoneLink | null = null;
  /** What the camera sees, the right way up: the video itself unless it had to be turned. */
  picture: HTMLVideoElement | HTMLCanvasElement;
  /** Capture-to-result latency (ms) and results per second, both smoothed. */
  latency = 0;
  fps = 0;
  delegate = '';
  onPose: ((p: PoseSample | null) => void) | null = null;
  onError: ((message: string) => void) | null = null;
  private worker: Worker | null = null;
  private stream: MediaStream | null = null;
  private busy = false;
  private stopped = false;
  private lastResult = 0;
  private lastSent = 0;
  private lastSource = 0;
  private scheduled = false;
  /** The stream belongs to somebody else, who also shows it. */
  private borrowed = false;
  maxFps = Infinity;
  private loading: Promise<void> | null = null;

  constructor(readonly video: HTMLVideoElement = document.createElement('video')) { this.picture = video; }

  async start(source: PoseSource = {}): Promise<void> {
    if ('phone' in source) return this.follow(source.phone);
    if ('stream' in source) { this.borrowed = true; await this.show(source.stream); return this.track(); }
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot open a webcam here. Use localhost or HTTPS.');
    const pick = source.deviceId ? { deviceId: { exact: source.deviceId } } : { facingMode: 'user' };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60, min: 24 }, ...pick },
      }).catch((err: DOMException) => {
        if (err.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia({ video: true });
        throw err;
      });
    } catch (err) {
      const name = (err as DOMException).name;
      throw new Error(name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in the address bar, then try again.'
        : name === 'NotFoundError' ? 'No camera was found. Plug one in or use your phone, then try again.'
        : name === 'NotReadableError' ? 'Another app is using the camera. Close it, then try again.' : `The camera could not start (${name}).`);
    }
    if (this.stopped) return this.dispose();
    await this.show(this.stream);
    await this.track();
  }

  /** The camera in use, for the device list. */
  get deviceId(): string { return this.stream?.getVideoTracks()[0]?.getSettings().deviceId ?? ''; }

  private async show(stream: MediaStream): Promise<void> {
    this.video.muted = true;
    this.video.playsInline = true;
    if (this.video.srcObject !== stream) this.video.srcObject = stream;
    await this.video.play();
  }

  private async track(): Promise<void> {
    await (this.loading ??= this.startWorker());
    if (!this.stopped) this.schedule();
  }

  /** The phone may change between sending pictures and sending landmarks at any time. */
  private async follow(phone: PhoneLink): Promise<void> {
    this.phone = phone;
    const video = async (s: MediaStream | null) => {
      if (!s) { this.video.srcObject = null; return; }
      await this.show(s).catch((e: DOMException) => { if (e.name !== 'AbortError') throw e; });
      await this.track();
    };
    phone.onPacket = (p) => {
      this.delegate = 'phone';
      this.deliver(p.pose, p.time + phone.offset);
    };
    phone.onStream = (s) => void video(s).catch((e: Error) => this.onError?.(e.message));
    if (phone.stream && phone.mode === 'video') await video(phone.stream);
  }

  private async startWorker(): Promise<void> {
    const base = new URL(`${import.meta.env.BASE_URL}mediapipe/`, location.href).href;
    const local = await fetch(`${base}pose_landmarker_lite.task`, { method: 'HEAD' })
      .then((r) => r.ok && !r.headers.get('content-type')?.includes('html')).catch(() => false);
    const worker = new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The pose model took too long to load. Check your connection and retry.')), 45000);
      worker.onerror = (e) => { clearTimeout(timer); reject(new Error(`Pose tracking failed to load: ${e.message}`)); };
      worker.onmessage = (e: MessageEvent<PoseResponse>) => {
        clearTimeout(timer);
        if (e.data.type === 'ready') {
          this.delegate = e.data.delegate;
          worker.onmessage = this.onMessage;
          worker.onerror = (err) => this.onError?.(err.message);
          resolve();
        } else if (e.data.type === 'error') reject(new Error(`Pose tracking failed to load: ${e.data.message}`));
      };
      const init: PoseRequest = { type: 'init', wasm: local ? `${base}wasm` : CDN_WASM, model: local ? `${base}pose_landmarker_lite.task` : CDN_MODEL };
      worker.postMessage(init);
    });
  }

  private schedule(): void {
    if (this.stopped || this.scheduled) return;
    this.scheduled = true;
    const got = (time: number) => { this.scheduled = false; this.phone?.beat(); this.capture(time); };
    if ('requestVideoFrameCallback' in this.video) this.video.requestVideoFrameCallback((now, meta) => {
      // A phone's capture time is the browser's estimate; use it only when it makes sense.
      const taken = meta.captureTime ?? meta.receiveTime ?? now;
      got(taken <= now && now - taken < 1000 ? taken : meta.receiveTime ?? now);
    });
    else requestAnimationFrame((now) => { if (this.video.currentTime !== this.lastSource) { this.lastSource = this.video.currentTime; got(now); } else { this.scheduled = false; this.schedule(); } });
  }

  private upright(): HTMLVideoElement | HTMLCanvasElement {
    const { video } = this;
    const turn = turnFor(this.phone?.orientation ?? null, video.videoWidth, video.videoHeight);
    if (!turn) return (this.picture = video);
    const c = this.picture instanceof HTMLCanvasElement ? this.picture : document.createElement('canvas');
    if (c.width !== video.videoHeight || c.height !== video.videoWidth) { c.width = video.videoHeight; c.height = video.videoWidth; }
    const g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, c.width / 2, c.height / 2);
    g.rotate((turn * Math.PI) / 180);
    g.drawImage(video, -video.videoWidth / 2, -video.videoHeight / 2);
    return (this.picture = c);
  }

  /** Always sends the newest frame and drops the rest; a queue would only add latency. */
  private capture(time: number): void {
    this.schedule();
    if (this.busy || !this.worker || this.video.readyState < 2 || time - this.lastSent < 1000 / this.maxFps - 5) return;
    this.busy = true;
    const stamp = Math.max(this.lastSent + 0.01, time); // MediaPipe needs increasing timestamps
    this.lastSent = stamp;
    createImageBitmap(this.upright()).then((image) => {
      if (this.stopped || !this.worker) { image.close(); return; }
      this.worker.postMessage({ type: 'frame', image, time: stamp } satisfies PoseRequest, [image]);
    }).catch(() => { this.busy = false; });
  }

  private onMessage = (e: MessageEvent<PoseResponse>) => {
    const m = e.data;
    this.busy = false;
    if (m.type === 'error') { this.onError?.(m.message); return; }
    if (m.type !== 'pose' || this.phone?.mode === 'landmarks') return;
    this.deliver(m.image && m.world ? { image: m.image, world: m.world, aspect: m.aspect, time: m.time / 1000 } : null, m.time);
  };

  private deliver(pose: PoseSample | null, taken: number): void {
    const now = performance.now();
    const smooth = (a: number, b: number) => (a ? a + (b - a) * 0.1 : b);
    this.latency = smooth(this.latency, Math.max(0, now - taken));
    if (this.lastResult) this.fps = smooth(this.fps, 1000 / Math.max(1, now - this.lastResult));
    this.lastResult = now;
    this.onPose?.(pose);
  }

  dispose(): void {
    this.stopped = true;
    this.worker?.terminate();
    this.worker = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (!this.borrowed) this.video.srcObject = null;
    if (this.phone) this.phone.onPacket = this.phone.onStream = null;
    this.phone = null;
  }
}
