import { atan, hyp } from '../math/exact.ts';
import { LiftLine } from '../resort/LiftSystem.ts';
import { gradeLinks, gradeStations, planRoute, type Lift, type RoutePlan, type Station } from '../resort/stations.ts';
import { EnuProjection } from '../geo/projection.ts';
import { REGIONS, type TerrainMeta } from '../geo/regions.ts';
import { REGION_FEATURES, type Course } from './courses.ts';
import { DemTerrainField, type HeightGrid, type SurfaceSample } from './DemTerrainField.ts';
import { groomCorridor } from './groom.ts';
import { PisteSpline, type PisteQuery } from './PisteSpline.ts';
import { proceduralGrid } from './procedural.ts';
import { clearOf, relief, type Relief, type SlopeCondition } from './micro.ts';
import type { SurfaceType } from './surface.ts';

export type { Lift } from '../resort/stations.ts';
export interface BakedTerrain { grid: HeightGrid; context: HeightGrid | null; meta: TerrainMeta | null }

const OTHER_HALF_WIDTH = 15;

/** Everything the simulation needs to know about one slope: surface, run, snow type and features. */
export class Mountain {
  readonly field: DemTerrainField;
  readonly spline: PisteSpline;
  readonly others: PisteSpline[] = [];
  readonly projection: EnuProjection | null;
  /** The chairlifts that bring riders back to the top of this run, in order. Empty on imported terrain. */
  readonly route: LiftLine[] = [];
  readonly stations: Station[] = [];
  /** Where the surveyed run itself begins and ends along the spline, between the links to the lifts. */
  readonly runStart: number;
  readonly runEnd: number;
  /** State of the snow today. Set before a run starts. */
  condition: SlopeCondition = 'fresh';
  /** Slope of the run itself every two metres, degrees. */
  readonly pitches: Float64Array;
  private readonly q: PisteQuery = { s: 0, d: 0, tx: 0, tz: 1 };

  private constructor(readonly course: Course, readonly procedural: boolean, readonly context: HeightGrid | null, grid: HeightGrid, spline: PisteSpline, projection: EnuProjection | null, readonly lifts: Lift[], plan: RoutePlan | null) {
    this.spline = spline;
    this.projection = projection;
    this.runStart = plan ? Math.max(0, plan.lead - 10) : 0;
    this.runEnd = spline.length - (plan?.tail ?? 0);
    this.stations = plan?.lifts.flatMap((l) => [l.base, l.top]) ?? [];
    const groomed = groomCorridor(grid, spline);
    if (plan) {
      const levelled = gradeStations(groomed, this.stations);
      const rough = new DemTerrainField(levelled);
      // The platforms go in last: the links are fitted to them, not the other way round.
      this.field = new DemTerrainField(gradeStations(gradeLinks(levelled, spline, (x, z) => rough.getHeightAt(x, z)), this.stations, levelled));
    } else this.field = new DemTerrainField(groomed);
    const height = (x: number, z: number) => this.field.getHeightAt(x, z);
    this.route = plan?.lifts.map((l) => new LiftLine(l.lift, l.base, l.top, height)) ?? [];
    this.pitches = Float64Array.from({ length: spline.count }, (_, i) => {
      const a = spline.at(i * 2 - 8);
      const b = spline.at(i * 2 + 8);
      return atan((height(a.x, a.z) - height(b.x, b.z)) / 16) * 57.29577951308232;
    });
    const features = REGION_FEATURES[course.region];
    if (features && projection) this.others = features.pistes.map((p) => new PisteSpline(p.map(([lat, lon]) => projection.toLocal(lat, lon)), OTHER_HALF_WIDTH));
  }

  static create(course: Course, baked: BakedTerrain | null): Mountain {
    const region = REGIONS[course.region];
    const projection = region ? new EnuProjection(region.origin) : null;
    if (!projection) {
      if (!baked) throw new Error(`No terrain for ${course.id}`);
      // Imported terrain: run points are already local metres.
      const spline = new PisteSpline(course.points.map(([x, z]) => ({ x, z })), course.halfWidth);
      return new Mountain(course, false, baked.context, baked.grid, spline, null, [], null);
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
    return new Mountain(course, !baked, baked?.context ?? null, grid, spline, projection, lifts, plan);
  }

  sample(x: number, z: number, out: SurfaceSample): SurfaceSample {
    return this.field.sample(x, z, out);
  }

  /** The bumps on top of the elevation model at a point. */
  relief(x: number, z: number, out: Relief): Relief {
    if (this.condition === 'fresh') { out.h = out.crud = out.ice = 0; return out; }
    const q = this.spline.nearest(x, z, this.q);
    return this.reliefOn(x, z, q.s, q.d, out);
  }

  /** The same for someone whose place on the run is known. */
  reliefOn(x: number, z: number, s: number, d: number, out: Relief): Relief {
    const [, width, pitch, keep] = this.reliefTerms(x, z, s);
    return relief(this.condition, x, z, s, d, width, pitch, keep, out);
  }

  /** What `relief` needs besides the place itself, for the snow shader: distance along the run, half width, pitch, and how much of it to keep. */
  reliefTerms(x: number, z: number, s: number): [number, number, number, number] {
    const width = this.spline.widthAt(s);
    // Past either end of the run, and on the narrow paths to the lifts, the snow is left smooth.
    const ends = Math.min(1, Math.max(0, Math.min(s, this.spline.length - s) / 12)) * Math.min(1, Math.max(0, (width - 8) / 6));
    return [s, width, this.pitches[Math.min(this.pitches.length - 1, Math.max(0, Math.floor(s / 2)))], ends > 0 ? ends * clearOf(this.stations, x, z) : 0];
  }

  /** Lateral distance beyond the groomed edge; negative while on piste. */
  offPisteDistance(x: number, z: number): number {
    const q = this.spline.nearest(x, z, this.q);
    return hyp(q.d, Math.max(0, -q.s - 30, q.s - this.spline.length - 60)) - this.spline.widthAt(q.s);
  }

  /** On the levelled snow around a lift station. */
  atStation(x: number, z: number, margin = 0): boolean {
    return this.stations.some((s) => s.covers(x, z, margin));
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
    const off = this.offPisteDistance(x, z);
    if (off < -3 || this.atStation(x, z, 2)) return this.course.surface;
    if (off < 2) return 'chopped_shoulder';
    if (this.onOtherPiste(x, z)) return 'soft_groomer';
    return off < 2 + this.course.powderWidth ? 'deep_powder' : 'off_piste_trees';
  }
}
