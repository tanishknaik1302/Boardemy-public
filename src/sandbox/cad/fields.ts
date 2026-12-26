/** What each feature asks for: the boxes of its dialog, and how picks on the stage become its values. */
import type { Area, AxisRef, CadDoc, Feature, FeatureKind, PlaneRef, Ref } from './model';
import type { State } from './kernel';
import type { Kind } from './view';

type Shape = 'plane' | 'cylinder' | 'line' | 'circle' | 'other';
/** Something picked on the stage. */
export type Pick =
  | { k: 'face'; ref: Ref; kind: Shape; inst?: string }
  | { k: 'edge'; ref: Ref; kind: Shape; inst?: string }
  | { k: 'area'; area: Area }
  | { k: 'line'; sk: string; id: string }
  | { k: 'pt'; sk: string; id: string }
  | { k: 'plane'; plane: PlaneRef };
const spot = (a: readonly number[]) => a.map((x) => x.toFixed(1)).join();
export const keyOf = (p: Pick): string =>
  p.k === 'face' || p.k === 'edge' ? `${p.k}|${p.inst ?? ''}|${p.ref.part}|${p.ref.n}|${spot(p.ref.at)}`
  : p.k === 'area' ? `area|${p.area.sk}|${[...p.area.ents].sort().join()}|${spot(p.area.at)}`
  : p.k === 'plane' ? `plane|${p.plane.k === 'base' ? p.plane.n : p.plane.k === 'plane' ? p.plane.id : keyOf({ k: 'face', ref: p.plane.ref, kind: 'plane' })}`
  : `${p.k}|${p.sk}|${p.id}`;

type Loose = Record<string, unknown>;
export type Field =
  | { f: 'pick'; key: string; label: string; ask: string; want: Kind[]; many: boolean; axis?: boolean; optional?: boolean; when?: (f: Loose) => boolean }
  | { f: 'num'; key: string; label: string; unit: string; when?: (f: Loose) => boolean }
  | { f: 'choice'; key: string; label: string; options: [string, string][]; when?: (f: Loose) => boolean }
  | { f: 'tick'; key: string; label: string; when?: (f: Loose) => boolean }
  | { f: 'features'; key: string; label: string; when?: (f: Loose) => boolean };

