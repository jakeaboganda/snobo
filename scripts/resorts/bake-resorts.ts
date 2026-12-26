/**
 * Bake resort heights ahead of time, for riding without a network.
 *
 *   npm run bake-resorts -- --featured
 *   npm run bake-resorts -- --slugs niseko,happo-one,nozawa-onsen
 *   add --ship to write into public/terrain/resorts/ so a build includes them
 */
import { GSI_ATTRIBUTION } from '../../src/geo/gsi.ts';
import { CACHED, catalog, ensureBaked, SHIPPED } from '../dem/resorts.ts';

const args = process.argv.slice(2);
const at = args.findIndex((a) => a === '--slugs' || a.startsWith('--slugs='));
const named = at < 0 ? [] : (args[at].includes('=') ? args[at].slice(8) : args[at + 1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
try {
  const list = await catalog();
  // The spec and most people write "nozawa" for nozawa-onsen.
  const slugs = named.map((s) => {
    if (list.has(s)) return s;
    const close = [...list.values()].filter((r) => r.slug.includes(s)).sort((a, b) => b.featuredTier - a.featuredTier);
    if (close.length === 0) throw new Error(`Unknown resort "${s}"`);
    if (close.length > 1 && close[0].featuredTier === close[1].featuredTier) throw new Error(`"${s}" could be ${close.slice(0, 6).map((r) => r.slug).join(', ')}`);
    return close[0].slug;
  });
  if (args.includes('--featured')) slugs.push(...[...list.values()].filter((r) => r.featuredTier).map((r) => r.slug));
  if (!slugs.length) throw new Error('Pass --featured or --slugs a,b,c');
  const failed: string[] = [];
  for (const s of new Set(slugs)) {
    try { await ensureBaked(list.get(s)!, args.includes('--ship') ? SHIPPED : CACHED); } catch (e) { failed.push(s); console.error(`${s}: ${(e as Error).message}`); }
  }
  console.log(`${new Set(slugs).size - failed.length} resorts ready. ${GSI_ATTRIBUTION}`);
  if (failed.length) process.exitCode = 1;
} catch (e) {
  console.error(`bake-resorts failed: ${(e as Error).message}`);
  process.exitCode = 1;
}
