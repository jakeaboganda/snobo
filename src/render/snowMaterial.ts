import * as THREE from 'three';
import { atmospheric, NOISE, WOODS } from './atmosphere.ts';
import { FAR_RELIEF_GLSL, PATCH_VERTEX, RELIEF_GLSL, type ReliefUniforms } from './reliefMap.ts';
import { SNOW_GRID_GLSL, type SnowGridUniforms } from './snowGrid.ts';

/**
 * PBR snow with corduroy that follows the run. Per-vertex `aRun` carries (lateral offset, lateral
 * direction x, lateral direction z) and `aSnow` carries (groomed, powder) weights. Around the rider the
 * live snow grid adds grooves, scraped swaths, ploughed snow and the icy patches the solver feels.
 */
export interface ShadeUniforms { uShade: { value: THREE.Texture }; uShadeBox: { value: THREE.Vector4 }; /** Past this distance from the camera the map no longer applies. */ uShadeFar: { value: number } }

/** With `patch`, for the finely meshed square around the rider; without, for the terrain it replaces there. */
export function createSnowMaterial(shade: ShadeUniforms, grid: SnowGridUniforms, bumps: ReliefUniforms, patch: boolean): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0 });
  return atmospheric(mat, patch ? 'snow-patch-6' : 'snow-v11', (shader) => {
    Object.assign(shader.uniforms, shade, grid, bumps);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        ${patch ? RELIEF_GLSL : 'attribute vec3 aRun; attribute vec2 aSnow; attribute vec4 aMicro; varying vec4 vMicro;'}
        varying float vKind; varying vec3 vRun; varying vec2 vSnow; varying vec3 vWorld; varying vec3 vWorldN; varying float vDown;`)
      .replace('#include <beginnormal_vertex>', patch ? `${PATCH_VERTEX}\nvec3 objectNormal = patchNormal;` : '#include <beginnormal_vertex>')
      .replace('#include <begin_vertex>', patch ? `vec3 transformed = patchAt;
        vRun = patchRun; vSnow = patchSnow; vWorld = patchAt; vWorldN = patchNormal; vDown = patchSlope.w; vKind = patchSlope.z;` : `#include <begin_vertex>
        vRun = aRun; vSnow = aSnow; vMicro = aMicro; vWorld = position; vWorldN = normal; vDown = aMicro.x;
        vKind = floor((aMicro.y + 1.0) * 0.01); vMicro.y -= 100.0 * vKind;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRun; varying vec2 vSnow; varying vec3 vWorld; varying vec3 vWorldN; varying float vDown; varying float vKind;
        uniform sampler2D uShade; uniform vec4 uShadeBox; uniform float uShadeFar, uSlope;
        // Condition of the snow right here: 0 fresh, 1 chop, 2 moguls, 3 storm, below 0 for untouched powder.
        float slopeNow = 0.0;
        ${NOISE}
        ${WOODS}
        ${SNOW_GRID_GLSL}
        ${RELIEF_GLSL}
        ${patch ? '' : `varying vec4 vMicro; ${FAR_RELIEF_GLSL}`}
        // Ground covered by one pixel, metres. Taken from distance and the smooth slope: derivatives of the
        // position jump at every triangle edge and would print the mesh onto the snow.
        float footprint, acrossRun;
        void measure(){
          vec3 toEye = cameraPosition - vWorld; float far = length(toEye); toEye /= far;
          float ray = far * 0.7 * length(fwidth(toEye));
          vec3 n = normalize(vWorldN);
          float slant = 1.0 / max(0.06, abs(dot(n, toEye)));
          footprint = 1.2 * ray * slant;
          vec2 flat2 = normalize(toEye.xz + 1e-5);
          float along = dot(vec2(vRun.y, vRun.z), flat2) / max(1e-4, length(vRun.yz));
          acrossRun = 1.2 * ray * sqrt(1.0 + along * along * (slant * slant - 1.0));
        }
        vec3 bumps; vec2 bumpSlope; float bumpShade = 0.0, bumpHollow = 0.0;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        ${patch ? '' : 'if (uPatch.w > 0.5) { vec2 inPatch = abs(vWorld.xz - uPatch.xy); if (max(inPatch.x, inPatch.y) < uPatch.z) discard; }'}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float groomed = smoothstep(0.25, 0.75, vSnow.x);
        // What riding has done here: loose snow, compaction, trench depth, scrape.
        float gridNear = gridFade(vWorld.xz);
        vec4 ridden = gridNear > 0.0 ? snowAt(vWorld.xz) * gridNear : vec4(0.0);
        slopeNow = vKind < 0.5 ? uSlope : vKind < 1.5 ? 2.0 : uSlope < 0.5 ? -1.0 : 3.0;
        // The bumps, piles and ice the solver rides on: from the map near the rider, worked out again far away.
        ${patch ? `{
          measure();
          float in01 = patchFade(vWorld.xz);
          vec4 c = reliefTexel(vWorld.xz);
          // Height, slope and curvature of a cubic surface through the cells, so no cell shows as a flat tile.
          vec2 cellAt = (vWorld.xz - uReliefOrigin) * 4.0;
          ivec2 cell0 = ivec2(floor(cellAt)); vec2 f = cellAt - floor(cellAt), g = 1.0 - f;
          vec4 wx = vec4(g.x*g.x*g.x, 4.0 - 6.0*f.x*f.x + 3.0*f.x*f.x*f.x, 4.0 - 6.0*g.x*g.x + 3.0*g.x*g.x*g.x, f.x*f.x*f.x) / 6.0;
          vec4 wy = vec4(g.y*g.y*g.y, 4.0 - 6.0*f.y*f.y + 3.0*f.y*f.y*f.y, 4.0 - 6.0*g.y*g.y + 3.0*g.y*g.y*g.y, f.y*f.y*f.y) / 6.0;
          vec4 dx = vec4(-g.x*g.x, 3.0*f.x*f.x - 4.0*f.x, 4.0*g.x - 3.0*g.x*g.x, f.x*f.x) * 2.0;
          vec4 dy = vec4(-g.y*g.y, 3.0*f.y*f.y - 4.0*f.y, 4.0*g.y - 3.0*g.y*g.y, f.y*f.y) * 2.0;
          vec4 cx = vec4(g.x, 3.0*f.x - 2.0, 3.0*g.x - 2.0, f.x), cy = vec4(g.y, 3.0*f.y - 2.0, 3.0*g.y - 2.0, f.y);
          float curve = 0.0; c.x = 0.0; bumpSlope = vec2(0.0);
          for (int j = 0; j < 4; j++) {
            vec4 row;
            for (int i = 0; i < 4; i++) row[i] = texelFetch(uRelief, (cell0 + ivec2(i - 1, j - 1)) & 511, 0).x;
            float h = dot(row, wx);
            c.x += h * wy[j]; bumpSlope += vec2(dot(row, dx) * wy[j], h * dy[j]); curve += dot(row, cx) * wy[j] + h * cy[j];
          }
          bumps = c.xyz;
          // Hollows see less sky, crests see more.
          bumpHollow = clamp(curve * 2.6, -0.35, 0.8);
          // Piles throw short shadows of their own: walk a little way toward the sun over the map.
          vec2 toSun = normalize(uSunDir.xz + 1e-5);
          float climb = uSunDir.y / max(0.05, length(uSunDir.xz)) + dot(vWorldN.xz / vWorldN.y, toSun);
          for (int i = 1; i <= 7; i++) { float t = float(i) * 0.34; bumpShade = max(bumpShade, (reliefTexel(vWorld.xz + toSun * t).x - c.x - climb * t) / (0.03 + 0.05 * t)); }
          bumpShade = clamp(bumpShade, 0.0, 1.0) * in01 * uClear;
        }` : `{
          measure();
          float farPx = footprint;
          bumps = vec3(0.0); bumpSlope = vec2(0.0);
          if (slopeNow > 0.5 && vMicro.w > 0.0) {
            bumps = farRelief(vWorld.xz, vRun.x, vMicro);
            float seen = 1.0 - smoothstep(0.5, 2.2, farPx);
            if (seen > 0.0) {
              float e = max(0.25, farPx * 0.5);
              // (d, s) shift too little over a step to matter.
              bumpSlope = (vec2(farRelief(vWorld.xz + vec2(e, 0.0), vRun.x, vMicro).x, farRelief(vWorld.xz + vec2(0.0, e), vRun.x, vMicro).x) - bumps.x) / e * seen;
            }
            bumps.x *= seen;
          } else if (slopeNow > -0.5 && slopeNow < 0.5) bumps.z = uIce * freshIce(vRun.x, vMicro);
        }`}
        float tracked = clamp(bumps.y * 2.4 + bumps.x * 3.0 + step(0.5, slopeNow) * (0.25 + 0.6 * vnoise(vWorld.xz * 0.6)), 0.0, 1.0);
        float worn = clamp(max(ridden.y * 1.6 + ridden.w * 1.5, tracked), 0.0, 1.0);
        // The very number the solver takes grip away for.
        float ice = clamp(bumps.z, 0.0, 1.0);
        float polished = smoothstep(0.1, 0.65, ice);
        // The groomer's comb wanders a little and crumbles in places.
        float lat = vRun.x + 0.05 * (vnoise(vWorld.xz * 0.7) - 0.5);
        float px = max(acrossRun, 1e-5);
        float crumble = smoothstep(0.52, 0.80, vnoise(vWorld.xz * 1.3) * 0.55 + vnoise(vWorld.xz * 6.0) * 0.45);
        float slopeDeg = degrees(acos(clamp(normalize(vWorldN).y, 0.0, 1.0)));
        // Steeper snow reads cooler and darker, so pitch changes are visible ahead.
        vec3 snow = mix(vec3(0.965, 0.975, 0.99), vec3(0.70, 0.80, 0.93), smoothstep(9.0, 34.0, slopeDeg));
        // Groomer passes: broad alternating lanes with a soft ridge at each seam.
        float lane = lat / 5.4;
        float laneFade = 1.0 - smoothstep(0.6, 2.7, px);
        float laneTone = (step(0.5, fract(lane * 0.5)) - 0.5) * 0.045;
        float seam = smoothstep(0.035 + px / 5.4, 0.0, abs(fract(lane + 0.5) - 0.5)) * 0.10;
        // Fine corduroy, plus a wider beat that survives at mid distance.
        float fine = 0.5 + 0.5 * cos(lat * 6.28318 / 0.085);
        float mid = 0.5 + 0.5 * cos(lat * 6.28318 / 0.78);
        float fineFade = 1.0 - smoothstep(0.013, 0.048, px);
        float midFade = 1.0 - smoothstep(0.12, 0.45, px);
        snow *= 1.0 + groomed * (1.0 - worn) * (1.0 - 0.7 * ice) * (laneTone * laneFade - seam * laneFade - fine * 0.09 * fineFade * (1.0 - 0.7 * crumble) - mid * 0.032 * midFade);
        float lumps = vnoise(vWorld.xz * 0.55) * 0.6 + vnoise(vWorld.xz * 1.9) * 0.4;
        snow *= 1.0 - (1.0 - groomed) * 0.10 * (1.0 - lumps);
        // Unpisted ground is forest; tint it at range, where individual trees are no longer drawn.
        float woodPx = footprint;
        float woods = vSnow.y * smoothstep(160.0, 650.0, distance(cameraPosition, vWorld)) * (1.0 - smoothstep(1650.0, 1850.0, vWorld.y));
        if (woods > 0.0) snow = mix(snow, woodsColor(vWorld.xz, woodPx), woods * woodsMask(vWorld.xz, 0.62, woodPx) * 0.85);
        // Wind-packed drifts give unpisted snow some shape at mid distance.
        float drift = vnoise(vec2(vWorld.x * 0.11 + vWorld.z * 0.05, vWorld.z * 0.21));
        snow *= 1.0 - vSnow.y * 0.12 * (1.0 - drift);
        // Pushed-up snow is brighter on top and greyer where it has been trodden.
        snow *= 1.0 + 0.05 * bumps.y - 0.05 * tracked * vnoise(vWorld.xz * 3.1);
        // Troughs between moguls and hollows in the crud lie in cold blue half shade.
        float trough = slopeNow > 1.5 ? clamp(max(bumpHollow * 1.3, bumps.z * 0.15), 0.0, 1.0) : 0.0;
        snow *= mix(vec3(1.0), vec3(0.66, 0.79, 0.95), trough * 0.8);
        // Ice is hardly darker than snow, only a breath of pale glacier blue (#dce8f2): it is the shine that gives it away.
        snow *= mix(vec3(1.0), vec3(0.906, 0.936, 0.963), polished);
        // Skids leave a pale scraped field, a locked edge a deep blue pencil line, ploughed snow a bright lip.
        snow = mix(snow, vec3(0.56, 0.65, 0.76) * (0.9 + 0.25 * vnoise(vWorld.xz * 26.0)), smoothstep(0.02, 0.5, ridden.w) * 0.85);
        float groove = smoothstep(0.0085, 0.0165, ridden.z) * (1.0 - smoothstep(0.05, 0.35, ridden.w));
        snow = mix(snow, vec3(0.25, 0.37, 0.56) * (0.9 + 0.2 * vnoise(vWorld.xz * 34.0)), groove * 0.86);
        snow = mix(snow, vec3(1.0), smoothstep(0.004, 0.03, ridden.x) * 0.8);
        // Spindrift: thin veils of blown snow that run across the slope, thickest on crests and in gusts.
        vec2 blow = vec2(dot(vWorld.xz, vec2(0.83, 0.56)), dot(vWorld.xz, vec2(-0.56, 0.83)));
        float gust = smoothstep(0.45, 0.8, vnoise(vec2(blow.x * 0.035 - uTime * 0.22, blow.y * 0.05)));
        float veil = 0.0;
        if (gust > 0.0) {
          vec2 w = vec2(blow.x * 0.32 - uTime * 2.3, blow.y * 1.5 + 0.8 * vnoise(vec2(blow.x * 0.3 - uTime * 1.6, blow.y * 0.4)));
          veil = gust * smoothstep(0.42, 0.95, vnoise(w) * 0.6 + vnoise(w * vec2(2.1, 2.7) + vec2(-uTime * 1.7, 5.0)) * 0.4);
          veil *= (0.22 + 0.3 * clamp(-bumpHollow * 3.0, 0.0, 1.0)) * (1.0 - smoothstep(0.6, 3.0, footprint));
        }
        snow = mix(snow, vec3(0.98, 0.99, 1.0), veil);
        ice *= 1.0 - veil;
        diffuseColor.rgb *= snow;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(mix(0.84, 0.92, tracked), mix(0.20, 0.12, ice), clamp(polished + ridden.w * 0.5, 0.0, 1.0));`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec3 latDir = normalize((viewMatrix * vec4(vRun.y, 0.0, vRun.z, 0.0)).xyz + vec3(1e-5));
          float bump = -sin(lat * 6.28318 / 0.085) * 0.40 * fineFade * (1.0 - 0.75 * crumble) - sin(lat * 6.28318 / 0.78) * 0.045 * midFade;
          float e = 0.35;
          float n0 = vnoise(vWorld.xz * 0.8);
          vec2 g = vec2(vnoise((vWorld.xz + vec2(e, 0.0)) * 0.8) - n0, vnoise((vWorld.xz + vec2(0.0, e)) * 0.8) - n0) / e;
          float nearFade = 1.0 - smoothstep(0.2, 1.2, footprint);
          vec3 lump = (viewMatrix * vec4(-g.x, 0.0, -g.y, 0.0)).xyz * 0.38 * nearFade;
          // Loose ridge the groomer leaves along the edge of the piste.
          float ridge = (vSnow.x - 0.5) * 2.0;
          float berm = ridge * exp(-ridge * ridge * 3.0) * 1.1 * sign(lat) * (1.0 - smoothstep(0.4, 2.0, px));
          // Wind-packed relief that carries on into the middle distance.
          float windFade = (1.0 - smoothstep(0.8, 6.0, footprint * (1.0 + 2.0 * uLite))) * (1.0 - groomed);
          if (windFade > 0.0) {
          float w0 = fbm(vWorld.xz * 0.11);
          vec2 wg = vec2(fbm((vWorld.xz + vec2(1.4, 0.0)) * 0.11) - w0, fbm((vWorld.xz + vec2(0.0, 1.4)) * 0.11) - w0);
          lump += (viewMatrix * vec4(-wg.x, 0.0, -wg.y, 0.0)).xyz * 1.9 * windFade;
          }
          // Small clods left on top of the corduroy.
          float clodFade = 1.0 - smoothstep(0.02, 0.09, footprint);
          vec3 clods = vec3(0.0), grain = vec3(0.0);
          if (clodFade > 0.0) {
          vec2 cp = vWorld.xz * 9.0;
          float c0 = vnoise(cp);
          vec2 cg = vec2(vnoise(cp + vec2(0.3, 0.0)) - c0, vnoise(cp + vec2(0.0, 0.3)) - c0) * smoothstep(0.58, 0.8, c0);
          clods = (viewMatrix * vec4(-cg.x, 0.0, -cg.y, 0.0)).xyz * 2.6 * clodFade * (0.35 + crumble) * (1.0 - worn);
          }
          // Crystal grain right in front of the board.
          float grainFade = 1.0 - smoothstep(0.004, 0.02, footprint);
          if (grainFade > 0.0) { vec2 gr = vec2(vnoise(vWorld.xz * 42.0), vnoise(vWorld.xz * 42.0 + 19.0)) - 0.5;
          grain = (viewMatrix * vec4(gr.x, 0.0, gr.y, 0.0)).xyz * 0.34 * grainFade; }
          vec3 cut = vec3(0.0);
          if (gridNear > 0.0) {
            vec2 slope = vec2(relief(vWorld.xz + vec2(CELL, 0.0)) - relief(vWorld.xz - vec2(CELL, 0.0)), relief(vWorld.xz + vec2(0.0, CELL)) - relief(vWorld.xz - vec2(0.0, CELL))) / (2.0 * CELL);
            cut = (viewMatrix * vec4(-slope.x, 0.0, -slope.y, 0.0)).xyz * 2.1 * gridNear;
          }
          // Edges leave fine scratches down the run in the ice, and broader scrapes that still show further off.
          vec3 scratch = vec3(0.0);
          float scratchFade = polished * (1.0 - smoothstep(0.012, 0.07, acrossRun)), scrapeFade = polished * (1.0 - smoothstep(0.1, 0.6, acrossRun));
          if (scrapeFade > 0.0) {
            vec2 sp = vec2(vRun.x + 0.15 * (vnoise(vec2(vDown * 0.35, vRun.x * 0.8)) - 0.5), vDown);
            scratch = latDir * ((vnoise(sp * vec2(5.5, 0.35)) - 0.5) * 0.075 * scrapeFade + (vnoise(sp * vec2(46.0, 0.9)) - 0.5) * 0.17 * scratchFade);
          }
          normal = normalize(normal + scratch + latDir * (bump * groomed * (1.0 - worn) * (1.0 - 0.7 * ice) + berm) + lump * (1.0 - groomed) + (viewMatrix * vec4(-bumpSlope.x, 0.0, -bumpSlope.y, 0.0)).xyz + clods * (1.0 - polished) + grain * (1.0 - ice) + cut);
        }`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        {
          // Where trees are drawn as pictures, their shade comes from the baked map.
          float fromTrees = distance(vWorld.xz, uTreeCenter.xz);
          float away = smoothstep(54.0, 72.0, fromTrees) * (1.0 - smoothstep(uShadeFar * 0.85, uShadeFar, fromTrees));
          float shade = max(texture2D(uShade, (vWorld.xz - uShadeBox.xy) * uShadeBox.zw).r * away, bumpShade * 0.9);
          reflectedLight.directDiffuse *= 1.0 - shade;
          reflectedLight.directSpecular *= 1.0 - shade;
          // Light that enters the snow and comes out again: it creeps round into the shade, a little blue.
          float facing = dot(normal, directLight.direction);
          float creep = max(0.0, (facing + 0.35) / 1.35) - max(0.0, facing);
          reflectedLight.directDiffuse += vec3(0.72, 0.86, 1.0) * creep * directLight.color * BRDF_Lambert(material.diffuseColor) * 0.55 * (1.0 - shade) * (1.0 - ice);
          reflectedLight.indirectDiffuse *= 1.0 - 0.45 * bumpHollow;
          // Shadowed snow is lit by blue sky alone.
          float lit = clamp(dot(reflectedLight.directDiffuse, vec3(0.6)), 0.0, 1.0);
          reflectedLight.indirectDiffuse *= mix(vec3(1.0), mix(vec3(0.74, 0.87, 1.06), vec3(1.0), smoothstep(0.0, 0.30, lit)), uClear);
          // Ice hands back sky and sun where snow scatters them. What it reflects no longer comes out as white, so
          // seen at a low angle, far ahead, it shines cool against the matt snow, and blazes toward the sun.
          float shine = clamp(polished + 0.5 * ridden.w, 0.0, 1.0);
          if (shine > 0.01) {
            vec3 face = normalize((vec4(normal, 0.0) * viewMatrix).xyz), eye = normalize(cameraPosition - vWorld);
            float nv = clamp(dot(face, eye), 0.0, 1.0);
            float graze = pow(1.0 - nv, 3.0);
            float mirror = min(0.92, 0.07 + 0.55 * pow(1.0 - nv, 2.2) + 0.32 * graze) * shine;
            vec3 back = reflect(-eye, face); back.y = max(back.y, 0.04);
            vec3 above = uClear > 0.5 ? scattered(normalize(back), uSunDir) : fogColor;
            reflectedLight.directDiffuse *= 1.0 - mirror;
            reflectedLight.indirectDiffuse *= 1.0 - mirror;
            reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, above * mirror, shine);
            float nh = clamp(dot(face, normalize(eye + uSunDir)), 0.0, 1.0), lobe = nh * nh * (0.05 - 1.0) + 1.0;
            reflectedLight.directSpecular += directLight.color * (0.05 / (3.14159 * lobe * lobe)) * (0.04 + 0.6 * mirror + 0.35 * graze * shine) * clamp(dot(face, uSunDir), 0.0, 1.0) * (1.0 - shade) * uClear;
          }
          // Sun glints off single crystals: each cell catches the light only from its own narrow angle.
          float cellPx = footprint * 40.0 * (1.0 + 1.5 * uLite);
          vec2 cell = floor(vWorld.xz * 40.0);
          float pick = hash21(cell);
          vec2 inCell = fract(vWorld.xz * 40.0) - 0.5;
          vec3 toEye = normalize(cameraPosition - vWorld);
          float flash = pow(0.5 + 0.5 * sin(pick * 251.0 + dot(toEye, vec3(17.0, 31.0, 23.0)) * 2.4), 26.0);
          float glint = step(0.90, hash21(cell + 71.3)) * flash * (1.0 - smoothstep(0.10, 0.34, length(inCell))) * (1.0 - smoothstep(0.35, 1.1, cellPx));
          reflectedLight.directSpecular += reflectedLight.directDiffuse * glint * 4.5 * uClear;
        }`);
  });
}
