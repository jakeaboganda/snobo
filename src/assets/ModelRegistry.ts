import * as THREE from 'three/webgpu';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** One moving part of a model: its geometry by material, in its own frame, and where its pivot sits in the model. */
export interface Part { pivot: THREE.Vector3; surfaces: ReadonlyMap<string, THREE.BufferGeometry> }
export type Model = ReadonlyMap<string, Part>;

interface Manifest { models: Record<string, { file: string }> }

/** Loads each model once and shares its geometry with everyone who asks. */
export class ModelRegistry {
  private readonly models = new Map<string, Promise<Model>>();
  private manifest: Promise<Manifest> | null = null;
  private loader: GLTFLoader | null = null;

  constructor(private readonly base: string, readonly renderer: THREE.WebGPURenderer) {}

  private open(): GLTFLoader {
    if (this.loader) return this.loader;
    // Our own models are plain; the decoders are there for anything dropped into assets/external.
    const draco = new DRACOLoader().setDecoderPath(`${this.base}decoders/draco/`);
    const ktx = new KTX2Loader().setTranscoderPath(`${this.base}decoders/basis/`).detectSupport(this.renderer);
    return (this.loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx));
  }

  /** `parts` names the groups that move on their own; everything else becomes the part called ''. */
  get(name: string, parts: readonly string[] = []): Promise<Model> {
    const key = `${name}:${parts.join()}`;
    let m = this.models.get(key);
    if (!m) this.models.set(key, (m = this.load(name, parts)));
    return m;
  }

  private async load(name: string, parts: readonly string[]): Promise<Model> {
    this.manifest ??= fetch(`${this.base}assets/assets.manifest.json`).then((r) => { if (!r.ok) throw new Error(`Model list: ${r.status}`); return r.json() as Promise<Manifest>; });
    const entry = (await this.manifest).models[name];
    if (!entry) throw new Error(`No model called ${name}`);
    const { scene } = await this.open().loadAsync(`${this.base}assets/models/${entry.file.split('/').pop()}`);
    return split(scene, parts);
  }
}

/** Join everything that shares a material and moves together, so a boot is a few draw calls and not twenty. */
export function split(scene: THREE.Object3D, parts: readonly string[]): Model {
  scene.updateMatrixWorld(true);
  const found = new Map<string, { root: THREE.Object3D; lists: Map<string, THREE.BufferGeometry[]> }>();
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    let root: THREE.Object3D = scene;
    for (let up: THREE.Object3D | null = o; up; up = up.parent) if (parts.includes(up.name)) { root = up; break; }
    const key = root === scene ? '' : root.name;
    let part = found.get(key);
    if (!part) found.set(key, (part = { root, lists: new Map() }));
    const g = (o.geometry as THREE.BufferGeometry).clone();
    for (const n of Object.keys(g.attributes)) if (n !== 'position' && n !== 'normal') g.deleteAttribute(n);
    g.applyMatrix4(new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(o.matrixWorld));
    const material = (o.material as THREE.Material).name;
    const list = part.lists.get(material);
    if (list) list.push(g); else part.lists.set(material, [g]);
  });
  return new Map([...found].map(([key, { root, lists }]) => [key, {
    pivot: new THREE.Vector3().setFromMatrixPosition(root.matrixWorld),
    surfaces: new Map([...lists].map(([material, gs]) => {
      const mixed = gs.some((g) => g.index) && gs.some((g) => !g.index);
      const all = mixed ? gs.map((g) => (g.index ? g.toNonIndexed() : g)) : gs;
      return [material, all.length === 1 ? all[0] : mergeGeometries(all)];
    })),
  }]));
}
