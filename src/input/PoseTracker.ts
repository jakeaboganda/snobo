import type { PoseSample } from './biomechanics.ts';
import type { PoseRequest, PoseResponse } from './pose.worker.ts';

const VERSION = __POSE_VERSION__;
const CDN_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const CDN_MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

/** Webcam capture plus pose inference in a worker, so neither rendering nor physics ever waits on it. */
export class PoseTracker {
  readonly video = document.createElement('video');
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

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot open a webcam here. Use localhost or HTTPS.');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60, min: 24 }, facingMode: 'user' },
      }).catch((err: DOMException) => {
        if (err.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia({ video: true });
        throw err;
      });
    } catch (err) {
      const name = (err as DOMException).name;
      throw new Error(name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in the address bar, then try again.'
        : name === 'NotFoundError' ? 'No camera was found. Plug one in, then try again.'
        : name === 'NotReadableError' ? 'Another app is using the camera. Close it, then try again.' : `The camera could not start (${name}).`);
    }
    if (this.stopped) return this.dispose();
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    await this.startWorker();
    if (!this.stopped) this.schedule();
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
    if (this.stopped) return;
    if ('requestVideoFrameCallback' in this.video) this.video.requestVideoFrameCallback((now, meta) => this.capture(meta.captureTime ?? now));
    else requestAnimationFrame((now) => this.capture(now));
  }

  /** Always sends the newest frame and drops the rest; a queue would only add latency. */
  private capture(time: number): void {
    this.schedule();
    if (this.busy || !this.worker || this.video.readyState < 2) return;
    this.busy = true;
    const stamp = Math.max(this.lastSent + 0.01, time); // MediaPipe needs increasing timestamps
    this.lastSent = stamp;
    createImageBitmap(this.video).then((image) => {
      if (this.stopped || !this.worker) { image.close(); return; }
      this.worker.postMessage({ type: 'frame', image, time: stamp } satisfies PoseRequest, [image]);
    }).catch(() => { this.busy = false; });
  }

  private onMessage = (e: MessageEvent<PoseResponse>) => {
    const m = e.data;
    this.busy = false;
    if (m.type === 'error') { this.onError?.(m.message); return; }
    if (m.type !== 'pose') return;
    const now = performance.now();
    const smooth = (a: number, b: number) => (a ? a + (b - a) * 0.1 : b);
    this.latency = smooth(this.latency, now - m.time);
    if (this.lastResult) this.fps = smooth(this.fps, 1000 / Math.max(1, now - this.lastResult));
    this.lastResult = now;
    this.onPose?.(m.image && m.world ? { image: m.image, world: m.world, aspect: m.aspect, time: m.time / 1000 } : null);
  };

  dispose(): void {
    this.stopped = true;
    this.worker?.terminate();
    this.worker = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }
}
