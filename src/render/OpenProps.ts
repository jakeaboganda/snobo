import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { signPosts, type SignColor, type SignLine, type SignPost } from '../terrain/junctions.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import type { PisteNetwork } from '../terrain/PisteNetwork.ts';
import { box, FONT } from './shapes.ts';

const PAINT: Record<SignColor, string> = { green: '#1b8a4a', red: '#c4261d', black: '#17191c' };
/** Boundary poles and boards are put up this close to the viewer, metres. */
const POLES = 260;
const BOARDS = 240;
const MOST = 900;

/** One or two boards on a post, each with its arrow, Japanese name and English name. */
function boardTexture(lines: SignLine[]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 190 * lines.length;
  const g = canvas.getContext('2d')!;
  lines.forEach((l, i) => {
    const y = i * 190;
    g.fillStyle = '#ffffff';
    g.fillRect(0, y, 640, 190);
    g.fillStyle = PAINT[l.color];
    g.fillRect(8, y + 8, 624, 174);
    g.fillStyle = '#ffffff';
    g.strokeStyle = '#ffffff';
    g.lineWidth = 15;
    g.lineCap = g.lineJoin = 'round';
    const cx = l.arrow === 'right' ? 566 : 74;
    g.save();
    g.translate(cx, y + 95);
    g.rotate(l.arrow === 'ahead' ? Math.PI / 2 : l.arrow === 'right' ? Math.PI : 0);
    g.beginPath(); g.moveTo(38, 0); g.lineTo(-36, 0); g.moveTo(-6, -32); g.lineTo(-38, 0); g.lineTo(-6, 32); g.stroke();
    g.restore();
    const x = l.arrow === 'right' ? 28 : 136;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    const write = (text: string, size: number, weight: number, at: number) => {
      do g.font = `${weight} ${size}px ${FONT}`; while (g.measureText(text).width > 474 && (size -= 2) > 18);
      g.fillText(text, x, at);
    };
    write(l.ja, 74, 700, y + (l.en ? 72 : 97));
    if (l.en) write(l.en, 46, 600, y + 139);
  });
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Poles and signs of a whole mountain. Only those near the viewer exist. */
export class OpenProps {
  readonly group = new THREE.Group();
  readonly posts: SignPost[];
  private readonly at: Float32Array;
  private readonly poles: THREE.InstancedMesh;
  private readonly up = new Map<SignPost, { group: THREE.Group; free(): void }>();
  private readonly from = new THREE.Vector2(Infinity, 0);
  private readonly tmp = new THREE.Matrix4();

  constructor(private readonly m: Mountain, private readonly solid: THREE.Material, pole: THREE.BufferGeometry) {
    const net = m.network as PisteNetwork;
    const q = { s: 0, d: 0, tx: 0, tz: 0 };
    const at: number[] = [];
    for (const p of net.pieces) {
      if (p.link) continue;
      for (let s = p.s0 + 6; s < p.s1; s += 14) for (const side of [-1, 1]) {
        const c = net.at(s, side * (p.half + 0.4));
        // None where another run joins, and none in the middle of a lift station.
        if (net.beyond(net.nearest(c.x, c.z, q)) < 0.1 || m.atStation(c.x, c.z, 1)) continue;
        at.push(c.x, c.z);
      }
    }
    this.posts = signPosts(net).filter((p) => !m.atStation(p.x, p.z, 1));
    // No pole stands where it would hide a board from those riding down to it.
    this.at = Float32Array.from(at.flatMap((x, i) => {
      if (i % 2) return [];
      const z = at[i + 1];
      return this.posts.some((p) => { const dx = x - p.x; const dz = z - p.z; const along = dx * p.tx + dz * p.tz; return along < 3 && along > -13 && Math.abs(dz * p.tx - dx * p.tz) < 4; }) ? [] : [x, z];
    }));
    this.poles = new THREE.InstancedMesh(pole, solid, MOST);
    this.poles.castShadow = true;
    this.poles.frustumCulled = false;
    this.poles.count = 0;
    this.group.add(this.poles);
  }

  update(eye: THREE.Vector3): void {
    if (Math.hypot(eye.x - this.from.x, eye.z - this.from.y) < 25) return;
    this.from.set(eye.x, eye.z);
    const { at, poles, m } = this;
    let n = 0;
    for (let i = 0; i < at.length && n < MOST; i += 2) {
      const dx = at[i] - eye.x;
      const dz = at[i + 1] - eye.z;
      if (dx * dx + dz * dz > POLES * POLES) continue;
      poles.setMatrixAt(n++, this.tmp.makeRotationZ((((i / 2) * 37) % 7 - 3) * 0.02).setPosition(at[i], m.field.getHeightAt(at[i], at[i + 1]) - 0.1, at[i + 1]));
    }
    poles.count = n;
    poles.instanceMatrix.needsUpdate = true;
    for (const p of this.posts) {
      const near = Math.hypot(p.x - eye.x, p.z - eye.z);
      const there = this.up.get(p);
      if (!there && near < BOARDS) this.raise(p);
      else if (there && near > BOARDS + 60) { this.group.remove(there.group); there.free(); this.up.delete(p); }
    }
  }

  private raise(p: SignPost): void {
    const n = p.lines.length;
    const h = 0.92 * n;
    const tex = boardTexture(p.lines);
    const mat = new THREE.MeshLambertMaterial({ map: tex });
    const face = new THREE.PlaneGeometry(3.1, h);
    const front = new THREE.Mesh(face, mat);
    const mid = 1.75 + h / 2;
    front.position.set(0, mid, 0.06);
    const frame = mergeGeometries([
      box(3.22, h + 0.12, 0.06, 0, mid, 0, '#6d5a45'), box(0.1, mid + h / 2 + 0.9, 0.1, -1.2, (mid + h / 2 - 0.7) / 2, -0.06, '#6d5a45'), box(0.1, mid + h / 2 + 0.9, 0.1, 1.2, (mid + h / 2 - 0.7) / 2, -0.06, '#6d5a45'),
      box(3.3, 0.14, 0.24, 0, mid + h / 2 + 0.1, 0, '#f4f8fb'),
    ]);
    const stand = new THREE.Mesh(frame, this.solid);
    stand.castShadow = true;
    const group = new THREE.Group();
    group.add(front, stand);
    group.position.set(p.x, this.m.field.getHeightAt(p.x, p.z) - 0.2, p.z);
    group.rotation.y = Math.atan2(-p.tx, -p.tz) + p.side * 0.35; // face uphill, toed in to the run
    this.group.add(group);
    this.up.set(p, { group, free: () => { tex.dispose(); mat.dispose(); face.dispose(); frame.dispose(); } });
  }

  dispose(): void { for (const u of this.up.values()) u.free(); this.poles.dispose(); }
}
