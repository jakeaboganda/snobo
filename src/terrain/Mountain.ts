import { atan, hyp } from '../math/exact.ts';
import { LiftLine } from '../resort/LiftSystem.ts';
import { gradeLinks, gradeStations, planRoute, type Lift, type RoutePlan, type Station } from '../resort/stations.ts';
import { EnuProjection } from '../geo/projection.ts';
import { REGIONS, type TerrainMeta } from '../geo/regions.ts';
import { REGION_FEATURES, type Course } from './courses.ts';
import { DemTerrainField, type HeightGrid, type SurfaceSample } from './DemTerrainField.ts';
import { groomCorridor } from './groom.ts';
import { PisteNetwork } from './PisteNetwork.ts';
import { PisteSpline, type PisteQuery } from './PisteSpline.ts';
import { gradePaths, planResort, StationMap, type Exit } from './plan.ts';
import { resortCourse } from '../resorts/course.ts';
import type { Biome, ResortArea } from '../resorts/types.ts';
import { proceduralGrid } from './procedural.ts';
import { GROOMED, iceStreak, onRun, clearOf, relief, type Relief, type SlopeCondition } from './micro.ts';
import { SURFACES, type SurfaceType } from './surface.ts';

export type { Lift } from '../resort/stations.ts';
export interface BakedTerrain { grid: HeightGrid; context: HeightGrid | null; meta: TerrainMeta | null }

const OTHER_HALF_WIDTH = 15;
const smooth = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Everything the simulation needs to know about one slope: surface, run, snow type and features. */
export class Mountain {
  /** Neighbouring pistes of a single slope, which are only scenery. */
  readonly others: PisteSpline[];
  /** Where the chosen run begins and ends along the spline, between the links to the lifts. */
  runStart = 0;
  runEnd: number;
  /** State of the snow today. Set before a run starts. */
  condition: SlopeCondition = 'fresh';
  /** Slope of the run itself every two metres, degrees. */
  readonly pitches: Float64Array;
  /** Every run of a resort at once, or null on a single slope. */
  readonly network: PisteNetwork | null;
  /** Where each lift lets people off. */
  readonly exits: Exit[];
  readonly stationMap: StationMap | null = null;
  readonly field: DemTerrainField;
  readonly route: LiftLine[];
  readonly stations: Station[];
  private readonly q: PisteQuery = { s: 0, d: 0, tx: 0, tz: 1 };

  private constructor(readonly course: Course, readonly procedural: boolean, readonly context: HeightGrid | null, readonly spline: PisteSpline, readonly projection: EnuProjection | null, readonly lifts: Lift[],
    made: { field: DemTerrainField; legs: { lift: Lift; base: Station; top: Station }[]; exits: Exit[]; others?: PisteSpline[] }, readonly area: ResortArea | null = null) {
    this.field = made.field;
    this.network = spline instanceof PisteNetwork ? spline : null;
    this.runEnd = spline.length;
    this.stations = made.legs.flatMap((l) => [l.base, l.top]);
    this.exits = made.exits;
    this.others = made.others ?? [];
    const height = (x: number, z: number) => this.field.getHeightAt(x, z);
    this.route = made.legs.map((l) => new LiftLine(l.lift, l.base, l.top, height));
    if (this.network) {
      const { minX, minZ, maxX, maxZ } = this.field;
      this.stationMap = new StationMap(this.stations, minX, minZ, Math.ceil((maxX - minX) / StationMap.CELL) + 1, Math.ceil((maxZ - minZ) / StationMap.CELL) + 1);
    }
    this.pitches = Float64Array.from({ length: spline.count }, (_, i) => {
      const a = spline.at(i * 2 - 8);
      const b = spline.at(i * 2 + 8);
      return atan((height(a.x, a.z) - height(b.x, b.z)) / 16) * 57.29577951308232;
    });
  }

  /** One of the hand-tuned single slopes, or imported terrain. */
  private static single(course: Course, procedural: boolean, context: HeightGrid | null, grid: HeightGrid, spline: PisteSpline, projection: EnuProjection | null, lifts: Lift[], plan: RoutePlan | null): Mountain {
    const stations = plan?.lifts.flatMap((l) => [l.base, l.top]) ?? [];
    const groomed = groomCorridor(grid, spline);
    let field: DemTerrainField;
    if (plan) {
      const levelled = gradeStations(groomed, stations);
      const rough = new DemTerrainField(levelled);
      // The platforms go in last: the links are fitted to them, not the other way round.
      field = new DemTerrainField(gradeStations(gradeLinks(levelled, spline, (x, z) => rough.getHeightAt(x, z)), stations, levelled));
    } else field = new DemTerrainField(groomed);
    const features = REGION_FEATURES[course.region];
    const others = features && projection ? features.pistes.map((p) => new PisteSpline(p.map(([lat, lon]) => projection.toLocal(lat, lon)), OTHER_HALF_WIDTH)) : [];
    const legs = plan?.lifts ?? [];
    const m = new Mountain(course, procedural, context, spline, projection, lifts, { field, legs, exits: legs.map((_, i) => ({ next: i < legs.length - 1 ? i + 1 : -1, s: 1 })), others });
    m.runStart = plan ? Math.max(0, plan.lead - 10) : 0;
    m.runEnd = spline.length - (plan?.tail ?? 0);
    return m;
  }

