/**
 * Turns OpenSkiData features (or raw OpenStreetMap ways) into per-resort run and lift bundles.
 * Pure functions only; `scripts/resorts/sync-openskidata.ts` does the downloading and writing.
 */
import { EnuProjection } from '../geo/projection.ts';
import { FEATURED } from './featured.ts';
import type {
  Biome, BoundingBox, Difficulty, LatLonPair, LiftRecord, LiftType, Poi, ResortArea, ResortIndexEntry, ResortRegion, RunRecord, SnowClimate,
} from './types.ts';

type Position = number[];
export interface Feature<P> { geometry: { type: string; coordinates: unknown }; properties: P }
interface Place { iso3166_1Alpha2: string; iso3166_2?: string; localized?: { en?: { region?: string } } }
export interface AreaProps { id: string; name: string | null; status?: string | null; places?: Place[] }
export interface RunProps {
  id: string; name: string | null; difficulty: string | null; grooming: string | null; uses: string[]; status?: string | null;
  skiAreas: string[]; places?: Place[];
}
export interface LiftProps {
  id: string; name: string | null; liftType: string; status?: string | null; occupancy?: number | null; detachable?: boolean | null; skiAreas: string[]; places?: Place[];
}
export interface Source { areas: Feature<AreaProps>[]; runs: Feature<RunProps>[]; lifts: Feature<LiftProps>[] }

/** Japan, for features that carry no country. */
export const JAPAN = { south: 31, north: 45.6, west: 129, east: 145.9 };

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;

/** OpenSkiData joins every language with commas ("ニセコユナイテッド, Niseko United"). */
export function splitName(name: string | null | undefined): { ja: string; en: string } {
  const parts = (name ?? '').split(/,\s+/).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
  const bracket = parts.length === 1 && /^([^()]+?)\s*\(([^()]+)\)$/.exec(parts[0]);
  if (bracket && CJK.test(bracket[1]) !== CJK.test(bracket[2])) parts.splice(0, 1, bracket[1], bracket[2]);
  // Hiragana-only entries are readings, not names.
  const ja = parts.find((s) => CJK.test(s) && !/^[\u3040-\u309f\s]+$/.test(s)) ?? parts.find((s) => CJK.test(s)) ?? '';
  const latin = parts.filter((s) => !CJK.test(s) && /[A-Za-z0-9]/.test(s) && !/[\u0400-\u1cff\uac00-\ud7af]/.test(s));
  const en = latin.find((s) => !/[āēīōūĀĒĪŌŪ]/.test(s)) ?? latin[0] ?? '';
  return { ja, en };
}