const OPS: Field = { f: 'choice', key: 'op', label: 'Result', options: [['new', 'New part'], ['add', 'Add'], ['cut', 'Cut'], ['int', 'Overlap']] };
const AREAS: Field = { f: 'pick', key: 'areas', label: 'Areas', ask: 'Click closed areas of a sketch', want: ['area'], many: true };
const EDGES: Field = { f: 'pick', key: 'edges', label: 'Edges', ask: 'Click edges', want: ['edge'], many: true };
const blind = (f: Loose) => f.end === 'blind';
const bored = (f: Loose) => f.bore !== 'none';
const axis = (key: string, label: string, optional = false): Field => ({ f: 'pick', key, label, ask: 'Click an edge, a round face or a sketch line', want: ['edge', 'line', 'face'], many: false, axis: true, optional });
export const FIELDS: Record<FeatureKind, Field[]> = {
  sketch: [{ f: 'pick', key: 'plane', label: 'Draw on', ask: 'Click a plane or a flat face', want: ['plane', 'face'], many: false }],
  plane: [{ f: 'pick', key: 'base', label: 'From', ask: 'Click a plane or a flat face', want: ['plane', 'face'], many: false }, { f: 'num', key: 'd', label: 'Distance', unit: 'mm' }],
  extrude: [
    AREAS, OPS,
    { f: 'choice', key: 'end', label: 'Depth', options: [['blind', 'Distance'], ['all', 'Through all']] },
    { f: 'num', key: 'd', label: 'Distance', unit: 'mm', when: blind },
    { f: 'choice', key: 'dir', label: 'Direction', options: [['up', 'Forward'], ['down', 'Back'], ['both', 'Both']] },
  ],
  revolve: [AREAS, axis('axis', 'Axis'), OPS, { f: 'num', key: 'ang', label: 'Angle', unit: '°' }],
  sweep: [AREAS, { f: 'pick', key: 'path', label: 'Path', ask: 'Click a line of another sketch', want: ['line'], many: false }, OPS],
  loft: [{ ...AREAS, ask: 'Click areas on different planes, in order' } as Field, OPS],
  hole: [
    { f: 'pick', key: 'pts', label: 'Places', ask: 'Click sketch points', want: ['pt'], many: true },
    { f: 'num', key: 'd', label: 'Diameter', unit: 'mm' },
    { f: 'choice', key: 'end', label: 'Depth', options: [['blind', 'Distance'], ['all', 'Through all']] },
    { f: 'num', key: 'depth', label: 'Distance', unit: 'mm', when: blind },
    { f: 'choice', key: 'bore', label: 'Screw head', options: [['none', 'None'], ['flat', 'Flat'], ['cone', 'Sloping']] },
    { f: 'num', key: 'bd', label: 'Head width', unit: 'mm', when: bored },
    { f: 'num', key: 'bh', label: 'Head depth', unit: 'mm', when: bored },
  ],
  fillet: [EDGES, { f: 'num', key: 'r', label: 'Radius', unit: 'mm' }],
  chamfer: [EDGES, { f: 'num', key: 'r', label: 'Size', unit: 'mm' }],
  shell: [{ f: 'pick', key: 'faces', label: 'Open faces', ask: 'Click the faces to leave open', want: ['face'], many: true }, { f: 'num', key: 'w', label: 'Wall', unit: 'mm' }],
  linear: [
    { f: 'features', key: 'of', label: 'Repeat' }, axis('axis', 'Along'), { f: 'num', key: 'n', label: 'How many', unit: '' }, { f: 'num', key: 'd', label: 'Spacing', unit: 'mm' },
    axis('axis2', 'And along', true), { f: 'num', key: 'n2', label: 'How many', unit: '', when: (f) => !!f.axis2 }, { f: 'num', key: 'd2', label: 'Spacing', unit: 'mm', when: (f) => !!f.axis2 },
  ],
  circular: [{ f: 'features', key: 'of', label: 'Repeat' }, axis('axis', 'Around'), { f: 'num', key: 'n', label: 'How many', unit: '' }, { f: 'num', key: 'ang', label: 'Over', unit: '°' }],
  mirror: [{ f: 'features', key: 'of', label: 'Mirror' }, { f: 'pick', key: 'plane', label: 'In', ask: 'Click a plane or a flat face', want: ['plane', 'face'], many: false }],
  combine: [
    { f: 'pick', key: 'parts', label: 'Parts', ask: 'Click two or more parts', want: ['face'], many: true },
    { f: 'choice', key: 'op', label: 'Result', options: [['add', 'Join'], ['cut', 'Cut from first'], ['int', 'Keep overlap']] },
    { f: 'tick', key: 'keep', label: 'Keep the cutting parts', when: (f) => f.op === 'cut' },
  ],
};

/** Features that add or remove material, which patterns can repeat. */
export const REPEATS: FeatureKind[] = ['extrude', 'revolve', 'sweep', 'loft', 'hole', 'linear', 'circular', 'mirror'];

/** A new feature with sensible sizes. */
export function fresh(t: FeatureKind, id: string, name: string, doc: CadDoc): Feature {
  const last = [...doc.features].reverse().find((f) => !f.off && REPEATS.includes(f.t));
  const op = 'add', areas: Area[] = [], of = last ? [last.id] : [];
  const more: Record<FeatureKind, object> = {
    sketch: { plane: { k: 'base', n: 'top' }, sk: { pts: { o: [0, 0] }, ents: [], cons: [] } },
    plane: { base: { k: 'base', n: 'top' }, d: 20 },
    extrude: { areas, op, end: 'blind', dir: 'up', d: 10 },
    revolve: { areas, op, axis: null, ang: 360 },
    sweep: { areas, op, path: '' },
    loft: { areas, op },
    hole: { sk: '', pts: [], d: 4, end: 'all', depth: 10, bore: 'none', bd: 8, bh: 3 },
    fillet: { edges: [], r: 2 },
    chamfer: { edges: [], r: 1 },
    shell: { faces: [], w: 2 },
    linear: { of, axis: { k: 'base', n: 'x' }, n: 3, d: 20, axis2: null, n2: 2, d2: 20 },
    circular: { of, axis: { k: 'base', n: 'y' }, n: 4, ang: 360 },
    mirror: { of, plane: null },
    combine: { op, parts: [] },
  };
  return { id, name, t, ...more[t] } as unknown as Feature;
}

