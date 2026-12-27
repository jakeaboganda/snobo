import * as THREE from 'three/webgpu';
import { abs, acos, attribute, cameraPosition, cameraViewMatrix, clamp, cos, degrees, diffuseColor, distance, Discard, dot, exp, float, floor, Fn, fract, fwidth, If, ivec2, length, max, min, mix, normalize, normalWorldGeometry, positionGeometry, positionWorld, pow, property, reflect, select, sign, sin, smoothstep, sqrt, step, texture, uniform, varying, vec2, vec3, vec4 } from '../rendering/tsl.ts';
import { fbm, hash21, scattered, shared, vnoise, woodsColor, woodsMask, type Node } from './atmosphere.ts';
import { farRelief, freshIce, patchVertex, reliefLookup, type ReliefUniforms } from './reliefMap.ts';
import { snowLookup, type SnowGridUniforms } from './snowGrid.ts';
import { cliff, rockNormal } from '../rendering/terrain/cliffs.ts';
import { photoWoods } from '../rendering/terrain/aerial.ts';
import { trenchAt } from '../rendering/terrain/trench.ts';

const SHADE_TRUE = uniform(1);
/** Whether the baked tree shade fits the present sun. The same for all terrain. */
export const shadeFits = SHADE_TRUE;
export const shadeUniforms = () => ({
  /** Shade of the trees, seen from above. */
  uShade: texture(new THREE.DataTexture(new Uint8Array(4), 1, 1)),
  uShadeBox: uniform(new THREE.Vector4(0, 0, 1, 1)),
  /** Past this distance from the camera the map no longer applies. */
  uShadeFar: uniform(1e9),
  /** 0 when the sun no longer stands where it did when the map was drawn. */
  uShadeTrue: SHADE_TRUE,
});
export type ShadeUniforms = ReturnType<typeof shadeUniforms>;

const TAU = Math.PI * 2;
/** Worked out once with the colour, then read again by roughness, normal and light. */
const say = (name: string, type = 'float'): Node => property(type, `snow_${name}`);
const S = {
  ice: say('ice'), polished: say('polished'), scrape: say('scrape'), rough: say('rough'), hollow: say('hollow'), shade: say('shade'),
  footprint: say('footprint'), rock: say('rock'), cut: say('cut'), normal: say('normal', 'vec3'),
};

/** Snow lets light in and out again, throws the shadows of its own bumps, glitters, and shines where it has turned to ice. */
class SnowLight extends THREE.PhysicalLightingModel {
  private glow: Node = null;
  constructor(private readonly tiles: ShadeUniforms) { super(); }

  override start(builder: Node): void { this.glow = vec3(0).toVar('snowGlow'); super.start(builder); }

  override direct(data: Node, builder: Node): void {
    super.direct(data, builder);
    // Light that enters the snow and comes out again: it creeps round into the shade, a little blue.
    const facing = dot(S.normal, cameraWorld(data.lightDirection)).toVar();
    const creep = max(0, facing.add(0.35).div(1.35)).sub(max(0, facing));
    // Seen against the sun, thin edges and lips light up from within.
    const through = pow(clamp(dot(cameraWorld(data.lightDirection).negate(), normalize(cameraPosition.sub(positionWorld))), 0, 1), 3).mul(0.16);
    this.glow.addAssign(vec3(0.72, 0.86, 1).mul(creep.add(through)).mul(data.lightColor).mul(diffuseColor.rgb).mul(0.55 / Math.PI).mul(S.ice.oneMinus()).mul(S.rock.oneMinus()));
  }

