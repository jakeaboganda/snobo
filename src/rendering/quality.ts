export type Quality = 'ultra' | 'high' | 'medium' | 'pico';

/** What a level spends. Whatever is chosen, the picture still steps down by itself when frames come late. */
export interface Spend {
  /** Most pixels drawn per CSS pixel, along one side. */
  pixels: number;
  /** Contact shading between close surfaces. */
  shade: boolean;
  bloom: boolean;
  blur: boolean;
  /** Fewer steps into the trenches, thinner forest, and no shadows from far trees: what a headset gets. */
  lite: boolean;
}

export const QUALITIES: readonly ({ id: Quality; name: string } & Spend)[] = [
  { id: 'ultra', name: 'Ultra WebGPU', pixels: 1.75, shade: true, bloom: true, blur: true, lite: false },
  { id: 'high', name: 'High', pixels: 1.25, shade: true, bloom: true, blur: false, lite: false },
  { id: 'medium', name: 'Medium', pixels: 1, shade: false, bloom: true, blur: false, lite: false },
  { id: 'pico', name: 'Pico 4 VR 72Hz', pixels: 1, shade: false, bloom: false, blur: false, lite: true },
];
export const spendOf = (q: Quality): Spend => QUALITIES.find((x) => x.id === q) ?? QUALITIES[0];
