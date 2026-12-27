import * as THREE from 'three/webgpu';
import type { Model, ModelRegistry } from '../assets/ModelRegistry.ts';
import { FINISH, shapeDeck, TEMPLATE, topsheet } from '../board/deck.ts';
import type { BoardConfig } from '../board/config.ts';

type Physical = THREE.MeshPhysicalMaterial;
const phys = (o: THREE.MeshPhysicalMaterialParameters): Physical => new THREE.MeshPhysicalMaterial(o);

/** What each named surface of the models is made of. Colours that belong to the board setup are changed in place. */
export function gearMaterials() {
  const steel = phys({ color: '#a9b0b8', metalness: 0.95, roughness: 0.28 });
  return {
    helmet: phys({ color: '#e9e6de', roughness: 0.38, clearcoat: 0.7, clearcoatRoughness: 0.12 }),
    trim: phys({ color: '#22262c', roughness: 0.6 }),
    // A mirrored film over dark glass: hue shifts with the angle.
    lens: phys({ color: '#2a0f08', metalness: 1, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.02, iridescence: 1, iridescenceIOR: 1.9, iridescenceThicknessMinimum: 320, iridescenceThicknessMaximum: 420 }),
    goggle_frame: phys({ color: '#14171b', roughness: 0.45 }),
    strap: phys({ color: '#14766f', roughness: 0.85 }),
    pack: phys({ color: '#2b3a41', roughness: 0.8, sheen: 0.6, sheenRoughness: 0.6, sheenColor: '#4a5a60' }),
    pack_dark: phys({ color: '#15191d', roughness: 0.75 }),
    binding: phys({ color: '#1b1f25', roughness: 0.5, clearcoat: 0.25 }),
    binding_strap: phys({ color: '#22262c', roughness: 0.62 }),
    boot: phys({ color: '#2b2f37', roughness: 0.58, sheen: 0.3, sheenRoughness: 0.5, sheenColor: '#4c535c' }),
    sole: phys({ color: '#0e0f11', roughness: 0.9 }),
    lace: phys({ color: '#b9bec4', roughness: 0.7 }),
    hardware: steel, edge: steel,
    base: phys({ color: '#11151a', roughness: 0.22, clearcoat: 0.3 }),
    sidewall: phys({ color: '#0d0f12', roughness: 0.55 }),
    topsheet: phys({ color: '#ffffff', roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.18 }),
  };
}
export type GearMaterials = ReturnType<typeof gearMaterials>;

const FALLBACK = phys({ color: '#666' });
/** Meshes for some surfaces of one part. */
export function meshes(model: Model, part: string, mats: Record<string, THREE.Material>, only?: readonly string[], rename: Record<string, string> = {}): THREE.Mesh[] {
  const p = model.get(part);
  if (!p) return [];
  return [...p.surfaces].filter(([name]) => !only || only.includes(name)).map(([name, g]) => {
    const m = new THREE.Mesh(g, mats[rename[name] ?? name] ?? FALLBACK);
    m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
    return m;
  });
}

/** A real board: deck shaped by its configuration, with its own graphic. */
export class Deck {
  readonly group = new THREE.Group();
  private readonly meshes = new Map<string, { mesh: THREE.Mesh; from: Float32Array }>();
  private shape = '';
  private look = '';
  private art: { map: THREE.Texture; rough: THREE.Texture } | null = null;
  private wanted: BoardConfig | null = null;

  constructor(private readonly models: ModelRegistry, readonly mats: GearMaterials) {}

  /** Follow the configuration. The graphic is only redrawn when it has changed. */
  async set(c: BoardConfig, drama = 1): Promise<void> {
    this.wanted = c;
    const template = TEMPLATE[c.shape];
    const model = this.shape === template ? null : await this.models.get(template);
    if (this.wanted !== c) return; // overtaken while loading
    if (model) {
      this.shape = template;
      for (const { mesh } of this.meshes.values()) { this.group.remove(mesh); mesh.geometry.dispose(); }
      this.meshes.clear();
      for (const [name, g] of model.get('')!.surfaces) {
        const own = g.clone();
        const n = own.getAttribute('position').count;
        own.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
        const mesh = new THREE.Mesh(own, this.mats[name as keyof GearMaterials] ?? FALLBACK);
        mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false;
        this.group.add(mesh);
        this.meshes.set(name, { mesh, from: (g.getAttribute('position').array as Float32Array).slice() });
      }
    }
    for (const { mesh, from } of this.meshes.values()) shapeDeck(mesh.geometry, from, c, drama);
    this.paint(c);
  }

  private paint(c: BoardConfig): void {
    const { topsheet: top, base, binding, boot } = this.mats;
    base.color.set(c.base); binding.color.set(c.binding); boot.color.set(c.boot);
    const f = FINISH[c.finish];
    top.roughness = f.roughness; top.clearcoat = f.clearcoat;
    const look = [c.topsheetPattern, c.primary, c.accent].join();
    if (look === this.look) return;
    this.look = look;
    this.art?.map.dispose(); this.art?.rough.dispose();
    this.art = topsheet(c);
    top.map = this.art.map; top.roughnessMap = this.art.rough;
    top.needsUpdate = true;
  }

  dispose(): void { for (const { mesh } of this.meshes.values()) mesh.geometry.dispose(); this.art?.map.dispose(); this.art?.rough.dispose(); for (const m of Object.values(this.mats)) m.dispose(); }
}
