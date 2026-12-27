import * as THREE from 'three/webgpu';

export interface Part { geometry: THREE.BufferGeometry; at?: THREE.Matrix4; /** For shapes without colours of their own. */ color?: THREE.ColorRepresentation }

/** One shape out of many, with position, normal and colour only. Each part keeps its own look in the colours. */
export function fuse(parts: readonly Part[]): THREE.BufferGeometry {
  let vertices = 0; let corners = 0;
  for (const { geometry: g } of parts) { vertices += g.getAttribute('position').count; corners += g.index?.count ?? g.getAttribute('position').count; }
  const pos = new Float32Array(vertices * 3); const nor = new Float32Array(vertices * 3); const col = new Float32Array(vertices * 3);
  const index = new Uint32Array(corners);
  const v = new THREE.Vector3(); const n3 = new THREE.Matrix3(); const c = new THREE.Color(); const still = new THREE.Matrix4();
  let base = 0; let k = 0;
  for (const { geometry: g, at = still, color } of parts) {
    const p = g.getAttribute('position'); const n = g.getAttribute('normal'); const own = color === undefined ? g.getAttribute('color') : undefined;
    n3.getNormalMatrix(at);
    c.set(color ?? '#fff');
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(at).toArray(pos, (base + i) * 3);
      v.fromBufferAttribute(n, i).applyMatrix3(n3).normalize().toArray(nor, (base + i) * 3);
      (own ? c.fromBufferAttribute(own, i) : c).toArray(col, (base + i) * 3);
    }
    const count = g.index?.count ?? p.count;
    for (let i = 0; i < count; i++) index[k++] = base + (g.index ? g.index.getX(i) : i);
    base += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}

/** Marks something that will be moved later, so `bake` leaves it alone. */
export function moves<T extends THREE.Object3D>(o: T): T { o.userData.moves = true; return o; }

/**
 * Everything in `group` that stands still and wears `material` becomes one mesh, and all its lines one set
 * of lines. The parts are taken out of the group. Returns what now needs disposing.
 */
export function bake(group: THREE.Group, material: THREE.Material): { dispose(): void }[] {
  group.updateMatrixWorld(true);
  const home = group.matrixWorld.clone().invert();
  const parts: Part[] = []; const gone: THREE.Object3D[] = []; const old = new Set<THREE.BufferGeometry>();
  const cables: number[] = []; let paint: THREE.LineBasicMaterial | null = null;
  const m = new THREE.Matrix4(); const a = new THREE.Vector3();
  const visit = (o: THREE.Object3D) => {
    if (o.userData.moves) return;
    if (o instanceof THREE.InstancedMesh && o.material === material) {
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m);
        if (m.elements[0] || m.elements[5]) parts.push({ geometry: o.geometry, at: new THREE.Matrix4().multiplyMatrices(home, o.matrixWorld).multiply(m) });
      }
      old.add(o.geometry); gone.push(o);
    } else if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) && o.material === material) {
      parts.push({ geometry: o.geometry, at: new THREE.Matrix4().multiplyMatrices(home, o.matrixWorld) });
      old.add(o.geometry); gone.push(o);
    } else if (o instanceof THREE.Line) {
      const p = o.geometry.getAttribute('position');
      m.multiplyMatrices(home, o.matrixWorld);
      for (let i = 1; i < p.count; i++) for (const j of [i - 1, i]) cables.push(...a.fromBufferAttribute(p, j).applyMatrix4(m).toArray());
      paint = o.material as THREE.LineBasicMaterial;
      old.add(o.geometry); gone.push(o);
    }
    for (const c of o.children) visit(c);
  };
  visit(group);
  const made: { dispose(): void }[] = [];
  if (parts.length) {
    const mesh = new THREE.Mesh(fuse(parts), material);
    mesh.castShadow = true;
    mesh.matrixAutoUpdate = false;
    group.add(mesh); made.push(mesh.geometry);
  }
  if (cables.length && paint) {
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(cables, 3));
    const lines = new THREE.LineSegments(g, paint);
    lines.matrixAutoUpdate = false;
    group.add(lines); made.push(g);
  }
  for (const o of gone) { o.removeFromParent(); if (o instanceof THREE.InstancedMesh) o.dispose(); }
  for (const g of old) g.dispose();
  return made;
}