  /** A whole resort: every run and lift in the catalog on one piece of terrain. */
  static resort(area: ResortArea, baked: BakedTerrain, run?: string): Mountain {
    const { origin } = baked.meta!;
    const projection = new EnuProjection(origin!);
    const plan = planResort(area, new DemTerrainField(baked.grid), projection);
    const stations = plan.lifts.flatMap((l) => [l.base, l.top]);
    const levelled = gradeStations(groomCorridor(baked.grid, plan.network), stations);
    const rough = new DemTerrainField(levelled);
    const field = new DemTerrainField(gradeStations(gradePaths(levelled, plan.network, (x, z) => rough.getHeightAt(x, z)), stations, levelled));
    const m = new Mountain(resortCourse(area), false, baked.context, plan.network, projection, plan.all, { field, legs: plan.lifts, exits: plan.exits }, area);
    m.choose(run);
    return m;
  }

  /** Pick the run that drills, the demo rider and "start at the top" use. */
  choose(id?: string): void {
    const { network } = this;
    if (!network) return;
    const p = network.pieces.find((q) => q.id === id) ?? network.pieces.find((q) => q.run && !q.run.neighbour) ?? network.pieces[0];
    this.runStart = p.s0;
    this.runEnd = p.s1;
    // The course speaks for the chosen run wherever a title or a grade is shown.
    if (p.run) Object.assign(this.course, resortCourse(this.area!, p.run));
  }

  static create(course: Course, baked: BakedTerrain | null): Mountain {
    const region = REGIONS[course.region];
    const projection = region ? new EnuProjection(region.origin) : null;
    if (!projection) {
      if (!baked) throw new Error(`No terrain for ${course.id}`);
      // Imported terrain: run points are already local metres.
      const spline = new PisteSpline(course.points.map(([x, z]) => ({ x, z })), course.halfWidth);
      return Mountain.single(course, false, baked.context, baked.grid, spline, null, [], null);
    }
    const a = projection.toLocal(region.bbox.north, region.bbox.west);
    const b = projection.toLocal(region.bbox.south, region.bbox.east);
    const extent = baked
      ? { minX: baked.grid.originX, minZ: baked.grid.originZ, maxX: baked.grid.originX + (baked.grid.width - 1) * baked.grid.cellSize, maxZ: baked.grid.originZ + (baked.grid.height - 1) * baked.grid.cellSize }
      : { minX: a.x, minZ: a.z, maxX: b.x, maxZ: b.z };
    const lifts: Lift[] = (REGION_FEATURES[course.region]?.lifts ?? [])
      .map((l) => ({ name: l.name, type: l.type, points: l.points.map(([lat, lon]) => projection.toLocal(lat, lon)) }))
      .filter((l) => l.points.every((p) => p.x > extent.minX + 10 && p.x < extent.maxX - 10 && p.z > extent.minZ + 10 && p.z < extent.maxZ - 10));
    const survey = course.points.map(([lat, lon, h]) => ({ ...projection.toLocal(lat, lon), h }));
    const surveyed = new PisteSpline(survey, course.halfWidth);
    const q = { s: 0, d: 0, tx: 0, tz: 0 };
    const keys = survey.map((p) => ({ s: surveyed.nearest(p.x, p.z, q).s, h: p.h }));
    const plan = planRoute(course.id, lifts, surveyed, (s) => {
      let k = 1;
      while (k < keys.length - 1 && keys[k].s < s) k++;
      return keys[k - 1].h + (keys[k].h - keys[k - 1].h) * Math.min(1, Math.max(0, (s - keys[k - 1].s) / Math.max(1, keys[k].s - keys[k - 1].s)));
    });
    const run = plan?.path ?? survey;
    const spline = plan ? new PisteSpline(run, course.halfWidth, plan) : surveyed;
    const grid = baked?.grid ?? proceduralGrid(extent, 5, run, spline);
    return Mountain.single(course, !baked, baked?.context ?? null, grid, spline, projection, lifts, plan);
  }

  sample(x: number, z: number, out: SurfaceSample): SurfaceSample {
    return this.field.sample(x, z, out);
  }

  /** The bumps on top of the elevation model at a point. Fresh snow has none, but the same places are hard under it. */
  relief(x: number, z: number, out: Relief): Relief {
    return this.reliefAt(x, z, this.spline.nearest(x, z, this.q), out);
  }

