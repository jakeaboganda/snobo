import { hyp } from '../math/exact.ts';
import type { Mountain } from '../terrain/Mountain.ts';

/** Where a run on an open mountain begins: at a place on the snow, or in a lift's corral. */
export interface Start { s: number; lift: number }

/** The lift whose foot is nearest. */
export function nearestLift(m: Mountain, x: number, z: number): number {
  let best = 0;
  let near = Infinity;
  m.route.forEach((l, i) => { const d = hyp(l.base.x - x, l.base.z - z); if (d < near) { near = d; best = i; } });
  return best;
}

/** The lift that sets people down closest to a place, counted along the way they would ride there. */
export function liftTo(m: Mountain, s: number): number {
  const net = m.network!;
  const goal = net.pieceAt(s);
  const to = net.at(s);
  let best = 0;
  let least = Infinity;
  m.exits.forEach((e, i) => {
    let cost = 0;
    if (e.next < 0) {
      // Follow the runs down from the top of the lift and see whether they lead there.
      let at = e.s;
      let met = false;
      for (let hops = 0; hops < 6 && !met; hops++) {
        const p = net.pieceAt(at);
        if (p === goal) { met = at < s + 60; if (met) cost += Math.max(0, s - at); break; }
        if (p.next < 0) break;
        cost += p.s1 - at;
        at = p.next;
      }
      const from = net.at(e.s);
      if (!met) cost = 1500 + 3 * hyp(from.x - to.x, from.z - to.z);
    } else cost = 1e5;
    // Lifts of the resort itself before those next door, if it hardly matters.
    if (cost < least) { least = cost; best = i; }
  });
  return best;
}

/** `pick` is what was clicked on the trail map. */
export function startOf(m: Mountain, pick: { run?: string; lift?: string }): Start {
  const { area } = m;
  const lift = pick.lift ? m.route.findIndex((l) => l.lift.id === pick.lift) : -1;
  if (lift >= 0) {
    let on = lift;
    for (let i = 0; i < 4 && m.exits[on].next >= 0; i++) on = m.exits[on].next;
    return { s: m.exits[on].s, lift };
  }
  const run = m.network!.pieces.find((p) => p.id === pick.run);
  if (pick.lift && area) {
    // A lift that cannot be ridden: start on the run nearest its top.
    const l = area.lifts.find((k) => k.id === pick.lift);
    if (l) { const p = m.projection!.toLocal(...l.polylineLatLon[l.polylineLatLon.length - 1]); const q = m.spline.nearest(p.x, p.z, { s: 0, d: 0, tx: 0, tz: 0 }); return { s: q.s, lift: m.route.length ? liftTo(m, q.s) : 0 }; }
  }
  const s = (run?.s0 ?? m.runStart) + 10;
  return { s, lift: m.route.length ? liftTo(m, s) : 0 };
}
