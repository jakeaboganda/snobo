import type { Biome } from './types.ts';

/** Pinned resorts. `match` is tested against OpenSkiData's full name; several areas can form one resort. */
export interface Featured { slug: string; nameEn: string; nameJa: string; pref: string; match: RegExp; biome?: Biome }

export const FEATURED: Featured[] = [
  // Myoko and Joetsu
  { slug: 'akakura-kanko', nameEn: 'Akakura Kanko', nameJa: '赤倉観光リゾート', pref: '15', match: /^赤倉観光リゾート/, biome: 'cedar-birch' },
  { slug: 'akakura-onsen', nameEn: 'Akakura Onsen', nameJa: '赤倉温泉', pref: '15', match: /^赤倉温泉/, biome: 'cedar-birch' },
  { slug: 'myoko-suginohara', nameEn: 'Myoko Suginohara', nameJa: '妙高杉ノ原', pref: '15', match: /^妙高杉ノ原/, biome: 'cedar-birch' },
  { slug: 'ikenotaira-onsen', nameEn: 'Ikenotaira Onsen', nameJa: '池の平温泉', pref: '15', match: /^池の平温泉/, biome: 'cedar-birch' },
  { slug: 'seki-onsen', nameEn: 'Seki Onsen', nameJa: '関温泉', pref: '15', match: /^関温泉/, biome: 'cedar-birch' },
  { slug: 'lotte-arai', nameEn: 'Lotte Arai', nameJa: 'ロッテアライリゾート', pref: '15', match: /^アライスノーリゾート/, biome: 'cedar-birch' },
  { slug: 'madarao', nameEn: 'Madarao Mountain Resort', nameJa: '斑尾高原', pref: '20', match: /^斑尾高原スキー場/, biome: 'cedar-birch' },
  { slug: 'tangram', nameEn: 'Tangram Ski Circus', nameJa: 'タングラムスキーサーカス', pref: '20', match: /^タングラム/, biome: 'cedar-birch' },
  { slug: 'kurohime-kogen', nameEn: 'Kurohime Kogen', nameJa: '黒姫高原', pref: '20', match: /^黒姫高原/, biome: 'cedar-birch' },
  // Hakuba Valley
  { slug: 'happo-one', nameEn: 'Hakuba Happo-One', nameJa: '白馬八方尾根', pref: '20', match: /^白馬八方尾根/ },
  { slug: 'goryu-hakuba47', nameEn: 'Hakuba Goryu & Hakuba47', nameJa: '白馬五竜・Hakuba47', pref: '20', match: /^白馬五竜|^白馬47/ },
  { slug: 'tsugaike', nameEn: 'Tsugaike Kogen', nameJa: '栂池高原', pref: '20', match: /^栂池高原/ },
  { slug: 'hakuba-cortina', nameEn: 'Hakuba Cortina', nameJa: '白馬コルチナ', pref: '20', match: /^白馬コルチナ/ },
  { slug: 'hakuba-norikura', nameEn: 'Hakuba Norikura Onsen', nameJa: '白馬乗鞍温泉', pref: '20', match: /^白馬乗鞍/ },
  { slug: 'hakuba-iwatake', nameEn: 'Hakuba Iwatake', nameJa: '白馬岩岳', pref: '20', match: /Hakuba Iwatake/ },
  { slug: 'kashimayari', nameEn: 'Kashimayari', nameJa: '鹿島槍', pref: '20', match: /^鹿島槍/ },
  // North and central Nagano
  { slug: 'nozawa-onsen', nameEn: 'Nozawa Onsen', nameJa: '野沢温泉', pref: '20', match: /^野沢温泉/ },
  { slug: 'shiga-kogen', nameEn: 'Shiga Kogen', nameJa: '志賀高原', pref: '20', match: /^志賀高原/, biome: 'cedar-birch' },
  { slug: 'ryuoo', nameEn: 'Ryuoo Ski Park', nameJa: '竜王スキーパーク', pref: '20', match: /^竜王/ },
  { slug: 'togakushi', nameEn: 'Togakushi', nameJa: '戸隠', pref: '20', match: /^戸隠/, biome: 'cedar-birch' },
  { slug: 'karuizawa-prince', nameEn: 'Karuizawa Prince', nameJa: '軽井沢プリンス', pref: '20', match: /^軽井沢プリンス/ },
  // Yuzawa and Minamiuonuma
  { slug: 'naeba', nameEn: 'Naeba', nameJa: '苗場', pref: '15', match: /^苗場/ },
  { slug: 'kagura', nameEn: 'Kagura', nameJa: 'かぐら', pref: '15', match: /^かぐら/ },
  { slug: 'gala-yuzawa', nameEn: 'GALA Yuzawa', nameJa: 'ガーラ湯沢', pref: '15', match: /^ガーラ湯沢/ },
  { slug: 'ishiuchi-maruyama', nameEn: 'Ishiuchi Maruyama', nameJa: '石打丸山', pref: '15', match: /^石打丸山/ },
  { slug: 'joetsu-kokusai', nameEn: 'Joetsu Kokusai', nameJa: '上越国際', pref: '15', match: /^上越国際/ },
  { slug: 'kandatsu', nameEn: 'Kandatsu', nameJa: '神立', pref: '15', match: /^神立/ },
  { slug: 'maiko', nameEn: 'Maiko Snow Resort', nameJa: '舞子スノーリゾート', pref: '15', match: /^舞子/ },
  { slug: 'iwappara', nameEn: 'Iwappara', nameJa: '岩原', pref: '15', match: /^岩原/ },
  // Hokkaido
  { slug: 'niseko', nameEn: 'Niseko United', nameJa: 'ニセコユナイテッド', pref: '01', match: /^ニセコユナイテッド/ },
  { slug: 'rusutsu', nameEn: 'Rusutsu', nameJa: 'ルスツリゾート', pref: '01', match: /^ルスツ/ },
  { slug: 'furano', nameEn: 'Furano', nameJa: '富良野', pref: '01', match: /^富良野スキー場/ },
  { slug: 'kiroro', nameEn: 'Kiroro', nameJa: 'キロロリゾート', pref: '01', match: /^キロロ/ },
  { slug: 'sapporo-teine', nameEn: 'Sapporo Teine', nameJa: 'サッポロテイネ', pref: '01', match: /^サッポロテイネ/ },
  { slug: 'sapporo-kokusai', nameEn: 'Sapporo Kokusai', nameJa: '札幌国際', pref: '01', match: /^札幌国際/ },
  { slug: 'tomamu', nameEn: 'Tomamu', nameJa: 'トマム', pref: '01', match: /^トマム/ },
  { slug: 'kamui', nameEn: 'Kamui Ski Links', nameJa: 'カムイスキーリンクス', pref: '01', match: /^カムイスキーリンクス/ },
  { slug: 'asahidake', nameEn: 'Asahidake', nameJa: '旭岳', pref: '01', match: /^旭岳/ },
  // Tohoku, Gunma and Gifu
  { slug: 'zao-onsen', nameEn: 'Zao Onsen', nameJa: '蔵王温泉', pref: '06', match: /^蔵王温泉/, biome: 'juhyo' },
  { slug: 'appi', nameEn: 'Appi Kogen', nameJa: '安比高原', pref: '03', match: /^安比高原/ },
  { slug: 'geto', nameEn: 'Geto Kogen', nameJa: '夏油高原', pref: '03', match: /^Geto Kogen|^夏油/ },
  { slug: 'tazawako', nameEn: 'Tazawako', nameJa: 'たざわ湖', pref: '05', match: /^たざわ湖/ },
  { slug: 'nekoma', nameEn: 'Nekoma Mountain', nameJa: '星野リゾート 猫魔', pref: '07', match: /猫魔/ },
  { slug: 'marunuma', nameEn: 'Marunuma Kogen', nameJa: '丸沼高原', pref: '10', match: /^丸沼/ },
  { slug: 'kusatsu', nameEn: 'Kusatsu Onsen', nameJa: '草津温泉', pref: '10', match: /^草津温泉/ },
  { slug: 'takasu-dynaland', nameEn: 'Takasu Snow Park & Dynaland', nameJa: '高鷲スノーパーク・ダイナランド', pref: '21', match: /^高鷲スノーパーク|^ダイナランド/ },
];
