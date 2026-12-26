/**
 * Environments: conditions set in one press. They leave the size of the space alone, and everything can be changed afterwards.
 * How each one looks is not written here: terrain.ts works it out from the conditions.
 */
import { DEFAULT_CONDITIONS, type Conditions } from './physics';

/** Two separate areas, each with its own things and conditions. */
export type Area = 'space' | 'race';
export interface Place { id: string; name: string; hint: string; cond: Partial<Conditions> }

export const PLACES: Place[] = [
  { id: 'lab', name: 'Lab', hint: 'Flat floor, Earth gravity, still air', cond: {} },
  { id: 'mountain', name: 'Mountain', hint: 'A steep slope, with a breeze', cond: { slope: 18, floor: 0.7, wind: 3 } },
  { id: 'moon', name: 'Moon', hint: 'A sixth of the gravity and no air', cond: { gravity: 1.62, air: 0, floor: 0.6 } },
  { id: 'water', name: 'Water', hint: 'Things float or sink, and move slowly', cond: { air: 1000, floor: 0.4, floorBounce: 0.1, depth: 250 } },
  { id: 'ice', name: 'Ice', hint: 'Almost no grip', cond: { floor: 0.04 } },
  { id: 'desert', name: 'Desert', hint: 'A strong wind over sand', cond: { wind: 12, floor: 0.6, floorBounce: 0.05 } },
  { id: 'mars', name: 'Mars', hint: 'A third of the gravity and very thin air', cond: { gravity: 3.71, air: 0.02, floor: 0.6 } },
  { id: 'space', name: 'Space', hint: 'No gravity and no air: pushes last for ever', cond: { gravity: 0, air: 0, floor: 0 } },
];

export const AREAS: Record<Area, { name: string; empty: string; cond: Conditions }> = {
  space: { name: 'Open space', empty: 'The space is empty', cond: { ...DEFAULT_CONDITIONS, barrier: 'box', wallW: 800, wallD: 600, wallH: 40 } },
  race: { name: 'Racetrack', empty: 'The track is empty', cond: { ...DEFAULT_CONDITIONS, floor: 1, barrier: 'track', track: 'stadium', trackSize: 1400, wallH: 40 } },
};
const LAYOUT = ['barrier', 'wallW', 'wallD', 'wallH', 'track', 'trackSize'] as const;
/** The conditions of a place, in the space as big as it is now. */
export function conditionsAt(p: Place, area: Area, now: Conditions): Conditions {
  const keep = Object.fromEntries(LAYOUT.map((k) => [k, now[k]])) as Pick<Conditions, (typeof LAYOUT)[number]>;
  return { ...AREAS[area].cond, ...p.cond, ...keep };
}
