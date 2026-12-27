import type * as THREE from 'three/webgpu';

interface Gpu {
  isWebGPUBackend?: boolean;
  get(t: THREE.Texture): { texture?: unknown; textureGPU?: WebGLTexture; glTextureType?: number; glFormat?: number; glType?: number };
  device?: { queue: { writeTexture(to: object, data: ArrayBufferView, layout: object, size: object): void } };
  gl?: WebGL2RenderingContext;
  state?: { bindTexture(type: number, t: WebGLTexture): void };
}

/**
 * Send one rectangle of a texture's own data. three.js can copy from texture to texture, but on WebGPU that never
 * looks at main memory, and marking the texture as changed sends all of it.
 */
export function patchTexture(renderer: THREE.WebGPURenderer, t: THREE.DataTexture, x: number, y: number, w: number, h: number): void {
  if (w <= 0 || h <= 0) return;
  const { data, width } = t.image as unknown as { data: Float32Array | Uint8Array; width: number };
  const channels = data.length / (width * (t.image.height as number));
  const backend = renderer.backend as unknown as Gpu;
  const known = backend.get(t);
  if (backend.isWebGPUBackend) {
    if (!known.texture) return;
    const row = width * channels * data.BYTES_PER_ELEMENT;
    backend.device!.queue.writeTexture({ texture: known.texture, origin: { x, y } }, data, { offset: y * row + x * channels * data.BYTES_PER_ELEMENT, bytesPerRow: row, rowsPerImage: h }, { width: w, height: h });
    return;
  }
  const gl = backend.gl!;
  if (!known.textureGPU) return;
  backend.state!.bindTexture(known.glTextureType!, known.textureGPU);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, width);
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
  gl.texSubImage2D(known.glTextureType!, 0, x, y, w, h, known.glFormat!, known.glType!, data);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
}