/** Words common enough on Japanese trail maps to translate safely. A name with any other word is left in Japanese. */
const WORDS: [string, string][] = Object.entries({
  コース: 'Course', ゲレンデ: 'Slope', バーン: 'Slope', スロープ: 'Slope', ライン: 'Line', パーク: 'Park', エリア: 'Area', ツリーランエリア: 'Tree Run Area',
  パノラマ: 'Panorama', ファミリー: 'Family', チャレンジ: 'Challenge', ダイナミック: 'Dynamic', ジャイアント: 'Giant', スーパージャイアント: 'Super Giant',
  ダウンヒル: 'Downhill', チャンピオン: 'Champion', ロマンス: 'Romance', スラローム: 'Slalom', リーゼンスラローム: 'Riesen Slalom', エキスパート: 'Expert',
  パラダイス: 'Paradise', ニューパラダイス: 'New Paradise', マンモス: 'Mammoth', スカイ: 'Sky', スカイライン: 'Skyline', スカイビュー: 'Sky View', ラビット: 'Rabbit',
  セントラル: 'Central', メイプルストリート: 'Maple Street', センター: 'Centre', アルペン: 'Alpen', バレー: 'Valley', スリーバレー: 'Three Valley',
  プリンス: 'Prince', イエロー: 'Yellow', パッション: 'Passion', クィーン: 'Queen', クイーン: 'Queen', スクランブル: 'Scramble', レインボー: 'Rainbow',
  テクニカル: 'Technical', オリンピック: 'Olympic', バイオレット: 'Violet', メルヘン: 'Märchen', グランドビュー: 'Grand View', シークレット: 'Secret',
  レッド: 'Red', ブルー: 'Blue', グリーン: 'Green', シルバー: 'Silver', ゴールド: 'Gold', ゴールデン: 'Golden', ホワイト: 'White', ブラック: 'Black', オレンジ: 'Orange',
  エンジョイ: 'Enjoy', スター: 'Star', フォレスト: 'Forest', ミルキーウェイ: 'Milky Way', キャニオン: 'Canyon', モーグル: 'Mogul', メイン: 'Main', ビュー: 'View',
  イースト: 'East', ウエスト: 'West', ウェスト: 'West', サウス: 'South', ノース: 'North', マイペース: 'My Pace', エコー: 'Echo', パイオニア: 'Pioneer', マウンテン: 'Mountain',
  キッズ: 'Kids', プライマリー: 'Primary', ラベンダー: 'Lavender', ウェーブ: 'Wave', プラネット: 'Planet', トレーニング: 'Training', グランプリ: 'Grand Prix',
  ホリデー: 'Holiday', ハート: 'Heart', ゴンドラ: 'Gondola', リフト: 'Lift', ペアリフト: 'Pair Lift', ペア: 'Pair', クワッド: 'Quad', トリプル: 'Triple', シングル: 'Single',
  クワッドリフト: 'Quad Lift', トリプルリフト: 'Triple Lift', シングルリフト: 'Single Lift', ロープウェイ: 'Ropeway', ロープウェー: 'Ropeway', 高速: 'High-Speed',
  スキー場: 'Ski Area', スキー: 'Ski', 国際: 'Kokusai', 高原: 'Kogen', 温泉: 'Onsen',
  国体: 'Kokutai', 女子: 'Joshi', 男子: 'Danshi', 大回転: 'Giant Slalom', 回転: 'Slalom', 林間: 'Forest', 初級: 'Beginner', 中級: 'Intermediate', 上級: 'Advanced',
  初心者: 'Beginner', 上部: 'Upper', 下部: 'Lower', 中央: 'Central', 連絡: 'Link', 連絡路: 'Link', 白樺: 'Birch', 北: 'North', 南: 'South', 東: 'East', 西: 'West',
  山頂: 'Summit', 山麓: 'Base', 迂回: 'Bypass', 正面: 'Front', 林道: 'Forest Road', 練習: 'Practice', 新雪: 'Powder', 下山: 'Descent', 非圧雪: 'Ungroomed',
  赤倉: 'Akakura', 志賀: 'Shiga', 黒姫: 'Kurohime', 蔵王: 'Zao', 横手山: 'Yokoteyama', 西館山: 'Nishidateyama', 東館山: 'Higashidateyama', 丸池: 'Maruike', 八方: 'Happo', 五竜: 'Goryu',
}).sort((a, b) => b[0].length - a[0].length);

/** English for a Japanese name made only of known words, or '' when any part is unknown. */
export function translate(ja: string): string {
  let rest = ja.normalize('NFKC').trim();
  const out: string[] = [];
  while (rest) {
    const number = /^第?\s*(\d+)\s*(号線|号)?/.exec(rest);
    const latin = /^[A-Za-z][A-Za-z.]*/.exec(rest);
    const gap = /^[\s・\-‐()]+/.exec(rest);
    const word = WORDS.find(([k]) => rest.startsWith(k));
    if (gap) { rest = rest.slice(gap[0].length); continue; }
    if (number) { out.push(`No. ${number[1]}`); rest = rest.slice(number[0].length); continue; }
    if (latin) { out.push(latin[0]); rest = rest.slice(latin[0].length); continue; }
    if (!word) return '';
    out.push(word[1]);
    rest = rest.slice(word[0].length);
  }
  return out.join(' ');
}

function named(name: string | null | undefined): { nameEn: string; nameJa: string } {
  const { ja, en } = splitName(name);
  return { nameEn: en || translate(ja), nameJa: ja };
}

