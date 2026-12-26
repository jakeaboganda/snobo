import { describe, it } from 'vitest';
import { hasModule } from './engines.ts';
import { compare } from './parity.ts';

describe.skipIf(!hasModule)('Blood and TypeScript, bit for bit', () => {
  const RUNS: Parameters<typeof compare>[] = [
    ['riesen-slalom', 'loop', 7, 45, 110, 'chop'], ['madarao-giant', 'loop', 4, 30, 110, 'storm'],
  ];
  it.each(RUNS)('%s, %s, seed %i, %i riders, %i s, %s', (...run) => { compare(...run); }, 60_000);
});
