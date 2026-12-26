import type { RunReport } from '../drills/Telemetry.ts';
import { purityOf } from '../drills/Telemetry.ts';
import type { Stance } from '../input/types.ts';
import type { Course } from '../terrain/courses.ts';
import { CONDITIONS, type SlopeCondition } from '../terrain/micro.ts';
import { DENSITY, type Density } from '../traffic/Traffic.ts';
import type { MenuRow } from './panels.ts';
import { SCALES, type Vignette, type VrSettings } from './VrSession.ts';

/** What the pause menu can change about the mountain. It takes effect with the next run. */
export interface Plan { course: string; slope: SlopeCondition; crowd: Density | 'off' }
export const samePlan = (a: Plan, b: Plan) => a.course === b.course && a.slope === b.slope && a.crowd === b.crowd;

const CROWD: Record<Density | 'off', string> = { off: 'Empty', quiet: 'Quiet weekday', normal: 'Normal', busy: 'Busy weekend', benchmark: 'Benchmark (250)' };
const SHADES: Vignette[] = ['off', 'low', 'medium', 'strong'];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** The one after `v`, starting again at the end. */
export function after<T>(list: readonly T[], v: T): T { return list[(list.indexOf(v) + 1) % list.length]; }

export function settingRows(p: Plan, courses: readonly Course[], v: VrSettings): MenuRow[] {
  return [
    { id: 'course', label: 'Course', value: courses.find((c) => c.id === p.course)?.title ?? p.course },
    { id: 'slope', label: 'Snow', value: CONDITIONS.find((c) => c.id === p.slope)!.name },
    { id: 'crowd', label: 'Slope traffic', value: CROWD[p.crowd] },
    { id: 'control', label: 'Control', value: v.control === 'body' ? 'Lean your body' : 'Sticks and triggers' },
    { id: 'vignette', label: 'Comfort vignette', value: cap(v.vignette) },
    { id: 'yaw', label: 'Yaw follow', value: v.yaw === 'smooth' ? 'Smooth turn' : 'Free head' },
    { id: 'visor', label: 'Goggle display', value: v.visor ? 'On' : 'Off' },
    { id: 'scale', label: 'Resolution, next visit', value: `${Math.round(v.scale * 100)}%` },
  ];
}

/** Move one setting on by one step. True when it was a setting at all. */
export function change(id: string, p: Plan, courses: readonly Course[], v: VrSettings): boolean {
  switch (id) {
    case 'course': p.course = after(courses.map((c) => c.id), p.course); return true;
    case 'slope': p.slope = after(CONDITIONS.map((c) => c.id), p.slope); return true;
    case 'crowd': p.crowd = after(['off', ...(Object.keys(DENSITY) as Density[])] as const, p.crowd); return true;
    case 'control': v.control = v.control === 'body' ? 'controller' : 'body'; return true;
    case 'vignette': v.vignette = after(SHADES, v.vignette); return true;
    case 'yaw': v.yaw = v.yaw === 'smooth' ? 'free' : 'smooth'; return true;
    case 'visor': v.visor = !v.visor; return true;
    case 'scale': v.scale = after(SCALES, v.scale); return true;
    default: return false;
  }
}

export function wrapText(text: string, width: number): string[] {
  const lines: string[] = []; let line = '';
  for (const w of text.split(' ')) { if (line && line.length + w.length + 1 > width) { lines.push(line); line = w; } else line = line ? `${line} ${w}` : w; }
  return line ? [...lines, line] : lines;
}

export function reportLines(r: RunReport): string[] {
  const side = (name: string, s: RunReport['toe']) => `${name}: ${s.time > 0.5 ? `${Math.round(purityOf(s) * 100)}% pure` : 'no turns yet'}, up to ${Math.round(s.maxEdge)}° of edge`;
  return [side('Heel side', r.heel), side('Toe side', r.toe),
    `${Math.round(r.verticalDrop)} m down, top speed ${Math.round(r.topSpeed * 3.6)} km/h, ${r.fallCount} ${r.fallCount === 1 ? 'fall' : 'falls'}`,
    ...r.tips.slice(0, 3).flatMap((t) => wrapText(`• ${t}`, 58))];
}

export function stanceLines(control: VrSettings['control'], stance: Stance, note: string | null): string[] {
  return [...(note ? wrapText(note, 58) : []),
    ...(control === 'body'
      ? ['Clear the floor a step in every direction.', `Stand sideways, ${stance === 'regular' ? 'left' : 'right'} foot toward this panel, knees soft.`, 'Hold one hand over the nose, one over the tail.', 'Look here and press a trigger to set your neutral stance.']
      : ['Sit or stand comfortably and look at this panel.', 'Left stick: edge and weight. Right stick or left trigger: crouch.', 'Right trigger or A: pop. Grips: tilt the board further.', 'Press a trigger to begin.'])];
}