  /** The last step of the indirect light, so everything is summed up by now. */
  override ambientOcclusion(builder: Node): void {
    super.ambientOcclusion(builder);
    const light = builder.context.reflectedLight as Record<'directDiffuse' | 'directSpecular' | 'indirectDiffuse' | 'indirectSpecular', Node>;
    const t = this.tiles as Record<keyof ShadeUniforms, Node>;
    const xz: Node = positionWorld.xz;
    // Where trees are drawn as pictures, their shade comes from the baked map.
    const fromTrees = distance(xz, shared.uTreeCenter.xz as Node).toVar();
    const away = smoothstep(54, 72, fromTrees).mul(smoothstep(t.uShadeFar.mul(0.85), t.uShadeFar, fromTrees).oneMinus());
    const shade = max(t.uShade.sample(xz.sub(t.uShadeBox.xy).mul(t.uShadeBox.zw)).r.mul(away).mul(t.uShadeTrue), S.shade.mul(0.9)).oneMinus().toVar();
    light.directDiffuse.assign(light.directDiffuse.add(this.glow).mul(shade));
    light.directSpecular.mulAssign(shade);
    light.indirectDiffuse.mulAssign(S.hollow.mul(0.45).oneMinus().mul(S.cut.mul(0.3).oneMinus()));
    // Shadowed snow is lit by blue sky alone.
    const lit = clamp(dot(light.directDiffuse, vec3(0.6)), 0, 1);
    light.indirectDiffuse.mulAssign(mix(vec3(1), mix(vec3(0.74, 0.87, 1.06), vec3(1), smoothstep(0, 0.3, lit)), shared.uClear));
    // Ice hands back sky and sun where snow scatters them. What it reflects no longer comes out as white, so
    // seen at a low angle, far ahead, it shines cool against the matt snow, and blazes toward the sun.
    const eye: Node = normalize(cameraPosition.sub(positionWorld)).toVar();
    const shine = clamp(S.polished.add(S.scrape.mul(0.5)), 0, 1).toVar();
    If(shine.greaterThan(0.01), () => {
      const face = S.normal;
      const nv = clamp(dot(face, eye), 0, 1).oneMinus().toVar();
      const graze = pow(nv, 3).toVar();
      const mirror = min(0.92, pow(nv, 2.2).mul(0.55).add(0.07).add(graze.mul(0.32))).mul(shine).toVar();
      const back = reflect(eye.negate(), face).toVar();
      const above = mix(shared.uFog, scattered(normalize(vec3(back.x, max(back.y, 0.04), back.z)), shared.uSunDir), shared.uClear);
      light.directDiffuse.mulAssign(mirror.oneMinus());
      light.indirectDiffuse.mulAssign(mirror.oneMinus());
      light.indirectSpecular.assign(mix(light.indirectSpecular, above.mul(mirror), shine));
      const nh = clamp(dot(face, normalize(eye.add(shared.uSunDir))), 0, 1);
      const lobe = nh.mul(nh).mul(0.05 - 1).add(1).toVar();
      const glare = float(0.05 / Math.PI).div(lobe.mul(lobe)).mul(mirror.mul(0.6).add(graze.mul(shine).mul(0.35)).add(0.04));
      light.directSpecular.addAssign(shared.uHaze.mul(3).mul(glare).mul(clamp(dot(face, shared.uSunDir), 0, 1)).mul(shade).mul(shared.uClear).mul(shared.uDay));
    });
    // Sun glints off single crystals: each cell catches the light only from its own narrow angle.
    const cellPx = S.footprint.mul(40).mul(shared.uLite.mul(1.5).add(1));
    If(cellPx.lessThan(1.1), () => {
      const g: Node = xz.mul(40).toVar();
      const cell = floor(g).toVar();
      const flash = S.rock.oneMinus().mul(pow((sin(hash21(cell).mul(251).add(dot(eye, vec3(17, 31, 23)).mul(2.4))) as Node).mul(0.5).add(0.5), 26));
      const glint = step(0.9, hash21(cell.add(71.3))).mul(flash).mul(smoothstep(0.10, 0.34, length(fract(g).sub(0.5))).oneMinus()).mul(smoothstep(0.35, 1.1, cellPx).oneMinus());
      light.directSpecular.addAssign(light.directDiffuse.mul(glint).mul(4.5).mul(shared.uClear));
    });
  }
}
/** A direction from the camera's frame to the world's. */
const cameraWorld = (v: Node): Node => (vec4(v, 0) as Node).mul(cameraViewMatrix).xyz;

export class SnowMaterial extends THREE.MeshStandardNodeMaterial {
  constructor(private readonly tiles: ShadeUniforms) { super({ color: 0xffffff, roughness: 0.86, metalness: 0 }); }
  override setupLightingModel(): THREE.PhysicalLightingModel { return new SnowLight(this.tiles); }
}

