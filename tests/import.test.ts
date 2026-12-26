import { describe, expect, it } from 'vitest';
import { importTerrain, traceRun } from '../src/terrain/import.ts';
import { Mountain } from '../src/terrain/Mountain.ts';

const n = 160;
const data = new Float32Array(n * n).map((_, i) => 1200 - Math.floor(i / n) * 5 * 0.3 + 4 * Math.sin((i % n) / 14));
const meta = { id: 'x', name: 'Test Hill', width: n, height: n, cellSize: 5, originX: -400, originZ: -400 };

describe('terrain import', () => {
  it('traces a downhill line on the natural fall line', () => {
    const line = traceRun({ data, ...meta });
    expect(line.length).toBeGreaterThan(8);
    expect(line[line.length - 1].z - line[0].z).toBeGreaterThan(300);
  });
  it('turns a baked pair into a rideable mountain', async () => {
    const files = [new File([data], 'x.f32'), new File([JSON.stringify(meta)], 'x.meta.json')];
    const t = (await importTerrain(files, async () => null))!;
    const m = Mountain.create(t.course, t.baked);
    expect(t.course.title).toBe('Test Hill');
    expect(m.field.getHeightAt(0, -200)).toBeGreaterThan(m.field.getHeightAt(0, 200));
  });
  it('explains bad input', async () => {
    await expect(importTerrain([new File([data], 'x.f32')], async () => null)).rejects.toThrow(/meta\.json/);
    await expect(importTerrain([new File([data], 'x.f32'), new File([JSON.stringify({ ...meta, width: 9 })], 'x.meta.json')], async () => null)).rejects.toThrow(/size mismatch/);
    await expect(importTerrain([new File(['a'], 'a.txt')], async () => null)).rejects.toThrow(/Unsupported/);
  });
});
