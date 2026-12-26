/** Ready-made CAD documents: something to open, take apart and change. */
import type { Num } from './expr';
import { emptyCad, type Area, type CadDoc, type Feature, type FeatureOf, type Inst, type Mate, type PlaneRef, type Ref, type V3 } from './model';
import type { Con, Ent, Sketch, V2 } from './sketch';

const base = (n: 'top' | 'front' | 'right'): PlaneRef => ({ k: 'base', n });
const sketch = (id: string, name: string, plane: PlaneRef, sk: Sketch): Feature => ({ id, name, t: 'sketch', plane, sk });
const plane = (id: string, name: string, on: PlaneRef, d: Num): Feature => ({ id, name, t: 'plane', base: on, d });
type Ex = Partial<Pick<FeatureOf<'extrude'>, 'op' | 'end' | 'dir'>>;
const extrude = (id: string, name: string, areas: Area[], d: Num, o: Ex = {}): Feature => ({ id, name, t: 'extrude', areas, d, op: 'new', end: 'blind', dir: 'up', ...o });
const area = (sk: string, ents: string[], at: V2): Area => ({ sk, ents, at });
const face = (part: string, n: string, at: V3): Ref => ({ part, t: 'face', n, at });
const edge = (part: string, a: string, b: string, at: V3): Ref => ({ part, t: 'edge', n: [a, b].sort().join('&'), at });

/** A box with its corner held at (x, y); `p` keeps its names apart from others in the sketch. */
function rect(x: number, y: number, w: number, h: number, p = '', size?: [Num, Num]): Sketch {
  const id = (s: string) => p + s;
  const ents: Ent[] = [['l1', 'a', 'b'], ['l2', 'b', 'c'], ['l3', 'c', 'd'], ['l4', 'd', 'a']].map(([l, a, b]) => ({ id: id(l!), t: 'line', a: id(a!), b: id(b!) }));
  const cons: Con[] = [
    { id: id('k1'), t: 'h', a: id('l1') }, { id: id('k2'), t: 'v', a: id('l2') }, { id: id('k3'), t: 'h', a: id('l3') }, { id: id('k4'), t: 'v', a: id('l4') },
    { id: id('k5'), t: 'fix', a: id('a'), at: [x, y] }, { id: id('d1'), t: 'dist', a: id('l1'), v: size?.[0] ?? w }, { id: id('d2'), t: 'dist', a: id('l2'), v: size?.[1] ?? h },
  ];
  return { pts: { o: [0, 0], [id('a')]: [x, y], [id('b')]: [x + w, y], [id('c')]: [x + w, y + h], [id('d')]: [x, y + h] }, ents, cons };
}
function circles(list: [string, number, number, number][]): Sketch {
  const sk: Sketch = { pts: { o: [0, 0] }, ents: [], cons: [] };
  for (const [id, x, y, r] of list) {
    sk.pts[`m${id}`] = [x, y];
    sk.ents.push({ id, t: 'circle', c: `m${id}`, r });
    sk.cons.push({ id: `f${id}`, t: 'fix', a: `m${id}`, at: [x, y] }, { id: `d${id}`, t: 'dia', a: id, v: r * 2 });
  }
  return sk;
}
const join = (...list: Sketch[]): Sketch => ({ pts: Object.assign({}, ...list.map((s) => s.pts)), ents: list.flatMap((s) => s.ents), cons: list.flatMap((s) => s.cons) });
const SIDES = ['l1', 'l2', 'l3', 'l4'];
const still = (id: string, part: string, pos: V3 = [0, 0, 0]): Inst => ({ id, part, pos, q: [0, 0, 0, 1] });
const mate = (id: string, name: string, t: Mate['t'], a: [string, Ref], b: [string, Ref], o: Partial<Mate> = {}): Mate => ({ id, name, t, a: { inst: a[0], ref: a[1] }, b: { inst: b[0], ref: b[1] }, flip: false, ang: 0, off: 0, ...o });

