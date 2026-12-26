/** What can be dropped into the Simulation space: props to run into, and ready-made experiments. */
import type { Shape, ShapeKind } from '../../shapes/types';
import { EXAMPLES } from '../examples';
import { DEFAULT_CONDITIONS, type Conditions, type Placed } from './physics';

let n = 0;
type V = [number, number, number];
/** One part: size W × H × D and place x, up, z in mm. */
function part(kind: ShapeKind, color: string, [w, hh, d]: V, [x, up, z]: V = [0, 0, 0], rot: Partial<Shape['rot']> = {}): Shape {
  return {
    id: `pr${++n}`, kind, color, hole: false,
    pos: { x, y: up, z }, size: { x: w, y: hh, z: d }, rot: { x: 0, y: 0, z: 0, ...rot },
    params: kind === 'cylinder' || kind === 'cone' ? { sides: 48 } : {}, flip: { x: false, y: false, z: false },
  };
}
const RED = '#e8453c', ORANGE = '#f39c34', YELLOW = '#f7d23e', GREEN = '#5bba47', BLUE = '#3c8de0', GREY = '#8b939b', PINK = '#ee6fa8';

export interface Prop { id: string; name: string; material: string; fixed: boolean; shapes(): Shape[] }
export const PROPS: Prop[] = [
  { id: 'ramp', name: 'Ramp', material: 'wood', fixed: true, shapes: () => [part('wedge', ORANGE, [120, 30, 100], [0, 0, 0], { y: 180 })] },
  { id: 'bump', name: 'Bump', material: 'wood', fixed: true, shapes: () => [part('cylinder', YELLOW, [24, 140, 24], [0, -67, 0], { x: 90 })] },
  { id: 'wall', name: 'Wall', material: 'wood', fixed: true, shapes: () => [part('box', GREY, [12, 50, 180])] },
  { id: 'crate', name: 'Block', material: 'wood', fixed: false, shapes: () => [part('box', ORANGE, [40, 40, 40])] },
  { id: 'tall', name: 'Tall block', material: 'wood', fixed: false, shapes: () => [part('box', PINK, [25, 90, 25])] },
  { id: 'ball', name: 'Ball', material: 'rubber', fixed: false, shapes: () => [part('sphere', RED, [36, 36, 36])] },
  { id: 'stack', name: 'Stack of blocks', material: 'wood', fixed: false, shapes: () => [0, 1, 2].flatMap((r) => Array.from({ length: 3 - r }, (_, i) => part('box', [BLUE, GREEN, PINK][r]!, [20, 20, 20], [0, r * 20, (i - (2 - r) / 2) * 22]))) },
  { id: 'dominoes', name: 'Dominoes', material: 'plastic', fixed: false, shapes: () => Array.from({ length: 8 }, (_, i) => part('box', i % 2 ? BLUE : YELLOW, [6, 48, 24], [(i - 3.5) * 24, 0, 0])) },
  { id: 'seesaw', name: 'Seesaw', material: 'wood', fixed: false, shapes: () => [part('roof', GREY, [30, 22, 50]), part('box', GREEN, [180, 5, 36], [0, 22, 0])] },
];

export interface Experiment { id: string; name: string; blurb: string; cond: Partial<Conditions>; items(): (Omit<Placed, 'id'> & { code?: string })[] }
const put = (name: string, shapes: Shape[], o: Partial<Placed> & { code?: string } = {}) => ({ name, shapes, x: 0, z: 0, lift: 0, turn: 0, material: 'wood', fixed: false, ...o });
const example = (id: string) => EXAMPLES.find((e) => e.id === id)?.shapes() ?? [];
const cube = (c: string) => [part('box', c, [40, 40, 40])];
export const EXPERIMENTS: Experiment[] = [
  {
    id: 'slide-tip', name: 'Slide or tip?', blurb: 'The same block and the same push. One is pushed low and slides, one is pushed high and tips over.',
    cond: { floor: 0.35 },
    items: () => [
      put('Pushed low', [part('box', BLUE, [35, 80, 35])], { z: -70, code: 'whenSimulates(() => {\n  wait(0.5);\n  push(0.29, 0, "bottom", 0.5);\n});' }),
      put('Pushed high', [part('box', RED, [35, 80, 35])], { z: 70, code: 'whenSimulates(() => {\n  wait(0.5);\n  push(0.29, 0, "top", 0.5);\n});' }),
    ],
  },
  {
    id: 'frictionless', name: 'Frictionless floor', blurb: 'One small push and it glides all the way to the wall: nothing slows it down.',
    cond: { floor: 0, air: 0 },
    items: () => [put('Block', cube(BLUE), { x: -200, code: 'whenSimulates(() => {\n  wait(0.5);\n  push(0.05, 0, "middle", 0.3);\n});' })],
  },
  {
    id: 'hill', name: 'Rolling downhill', blurb: 'Wheels roll down a gentle hill. A block of the same plastic stays where it is.',
    cond: { slope: 8 },
    items: () => [put('Car', example('car'), { x: -200, z: -60, material: 'plastic' }), put('Block', cube(ORANGE), { x: -200, z: 60, material: 'plastic' })],
  },
  {
    id: 'grip', name: 'Which one slides?', blurb: 'Ice, plastic, wood and rubber on the same steep floor. Friction decides.',
    cond: { slope: 30 },
    items: () => [['Ice', 'ice', '#bfe3f7'], ['Plastic', 'plastic', BLUE], ['Wood', 'wood', ORANGE], ['Rubber', 'rubber', '#444b55']].map(([name, material, c], i) => put(name!, [part('box', c!, [50, 20, 40])], { x: -150, z: (i - 1.5) * 70, material: material! })),
  },
  {
    id: 'bounce', name: 'Bouncing balls', blurb: 'Rubber, steel and foam dropped from the same height. Try it on the Moon.',
    cond: { floorBounce: 0.8 },
    items: () => [['Rubber', 'rubber', RED], ['Steel', 'steel', GREY], ['Foam', 'foam', YELLOW]].map(([name, material, c], i) => put(`${name} ball`, [part('sphere', c!, [36, 36, 36])], { z: (i - 1) * 70, lift: 220, material: material! })),
  },
  {
    id: 'wind', name: 'Windy day', blurb: 'The same wind on two blocks of the same size. The light one blows away.',
    cond: { wind: 5 },
    items: () => [put('Foam', cube(YELLOW), { x: -100, z: -50, material: 'foam' }), put('Wood', cube(ORANGE), { x: -100, z: 50 })],
  },
];
export const conditionsOf = (e: Experiment): Conditions => ({ ...DEFAULT_CONDITIONS, ...e.cond });
