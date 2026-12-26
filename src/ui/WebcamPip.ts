import { LM } from '../input/biomechanics.ts';
import type { WebcamController } from '../input/WebcamController.ts';

const BONES = [[LM.lShoulder, LM.rShoulder], [LM.lHip, LM.rHip], [LM.lShoulder, LM.lHip], [LM.rShoulder, LM.rHip], [LM.lHip, LM.lKnee], [LM.lKnee, LM.lAnkle], [LM.rHip, LM.rKnee], [LM.rKnee, LM.rAnkle]] as const;

/** Mirrored camera view with the tracked skeleton and hip-over-ankle plumb line. */
export function drawPose(canvas: HTMLCanvasElement, cam: WebcamController, showStats: boolean): void {
  const { picture, phone } = cam.tracker;
  // A phone that sends only landmarks has no picture to show, just the figure.
  const plain = phone?.mode === 'landmarks';
  const [vw, vh] = plain ? [cam.pose?.aspect ?? phone.orientation?.width ?? 4, cam.pose ? 1 : phone.orientation?.height ?? 3]
    : picture instanceof HTMLVideoElement ? [picture.videoWidth, picture.videoHeight] : [picture.width, picture.height];
  if (!vw || !vh) return;
  const w = canvas.width;
  const ht = Math.round((w * vh) / vw);
  if (canvas.height !== ht) canvas.height = ht;
  const g = canvas.getContext('2d')!;
  g.save();
  g.translate(w, 0);
  g.scale(-1, 1);
  if (plain) { g.fillStyle = '#2a4258'; g.fillRect(0, 0, w, ht); } else g.drawImage(picture, 0, 0, w, ht);
  g.fillStyle = 'rgba(11, 24, 38, 0.28)';
  g.fillRect(0, 0, w, ht);
  const p = cam.pose?.image;
  if (p) {
    const bad = cam.analysis?.waistBreak || cam.analysis?.counterRotation;
    g.lineCap = 'round';
    g.lineWidth = w / 90;
    g.strokeStyle = bad ? '#ffb02e' : '#7be0c8';
    for (const [a, b] of BONES) {
      g.beginPath();
      g.moveTo(p[a].x * w, p[a].y * ht);
      g.lineTo(p[b].x * w, p[b].y * ht);
      g.stroke();
    }
    const mid = (a: number, b: number) => [((p[a].x + p[b].x) / 2) * w, ((p[a].y + p[b].y) / 2) * ht] as const;
    const [hx, hy] = mid(LM.lHip, LM.rHip);
    const [ax, ay] = mid(LM.lAnkle, LM.rAnkle);
    g.lineWidth = w / 200;
    g.setLineDash([w / 50, w / 60]);
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.beginPath();
    g.moveTo(ax, ay);
    g.lineTo(ax, hy - ht * 0.05);
    g.stroke();
    g.setLineDash([]);
    const a = cam.analysis;
    if (a && cam.limits) {
      // Balance strip under the feet: the marker is where the body is heading, the band is what the feet can hold.
      const leg = ay - hy;
      const { toe, heel } = cam.limits; // signed, in leg lengths toward camera +x
      const y = Math.min(ht - w / 9, ay + ht * 0.045);
      const out = Math.abs(a.balance) > 0.85;
      g.lineWidth = w / 45;
      g.strokeStyle = 'rgba(255,255,255,0.4)';
      g.beginPath();
      g.moveTo(ax + heel * leg, y);
      g.lineTo(ax + toe * leg, y);
      g.stroke();
      g.fillStyle = out ? '#ff4b3e' : '#7be0c8';
      g.beginPath();
      g.arc(ax + (a.balance > 0 ? toe * a.balance : -heel * a.balance) * leg, y, w / 42, 0, 7);
      g.fill();
    }
    g.strokeStyle = '#ff5a34';
    g.lineWidth = w / 80;
    g.beginPath();
    g.moveTo(ax, hy);
    g.lineTo(hx, hy);
    g.stroke();
    g.fillStyle = '#ff5a34';
    g.beginPath();
    g.arc(hx, hy, w / 55, 0, 7);
    g.fill();
  }
  g.restore();
  if (showStats) {
    const t = cam.tracker;
    const text = cam.tracking ? `${Math.round(t.latency)} ms  ${Math.round(t.fps)} fps  ${t.delegate}` : 'Step back into frame';
    g.font = `600 ${w / 22}px "Barlow Semi Condensed", sans-serif`;
    g.fillStyle = 'rgba(11,24,38,0.75)';
    g.fillRect(0, ht - w / 13, w, w / 13);
    g.fillStyle = cam.tracking ? '#e9f1f7' : '#ffb02e';
    g.fillText(text, w / 40, ht - w / 42);
  }
}
