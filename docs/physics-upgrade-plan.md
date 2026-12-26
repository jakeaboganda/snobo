# Physics upgrade: audit and plan

Clean-room note: Soul Ride, Downhill and learn2carve were used only as the ideas named in the brief. Their source was not opened, copied or translated for this work. The carving equations come from the brief's summary of Michaud and Duncumb.

## What existed

| Area | Before | Gap |
| --- | --- | --- |
| Turn radius | `R = C cos(edge)`, tightened by total load | Total load includes the turn itself, so a steady carve came out about 3% tighter than the geometry |
| Balance | One edge angle, compared with `atan(lateral / N)` plus a fixed margin | No split between inclination and angulation |
| Too fast for the edge | Arc silently opened up to 3.1 times, with no slip | Hid the outside skid; the board held arcs it should not |
| Failures | `washing` flag and five fall kinds | No cause recorded |
| Low stance | Locked legs cost 8% grip even on smooth snow | Stance should change stability, not static force |
| Pumping | Unweight pulse only | No loading phase, no cost for overdoing it |
| Snow | Surface type looked up by position; ribbon trail was visual only | Riding did not change the snow |
| Terrain contact | Height and normal at one point (C2 bicubic B-spline) | Bumps shorter than the board tilted it |
| Reset | `kneeFlex`, `foreAft` and two timers survived a reset | Blocked exact replay |

## What changes

- `src/physics/carveModel.ts` (new): pure functions for natural edge, equilibrium, angulation range and stability margin.
- `src/physics/CarvingPhysics.ts`: solves inclination and angulation every tick, adds effective gravity from pumping, separates inside fall from outside skid, records a failure cause, samples terrain under nose, centre and tail, resets fully.
- `src/physics/boards.ts` (new): three boards. The old 8.2 m default becomes the 11.5 m all-mountain board.
- `src/snow/SnowField.ts` (new): rider-centred Float32 grid, read and written by the solver and uploaded to the snow shader.
- `src/physics/ReplayLog.ts` (new): per-tick inputs and key states, replayed by re-running the solver.
- HUD: natural-edge marker, lean and angulation, effective g, failure cause. Report: causes and replay.

## Compatibility

`RiderControlFrame` keeps every field. `edgeAngleTarget` is the total edge angle. A new optional `inclination` commands lean directly; when it is null, which is the case for keyboard and webcam, the solver finds the lean that balances the turn within the angulation the posture allows. On a living-room floor nobody can truly lean at 45°, so asking the webcam for it would punish correct form.

## Generalising to a slope

With `g` the effective gravity along the slope normal and `s` the in-plane gravity pulling toward the turn centre, balance is `tan(theta) = (V^2/R - s) / g`. For pure inclination this has the closed form

`theta_nat = asin(V^2 / (C * hypot(g, s))) - atan2(s, g)`

which reduces to `sin(theta) = V^2 / (C g)` on the flat. Above `V^2 = C g` there is no solution: about 34 km/h for the 9 m board, 38 km/h for 11.5 m and 41 km/h for 13.3 m. Past that speed a clean arc needs more support than the edge angle can give, so the board drifts wide and scrubs speed.