/**
 * PBR snow with corduroy that follows the run. Per-vertex `aRun` carries (lateral offset, lateral
 * direction x, lateral direction z) and `aSnow` carries (groomed, powder) weights. Around the rider the
 * live snow grid adds grooves, scraped swaths, ploughed snow and the icy patches the solver feels.
 * With `patch`, for the finely meshed square around the rider; without, for the terrain it replaces there.
 */
export function createSnowMaterial(tiles: ShadeUniforms, grid: SnowGridUniforms, bumps: ReliefUniforms, patch: boolean): SnowMaterial {
  const mat = new SnowMaterial(tiles);
  const u = bumps as Record<keyof ReliefUniforms, Node>;
  const map = reliefLookup(bumps);
  const { snowAt, gridFade, relief, CELL } = snowLookup(grid);
  const trench = (p: Node, eye: Node, n0: Node, near: Node): Node => (trenchAt(relief, near) as unknown as (...a: Node[]) => Node)(p, eye, n0);
  const at = patch ? patchVertex(bumps) : null;
  const micro: Node = attribute('aMicro', 'vec4');
  // The run's own kind of snow rides along in the half width, as hundreds.
  const packed = floor(micro.y.add(1).mul(0.01));
  const world: Node = positionWorld;
  const xz: Node = world.xz;
  const vRun: Node = varying(at ? at.run : attribute('aRun', 'vec3'));
  const vSnow: Node = varying(at ? at.snow : attribute('aSnow', 'vec2'));
  const vKind: Node = varying(at ? at.kind : packed);
  const vDown: Node = varying(at ? at.down : micro.x);
  const smooth: Node = varying(at ? at.normal : normalWorldGeometry);
  const vMicro: Node = at ? vec4(0) : varying(vec4(micro.x, micro.y.sub(packed.mul(100)), micro.z, micro.w));
  mat.positionNode = at ? at.at : positionGeometry;

  mat.colorNode = Fn(() => {
    const n0: Node = normalize(smooth).toVar();
    // Ground covered by one pixel, metres. Taken from distance and the smooth slope: derivatives of the
    // position jump at every triangle edge and would print the mesh onto the snow.
    const ray: Node = cameraPosition.sub(world).toVar();
    const far = length(ray).toVar();
    const eye: Node = ray.div(far).toVar();
    const perPixel = far.mul(0.7).mul(length(fwidth(eye))).mul(1.2).toVar();
    const slant = float(1).div(max(0.06, abs(dot(n0, eye)))).toVar();
    const footprint = perPixel.mul(slant).toVar();
    const along = dot(vRun.yz, normalize(eye.xz.add(1e-5))).div(max(1e-4, length(vRun.yz)));
    const acrossRun = max(perPixel.mul(sqrt(along.mul(along).mul(slant.mul(slant).sub(1)).add(1))), 1e-5).toVar();
    if (!patch) Discard((u.uPatch.w.greaterThan(0.5) as Node).and(max(abs(xz.x.sub(u.uPatch.x)), abs(xz.y.sub(u.uPatch.y))).lessThan(u.uPatch.z)));

    const groomed = smoothstep(0.25, 0.75, vSnow.x).toVar();
    // What riding has done here: loose snow, compaction, trench depth, scrape.
    const near = gridFade(xz).toVar();
    /** Lip height, packing, trench depth, scrape. */
    const ridden: Node = vec4(0).toVar();
    const fresh = float(0).toVar();
    const cutShade = float(0).toVar();
    // Where the line of sight really ends: down in a trench, or on its far wall.
    const sunk: Node = vec2(xz).toVar();
    If(near.greaterThan(0), () => {
      const hit: Node = trench(xz, eye, n0, near).toVar();
      sunk.assign(hit.xy);
      cutShade.assign(hit.w.mul(near).mul(shared.uClear));
      const raw: Node = snowAt(sunk).toVar();
      ridden.assign(vec4(raw.y, min(1, raw.z.mul(2)), raw.x, max(0, raw.z.mul(2).sub(1))).mul(near));
      fresh.assign(exp((grid.uSnowNow as Node).sub(raw.w).max(0).div(-45)));
    });
    // Condition of the snow right here: 0 fresh, 1 chop, 2 moguls, 3 storm, below 0 for untouched powder.
    const slopeNow = select(vKind.lessThan(0.5), u.uSlope, select(vKind.lessThan(1.5), float(2), select(u.uSlope.lessThan(0.5), float(-1), float(3)))).toVar();
    // The bumps, piles and ice the solver rides on: from the map near the rider, worked out again far away.
    const bump3: Node = vec3(0).toVar();
    const slope2: Node = vec2(0).toVar();
    const hollow = float(0).toVar();
    const thrown = float(0).toVar();
    if (patch) {
      const c = map.reliefTexel(xz).toVar();
      // Height, slope and curvature of a cubic surface through the cells, so no cell shows as a flat tile.
      const cellAt: Node = xz.sub(u.uReliefOrigin).mul(map.perMetre).toVar();
      const base: Node = ivec2(floor(cellAt)).toVar();
      const f: Node = fract(cellAt).toVar();
      const g: Node = f.oneMinus().toVar();
      const weights = (a: Node, b: Node): Node[][] => {
        const mid = (v: Node) => v.mul(v).mul(v.mul(3).sub(6)).add(4).div(6);
        return [
          [b.mul(b).mul(b).div(6), mid(a), mid(b), a.mul(a).mul(a).div(6)],
          [b.mul(b).mul(-0.5), a.mul(a).mul(1.5).sub(a.mul(2)), b.mul(2).sub(b.mul(b).mul(1.5)), a.mul(a).mul(0.5)],
          [b, a.mul(3).sub(2), b.mul(3).sub(2), a],
        ].map((l) => l.map((w) => w.toVar()));
      };
      const [wx, dx, cx] = weights(f.x, g.x);
      const [wy, dy, cy] = weights(f.y, g.y);
      const height = float(0).toVar();
      const curve = float(0).toVar();
      for (let j = 0; j < 4; j++) {
        const row = [0, 1, 2, 3].map((i) => map.cell(base.add(ivec2(i - 1, j - 1))).x.toVar());
        const sum = (w: Node[]): Node => row.reduce((s: Node, r, i) => (s ? s.add(r.mul(w[i])) : r.mul(w[i])), null as Node);
        const h = sum(wx).toVar();
        height.addAssign(h.mul(wy[j]));
        slope2.addAssign(vec2(sum(dx).mul(wy[j]), h.mul(dy[j])).mul(map.perMetre));
        curve.addAssign(sum(cx).mul(wy[j]).add(h.mul(cy[j])));
      }
      bump3.assign(vec3(height, c.y, c.z));
      // Hollows see less sky, crests see more.
      hollow.assign(clamp(curve.mul(2.6), -0.35, 0.8));
      // Piles throw short shadows of their own: walk a little way toward the sun over the map.
      const toSun: Node = normalize(shared.uSunDir.xz.add(1e-5)).toVar();
      const climb = shared.uSunDir.y.div(max(0.05, length(shared.uSunDir.xz))).add(dot(n0.xz.div(n0.y), toSun)).toVar();
      for (let i = 1; i <= 7; i++) {
        const t = i * 0.34;
        thrown.assign(max(thrown, map.reliefTexel(xz.add(toSun.mul(t))).x.sub(height).sub(climb.mul(t)).div(0.03 + 0.05 * t)));
      }
      thrown.assign(clamp(thrown, 0, 1).mul(map.patchFade(xz)).mul(shared.uClear));
    } else {
      If(slopeNow.greaterThan(0.5).and(vMicro.w.greaterThan(0)), () => {
        const look = (p: Node): Node => farRelief(p, vRun.x, vMicro, slopeNow);
        bump3.assign(look(xz));
        const seen = smoothstep(0.5, 2.2, footprint).oneMinus().toVar();
        If(seen.greaterThan(0), () => {
          const e = max(0.25, footprint.mul(0.5)).toVar();
          // The place on the run shifts too little over a step to matter.
          slope2.assign(vec2(look(xz.add(vec2(e, 0))).x, look(xz.add(vec2(0, e))).x).sub(bump3.x).div(e).mul(seen));
        });
        bump3.x.mulAssign(seen);
      }).ElseIf(slopeNow.greaterThan(-0.5).and(slopeNow.lessThan(0.5)).and(vMicro.w.greaterThan(0)), () => { bump3.z.assign((grid.uIce as Node).mul(freshIce(vRun.x, vMicro))); });
    }

    const busy = step(0.5, slopeNow);
    const tracked = clamp(bump3.y.mul(2.4).add(bump3.x.mul(3)).add(busy.mul(vnoise(xz.mul(0.6)).mul(0.6).add(0.25))), 0, 1).toVar();
    const worn = clamp(max(ridden.y.mul(1.6).add(ridden.w.mul(1.5)), tracked), 0, 1).toVar();
    // The very number the solver takes grip away for.
    const ice = clamp(bump3.z, 0, 1).toVar();
    const polished = smoothstep(0.1, 0.65, ice).toVar();
    // The groomer's comb wanders a little and crumbles in places.
    const lat = vRun.x.add(vnoise(xz.mul(0.7)).sub(0.5).mul(0.05)).toVar();
    const crumble = smoothstep(0.52, 0.80, vnoise(xz.mul(1.3)).mul(0.55).add(vnoise(xz.mul(6)).mul(0.45))).toVar();
    // Steeper snow reads cooler and darker, so pitch changes are visible ahead.
    const snow = mix(vec3(0.965, 0.975, 0.99), vec3(0.70, 0.80, 0.93), smoothstep(9, 34, degrees(acos(clamp(n0.y, 0, 1))))).toVar();
    // Groomer passes: broad alternating lanes with a soft ridge at each seam.
    const lane = lat.div(5.4).toVar();
    const laneFade = smoothstep(0.6, 2.7, acrossRun).oneMinus();
    const laneTone = step(0.5, fract(lane.mul(0.5) as Node)).sub(0.5).mul(0.045);
    const seam = smoothstep(0, acrossRun.div(5.4).add(0.035), abs(fract(lane.add(0.5)).sub(0.5))).oneMinus().mul(0.1);
    // Fine corduroy, plus a wider beat that survives at mid distance.
    const fineFade = smoothstep(0.013, 0.048, acrossRun).oneMinus().toVar();
    const midFade = smoothstep(0.12, 0.45, acrossRun).oneMinus().toVar();
    const fine = cos(lat.mul(TAU / 0.085)).mul(0.5).add(0.5);
    const mid = cos(lat.mul(TAU / 0.78)).mul(0.5).add(0.5);
    const comb = groomed.mul(worn.oneMinus()).mul(ice.mul(0.7).oneMinus()).toVar();
    snow.mulAssign(comb.mul(laneTone.sub(seam).mul(laneFade).sub(fine.mul(0.09).mul(fineFade).mul(crumble.mul(0.7).oneMinus())).sub(mid.mul(0.032).mul(midFade))).add(1));
    const lumps = vnoise(xz.mul(0.55)).mul(0.6).add(vnoise(xz.mul(1.9)).mul(0.4));
    snow.mulAssign(groomed.oneMinus().mul(0.1).mul(lumps.oneMinus()).oneMinus());
    // Unpisted ground is forest; tint it at range, where individual trees are no longer drawn.
    const woods = vSnow.y.mul(smoothstep(160, 650, far)).mul(smoothstep(1650, 1850, world.y).oneMinus()).toVar();
    If(woods.greaterThan(0), () => { const photo: Node = photoWoods(xz).toVar(); const wooded = mix(woodsMask(xz, 0.62, footprint), photo.x, photo.z); snow.assign(mix(snow, woodsColor(xz, footprint), woods.mul(wooded).mul(0.85))); });
    // Wind-packed drifts give unpisted snow some shape at mid distance.
    snow.mulAssign(vSnow.y.mul(0.12).mul(vnoise(vec2(xz.x.mul(0.11).add(xz.y.mul(0.05)), xz.y.mul(0.21))).oneMinus()).oneMinus());
    // Pushed-up snow is brighter on top and greyer where it has been trodden.
    snow.mulAssign(bump3.y.mul(0.05).sub(tracked.mul(0.05).mul(vnoise(xz.mul(3.1)))).add(1));
    // Troughs between moguls and hollows in the crud lie in cold blue half shade.
    const trough = select(slopeNow.greaterThan(1.5), clamp(max(hollow.mul(1.3), bump3.z.mul(0.15)), 0, 1), float(0));
    snow.mulAssign(mix(vec3(1), vec3(0.66, 0.79, 0.95), trough.mul(0.8)));
    // Ice is hardly darker than snow, only a breath of pale glacier blue: it is the shine that gives it away.
    snow.mulAssign(mix(vec3(1), vec3(0.906, 0.936, 0.963), polished));
    // Skids leave a pale scraped field, a locked edge a deep blue line, ploughed snow a bright lip.
    snow.assign(mix(snow, vec3(0.56, 0.65, 0.76).mul(vnoise(xz.mul(26)).mul(0.25).add(0.9)), smoothstep(0.02, 0.5, ridden.w).mul(0.85)));
    // Compressed snow in the groove is glacier blue (#9ec9f5), deepest where it was just cut.
    const groove = smoothstep(0.0085, 0.0165, ridden.z).mul(smoothstep(0.05, 0.35, ridden.w).oneMinus()).toVar();
    snow.assign(mix(snow, vec3(0.342, 0.584, 0.913).mul(vnoise(sunk.mul(34)).mul(0.2).add(0.8)), groove.mul(fresh.mul(0.28).add(0.62))));
    // The snow thrown up beside it is loose, dry and the brightest thing around.
    snow.assign(mix(snow, vec3(1), smoothstep(0.002, 0.009, ridden.x).mul(groove.oneMinus()).mul(fresh.mul(0.35).add(0.6))));
    // Spindrift: thin veils of blown snow that run across the slope, thickest on crests and in gusts.
    const blow: Node = vec2(dot(xz, vec2(0.83, 0.56)), dot(xz, vec2(-0.56, 0.83))).toVar();
    const time = shared.uTime;
    const gust = smoothstep(0.45, 0.8, vnoise(vec2(blow.x.mul(0.035).sub(time.mul(0.22)), blow.y.mul(0.05)))).toVar();
    const veil = float(0).toVar();
    If(gust.greaterThan(0), () => {
      const w: Node = vec2(blow.x.mul(0.32).sub(time.mul(2.3)), blow.y.mul(1.5).add(vnoise(vec2(blow.x.mul(0.3).sub(time.mul(1.6)), blow.y.mul(0.4))).mul(0.8))).toVar();
      veil.assign(gust.mul(smoothstep(0.42, 0.95, vnoise(w).mul(0.6).add(vnoise(w.mul(vec2(2.1, 2.7)).add(vec2(time.mul(-1.7), 5))).mul(0.4)))));
      veil.mulAssign(clamp(hollow.mul(-3), 0, 1).mul(0.3).add(0.22).mul(smoothstep(0.6, 3, footprint).oneMinus()));
    });
    snow.assign(mix(snow, vec3(0.98, 0.99, 1), veil));
    ice.mulAssign(veil.oneMinus());

    // --- the shape of the surface, as a tilt of the smooth normal in the world's frame
    const tilt = vec3(0).toVar();
    const lean = (g: Node): Node => vec3(g.x.negate(), 0, g.y.negate());
    const latDir: Node = normalize(vec3(vRun.y, 0, vRun.z).add(1e-5)).toVar();
    const comb2 = sin(lat.mul(TAU / 0.085)).mul(-0.4).mul(fineFade).mul(crumble.mul(0.75).oneMinus()).sub(sin(lat.mul(TAU / 0.78)).mul(0.045).mul(midFade));
    // Loose ridge the groomer leaves along the edge of the piste.
    const ridge = vSnow.x.sub(0.5).mul(2).toVar();
    const berm = ridge.mul(exp(ridge.mul(ridge).mul(-3))).mul(1.1).mul(sign(lat)).mul(smoothstep(0.4, 2, acrossRun).oneMinus());
    tilt.addAssign(latDir.mul(comb2.mul(comb).add(berm)));
    const rise = (p: Node, e: number, fn: (q: Node) => Node): Node => { const c = fn(p).toVar(); return vec2(fn(p.add(vec2(e, 0))).sub(c), fn(p.add(vec2(0, e))).sub(c)); };
    const loose = groomed.oneMinus().toVar();
    const nearFade = smoothstep(0.2, 1.2, footprint).oneMinus().mul(loose).toVar();
    If(nearFade.greaterThan(0), () => { tilt.addAssign(lean(rise(xz, 0.35, (q) => vnoise(q.mul(0.8))).div(0.35)).mul(0.38).mul(nearFade)); });
    // Wind-packed relief that carries on into the middle distance.
    const windFade = smoothstep(0.8, 6, footprint.mul(shared.uLite.mul(2).add(1))).oneMinus().mul(loose).toVar();
    If(windFade.greaterThan(0), () => { tilt.addAssign(lean(rise(xz, 1.4, (q) => fbm(q.mul(0.11)))).mul(1.9).mul(windFade).mul(loose)); });
    // Small clods left on top of the corduroy.
    const clodFade = smoothstep(0.02, 0.09, footprint).oneMinus().toVar();
    If(clodFade.greaterThan(0), () => {
      const cp: Node = xz.mul(9).toVar();
      tilt.addAssign(lean(rise(cp, 0.3, (q) => vnoise(q))).mul(smoothstep(0.58, 0.8, vnoise(cp))).mul(2.6).mul(clodFade).mul(crumble.add(0.35)).mul(worn.oneMinus()).mul(polished.oneMinus()));
    });
    // Crystal grain right in front of the board.
    const grainFade = smoothstep(0.004, 0.02, footprint).oneMinus().toVar();
    If(grainFade.greaterThan(0), () => { tilt.addAssign(vec3(vnoise(xz.mul(42)).sub(0.5), 0, vnoise(xz.mul(42).add(19)).sub(0.5)).mul(0.34).mul(grainFade).mul(ice.oneMinus())); });
    If(near.greaterThan(0), () => {
      const d = (v: Node): Node => relief(sunk.add(v)).sub(relief(sunk.sub(v)));
      tilt.addAssign(lean(vec2(d(vec2(CELL, 0)), d(vec2(0, CELL))).div(2 * CELL)).mul(2.1).mul(near));
    });
    // Edges leave fine scratches down the run in the ice, and broader scrapes that still show further off.
    const scrapeFade = polished.mul(smoothstep(0.1, 0.6, acrossRun).oneMinus()).toVar();
    If(scrapeFade.greaterThan(0), () => {
      const scratchFade = polished.mul(smoothstep(0.012, 0.07, acrossRun).oneMinus());
      const sp: Node = vec2(vRun.x.add(vnoise(vec2(vDown.mul(0.35), vRun.x.mul(0.8))).sub(0.5).mul(0.15)), vDown).toVar();
      tilt.addAssign(latDir.mul(vnoise(sp.mul(vec2(5.5, 0.35))).sub(0.5).mul(0.075).mul(scrapeFade).add(vnoise(sp.mul(vec2(46, 0.9))).sub(0.5).mul(0.17).mul(scratchFade))));
    });
    tilt.addAssign(lean(slope2));

    S.normal.assign(normalize(n0.add(tilt)));
    // Too steep to hold snow, and nobody grooms it: bare rock.
    const rock = float(0).toVar();
    const steep = smoothstep(0.66, 0.77, n0.y).oneMinus().mul(clamp(vSnow.y, 0, 1)).toVar();
    If(steep.greaterThan(0.01), () => {
      const c: Node = cliff(n0, steep).toVar();
      rock.assign(c.w);
      snow.assign(mix(snow, c.rgb, rock));
      S.normal.assign(normalize(mix(S.normal, rockNormal, rock)));
    });
    S.ice.assign(ice); S.polished.assign(polished); S.scrape.assign(ridden.w); S.hollow.assign(hollow); S.shade.assign(max(thrown, cutShade)); S.rock.assign(rock); S.cut.assign(groove); S.footprint.assign(footprint);
    S.rough.assign(mix(mix(float(0.84), float(0.92), tracked), mix(float(0.20), float(0.12), ice), clamp(polished.add(ridden.w.mul(0.5)), 0, 1)));
    S.rough.assign(mix(S.rough, 0.38, groove));
    return vec4(snow, 1);
  })();
  mat.roughnessNode = S.rough;
  mat.normalNode = cameraViewMatrix.transformDirection(S.normal);
  return mat;
}
