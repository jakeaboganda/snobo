import { DynamicLighting } from 'three/addons/lighting/DynamicLighting.js';
import SpotLightDataNode from 'three/addons/tsl/lighting/data/SpotLightDataNode.js';
import * as THREE from 'three/webgpu';

const isLamp = (l: THREE.Light): boolean => l instanceof THREE.SpotLight && !l.castShadow;

/** Lamps go through one loop whose length is a number, not part of the shader. Sun and sky are lit the usual way. */
class LampsNode extends THREE.LightsNode {
  static get type(): string { return 'LampsNode'; }

  private readonly lamps: SpotLightDataNode & { setLights(l: THREE.Light[]): unknown };
  private rest: THREE.Light[] = [];

  constructor(most: number) {
    super();
    this.lamps = new SpotLightDataNode(most) as LampsNode['lamps'];
  }

  override setLights(lights: THREE.Light[]): this {
    this.rest = lights.filter((l) => !isLamp(l));
    this.lamps.setLights(lights.filter(isLamp));
    return super.setLights(lights);
  }

  override getBuiltinLights(): THREE.Light[] { return this.rest; }

  override setupLightsNode(builder: THREE.NodeBuilder): ReturnType<THREE.LightsNode['setupLightsNode']> {
    return [...super.setupLightsNode(builder), this.lamps as never];
  }
}

/**
 * With the usual lighting every material is built again when night falls and the lamps come on.
 * three.js's own `DynamicLighting` avoids that, but it batches the sky light too, and shaded sides then turn black.
 */
export class LampLighting extends DynamicLighting {
  constructor(private readonly most: number) { super(); }

  override createNode(lights: THREE.Light[] = []): THREE.LightsNode { return new LampsNode(this.most).setLights(lights); }
}
