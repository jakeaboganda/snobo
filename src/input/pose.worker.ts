/// <reference lib="webworker" />
import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';

export type PoseRequest =
  | { type: 'init'; wasm: string; model: string }
  | { type: 'frame'; image: ImageBitmap; time: number };
export type PoseResponse =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'error'; message: string }
  | { type: 'pose'; image: NormalizedLandmark[] | null; world: NormalizedLandmark[] | null; aspect: number; time: number; inferMs: number };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let landmarker: PoseLandmarker | null = null;
const reply = (m: PoseResponse) => scope.postMessage(m);

async function init(wasm: string, model: string): Promise<void> {
  const files = await FilesetResolver.forVisionTasks(wasm, true);
  const create = (delegate: 'GPU' | 'CPU') => PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: model, delegate },
    runningMode: 'VIDEO', numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try {
    landmarker = await create('GPU');
    reply({ type: 'ready', delegate: 'GPU' });
  } catch (err) {
    console.warn('GPU pose delegate unavailable, using CPU:', err);
    landmarker = await create('CPU');
    reply({ type: 'ready', delegate: 'CPU' });
  }
}

scope.onmessage = (e: MessageEvent<PoseRequest>) => {
  const m = e.data;
  if (m.type === 'init') {
    init(m.wasm, m.model).catch((err: unknown) => reply({ type: 'error', message: err instanceof Error ? err.message : String(err) }));
    return;
  }
  const t0 = performance.now();
  try {
    const r = landmarker?.detectForVideo(m.image, m.time);
    reply({
      type: 'pose', image: r?.landmarks[0] ?? null, world: r?.worldLandmarks[0] ?? null,
      aspect: m.image.width / m.image.height, time: m.time, inferMs: performance.now() - t0,
    });
  } catch (err) {
    reply({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    m.image.close();
  }
};
