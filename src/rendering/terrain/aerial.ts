import * as THREE from 'three/webgpu';
import { EnuProjection, latLonToTile, type LatLon } from '../../geo/projection.ts';
import type { Node } from '../../render/atmosphere.ts';
import { clamp, dot, float, smoothstep, texture, uniform, vec3, vec4 } from '../tsl.ts';

const ZOOM = 13;
/** Tiles along each side: about 31 km at the latitude of Japan. */
const SIDE = 8;
const TILE = 256;

/** The aerial photograph around the resort, shared by the backdrop and the far slopes. */
const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
blank.needsUpdate = true;
const uPhoto: Node = texture(blank);
/** World x, z to picture coordinates: scale and offset. */
const uPhotoBox = uniform(new THREE.Vector4());
const uPhotoOn = uniform(0);

/**
 * Real forest from the GSI aerial picture: (how wooded, light and shade, 1 when there is a picture).
 * The picture is from summer, so only its pattern is used: dark woods stay woods, the rest lies under snow.
 */
export function photoWoods(xz: Node): Node {
  const uv = xz.mul((uPhotoBox as Node).xy).add((uPhotoBox as Node).zw).toVar();
  const c = uPhoto.sample(uv).rgb.toVar();
  const light = dot(c, vec3(0.3, 0.6, 0.1)).toVar();
  const wooded = smoothstep(0.045, 0.13, light.sub(c.g.sub(c.r).mul(0.6))).oneMinus();
  const inside = smoothstep(0, 0.02, uv.x.min(uv.y).min(uv.x.oneMinus()).min(uv.y.oneMinus()));
  return vec4(wooded, clamp(light.mul(9), 0.45, 1.5), inside.mul(uPhotoOn), float(0));
}

let current = 0;
let shown: THREE.Texture | null = null;

/** Fetch the picture around `origin` through the local server, which keeps it. Without one the woods stay as they are. */
export async function loadPhoto(origin: LatLon | undefined, centre: { x: number; z: number }, renderer: THREE.WebGPURenderer): Promise<boolean> {
  const mine = ++current;
  uPhotoOn.value = 0;
  if (!origin) return false;
  const projection = new EnuProjection(origin);
  const mid = projection.toLatLon(centre.x, centre.z);
  const at = latLonToTile(mid.lat, mid.lon, ZOOM);
  const x0 = Math.round(at.x) - SIDE / 2;
  const y0 = Math.round(at.y) - SIDE / 2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIDE * TILE;
  const g = canvas.getContext('2d')!;
  const get = async (i: number, j: number): Promise<boolean> => {
    const res = await fetch(`${import.meta.env.BASE_URL}api/resort-dem/photo/${ZOOM}/${x0 + i}/${y0 + j}.jpg`).catch(() => null);
    if (!res?.ok || !res.headers.get('content-type')?.startsWith('image/')) return false;
    const picture = await createImageBitmap(await res.blob()).catch(() => null);
    if (!picture) return false;
    g.drawImage(picture, i * TILE, j * TILE, TILE, TILE);
    picture.close();
    return true;
  };
  // One first: a plain file server has none of them, and need not be asked sixty times.
  if (!(await get(SIDE / 2, SIDE / 2)) || mine !== current) return false;
  const rest: [number, number][] = [];
  for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) if (i !== SIDE / 2 || j !== SIDE / 2) rest.push([i, j]);
  await Promise.all(Array.from({ length: 8 }, async () => { for (let t = rest.pop(); t && mine === current; t = rest.pop()) await get(...t); }));
  if (mine !== current) return false;
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  renderer.initTexture(t);
  uPhoto.value = t;
  shown?.dispose();
  shown = t;
  // Mercator is as good as straight over this distance: it bends by about ten metres at the edge.
  const east = projection.toLatLon(centre.x + 1000, centre.z);
  const south = projection.toLatLon(centre.x, centre.z + 1000);
  const sx = (latLonToTile(east.lat, east.lon, ZOOM).x - at.x) / 1000 / SIDE;
  const sy = (latLonToTile(south.lat, south.lon, ZOOM).y - at.y) / 1000 / SIDE;
  uPhotoBox.value.set(sx, sy, (at.x - x0) / SIDE - centre.x * sx, (at.y - y0) / SIDE - centre.z * sy);
  uPhotoOn.value = 1;
  return true;
}
