import { describe, it } from 'vitest';
import { hasModule } from './engines.ts';
import { compare } from './parity.ts';

describe.skipIf(!hasModule)('Blood and TypeScript, bit for bit', () => {
  const RUNS: Parameters<typeof compare>[] = [
    ['joshi-hotel-main', 'quick', 1, 35, 40, 'fresh'], ['joshi-hotel-main', 'quick', 2, 250, 25, 'chop'],
    ['champion-a', 'quick', 8, 120, 40, 'mogul'], ['champion-a', 'quick', 5, 60, 30, 'storm'],
  ];
  it.each(RUNS)('%s, %s, seed %i, %i riders, %i s, %s', (...run) => { compare(...run); }, 60_000);
});
