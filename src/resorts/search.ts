import type { ResortIndexEntry, ResortRegion } from './types.ts';

export const REGIONS_SHOWN: readonly ('All Japan' | ResortRegion)[] = ['All Japan', 'Hokkaido', 'Tohoku', 'Niigata/Myoko', 'Hakuba/Nagano', 'Kanto', 'Central/West'];
export type RegionFilter = (typeof REGIONS_SHOWN)[number];
export const SORTS = { featured: 'Featured', drop: 'Vertical drop', longest: 'Longest run', runs: 'Run count', cached: 'Cached offline' } as const;
export type Sort = keyof typeof SORTS;
export interface Find { query: string; region: RegionFilter; sort: Sort }

/** Same letters whatever the accents, width of the characters, or kind of kana. */
export const plain = (s: string): string => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[\s\-_'’.・]+/g, ' ').trim();

const keys = new WeakMap<ResortIndexEntry, string>();
function key(r: ResortIndexEntry): string {
  let k = keys.get(r);
  if (k === undefined) keys.set(r, (k = plain(`${r.nameEn} ${r.nameJa} ${r.prefecture} ${r.region} ${r.slug}`)));
  return k;
}

/** Resorts that hold every word of the query, best first. */
export function findResorts(all: readonly ResortIndexEntry[], f: Find, cached: ReadonlySet<string>): ResortIndexEntry[] {
  const words = plain(f.query).split(' ').filter(Boolean);
  const by: Record<Sort, (r: ResortIndexEntry) => number> = {
    featured: (r) => r.featuredTier * 1e6 + r.verticalDropM, drop: (r) => r.verticalDropM, longest: (r) => r.longestRunM, runs: (r) => r.runCount,
    cached: (r) => (cached.has(r.slug) ? 1e6 : 0) + r.verticalDropM,
  };
  const score = by[f.sort];
  const starts = (r: ResortIndexEntry) => (words.length && (plain(r.nameEn).startsWith(words[0]) || plain(r.nameJa).startsWith(words[0])) ? 1 : 0);
  return all.filter((r) => (f.region === 'All Japan' || r.region === f.region) && words.every((w) => key(r).includes(w)))
    .sort((a, b) => starts(b) - starts(a) || score(b) - score(a) || a.nameEn.localeCompare(b.nameEn));
}
