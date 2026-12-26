import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DemoRider } from '../src/drills/DemoRider.ts';
import { CarvingPhysics, DEFAULT_BOARD, PHYSICS_DT } from '../src/physics/CarvingPhysics.ts';
import { COURSES } from '../src/terrain/courses.ts';
import { gridFromBuffer } from '../src/terrain/load.ts';
import { Mountain } from '../src/terrain/Mountain.ts';

describe.each(COURSES.map((c) => [c.id, c] as const))('scripted rider on %s', (_id, course) => {
  const file = (ext: string) => new URL(`../public/terrain/${course.region}${ext}`, import.meta.url);
  it.skipIf(!existsSync(file('.f32')))('reaches the bottom from varied starts without falling or getting lost', () => {
    const meta = JSON.parse(readFileSync(file('.meta.json'), 'utf8'));
    const raw = readFileSync(file('.f32'));
    const m = Mountain.create(course, { meta, context: null, grid: gridFromBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta) });
    for (const [offset, speed, side] of [[0, 4, 1], [3, 2, 1], [-4, 7, 1], [2, 5, -1], [0, 4.4, 1]]) {
      const p = new CarvingPhysics(m, { ...DEFAULT_BOARD, stance: side > 0 ? 'regular' : 'goofy' });
      const at = m.spline.at(10, offset);
      p.reset(at.x, at.z, Math.atan2(at.tx, -at.tz), speed);
      const bot = new DemoRider(m.spline, 58, side);
      const q = { s: 0, d: 0, tx: 0, tz: 0 };
      let falls = 0;
      let off = 0;
      let t = 0;
      for (; t < 480 && q.s < m.spline.length - 3; t += PHYSICS_DT) {
        p.step(bot.update(p.state, PHYSICS_DT));
        m.spline.nearest(p.state.x, p.state.z, q);
        if (p.state.fall) falls = 1;
        if (Math.abs(q.d) > m.spline.halfWidth + 2) off += PHYSICS_DT;
      }
      expect.soft(q.s).toBeGreaterThan(m.spline.length - 10);
      expect.soft(falls).toBe(0);
      expect.soft(off).toBeLessThan(20); // brushing the powder shoulders is fine
    }
  }, 30_000);
});
