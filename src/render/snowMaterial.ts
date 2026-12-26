import * as THREE from 'three';
import { atmospheric, NOISE, WOODS } from './atmosphere.ts';
import { SNOW_GRID_GLSL, type SnowGridUniforms } from './snowGrid.ts';

/**
 * PBR snow with corduroy that follows the run. Per-vertex `aRun` carries (lateral offset, lateral
 * direction x, lateral direction z) and `aSnow` carries (groomed, powder) weights. Around the rider the
 * live snow grid adds grooves, scraped swaths, ploughed snow and the icy patches the solver feels.
 */
export interface ShadeUniforms { uShade: { value: THREE.Texture }; uShadeBox: { value: THREE.Vector4 } }

export function createSnowMaterial(shade: ShadeUniforms, grid: SnowGridUniforms): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0 });
  return atmospheric(mat, 'snow-v5', (shader) => {
    Object.assign(shader.uniforms, shade, grid);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 aRun; attribute vec2 aSnow;
        varying vec3 vRun; varying vec2 vSnow; varying vec3 vWorld; varying vec3 vWorldN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRun = aRun; vSnow = aSnow; vWorld = position; vWorldN = normal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRun; varying vec2 vSnow; varying vec3 vWorld; varying vec3 vWorldN;
        uniform sampler2D uShade; uniform vec4 uShadeBox;
        ${NOISE}
        ${WOODS}
        ${SNOW_GRID_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float groomed = smoothstep(0.25, 0.75, vSnow.x);
        // What riding has done here: loose snow, compaction, trench depth, scrape.
        float gridNear = gridFade(vWorld.xz);
        vec4 ridden = gridNear > 0.0 ? snowAt(vWorld.xz) * gridNear : vec4(0.0);
        float worn = clamp(ridden.y * 1.6 + ridden.w * 1.5, 0.0, 1.0);
        float ice = groomed * uIce * icePatch(vWorld.xz) * 1.4;
        // The groomer's comb wanders a little and crumbles in places.
        float lat = vRun.x + 0.05 * (vnoise(vWorld.xz * 0.7) - 0.5);
        float px = max(fwidth(vRun.x), 1e-5);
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
        float woodPx = length(fwidth(vWorld.xz));
        float woods = vSnow.y * woodsMask(vWorld.xz, 0.62, woodPx)
          * smoothstep(160.0, 650.0, distance(cameraPosition, vWorld)) * (1.0 - smoothstep(1650.0, 1850.0, vWorld.y));
        snow = mix(snow, woodsColor(vWorld.xz, woodPx), woods * 0.85);
        // Wind-packed drifts give unpisted snow some shape at mid distance.
        float drift = vnoise(vec2(vWorld.x * 0.11 + vWorld.z * 0.05, vWorld.z * 0.21));
        snow *= 1.0 - vSnow.y * 0.12 * (1.0 - drift);
        // Hard, polished patches read as grey-blue glass before the board reaches them.
        snow = mix(snow, vec3(0.50, 0.66, 0.80) * (0.92 + 0.16 * vnoise(vWorld.xz * vec2(1.3, 5.0))), clamp(ice, 0.0, 1.0) * 0.75);
        // Skids leave a pale scraped field, a locked edge a deep blue pencil line, ploughed snow a bright lip.
        snow = mix(snow, vec3(0.56, 0.65, 0.76) * (0.9 + 0.25 * vnoise(vWorld.xz * 26.0)), smoothstep(0.02, 0.5, ridden.w) * 0.85);
        float groove = smoothstep(0.0085, 0.0165, ridden.z) * (1.0 - smoothstep(0.05, 0.35, ridden.w));
        snow = mix(snow, vec3(0.25, 0.37, 0.56) * (0.9 + 0.2 * vnoise(vWorld.xz * 34.0)), groove * 0.86);
        snow = mix(snow, vec3(1.0), smoothstep(0.004, 0.03, ridden.x) * 0.8);
        diffuseColor.rgb *= snow;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.34, clamp(ice + ridden.w * 0.4, 0.0, 1.0) * 0.8);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec3 latDir = normalize((viewMatrix * vec4(vRun.y, 0.0, vRun.z, 0.0)).xyz + vec3(1e-5));
          float bump = -sin(lat * 6.28318 / 0.085) * 0.40 * fineFade * (1.0 - 0.75 * crumble) - sin(lat * 6.28318 / 0.78) * 0.045 * midFade;
          float e = 0.35;
          float n0 = vnoise(vWorld.xz * 0.8);
          vec2 g = vec2(vnoise((vWorld.xz + vec2(e, 0.0)) * 0.8) - n0, vnoise((vWorld.xz + vec2(0.0, e)) * 0.8) - n0) / e;
          float nearFade = 1.0 - smoothstep(0.2, 1.2, length(fwidth(vWorld.xz)));
          vec3 lump = (viewMatrix * vec4(-g.x, 0.0, -g.y, 0.0)).xyz * 0.38 * nearFade;
          // Loose ridge the groomer leaves along the edge of the piste.
          float ridge = (vSnow.x - 0.5) * 2.0;
          float berm = ridge * exp(-ridge * ridge * 3.0) * 1.1 * sign(lat) * (1.0 - smoothstep(0.4, 2.0, px));
          // Wind-packed relief that carries on into the middle distance.
          float w0 = fbm(vWorld.xz * 0.11);
          vec2 wg = vec2(fbm((vWorld.xz + vec2(1.4, 0.0)) * 0.11) - w0, fbm((vWorld.xz + vec2(0.0, 1.4)) * 0.11) - w0);
          lump += (viewMatrix * vec4(-wg.x, 0.0, -wg.y, 0.0)).xyz * 1.9 * (1.0 - smoothstep(0.8, 6.0, length(fwidth(vWorld.xz))));
          // Small clods left on top of the corduroy.
          float clodFade = 1.0 - smoothstep(0.02, 0.09, length(fwidth(vWorld.xz)));
          vec2 cp = vWorld.xz * 9.0;
          float c0 = vnoise(cp);
          vec2 cg = vec2(vnoise(cp + vec2(0.3, 0.0)) - c0, vnoise(cp + vec2(0.0, 0.3)) - c0) * smoothstep(0.58, 0.8, c0);
          vec3 clods = (viewMatrix * vec4(-cg.x, 0.0, -cg.y, 0.0)).xyz * 2.6 * clodFade * (0.35 + crumble) * (1.0 - worn);
          // Crystal grain right in front of the board.
          float grainFade = 1.0 - smoothstep(0.004, 0.02, length(fwidth(vWorld.xz)));
          vec2 gr = vec2(vnoise(vWorld.xz * 42.0), vnoise(vWorld.xz * 42.0 + 19.0)) - 0.5;
          vec3 grain = (viewMatrix * vec4(gr.x, 0.0, gr.y, 0.0)).xyz * 0.34 * grainFade;
          vec3 cut = vec3(0.0);
          if (gridNear > 0.0) {
            vec2 slope = vec2(relief(vWorld.xz + vec2(CELL, 0.0)) - relief(vWorld.xz - vec2(CELL, 0.0)), relief(vWorld.xz + vec2(0.0, CELL)) - relief(vWorld.xz - vec2(0.0, CELL))) / (2.0 * CELL);
            cut = (viewMatrix * vec4(-slope.x, 0.0, -slope.y, 0.0)).xyz * 2.1 * gridNear;
          }
          normal = normalize(normal + latDir * (bump * groomed * (1.0 - worn) * (1.0 - 0.7 * ice) + berm) + lump * (1.0 - groomed) + clods + grain * (1.0 - ice) + cut);
        }`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        {
          // Beyond the real-time shadow area, tree shade comes from the baked map.
          float away = smoothstep(27.0, 40.0, distance(vWorld.xz, uShadowCenter.xz));
          float shade = texture2D(uShade, (vWorld.xz - uShadeBox.xy) * uShadeBox.zw).r * away;
          reflectedLight.directDiffuse *= 1.0 - shade;
          reflectedLight.directSpecular *= 1.0 - shade;
          // Shadowed snow is lit by blue sky alone.
          float lit = clamp(dot(reflectedLight.directDiffuse, vec3(0.6)), 0.0, 1.0);
          reflectedLight.indirectDiffuse *= mix(vec3(1.0), mix(vec3(0.74, 0.87, 1.06), vec3(1.0), smoothstep(0.0, 0.30, lit)), uClear);
          // Sun glints off single crystals: each cell catches the light only from its own narrow angle.
          float cellPx = length(fwidth(vWorld.xz)) * 40.0;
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
