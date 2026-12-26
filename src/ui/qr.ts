import { encode } from 'uqr';

/** Draw a QR code locally; the address never leaves this machine. `size` in canvas pixels, quiet border included. */
export function drawQr(g: CanvasRenderingContext2D, text: string, x: number, y: number, size: number): void {
  const { data } = encode(text, { border: 3, ecc: 'M' });
  const n = data.length;
  // Whole pixels per module keep the edges sharp enough to scan.
  const cell = Math.floor(size / n);
  const pad = Math.floor((size - cell * n) / 2);
  g.fillStyle = '#ffffff';
  g.fillRect(x, y, size, size);
  g.fillStyle = '#0a1522';
  data.forEach((row, j) => row.forEach((on, i) => { if (on) g.fillRect(x + pad + i * cell, y + pad + j * cell, cell, cell); }));
}