export function slugify(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b(ski (area|resort|park|ground|field)|snow (resort|park)|skiing resort|suki-?jo|suki-?ba)\b/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

const PREFECTURES = 'Hokkaido Aomori Iwate Miyagi Akita Yamagata Fukushima Ibaraki Tochigi Gunma Saitama Chiba Tokyo Kanagawa Niigata Toyama Ishikawa Fukui Yamanashi Nagano Gifu Shizuoka Aichi Mie Shiga Kyoto Osaka Hyogo Nara Wakayama Tottori Shimane Okayama Hiroshima Yamaguchi Tokushima Kagawa Ehime Kochi Fukuoka Saga Nagasaki Kumamoto Oita Miyazaki Kagoshima Okinawa'.split(' ');

export function regionOf(pref: number): ResortRegion {
  if (pref === 1) return 'Hokkaido';
  if (pref <= 7) return 'Tohoku';
  if (pref <= 14) return 'Kanto';
  if (pref === 15) return 'Niigata/Myoko';
  if (pref === 20) return 'Hakuba/Nagano';
  return 'Central/West';
}

function biomeOf(pref: number, name: string): Biome {
  if (/八甲田|森吉/.test(name)) return 'juhyo';
  return pref === 1 ? 'birch' : 'cedar';
}

function climateOf(region: ResortRegion): SnowClimate {
  return region === 'Hokkaido' ? 'dry-powder' : region === 'Niigata/Myoko' ? 'heavy-maritime' : region === 'Hakuba/Nagano' || region === 'Tohoku' ? 'cold-inland' : 'mixed';
}

/** A run while it is being assembled: local metres plus height, always top to bottom. */
interface Line { x: number[]; z: number[]; y: number[] }
const lengthOf = (l: Line): number => {
  let s = 0;
  for (let i = 1; i < l.x.length; i++) s += Math.hypot(l.x[i] - l.x[i - 1], l.z[i] - l.z[i - 1]);
  return s;
};
const flip = (l: Line): Line => ({ x: l.x.slice().reverse(), z: l.z.slice().reverse(), y: l.y.slice().reverse() });

/** Heights every `step` metres, or evenly over `n` intervals. */
export function resample(l: Line, n: number): Line {
  const total = lengthOf(l);
  const out: Line = { x: [], z: [], y: [] };
  let i = 1;
  let before = 0;
  for (let k = 0; k <= n; k++) {
    const s = (total * k) / n;
    let seg = Math.hypot(l.x[i] - l.x[i - 1], l.z[i] - l.z[i - 1]);
    while (i < l.x.length - 1 && before + seg < s) {
      before += seg;
      i++;
      seg = Math.hypot(l.x[i] - l.x[i - 1], l.z[i] - l.z[i - 1]);
    }
    const t = seg > 0 ? Math.min(1, Math.max(0, (s - before) / seg)) : 0;
    out.x.push(l.x[i - 1] + (l.x[i] - l.x[i - 1]) * t);
    out.z.push(l.z[i - 1] + (l.z[i] - l.z[i - 1]) * t);
    out.y.push(l.y[i - 1] + (l.y[i] - l.y[i - 1]) * t);
  }
  return out;
}

/** Steepest 50 m of a run, degrees. Shorter stretches are mostly noise in the height data. */
export function maxPitch(l: Line): number {
  const total = lengthOf(l);
  const r = resample(l, Math.max(2, Math.round(total / 12.5)));
  const step = total / (r.x.length - 1);
  const span = Math.max(1, Math.min(r.x.length - 1, Math.round(50 / step)));
  let best = 0;
  for (let i = span; i < r.y.length; i++) best = Math.max(best, (r.y[i - span] - r.y[i]) / (span * step));
  return (Math.atan(best) * 180) / Math.PI;
}

export function difficultyFrom(tag: string | null, pitch: number): Difficulty {
  if (tag === 'novice' || tag === 'easy' || tag === 'intermediate' || tag === 'advanced' || tag === 'expert' || tag === 'freeride') return tag;
  if (tag === 'extreme') return 'freeride';
  return pitch < 9 ? 'novice' : pitch < 17 ? 'easy' : pitch < 25 ? 'intermediate' : pitch < 34 ? 'advanced' : 'expert';
}

/** Douglas-Peucker, returning the kept vertices. */
export function simplify(l: Line, tolerance: number): Line {
  const keep = new Uint8Array(l.x.length);
  keep[0] = keep[l.x.length - 1] = 1;
  const stack: [number, number][] = [[0, l.x.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = l.x[b] - l.x[a];
    const dz = l.z[b] - l.z[a];
    const d2 = dx * dx + dz * dz;
    let worst = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const t = d2 ? Math.min(1, Math.max(0, ((l.x[i] - l.x[a]) * dx + (l.z[i] - l.z[a]) * dz) / d2)) : 0;
      const d = Math.hypot(l.x[i] - l.x[a] - dx * t, l.z[i] - l.z[a] - dz * t);
      if (d > worst) { worst = d; at = i; }
    }
    if (at >= 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  const pick = (v: number[]) => v.filter((_, i) => keep[i]);
  return { x: pick(l.x), z: pick(l.z), y: pick(l.y) };
}

/** A centreline for a run mapped only as an outline: midpoints of slices between its highest and lowest corners. */
export function spineOf(ring: Line): Line {
  const n = ring.x.length;
  let top = 0;
  let low = 0;
  for (let i = 1; i < n; i++) {
    if (ring.y[i] > ring.y[top]) top = i;
    if (ring.y[i] < ring.y[low]) low = i;
  }
  const dx = ring.x[low] - ring.x[top];
  const dz = ring.z[low] - ring.z[top];
  const len = Math.hypot(dx, dz) || 1;
  const out: Line = { x: [ring.x[top]], z: [ring.z[top]], y: [ring.y[top]] };
  const slices = Math.max(3, Math.round(len / 40));
  let last = 0;
  for (let k = 1; k < slices; k++) {
    const s = (len * k) / slices;
    const cuts: { d: number; y: number }[] = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = ((ring.x[i] - ring.x[top]) * dx + (ring.z[i] - ring.z[top]) * dz) / len - s;
      const b = ((ring.x[j] - ring.x[top]) * dx + (ring.z[j] - ring.z[top]) * dz) / len - s;
      if (a < 0 === b < 0) continue;
      const t = a / (a - b);
      const x = ring.x[i] + (ring.x[j] - ring.x[i]) * t;
      const z = ring.z[i] + (ring.z[j] - ring.z[i]) * t;
      cuts.push({ d: (-(x - ring.x[top]) * dz + (z - ring.z[top]) * dx) / len, y: ring.y[i] + (ring.y[j] - ring.y[i]) * t });
    }
    cuts.sort((p, q) => p.d - q.d);
    let best: { d: number; y: number } | null = null;
    for (let i = 0; i + 1 < cuts.length; i += 2) {
      const d = (cuts[i].d + cuts[i + 1].d) / 2;
      if (!best || Math.abs(d - last) < Math.abs(best.d - last)) best = { d, y: (cuts[i].y + cuts[i + 1].y) / 2 };
    }
    if (!best) continue;
    last = best.d;
    out.x.push(ring.x[top] + (dx * s - dz * best.d) / len);
    out.z.push(ring.z[top] + (dz * s + dx * best.d) / len);
    out.y.push(best.y);
  }
  out.x.push(ring.x[low]);
  out.z.push(ring.z[low]);
  out.y.push(ring.y[low]);
  return out;
}

function inside(ring: Line, x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = ring.x.length - 1; i < ring.x.length; j = i++) {
    if (ring.z[i] > z !== ring.z[j] > z && x < ((ring.x[j] - ring.x[i]) * (z - ring.z[i])) / (ring.z[j] - ring.z[i]) + ring.x[i]) hit = !hit;
  }
  return hit;
}

/** Width of an outline measured straight across a line at one point. */
function widthAcross(ring: Line, l: Line, i: number): number {
  const a = Math.max(0, i - 1);
  const b = Math.min(l.x.length - 1, i + 1);
  const len = Math.hypot(l.x[b] - l.x[a], l.z[b] - l.z[a]) || 1;
  const nx = -(l.z[b] - l.z[a]) / len;
  const nz = (l.x[b] - l.x[a]) / len;
  let left = Infinity;
  let right = Infinity;
  for (let k = 0, j = ring.x.length - 1; k < ring.x.length; j = k++) {
    const ex = ring.x[k] - ring.x[j];
    const ez = ring.z[k] - ring.z[j];
    const det = nx * ez - nz * ex;
    if (Math.abs(det) < 1e-9) continue;
    const px = ring.x[j] - l.x[i];
    const pz = ring.z[j] - l.z[i];
    const t = (px * ez - pz * ex) / det;
    const u = (px * nz - pz * nx) / det;
    if (u < 0 || u > 1) continue;
    if (t >= 0) right = Math.min(right, t);
    else left = Math.min(left, -t);
  }
  return left + right;
}

interface Draft { id: string; name: string | null; tag: string | null; grooming: string | null; connector: boolean; line: Line; areas: string[]; outline?: Line }

/** Join pieces of one run that were mapped separately: same name and grade, one ending where only one other begins. */
export function joinRuns(drafts: Draft[], gap = 12): Draft[] {
  const groups = new Map<string, Draft[]>();
  for (const d of drafts) {
    const key = `${d.name ?? ''}|${d.tag ?? ''}|${d.grooming ?? ''}|${d.connector}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const out: Draft[] = [];
  for (const g of groups.values()) {
    const near = (a: Draft, b: Draft) => {
      const n = a.line.x.length - 1;
      return Math.hypot(a.line.x[n] - b.line.x[0], a.line.z[n] - b.line.z[0]) <= gap;
    };
    const next = g.map((a, i) => { const f = g.flatMap((b, j) => (j !== i && near(a, b) ? [j] : [])); return f.length === 1 ? f[0] : -1; });
    const into = g.map((_, j) => g.reduce((n, a, i) => n + (i !== j && near(a, g[j]) ? 1 : 0), 0));
    const used = new Uint8Array(g.length);
    const starts = g.map((_, j) => j).filter((j) => !next.some((v, i) => v === j && into[j] === 1 && i !== j));
    for (const first of [...starts, ...g.keys()]) {
      if (used[first]) continue;
      let at = first;
      used[at] = 1;
      const line: Line = { x: [...g[at].line.x], z: [...g[at].line.z], y: [...g[at].line.y] };
      const areas = new Set(g[at].areas);
      while (next[at] >= 0 && into[next[at]] === 1 && !used[next[at]]) {
        at = next[at];
        used[at] = 1;
        line.x.push(...g[at].line.x.slice(1));
        line.z.push(...g[at].line.z.slice(1));
        line.y.push(...g[at].line.y.slice(1));
        for (const a of g[at].areas) areas.add(a);
      }
      out.push({ ...g[first], line, areas: [...areas] });
    }
  }
  return out;
}

const WIDTH: Record<Difficulty, number> = { novice: 40, easy: 40, intermediate: 36, advanced: 30, expert: 24, freeride: 30 };
const LIFTS: Record<string, LiftType> = {
  gondola: 'gondola', chair_lift: 'chair_lift', mixed_lift: 'chair_lift', cable_car: 'ropeway',
  't-bar': 'drag_lift', 'j-bar': 'drag_lift', platter: 'drag_lift', drag_lift: 'drag_lift', rope_tow: 'drag_lift', magic_carpet: 'drag_lift',
};

export function capacityOf(type: LiftType, occupancy: number | null | undefined, name: string): number {
  if (occupancy && occupancy > 0) return occupancy;
  if (/シングル|single/i.test(name)) return 1;
  if (/クワッド|クアッド|quad/i.test(name)) return 4;
  if (/トリプル|triple/i.test(name)) return 3;
  return { gondola: 8, chair_lift: 2, ropeway: 60, drag_lift: 1 }[type];
}

const round = (v: number, d: number): number => Number(v.toFixed(d));
const isOpen = (s: string | null | undefined): boolean => !s || s === 'operating';

interface Site { slug: string; nameEn: string; nameJa: string; pref: number; featured: boolean; biome?: Biome; ids: Set<string>; zones: Map<string, string>; fullName: string }

/** Decide which ski areas make up which resort. */
export function resortSites(areas: Feature<AreaProps>[]): Site[] {
  const sites = new Map<string, Site>();
  const taken = new Set<string>(FEATURED.map((f) => f.slug));
  for (const a of areas.slice().sort((p, q) => (p.properties.id < q.properties.id ? -1 : 1))) {
    const p = a.properties;
    if (!isOpen(p.status)) continue;
    const prefs = (p.places ?? []).map((q) => q.iso3166_2?.slice(3) ?? '').filter(Boolean);
    const f = FEATURED.find((q) => prefs.includes(q.pref) && q.match.test(p.name ?? ''));
    const n = named(p.name);
    if (f) {
      const s = sites.get(f.slug) ?? { slug: f.slug, nameEn: f.nameEn, nameJa: f.nameJa, pref: Number(f.pref), featured: true, biome: f.biome, ids: new Set(), zones: new Map(), fullName: p.name ?? '' };
      s.ids.add(p.id);
      s.zones.set(p.id, zoneName(n.nameEn || n.nameJa, f.nameEn));
      sites.set(f.slug, s);
      continue;
    }
    if (!n.nameEn && !n.nameJa) continue;
    const nameEn = n.nameEn.replace(/\s+(Ski (Area|Resort|Ground|Park)|Skiing Resort)$/i, '');
    let slug = slugify(nameEn) || `jp-${p.id.slice(0, 8)}`;
    if (taken.has(slug)) slug = `${slug}-${(PREFECTURES[Number(prefs[0]) - 1] ?? 'jp').toLowerCase()}`;
    if (taken.has(slug)) slug = `${slug}-${p.id.slice(0, 6)}`;
    taken.add(slug);
    sites.set(slug, { slug, nameEn, nameJa: n.nameJa.replace(/スキー場$/, '') || n.nameJa, pref: Number(prefs[0] ?? 0), featured: false, ids: new Set([p.id]), zones: new Map(), fullName: p.name ?? '' });
  }
  return [...sites.values()];
}

const zoneName = (en: string, resort: string): string => en.replace(new RegExp(`^${resort}\\s+`, 'i'), '').replace(/\s+(Ski (Area|Resort)|スキー場)$/i, '');

/** Known sights that no ski dataset carries. */
const SIGHTS: Record<string, Poi[]> = {
  'akakura-kanko': [{ kind: 'hotel', nameEn: 'Akakura Kanko Hotel', nameJa: '赤倉観光ホテル', at: [36.88632, 138.16407] }],
};
SIGHTS['akakura-onsen'] = SIGHTS['akakura-kanko'];

const MARGIN = 0.0035; // degrees, about 390 m north-south

/** Build every resort. Runs and lifts of adjoining resorts inside a resort's box come along, marked `neighbour`. */
export function buildCatalog(src: Source): { index: ResortIndexEntry[]; areas: Map<string, ResortArea> } {
  const flat = (c: unknown): Position[] => (typeof (c as number[])[0] === 'number' ? [c as Position] : (c as unknown[]).flatMap(flat));
  const boxed = <P>(f: Feature<P>) => {
    const pts = flat(f.geometry.coordinates);
    let [south, north, west, east] = [90, -90, 180, -180];
    for (const [lon, lat] of pts) { south = Math.min(south, lat); north = Math.max(north, lat); west = Math.min(west, lon); east = Math.max(east, lon); }
    return { f, south, north, west, east };
  };
  const runs = src.runs.filter((f) => f.properties.uses.includes('downhill') && isOpen(f.properties.status)).map(boxed);
  const lifts = src.lifts.filter((f) => LIFTS[f.properties.liftType] && isOpen(f.properties.status) && f.geometry.type === 'LineString').map(boxed);

  const index: ResortIndexEntry[] = [];
  const areas = new Map<string, ResortArea>();
  for (const site of resortSites(src.areas)) {
    const mine = (ids: string[]) => ids.some((i) => site.ids.has(i));
    const own = [...runs.filter((r) => mine(r.f.properties.skiAreas)), ...lifts.filter((r) => mine(r.f.properties.skiAreas))];
    if (!runs.some((r) => mine(r.f.properties.skiAreas))) continue;
    const box: BoundingBox = { south: 90, north: -90, west: 180, east: -180 };
    for (const o of own) {
      box.south = Math.min(box.south, o.south); box.north = Math.max(box.north, o.north);
      box.west = Math.min(box.west, o.west); box.east = Math.max(box.east, o.east);
    }
    const wide = MARGIN / Math.cos((box.south * Math.PI) / 180);
    const within = (o: BoundingBox) => o.south >= box.south - MARGIN * 0.6 && o.north <= box.north + MARGIN * 0.6 && o.west >= box.west - wide * 0.6 && o.east <= box.east + wide * 0.6;
    const proj = new EnuProjection({ lat: (box.south + box.north) / 2, lon: (box.west + box.east) / 2 });
    const toLine = (pts: Position[]): Line => {
      const l: Line = { x: [], z: [], y: [] };
      for (const [lon, lat, y = 0] of pts) {
        const p = proj.toLocal(lat, lon);
        const n = l.x.length - 1;
        if (n >= 0 && Math.hypot(p.x - l.x[n], p.z - l.z[n]) < 0.5) continue;
        l.x.push(p.x); l.z.push(p.z); l.y.push(y);
      }
      return l;
    };
    const back = (l: Line): LatLonPair[] => l.x.map((x, i) => { const q = proj.toLatLon(x, l.z[i]); return [round(q.lat, 6), round(q.lon, 6)]; });

    const drafts: Draft[] = [];
    const outlines: { line: Line; p: RunProps }[] = [];
    for (const r of runs) {
      if (!mine(r.f.properties.skiAreas) && !within(r)) continue;
      const p = r.f.properties;
      if (r.f.geometry.type === 'Polygon') { outlines.push({ line: toLine((r.f.geometry.coordinates as Position[][])[0]), p }); continue; }
      if (r.f.geometry.type !== 'LineString') continue;
      let line = toLine(r.f.geometry.coordinates as Position[]);
      if (line.x.length < 2) continue;
      if (line.y[line.y.length - 1] > line.y[0] + 3) line = flip(line);
      drafts.push({ id: p.id, name: p.name, tag: p.difficulty, grooming: p.grooming, connector: p.uses.includes('connection'), line, areas: p.skiAreas });
    }
    for (const o of outlines) {
      // An outline drawn around a mapped line only tells us that line's width.
      const covers = drafts.filter((d) => { const m = resample(d.line, 4); return [1, 2, 3].filter((k) => inside(o.line, m.x[k], m.z[k])).length >= 2; });
      // One around several lines is a whole ski field, which says nothing about any single run.
      if (covers.length) { if (covers.length <= 2) for (const d of covers) d.outline ??= o.line; continue; }
      drafts.push({ id: o.p.id, name: o.p.name, tag: o.p.difficulty, grooming: o.p.grooming, connector: false, line: spineOf(o.line), areas: o.p.skiAreas, outline: o.line });
    }

    const records: RunRecord[] = [];
    const joined = joinRuns(drafts);
    for (const d of joined) {
      const len = lengthOf(d.line);
      const n = d.line.y.length - 1;
      if (len < 70 || d.line.y[0] - d.line.y[n] < 2) continue;
      const pitch = maxPitch(d.line);
      const difficulty = difficultyFrom(d.tag, pitch);
      let width = d.connector ? 12 : WIDTH[difficulty];
      if (d.outline) {
        const m = resample(d.line, 8);
        const w = [1, 2, 3, 4, 5, 6, 7].filter((k) => inside(d.outline!, m.x[k], m.z[k])).map((k) => widthAcross(d.outline!, m, k)).filter(Number.isFinite).sort((a, b) => a - b);
        if (w.length) width = Math.min(90, Math.max(10, w[w.length >> 1]));
      }
      // Trees usually stand between parallel runs, so neither reaches past the middle of the gap.
      const m = resample(d.line, 10);
      const gaps: number[] = [];
      for (let k = 2; k <= 8; k++) {
        let near = Infinity;
        for (const o of joined) {
          if (o === d) continue;
          for (let i = 1; i < o.line.x.length; i++) {
            const ex = o.line.x[i] - o.line.x[i - 1];
            const ez = o.line.z[i] - o.line.z[i - 1];
            const t = Math.min(1, Math.max(0, ((m.x[k] - o.line.x[i - 1]) * ex + (m.z[k] - o.line.z[i - 1]) * ez) / (ex * ex + ez * ez)));
            near = Math.min(near, Math.hypot(m.x[k] - o.line.x[i - 1] - ex * t, m.z[k] - o.line.z[i - 1] - ez * t));
          }
        }
        if (near > 8) gaps.push(near);
      }
      gaps.sort((a, b) => a - b);
      if (!d.outline && gaps.length > 3) width = Math.min(width, Math.max(14, gaps[gaps.length >> 1] * 0.9));
      const name = named(d.name);
      const zoneId = d.areas.find((i) => site.ids.has(i));
      const zone = site.ids.size > 1 && zoneId ? site.zones.get(zoneId) : undefined;
      const profile = resample(d.line, Math.min(24, Math.max(4, Math.round(len / 60)))).y;
      records.push({
        id: d.id.slice(0, 10), ...name, difficulty,
        grooming: d.grooming === 'mogul' || d.grooming === 'backcountry' || d.grooming === 'scooter' ? d.grooming : difficulty === 'freeride' ? 'backcountry' : 'classic',
        estimatedWidthM: round(width, 0), lengthM: round(len, 0), maxPitchDeg: round(pitch, 1), topM: round(d.line.y[0], 0), bottomM: round(d.line.y[n], 0),
        polylineLatLon: back(simplify(d.line, 1.2)), profileM: profile.map((v) => round(v, 0)),
        ...(zone ? { zone } : {}), ...(d.connector ? { connector: true as const } : {}), ...(zoneId ? {} : { neighbour: true as const }),
      });
    }
    if (!records.some((r) => !r.neighbour)) continue;
    records.sort((a, b) => Number(a.neighbour ?? 0) - Number(b.neighbour ?? 0) || b.lengthM - a.lengthM || (a.id < b.id ? -1 : 1));

    const liftRecords: LiftRecord[] = [];
    for (const r of lifts) {
      const p = r.f.properties;
      const ours = mine(p.skiAreas);
      if (!ours && !within(r)) continue;
      let line = toLine(r.f.geometry.coordinates as Position[]);
      const n = line.x.length - 1;
      if (n < 1) continue;
      if (line.y[n] < line.y[0]) line = flip(line);
      if (lengthOf(line) < 40) continue;
      const type = LIFTS[p.liftType];
      const pts = back(line);
      liftRecords.push({
        id: p.id.slice(0, 10), ...named(p.name), liftType: type, capacity: capacityOf(type, p.occupancy, p.name ?? ''),
        bottomM: round(line.y[0], 0), topM: round(line.y[n], 0), polylineLatLon: [pts[0], pts[n]], towerCoords: pts.slice(1, -1),
        ...(p.detachable ? { detachable: true as const } : {}), ...(ours ? {} : { neighbour: true as const }),
      });
    }
    liftRecords.sort((a, b) => Number(a.neighbour ?? 0) - Number(b.neighbour ?? 0) || b.topM - b.bottomM - (a.topM - a.bottomM) || (a.id < b.id ? -1 : 1));

    const mineRuns = records.filter((r) => !r.neighbour);
    const mineLifts = liftRecords.filter((r) => !r.neighbour);
    let minE = Infinity;
    let maxE = -Infinity;
    for (const r of [...mineRuns, ...mineLifts]) { minE = Math.min(minE, r.bottomM); maxE = Math.max(maxE, r.topM); }
    const bbox: BoundingBox = { south: round(box.south - MARGIN, 4), west: round(box.west - wide, 4), north: round(box.north + MARGIN, 4), east: round(box.east + wide, 4) };
    const region = regionOf(site.pref);
    const biome = site.biome ?? biomeOf(site.pref, site.fullName);
    const head = { slug: site.slug, nameEn: site.nameEn || site.nameJa, nameJa: site.nameJa, region, biome, defaultSnowClimate: climateOf(region), bbox };
    areas.set(site.slug, { ...head, runs: records, lifts: liftRecords, pois: poisOf(site.slug, liftRecords, proj) });
    index.push({
      ...head, prefecture: PREFECTURES[site.pref - 1] ?? '', lat: round(proj.origin.lat, 5), lon: round(proj.origin.lon, 5),
      minElevM: minE, maxElevM: maxE, verticalDropM: maxE - minE, runCount: mineRuns.length, liftCount: mineLifts.length,
      totalPisteKm: round(mineRuns.reduce((s, r) => s + r.lengthM, 0) / 1000, 1), longestRunM: Math.max(...mineRuns.map((r) => r.lengthM)), featuredTier: site.featured ? 1 : 0,
    });
  }
  const order = new Map(FEATURED.map((f, i) => [f.slug, i]));
  index.sort((a, b) => (order.get(a.slug) ?? 999) - (order.get(b.slug) ?? 999) || b.totalPisteKm - a.totalPisteKm || (a.slug < b.slug ? -1 : 1));
  return { index, areas };
}

/** Lift bases that stand apart from each other, the highest lift top, and any known sights. */
function poisOf(slug: string, lifts: LiftRecord[], proj: EnuProjection): Poi[] {
  const real = lifts.filter((l) => l.liftType !== 'drag_lift' && !l.neighbour).sort((a, b) => a.bottomM - b.bottomM);
  const out: Poi[] = [...(SIGHTS[slug] ?? [])];
  const seen: { x: number; z: number }[] = [];
  for (const l of real) {
    const at = proj.toLocal(...l.polylineLatLon[0]);
    // A lift that starts beside another's top is a mid-station, not a base.
    if (real.some((o) => o !== l && Math.abs(o.topM - l.bottomM) < 40 && Math.hypot(proj.toLocal(...o.polylineLatLon[1]).x - at.x, proj.toLocal(...o.polylineLatLon[1]).z - at.z) < 250)) continue;
    if (seen.some((s) => Math.hypot(s.x - at.x, s.z - at.z) < 250) || seen.length >= 6) continue;
    seen.push(at);
    out.push({ kind: 'base', nameEn: l.nameEn ? `${l.nameEn} base` : 'Base terminal', nameJa: l.nameJa ? `${l.nameJa} 乗り場` : 'リフト乗り場', at: l.polylineLatLon[0] });
  }
  const top = real.reduce<LiftRecord | null>((b, l) => (!b || l.topM > b.topM ? l : b), null);
  if (top) out.push({ kind: 'summit', nameEn: top.nameEn ? `${top.nameEn} top` : 'Highest lift', nameJa: top.nameJa ? `${top.nameJa} 山頂` : '山頂', at: top.polylineLatLon[1] });
  return out;
}

/** OpenStreetMap ways from Overpass, reshaped to match OpenSkiData, for places the daily export misses. Heights come from `heightAt`. */
export function fromOverpass(
  elements: { type: string; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[] }[],
  heightAt: (lat: number, lon: number) => number, area: { id: string; name: string; pref: string },
): Source {
  const label = (t: Record<string, string>) => [t.name, t['name:en']].filter(Boolean).join(', ') || null;
  const src: Source = { areas: [{ geometry: { type: 'Point', coordinates: [0, 0] }, properties: { id: area.id, name: area.name, places: [{ iso3166_1Alpha2: 'JP', iso3166_2: `JP-${area.pref}` }] } }], runs: [], lifts: [] };
  for (const e of elements) {
    const t = e.tags;
    if (!t || !e.geometry || e.geometry.length < 2) continue;
    const pts = e.geometry.map((g) => [g.lon, g.lat, heightAt(g.lat, g.lon)]);
    const closed = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
    const id = e.id.toString(16).padStart(10, '0');
    if (/(^|;)downhill/.test(t['piste:type'] ?? '')) {
      src.runs.push({
        geometry: closed ? { type: 'Polygon', coordinates: [pts] } : { type: 'LineString', coordinates: pts },
        properties: { id, name: label(t) ?? t['piste:name'] ?? null, difficulty: t['piste:difficulty'] ?? null, grooming: t['piste:grooming']?.split(/[;+]/)[0] ?? null, uses: ['downhill'], skiAreas: [area.id] },
      });
    } else if (LIFTS[t.aerialway]) {
      src.lifts.push({
        geometry: { type: 'LineString', coordinates: pts },
        properties: { id, name: label(t), liftType: t.aerialway, occupancy: Number(t['aerialway:occupancy']) || null, detachable: t['aerialway:detachable'] === 'yes', skiAreas: [area.id] },
      });
    }
  }
  return src;
}
