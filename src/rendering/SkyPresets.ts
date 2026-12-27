import * as THREE from 'three/webgpu';
import type { Lighting } from '../terrain/courses.ts';

export type Weather = 'bluebird' | 'golden' | 'storm' | 'night';
export const WEATHERS: readonly { id: Weather; name: string; note: string }[] = [
  { id: 'bluebird', name: 'Bluebird Morning', note: 'Clear, crisp shadows' },
  { id: 'golden', name: 'Golden Hour', note: 'Low amber sun, long blue shadows' },
  { id: 'storm', name: 'Myoko Storm', note: 'Flat light, 120 m visibility' },
  { id: 'night', name: 'Night Skiing ナイター', note: 'Floodlit piste' },
];

/** All the numbers that make a sky, so that one can slide into another. */
export interface Air {
  sun: THREE.Vector3; sunColor: THREE.Color; sunPower: number; ambient: number; sky: THREE.Color; ground: THREE.Color; fog: THREE.Color; density: number;
  top: THREE.Color; horizon: THREE.Color; glow: number; overcast: number; night: number; day: number; clear: number; reflect: number; snowing: number; exposure: number; floods: number;
}

const RAD = Math.PI / 180;
export const sunAt = (azimuth: number, elevation: number, out = new THREE.Vector3()): THREE.Vector3 =>
  out.set(Math.sin(azimuth * RAD) * Math.cos(elevation * RAD), Math.sin(elevation * RAD), -Math.cos(azimuth * RAD) * Math.cos(elevation * RAD));
const c = (v: string) => new THREE.Color(v);

/** `course` says where the sun stands over this hill and how hazy its valley is. */
export function airOf(weather: Weather, course: Lighting): Air {
  const az = course.sunAzimuth;
  switch (weather) {
    case 'golden': return { sun: sunAt(az - 38, 9), sunColor: c('#ffb066'), sunPower: 5.6, ambient: 0.32, sky: c('#8fb2ea'), ground: c('#b9a7b8'), fog: c('#e9c3a2'), density: 0.00011, top: c('#4a6fb0'), horizon: c('#f3c49a'), glow: 1, overcast: 0, night: 0, day: 1.25, clear: 1, reflect: 0.75, snowing: 0, exposure: 1, floods: 0 };
    case 'storm': return { sun: sunAt(az, 38), sunColor: c('#e6ebf0'), sunPower: 1.5, ambient: 1.5, sky: c('#e9ecee'), ground: c('#dde1e6'), fog: c('#c9d0d8'), density: 0.0165, top: c('#aab4bf'), horizon: c('#c9d0d8'), glow: 0, overcast: 1, night: 0, day: 1, clear: 0, reflect: 0.8, snowing: 1, exposure: 0.95, floods: 0 };
    case 'night': return { sun: sunAt(az + 60, 48), sunColor: c('#8fa9d8'), sunPower: 0.16, ambient: 0.10, sky: c('#25365c'), ground: c('#1b2338'), fog: c('#141b2c'), density: 0.0012, top: c('#060b18'), horizon: c('#1b2338'), glow: 0, overcast: 0, night: 1, day: 0.03, clear: 0, reflect: 0.05, snowing: 0.25, exposure: 1.05, floods: 1 };
    default: return { sun: sunAt(az, course.snowfall ? 24 : Math.max(20, Math.min(course.sunElevation, 34))), sunColor: c(course.snowfall ? '#fff1dc' : course.sunColor), sunPower: 3.7, ambient: 0.27, sky: c('#cfe2fa'), ground: c('#c9d8ea'), fog: c(course.snowfall ? '#d7e4f2' : course.fog), density: course.snowfall ? 0.0001 : course.fogDensity, top: c('#3f77c0'), horizon: c('#cfe0f2'), glow: 1, overcast: 0, night: 0, day: 1, clear: 1, reflect: 0.55, snowing: 0, exposure: 1, floods: 0 };
  }
}

/** Slide from one sky to another, `k` from 0 to 1. */
export function blend(a: Air, b: Air, k: number): Air {
  const out = {} as Record<string, unknown>;
  for (const key of Object.keys(a) as (keyof Air)[]) {
    const x = a[key]; const y = b[key];
    if (x instanceof THREE.Vector3) out[key] = x.clone().lerp(y as THREE.Vector3, k).normalize();
    else if (x instanceof THREE.Color) out[key] = x.clone().lerp(y as THREE.Color, k);
    // Fog spans a hundredfold, so it is blended by ratio or the storm would arrive in one step.
    else out[key] = key === 'density' ? (x as number) ** (1 - k) * (y as number) ** k : (x as number) + ((y as number) - (x as number)) * k;
  }
  return out as unknown as Air;
}
