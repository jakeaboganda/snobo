import * as THREE from 'three/webgpu';
import { drawQr } from '../ui/qr.ts';

const FONT = '"Barlow Semi Condensed", sans-serif';
const INK = '#f2f6f8'; const DIM = '#9fb2bf'; const GOOD = '#5fd38d'; const WARN = '#ffb347'; const BACK = 'rgba(12, 20, 28, 0.9)';

/** A drawing on a surface in the world. Redrawn only when what it says has changed, and at most twelve times a second. */
class Surface {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  protected readonly c: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private said = '';
  private at = -1;
  /** How often it has been drawn, for tests. */
  drawn = 0;

  constructor(geometry: THREE.BufferGeometry, readonly width: number, readonly height: number, onTop: boolean) {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    this.c = canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, toneMapped: false, fog: false, depthTest: !onTop, depthWrite: false }));
    this.mesh.renderOrder = onTop ? 20 : 10;
    this.mesh.frustumCulled = false;
  }

  protected draw(says: string, now: number, paint: (c: CanvasRenderingContext2D) => void): void {
    if (says === this.said || (now - this.at < 1 / 12 && now >= this.at)) return;
    this.said = says; this.at = now; this.drawn++;
    this.c.clearRect(0, 0, this.width, this.height);
    paint(this.c);
    this.texture.needsUpdate = true;
  }
  protected box(x: number, y: number, w: number, h: number, r: number, fill: string): void { this.c.fillStyle = fill; this.c.beginPath(); this.c.roundRect(x, y, w, h, r); this.c.fill(); }
  protected write(text: string, x: number, y: number, size: number, fill = INK, align: CanvasTextAlign = 'left', weight = 600, room?: number): void {
    this.c.font = `${weight} ${size}px ${FONT}`; this.c.textAlign = align; this.c.textBaseline = 'alphabetic'; this.c.fillStyle = fill;
    this.c.fillText(text, x, y, room);
  }
  /** Turn the picture on its surface. */
  protected turnTo(a: number): void { this.texture.center.set(0.5, 0.5); this.texture.rotation = a; }
  dispose(): void { this.mesh.traverse((o) => { if (o instanceof THREE.Mesh && o !== this.mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } }); this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.texture.dispose(); }
}

export interface Readings {
  /** km/h, degrees, metres above the sea. */
  speed: number; pitch: number; elevation: number;
  /** Edge angle now, and where the arc would balance on lean alone; null when nothing would. */
  edge: number; natural: number | null;
  /** 0..1 share of clean carving, or null before the first turn. */
  purity: number | null;
  cue: { text: string; good: boolean } | null;
  fps: number; target: number; ms: number;
}
const natural = (r: Readings) => (r.natural === null ? '—' : `${Math.round(r.natural)}°`);

/** How far the watch sits round the wrist toward the eyes. */
const WATCH_TILT = (20 * Math.PI) / 180;
/** Radius of the jacket cuff the watch is strapped round. */
const CUFF = 0.0655;
/**
 * Watch on the left wrist: a slim case curved round the cuff, on a strap. The forearm runs along the mesh's y and
 * the face looks along its z; the origin lies on the forearm's axis.
 */
