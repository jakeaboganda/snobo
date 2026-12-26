import * as THREE from 'three';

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
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.texture.dispose(); }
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

/** Watch on the left wrist: everything worth a glance, and how well the headset is keeping up. */
export class AlpineWatch extends Surface {
  constructor() { super(new THREE.PlaneGeometry(0.11, 0.088), 640, 512, false); }
  show(r: Readings, now: number): void {
    const v = [Math.round(r.speed), Math.round(r.pitch), Math.round(r.elevation), Math.round(Math.abs(r.edge)), natural(r), r.purity === null ? '—' : `${Math.round(r.purity * 100)}%`, r.cue?.text ?? '', Math.round(r.fps), r.ms.toFixed(1)];
    this.draw(v.join('|') + r.target, now, () => {
      this.box(0, 0, 640, 512, 56, BACK);
      this.write(String(v[0]), 210, 150, 150, INK, 'right', 700); this.write('km/h', 222, 150, 40, DIM);
      this.write(`${v[1]}°`, 600, 86, 60, INK, 'right'); this.write('slope', 470, 86, 34, DIM, 'right');
      this.write(`${v[2]} m`, 600, 150, 50, INK, 'right');
      const cell = (x: number, label: string, value: string, tint = INK) => { this.box(x, 178, 188, 142, 20, 'rgba(255,255,255,0.07)'); this.write(value, x + 94, 254, 68, tint, 'center', 700); this.write(label, x + 94, 300, 32, DIM, 'center'); };
      cell(28, r.edge < 0 ? 'heel edge' : 'toe edge', `${v[3]}°`);
      cell(226, 'balances at', String(v[4]));
      cell(424, 'pure carve', String(v[5]), r.purity !== null && r.purity > 0.7 ? GOOD : INK);
      if (r.cue) this.write(r.cue.text, 320, 388, 44, r.cue.good ? GOOD : WARN, 'center', 700, 590);
      const ok = r.fps > r.target * 0.95;
      this.box(28, 424, 584, 62, 18, 'rgba(255,255,255,0.05)');
      this.write(`${v[7]} / ${r.target} Hz`, 50, 468, 40, ok ? GOOD : WARN, 'left', 700); this.write(`${v[8]} ms work`, 590, 468, 40, DIM, 'right');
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
const ROWS_TOP = 160; const ROW = 66; const MENU_W = 1024; const MENU_H = 1160;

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
  show(title: string, lines: string[], rows: MenuRow[]): void { this.title = title; this.lines = lines; this.rows = rows; this.mesh.visible = true; }
  hide(): void { this.mesh.visible = false; this.over = -1; }

  /** Which row lies at this place on the picture, or -1. */
  rowAt(u: number, v: number): number {
    const x = u * MENU_W; const y = (1 - v) * MENU_H - this.top;
    const k = Math.floor(y / ROW);
    return x > 40 && x < MENU_W - 40 && y >= 0 && k < this.rows.length ? k : -1;
  }
  private get top(): number { return ROWS_TOP + this.lines.length * 46; }

  paint(now: number): void {
    if (!this.open) return;
    this.draw(JSON.stringify([this.title, this.lines, this.rows, this.over]), now, () => {
      this.box(0, 0, MENU_W, Math.min(MENU_H, this.top + this.rows.length * ROW + 40), 44, BACK);
      this.write(this.title, 56, 104, 72, INK, 'left', 700, 900);
      this.lines.forEach((l, i) => this.write(l, 56, 164 + i * 46, 36, DIM, 'left', 400, 910));
      this.rows.forEach((r, i) => {
        const y = this.top + i * ROW;
        if (i === this.over) this.box(40, y + 4, MENU_W - 80, ROW - 8, 18, 'rgba(95, 211, 141, 0.28)');
        this.write(r.label, 64, y + 47, 40, INK, 'left', 600, 420);
        if (r.value !== undefined) this.write(r.value, MENU_W - 64, y + 47, 40, i === this.over ? INK : GOOD, 'right', 600, 480);
      });
    });
  }
}
