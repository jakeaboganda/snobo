/**
 * Local metric East-North-Up projection. World axes follow three.js:
 * +x = east, +y = up, +z = SOUTH, all in true metres.
 */
export interface LatLon { lat: number; lon: number }
export interface BBox { south: number; north: number; west: number; east: number }

export const METERS_PER_DEG_LAT = 110970;
export const METERS_PER_DEG_LON_EQUATOR = 111320;

export function metersPerDegLon(lat: number): number {
  return METERS_PER_DEG_LON_EQUATOR * Math.cos((lat * Math.PI) / 180);
}

export class EnuProjection {
  private readonly mLon: number;
  constructor(readonly origin: LatLon) {
    this.mLon = metersPerDegLon(origin.lat);
  }
  toLocal(lat: number, lon: number): { x: number; z: number } {
    return { x: (lon - this.origin.lon) * this.mLon, z: -(lat - this.origin.lat) * METERS_PER_DEG_LAT };
  }
  toLatLon(x: number, z: number): LatLon {
    return { lat: this.origin.lat - z / METERS_PER_DEG_LAT, lon: this.origin.lon + x / this.mLon };
  }
}

/** Fractional Web Mercator tile coordinates. */
export function latLonToTile(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const n = 2 ** zoom;
  const phi = (lat * Math.PI) / 180;
  return { x: ((lon + 180) / 360) * n, y: ((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n };
}

export function tileRange(b: BBox, zoom: number): { x0: number; y0: number; x1: number; y1: number } {
  const nw = latLonToTile(b.north, b.west, zoom);
  const se = latLonToTile(b.south, b.east, zoom);
  return { x0: Math.floor(nw.x), y0: Math.floor(nw.y), x1: Math.floor(se.x), y1: Math.floor(se.y) };
}