export class AlpineWatch extends Surface {
  constructor() {
    const size = 0.078;
    const arc = size / CUFF;
    const bent = (r: number, tall: number, a: number, parts: number, open = true) => new THREE.CylinderGeometry(r, r, tall, parts, 1, open, -a / 2, a);
    super(bent(CUFF + 0.0092, size, arc, 16), 512, 512, false);
    const plastic = new THREE.MeshStandardMaterial({ color: '#191d22', roughness: 0.45, metalness: 0.3, side: THREE.DoubleSide });
    const rubber = new THREE.MeshStandardMaterial({ color: '#23282e', roughness: 0.85, side: THREE.DoubleSide });
    // Case: an outer skin a little larger than the glass, with walls down to the sleeve.
    const w = size + 0.01; const a = w / CUFF; const top = CUFF + 0.0086; const low = CUFF - 0.004;
    const wall = (y: number) => new THREE.RingGeometry(low, top, 16, 1, Math.PI / 2 - a / 2, a).rotateX(-Math.PI / 2).rotateY(Math.PI).translate(0, y, 0);
    const end = (s: number) => new THREE.PlaneGeometry(top - low, w).rotateY(0).translate((top + low) / 2, 0, 0).rotateY(-Math.PI / 2 + (s * a) / 2);
    for (const g of [bent(top, w, a, 16), wall(w / 2), wall(-w / 2), end(1), end(-1)]) this.mesh.add(new THREE.Mesh(g, plastic));
    // Strap all the way round, with a keeper either side of the case.
    this.mesh.add(new THREE.Mesh(new THREE.CylinderGeometry(CUFF + 0.0015, CUFF + 0.0015, 0.03, 32, 1, true), rubber));
    this.mesh.add(new THREE.Mesh(new THREE.CylinderGeometry(CUFF + 0.0035, CUFF + 0.0035, 0.036, 32, 1, true, a / 2, 0.35), plastic), new THREE.Mesh(new THREE.CylinderGeometry(CUFF + 0.0035, CUFF + 0.0035, 0.036, 32, 1, true, -a / 2 - 0.35, 0.35), plastic));
  }
  /**
   * Strap it to the drawn cuff. It sits up to 20 degrees round toward the wearer's eyes, and its figures turn
   * upright for whichever way the forearm lies across the view. Everything is given in the world.
   */
  strap(w: { at: THREE.Vector3; along: THREE.Vector3; out: THREE.Vector3 }, eye: THREE.Vector3, right: THREE.Vector3): void {
    const lying = w.along.dot(right);
    this.across = Math.abs(lying) > (this.across ? 0.6 : 0.8) ? Math.sign(lying) : 0;
    const to = eye.clone().sub(w.at);
    to.addScaledVector(w.along, -to.dot(w.along)).normalize();
    const round = Math.atan2(w.out.clone().cross(to).dot(w.along), w.out.dot(to));
    const out = w.out.clone().applyAxisAngle(w.along, Math.max(-WATCH_TILT, Math.min(WATCH_TILT, round)));
    this.mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(w.along.clone().cross(out), w.along, out));
    this.mesh.position.copy(w.at);
    // 0 along the forearm, +1 or -1 a quarter turned.
    this.turnTo((this.across * Math.PI) / 2);
  }
  private across = 0;
  show(r: Readings, now: number): void {
    const v = [Math.round(r.speed), Math.round(Math.abs(r.edge)), natural(r), r.purity === null ? '—' : `${Math.round(r.purity * 100)}%`, Math.round(r.pitch), Math.round(r.fps)];
    this.draw(v.join('|') + r.target, now, () => {
      this.box(0, 0, 512, 512, 60, '#0a0f14');
      this.write(String(v[0]), 330, 176, 176, INK, 'right', 700); this.write('km/h', 344, 176, 50, DIM);
      this.box(40, 212, 432, 3, 1, 'rgba(255,255,255,0.18)');
      // Edge now against the one that would balance on lean alone.
      this.write(`${v[1]}°`, 40, 312, 92, INK, 'left', 700); this.write(`/ ${v[2]}`, 190, 312, 62, DIM);
      this.write(r.edge < 0 ? 'Heel' : 'Toe', 472, 306, 50, DIM, 'right');
      this.write(String(v[3]), 40, 414, 78, r.purity !== null && r.purity > 0.7 ? GOOD : INK, 'left', 700); this.write('Purity', 40, 462, 40, DIM);
      this.write(`${v[4]}°`, 472, 414, 78, INK, 'right', 700); this.write('Pitch', 472, 462, 40, DIM, 'right');
      // One quiet lamp for the frame rate; the number shows only when it falls short.
      const ok = r.fps > r.target * 0.95;
      this.box(248, 440, 16, 16, 8, ok ? GOOD : WARN);
      if (!ok) this.write(`${v[5]} Hz`, 256, 426, 36, WARN, 'center');
    });
  }
}