function bracket(): CadDoc {
  // an L from the side, pulled sideways; change width, height or wall and everything follows
  const L: Sketch = {
    pts: { o: [0, 0], a: [0, 0], b: [50, 0], c: [50, 6], d: [6, 6], e: [6, 45], f: [0, 45] },
    ents: [['l1', 'a', 'b'], ['l2', 'b', 'c'], ['l3', 'c', 'd'], ['l4', 'd', 'e'], ['l5', 'e', 'f'], ['l6', 'f', 'a']].map(([id, a, b]) => ({ id: id!, t: 'line', a: a!, b: b! })),
    cons: [
      { id: 'k0', t: 'coin', a: 'a', b: 'o' }, { id: 'k1', t: 'h', a: 'l1' }, { id: 'k2', t: 'v', a: 'l2' }, { id: 'k3', t: 'h', a: 'l3' }, { id: 'k4', t: 'v', a: 'l4' }, { id: 'k5', t: 'h', a: 'l5' }, { id: 'k6', t: 'v', a: 'l6' },
      { id: 'd1', t: 'dist', a: 'l1', v: 50 }, { id: 'd2', t: 'dist', a: 'l6', v: 'height' }, { id: 'd3', t: 'dist', a: 'l2', v: 'wall' }, { id: 'd4', t: 'dist', a: 'l5', v: 'wall' },
    ],
  };
  const P = 'E1.1';
  return {
    ...emptyCad(),
    vars: [{ n: 'height', x: 45 }, { n: 'wall', x: 6 }],
    features: [
      sketch('S1', 'Side view', base('front'), L),
      extrude('E1', 'Body', [area('S1', ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'], [3, 3])], 40, { dir: 'both' }),
      { id: 'F1', name: 'Inside corner', t: 'fillet', edges: [edge(P, 'E1:s:l3', 'E1:s:l4', [6, 6, 0])], r: 'wall' },
      { id: 'F2', name: 'Outer corners', t: 'fillet', edges: [edge(P, 'E1:0', 'E1:s:l2', [50, 3, -20]), edge(P, 'E1:1', 'E1:s:l2', [50, 3, 20])], r: 6 },
      sketch('S2', 'Screw places', { k: 'face', ref: face(P, 'E1:s:l3', [30, 6, 0]) }, { pts: { o: [0, 0], p: [38, 10], q: [38, -10] }, ents: [], cons: [{ id: 'k1', t: 'fix', a: 'p', at: [38, 10] }, { id: 'k2', t: 'fix', a: 'q', at: [38, -10] }] }),
      { id: 'H1', name: 'Screw holes', t: 'hole', sk: 'S2', pts: ['p', 'q'], d: 4, end: 'all', depth: 10, bore: 'cone', bd: 8, bh: 2 },
    ],
    parts: { [P]: { name: 'Bracket' } },
  };
}

function cart(): CadDoc {
  const B = 'E1.1', W = 'E3.1';
  const hub = edge(W, 'E3:0', 'E3:s:c1', [-15, 17, 27]);
  const rim = (c: string, end: 0 | 1, x: number, z: number) => edge(B, 'E2:s:' + c, end ? 'E1:s:l1' : 'E1:s:l3', [x - 2.5, 17, z]);
  return {
    ...emptyCad(),
    features: [
      plane('P1', 'Floor of the cart', base('top'), 12),
      sketch('S1', 'Chassis outline', { k: 'plane', id: 'P1' }, rect(-55, -25, 110, 50)),
      extrude('E1', 'Chassis', [area('S1', SIDES, [0, 0])], 10),
      sketch('S2', 'Axles', base('front'), circles([['c1', -35, 17, 2.5], ['c2', 35, 17, 2.5]])),
      extrude('E2', 'Axle holes', [area('S2', ['c1'], [-35, 17]), area('S2', ['c2'], [35, 17])], 1, { op: 'cut', end: 'all', dir: 'both' }),
      plane('P2', 'Wheel plane', base('front'), 27),
      sketch('S3', 'Wheel outline', { k: 'plane', id: 'P2' }, circles([['c1', -35, 17, 17]])),
      extrude('E3', 'Wheel', [area('S3', ['c1'], [-35, 17])], 9),
      { id: 'C1', name: 'Bevelled chassis', t: 'chamfer', edges: [edge(B, 'E1:1', 'E1:s:l2', [55, 22, 0]), edge(B, 'E1:1', 'E1:s:l4', [-55, 22, 0])], r: 4 },
    ],
    parts: { [B]: { name: 'Chassis', color: '#4f7fb5' }, [W]: { name: 'Wheel', color: '#3a3d42' } },
    asm: {
      root: 'I1',
      insts: [still('I1', B), still('I2', W), still('I3', W), still('I4', W), still('I5', W)],
      mates: [
        mate('M1', 'Front left axle', 'revolute', ['I1', rim('c1', 1, -35, 25)], ['I2', hub], { off: 2 }),
        mate('M2', 'Front right axle', 'revolute', ['I1', rim('c2', 1, 35, 25)], ['I3', hub], { off: 2 }),
        mate('M3', 'Back left axle', 'revolute', ['I1', rim('c1', 0, -35, -25)], ['I4', hub], { off: 2 }),
        mate('M4', 'Back right axle', 'revolute', ['I1', rim('c2', 0, 35, -25)], ['I5', hub], { off: 2 }),
      ],
    },
  };
}

function piston(): CadDoc {
  const F = 'E1.1', C = 'E4.1', R = 'E6.1', P = 'E7.1';
  const rod: Sketch = {
    pts: { o: [0, 0], p: [14, 0], q: [74, 0], a: [14, 7], b: [74, 7], c: [74, -7], d: [14, -7] },
    ents: [
      { id: 'l1', t: 'line', a: 'd', b: 'c' }, { id: 'l2', t: 'line', a: 'b', b: 'a' }, { id: 'r1', t: 'arc', c: 'p', a: 'a', b: 'd' }, { id: 'r2', t: 'arc', c: 'q', a: 'c', b: 'b' },
      { id: 'c1', t: 'circle', c: 'p', r: 3.2 }, { id: 'c2', t: 'circle', c: 'q', r: 3.2 },
    ],
    cons: [
      { id: 'k1', t: 'fix', a: 'p', at: [14, 0] }, { id: 'k2', t: 'h', a: 'p', b: 'q' }, { id: 'd1', t: 'dist', a: 'p', b: 'q', v: 60 }, { id: 'd2', t: 'rad', a: 'r1', v: 7 }, { id: 'k3', t: 'eq', a: 'r1', b: 'r2' },
      { id: 'k4', t: 'tan', a: 'l1', b: 'r1' }, { id: 'k5', t: 'tan', a: 'l1', b: 'r2' }, { id: 'k6', t: 'tan', a: 'l2', b: 'r1' }, { id: 'k7', t: 'tan', a: 'l2', b: 'r2' }, { id: 'd3', t: 'dia', a: 'c1', v: 6.4 }, { id: 'k8', t: 'eq', a: 'c1', b: 'c2' },
    ],
  };
  return {
    ...emptyCad(),
    features: [
      sketch('S1', 'Frame outline', base('front'), rect(-25, -30, 160, 55)),
      extrude('E1', 'Back plate', [area('S1', SIDES, [0, 0])], 6, { dir: 'down' }),
      sketch('S2', 'Rails and foot', base('front'), join(rect(80, 12, 55, 6, 'u'), rect(80, -18, 55, 6, 'v'))),
      extrude('E2', 'Rails', [area('S2', SIDES.map((x) => 'u' + x), [100, 15]), area('S2', SIDES.map((x) => 'v' + x), [100, -15])], 10, { op: 'add' }),
      sketch('S3', 'Foot outline', base('front'), rect(-25, -36, 160, 6)),
      extrude('E3', 'Foot', [area('S3', SIDES, [0, -33])], 60, { op: 'add', dir: 'both' }),
      sketch('S4', 'Bearing', base('front'), circles([['c1', 0, 0, 4]])),
      extrude('E8', 'Bearing hole', [area('S4', ['c1'], [0, 0])], 10, { op: 'cut' }),
      plane('P1', 'Crank plane', base('front'), 1),
      sketch('S5', 'Crank outline', { k: 'plane', id: 'P1' }, circles([['c1', 0, 0, 20]])),
      extrude('E4', 'Crank', [area('S5', ['c1'], [0, 0])], 5),
      plane('P2', 'Pin plane', base('front'), 6),
      sketch('S6', 'Crank pin outline', { k: 'plane', id: 'P2' }, circles([['c1', 14, 0, 3]])),
      extrude('E5', 'Crank pin', [area('S6', ['c1'], [14, 0])], 8, { op: 'add' }),
      plane('P3', 'Rod plane', base('front'), 7),
      sketch('S7', 'Rod outline', { k: 'plane', id: 'P3' }, rod),
      extrude('E6', 'Rod', [area('S7', ['l1', 'l2', 'r1', 'r2'], [44, 0])], 5),
      sketch('S8', 'Piston outline', base('front'), rect(66, -12, 34, 24)),
      extrude('E7', 'Piston', [area('S8', SIDES, [80, 0])], 6),
      sketch('S9', 'Piston pin outline', { k: 'plane', id: 'P2' }, circles([['c1', 74, 0, 3]])),
      extrude('E9', 'Piston pin', [area('S9', ['c1'], [74, 0])], 8, { op: 'add' }),
    ],
    parts: { [F]: { name: 'Frame', color: '#8b9097' }, [C]: { name: 'Crank', color: '#c98b4e' }, [R]: { name: 'Rod', color: '#4f7fb5' }, [P]: { name: 'Piston', color: '#b5544a' } },
    asm: {
      root: 'I1',
      insts: [still('I1', F), still('I2', C), still('I3', R), still('I4', P)],
      mates: [
        mate('M1', 'Crank turns', 'revolute', ['I1', edge(F, 'E8:s:c1', 'E1:0', [-4, 0, 0])], ['I2', edge(C, 'E4:0', 'E4:s:c1', [-20, 0, 1])], { off: 1, motor: 60 }),
        mate('M2', 'Crank to rod', 'revolute', ['I2', edge(C, 'E4:1', 'E5:s:c1', [11, 0, 6])], ['I3', edge(R, 'E6:0', 'E6:s:c1', [10.8, 0, 7])], { off: 1 }),
        mate('M3', 'Rod to piston', 'revolute', ['I3', edge(R, 'E6:0', 'E6:s:c2', [70.8, 0, 7])], ['I4', edge(P, 'E7:1', 'E9:s:c1', [71, 0, 6])], { off: 1 }),
        mate('M4', 'Piston slides', 'slider', ['I1', edge(F, 'E1:0', 'E2:s:ul1', [107.5, 12, 0])], ['I4', edge(P, 'E7:0', 'E7:s:l3', [83, 12, 0])], { flip: true, off: -24.5 }),
      ],
    },
  };
}

export const SAMPLES: { id: string; name: string; blurb: string; make: () => CadDoc }[] = [
  { id: 'bracket', name: 'Shelf bracket', blurb: 'One sketch, pulled, rounded and drilled. Change “height” or “wall” and it all follows.', make: bracket },
  { id: 'cart', name: 'Cart', blurb: 'Two parts: the wheel is used four times, on revolute mates. Drive it in Simulation.', make: cart },
  { id: 'piston', name: 'Piston', blurb: 'A motor turns a crank, and a rod pushes a piston along its rails.', make: piston },
];