  /** The same with the nearest place on the runs already found. */
  reliefAt(x: number, z: number, q: PisteQuery, out: Relief): Relief {
    const kind = this.kindAt(q.s);
    const [, width, pitch, keep] = this.reliefTerms(x, z, q);
    if (kind === 'fresh') {
      out.h = out.crud = 0;
      out.ice = keep > 0 && this.snowAt(q.s) !== 2 ? SURFACES[this.course.surface].ice * keep * onRun(q.d, width) * iceStreak(q.s, q.d, width, pitch, GROOMED) : 0;
      return out;
    }
    return relief(kind, x, z, q.s, q.d, width, pitch, keep, out);
  }

  /** The same for someone whose place on the run is known. */
  reliefOn(x: number, z: number, s: number, d: number, out: Relief): Relief {
    if (this.network) {
      if (this.kindAt(s) === 'fresh') { out.h = out.crud = out.ice = 0; return out; }
      return this.relief(x, z, out); // where two runs meet, the place decides which one's snow it is
    }
    const [, width, pitch, keep] = this.reliefTerms(x, z, { s, d, tx: 0, tz: 1 });
    return relief(this.condition, x, z, s, d, width, pitch, keep, out);
  }

  /** 0 groomed, 1 moguls, 2 never groomed. */
  snowAt(s: number): 0 | 1 | 2 { return this.network ? this.network.pieceAt(s).snow : 0; }

  /** Condition of the snow at a place along a run: mogul fields and ungroomed runs have their own. */
  kindAt(s: number): SlopeCondition {
    const own = this.snowAt(s);
    return own === 1 ? 'mogul' : own === 2 && this.condition !== 'fresh' ? 'storm' : this.condition;
  }

  /** Whether any snow on the mountain has bumps today. */
  get bumpy(): boolean { return this.condition !== 'fresh' || !!this.network?.pieces.some((p) => p.snow === 1); }

  /** What grows here. */
  get biome(): Biome { return this.area?.biome ?? 'cedar-birch'; }

  /** What `relief` needs besides the place itself, for the snow shader: distance along the run, half width, pitch, and how much of it to keep. */
  reliefTerms(x: number, z: number, q: PisteQuery): [number, number, number, number] {
    const { s } = q;
    const width = this.spline.widthAt(s);
    const p = this.network?.pieceAt(s);
    // Past either end of the run, and on the narrow paths to the lifts, the snow is left smooth.
    let ends = Math.min(1, Math.max(0, (p ? Math.min(s - p.s0, p.s1 - s) : Math.min(s, this.spline.length - s)) / 12)) * Math.min(1, Math.max(0, (width - 8) / 6));
    // Where two runs meet, the bumps of one fade out before those of the other begin.
    if (p) ends *= smooth(4, 14, q.seam ?? 1000);
    return [s, width, this.pitches[Math.min(this.pitches.length - 1, Math.max(0, Math.floor(s / 2)))], ends > 0 ? ends * this.clear(x, z) : 0];
  }

  private readonly few: Station[] = [];
  /** The stations that could matter at a point. */
  stationsNear(x: number, z: number): readonly Station[] {
    const map = this.stationMap;
    if (!map) return this.stations;
    const c = map.cell(x, z);
    this.few.length = 0;
    for (let i = map.start[c]; i < map.start[c + 1]; i++) this.few.push(this.stations[map.list[i]]);
    return this.few;
  }
  private clear(x: number, z: number): number { return clearOf(this.stationsNear(x, z), x, z); }

  /** Lateral distance beyond the groomed edge; negative while on piste. */
  offPisteDistance(x: number, z: number): number { return this.spline.beyond(this.spline.nearest(x, z, this.q)); }

  /** On the levelled snow around a lift station. */
  atStation(x: number, z: number, margin = 0): boolean {
    return this.stationsNear(x, z).some((s) => s.covers(x, z, margin));
  }

  onOtherPiste(x: number, z: number, margin = 0): boolean {
    const q = { s: 0, d: 0, tx: 0, tz: 0 };
    return this.others.some((o) => {
      // Cheap reject before projecting.
      const r = o.length + 60;
      if (Math.abs(o.xs[0] - x) > r || Math.abs(o.zs[0] - z) > r) return false;
      o.nearest(x, z, q);
      return hyp(q.d, Math.max(0, -q.s, q.s - o.length)) < o.halfWidth + margin;
    });
  }

  getSurfaceAt(x: number, z: number): SurfaceType {
    const q = this.spline.nearest(x, z, this.q);
    const off = this.spline.beyond(q);
    if (off < -3 && this.snowAt(q.s) === 2) return 'deep_powder';
    if (off < -3 || this.atStation(x, z, 2)) return this.course.surface;
    if (off < 2) return 'chopped_shoulder';
    if (this.onOtherPiste(x, z)) return 'soft_groomer';
    return off < 2 + this.course.powderWidth ? 'deep_powder' : 'off_piste_trees';
  }
}