const planeOf = (p: Pick): PlaneRef | null => (p.k === 'plane' ? p.plane : p.k === 'face' && p.kind === 'plane' ? { k: 'face', ref: p.ref } : null);
const planePick = (p: PlaneRef | null): Pick[] => (!p ? [] : p.k === 'face' ? [{ k: 'face', ref: p.ref, kind: 'plane' }] : [{ k: 'plane', plane: p }]);

/** What a field holds now, as picks, so the stage can show them. */
export function picksIn(f: Feature, key: string, st: State): Pick[] {
  const v = (f as unknown as Loose)[key];
  switch (key) {
    case 'areas': return (v as Area[]).map((area) => ({ k: 'area', area }));
    case 'edges': return (v as Ref[]).map((ref) => ({ k: 'edge', ref, kind: 'other' }));
    case 'faces': return (v as Ref[]).map((ref) => ({ k: 'face', ref, kind: 'other' }));
    case 'plane':
    case 'base': return planePick(v as PlaneRef | null);
    case 'axis':
    case 'axis2': {
      const a = v as AxisRef | null;
      return !a || a.k === 'base' ? [] : a.k === 'line' ? [{ k: 'line', sk: a.sk, id: a.id }] : [{ k: a.ref.t, ref: a.ref, kind: 'other' }];
    }
    case 'path': return (st.sketches.get(v as string)?.sk.ents ?? []).filter((e) => !e.aux).map((e) => ({ k: 'line', sk: v as string, id: e.id }));
    case 'pts': return f.t === 'hole' ? f.pts.map((id) => ({ k: 'pt', sk: f.sk, id })) : [];
    default: return [];
  }
}
/** Puts a pick in a field, or takes it out again. Returns what is wrong with it, or null. */
export function putPick(f: Feature, key: string, p: Pick): string | null {
  const o = f as unknown as Loose;
  const toggle = <T>(v: T, same: (a: T) => boolean) => {
    const list = o[key] as T[];
    o[key] = list.some(same) ? list.filter((x) => !same(x)) : [...list, v];
    return null;
  };
  switch (key) {
    case 'areas': return p.k === 'area' ? toggle(p.area, (a) => keyOf({ k: 'area', area: a }) === keyOf(p)) : 'Click a closed area of a sketch.';
    case 'edges':
    case 'faces': return p.k === 'edge' || p.k === 'face' ? toggle(p.ref, (r) => keyOf({ k: p.k, ref: r, kind: 'other' }) === keyOf({ ...p, inst: undefined })) : null;
    case 'plane':
    case 'base': {
      const v = planeOf(p);
      if (!v) return 'That face is not flat. Click a plane or a flat face.';
      o[key] = v;
      return null;
    }
    case 'axis':
    case 'axis2':
      if (p.k === 'line') o[key] = { k: 'line', sk: p.sk, id: p.id } satisfies AxisRef;
      else if ((p.k === 'edge' && p.kind !== 'other') || (p.k === 'face' && p.kind !== 'other')) o[key] = { k: 'edge', ref: p.ref } satisfies AxisRef;
      else return 'That has no direction of its own. Click a straight or round edge.';
      return null;
    case 'path':
      if (p.k === 'line') o.path = p.sk;
      return null;
    case 'pts':
      if (p.k !== 'pt' || f.t !== 'hole') return null;
      if (p.sk !== f.sk) Object.assign(f, { sk: p.sk, pts: [p.id] });
      else toggle(p.id, (x) => x === p.id);
      return null;
    case 'parts':
      return p.k === 'face' || p.k === 'edge' ? toggle(p.ref.part, (x) => x === p.ref.part) : null;
    default: return null;
  }
}
