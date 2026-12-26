/** GSI Japan (国土地理院) RGB elevation tile decoding and compositing. */

export const GSI_NODATA = 8388608; // 2^23, RGB (128, 0, 0)
export const TILE_SIZE = 256;
export const GSI_ATTRIBUTION = 'Source: Geospatial Information Authority of Japan / 国土地理院';

export function decodeGsiElevation(r: number, g: number, b: number): number {
  const x = (r << 16) + (g << 8) + b;
  if (x === GSI_NODATA) return NaN;
  return x < GSI_NODATA ? x * 0.01 : (x - 16777216) * 0.01;
}

/** Decode interleaved 8-bit RGB(A) pixels to elevations; NoData (or fully transparent) becomes NaN. */
export function decodeGsiTile(pixels: ArrayLike<number>, channels: number): Float32Array {
  const n = Math.floor(pixels.length / channels);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * channels;
    out[i] = channels === 4 && pixels[o + 3] === 0 ? NaN : decodeGsiElevation(pixels[o], pixels[o + 1], pixels[o + 2]);
  }
  return out;
}

/** Fill NaNs in `target` from `source`, pixel by pixel. Returns the number of pixels filled. */
export function fillVoids(target: Float32Array, source: ArrayLike<number>): number {
  let filled = 0;
  for (let i = 0; i < target.length; i++) {
    if (Number.isNaN(target[i]) && !Number.isNaN(source[i])) {
      target[i] = source[i];
      filled++;
    }
  }
  return filled;
}

/** A rectangular block of tiles at one zoom, addressed in global pixel coordinates. */
export class TileMosaic {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;

  constructor(readonly zoom: number, readonly x0: number, readonly y0: number, readonly cols: number, readonly rows: number) {
    this.width = cols * TILE_SIZE;
    this.height = rows * TILE_SIZE;
    this.data = new Float32Array(this.width * this.height).fill(NaN);
  }

  /** Composite a tile underneath whatever is already present. */
  fillTile(tx: number, ty: number, tile: Float32Array): number {
    const ox = (tx - this.x0) * TILE_SIZE;
    const oy = (ty - this.y0) * TILE_SIZE;
    let filled = 0;
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const i = (oy + y) * this.width + ox + x;
        const v = tile[y * TILE_SIZE + x];
        if (Number.isNaN(this.data[i]) && !Number.isNaN(v)) {
          this.data[i] = v;
          filled++;
        }
      }
    }
    return filled;
  }

  /**
   * Bilinear sample at fractional *tile* coordinates (pixel centres sit at +0.5).
   * NoData corners are dropped and the remaining weights renormalised.
   */
  sampleTile(tileX: number, tileY: number): number {
    const px = (tileX - this.x0) * TILE_SIZE - 0.5;
    const py = (tileY - this.y0) * TILE_SIZE - 0.5;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    let sum = 0;
    let weight = 0;
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) {
        const cx = Math.min(this.width - 1, Math.max(0, ix + i));
        const cy = Math.min(this.height - 1, Math.max(0, iy + j));
        const v = this.data[cy * this.width + cx];
        if (Number.isNaN(v)) continue;
        const w = (i ? px - ix : 1 - (px - ix)) * (j ? py - iy : 1 - (py - iy));
        sum += v * w;
        weight += w;
      }
    }
    return weight > 1e-6 ? sum / weight : NaN;
  }
}

/** Fill remaining voids in a fine mosaic by bilinearly upsampling a coarser one. */
export function fillFromCoarser(fine: TileMosaic, coarse: TileMosaic): number {
  const scale = 2 ** (fine.zoom - coarse.zoom);
  let filled = 0;
  for (let y = 0; y < fine.height; y++) {
    for (let x = 0; x < fine.width; x++) {
      const i = y * fine.width + x;
      if (!Number.isNaN(fine.data[i])) continue;
      const v = coarse.sampleTile((fine.x0 + (x + 0.5) / TILE_SIZE) / scale, (fine.y0 + (y + 0.5) / TILE_SIZE) / scale);
      if (Number.isNaN(v)) continue;
      fine.data[i] = v;
      filled++;
    }
  }
  return filled;
}