/** Slim bar low in the goggles, 1.8 m away so the eyes need not refocus. */
export class VisorBar extends Surface {
  constructor() { super(new THREE.PlaneGeometry(0.86, 0.108), 1024, 128, true); this.mesh.position.set(0, -0.62, -1.69); this.mesh.lookAt(0, 0, 0); this.mesh.material.opacity = 0.88; }
  show(r: Readings, now: number, notice: string | null): void {
    const text = notice ?? r.cue?.text ?? '';
    this.draw([Math.round(r.speed), Math.round(r.edge), natural(r), text].join('|'), now, () => {
      this.box(0, 0, 1024, 128, 40, 'rgba(12, 20, 28, 0.62)');
      this.write(String(Math.round(r.speed)), 130, 88, 78, INK, 'right', 700); this.write('km/h', 140, 88, 32, DIM);
      this.write(text, 512, 82, 48, notice || r.cue?.good ? GOOD : WARN, 'center', 700, 520);
      this.write(`${Math.round(Math.abs(r.edge))}°`, 984, 88, 78, INK, 'right', 700);
    });
  }
}

export interface MenuRow { id: string; label: string; value?: string }
const QR = 420; const ROWS_TOP = 160; const ROW = 66; const MENU_W = 1024; const MENU_H = 1160;

/** Curved menu in front of the rider, worked with a pointer from either hand. */
export class VrMenu extends Surface {
  rows: MenuRow[] = [];
  private title = ''; private lines: string[] = [];
  /** Row under the pointer. */
  over = -1;
  constructor() {
    const R = 1.7; const arc = 0.78;
    // Seen from the middle of the circle, so the picture has to run the other way round.
    const g = new THREE.CylinderGeometry(R, R, (R * arc * MENU_H) / MENU_W, 24, 1, true, Math.PI - arc / 2, arc);
    const uv = g.getAttribute('uv'); for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
    super(g, MENU_W, MENU_H, true);
    this.mesh.material.side = THREE.BackSide;
    this.mesh.visible = false;
  }
  get open(): boolean { return this.mesh.visible; }
  private code = '';
  /** `code` is shown as a QR code under the lines. */
  show(title: string, lines: string[], rows: MenuRow[], code = ''): void { this.title = title; this.lines = lines; this.rows = rows; this.code = code; this.mesh.visible = true; }
  hide(): void { this.mesh.visible = false; this.over = -1; }

  /** Which row lies at this place on the picture, or -1. */
  rowAt(u: number, v: number): number {
    const x = u * MENU_W; const y = (1 - v) * MENU_H - this.top;
    const k = Math.floor(y / this.row);
    return x > 40 && x < MENU_W - 40 && y >= 0 && k < this.rows.length ? k : -1;
  }
  /** Rows stand closer when there are many, so that the last one, the way out, is always on the panel. */
  private get row(): number { return Math.min(ROW, (MENU_H - this.top - 40) / Math.max(1, this.rows.length)); }
  private get top(): number { return ROWS_TOP + this.lines.length * 46 + (this.code ? QR + 30 : 0); }

  paint(now: number): void {
    if (!this.open) return;
    this.draw(JSON.stringify([this.title, this.lines, this.rows, this.over, this.code]), now, () => {
      this.box(0, 0, MENU_W, Math.min(MENU_H, this.top + this.rows.length * this.row + 40), 44, BACK);
      this.write(this.title, 56, 104, 72, INK, 'left', 700, 900);
      this.lines.forEach((l, i) => this.write(l, 56, 164 + i * 46, 36, DIM, 'left', 400, 910));
      if (this.code) drawQr(this.c, this.code, (MENU_W - QR) / 2, this.top - QR - 20, QR);
      this.rows.forEach((r, i) => {
        const y = this.top + i * this.row;
        if (i === this.over) this.box(40, y + 4, MENU_W - 80, this.row - 8, 18, 'rgba(95, 211, 141, 0.28)');
        this.write(r.label, 64, y + this.row / 2 + 14, 40, INK, 'left', 600, 420);
        if (r.value !== undefined) this.write(r.value, MENU_W - 64, y + this.row / 2 + 14, 40, i === this.over ? INK : GOOD, 'right', 600, 480);
      });
    });
  }
}
