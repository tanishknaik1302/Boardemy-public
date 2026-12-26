/** A CAD document: sketches and features in the order they are made, then the assembly. Plain JSON. */
import { num, type Num, type Vars } from './expr';
import type { Sketch, V2 } from './sketch';

export type V3 = [number, number, number];
/** A face or an edge, by the names of the faces that make it, with a point to tell twins apart. */
export interface Ref { part: string; t: 'face' | 'edge'; n: string; at: V3 }
export type PlaneRef = { k: 'base'; n: 'top' | 'front' | 'right' } | { k: 'face'; ref: Ref } | { k: 'plane'; id: string };
/** A closed area of a sketch. */
export interface Area { sk: string; ents: string[]; at: V2 }
export type AxisRef = { k: 'base'; n: 'x' | 'y' | 'z' } | { k: 'edge'; ref: Ref } | { k: 'line'; sk: string; id: string };
export type Op = 'new' | 'add' | 'cut' | 'int';

interface Common { id: string; name: string; off?: boolean }
export type Feature = Common & (
  | { t: 'sketch'; plane: PlaneRef; sk: Sketch; hide?: boolean }
  | { t: 'plane'; base: PlaneRef; d: Num; hide?: boolean }
  | { t: 'extrude'; areas: Area[]; op: Op; end: 'blind' | 'all'; dir: 'up' | 'down' | 'both'; d: Num }
  | { t: 'revolve'; areas: Area[]; op: Op; axis: AxisRef | null; ang: Num }
  | { t: 'sweep'; areas: Area[]; op: Op; path: string }
  | { t: 'loft'; areas: Area[]; op: Op }
  | { t: 'hole'; sk: string; pts: string[]; d: Num; end: 'blind' | 'all'; depth: Num; bore: 'none' | 'flat' | 'cone'; bd: Num; bh: Num }
  | { t: 'fillet'; edges: Ref[]; r: Num }
  | { t: 'chamfer'; edges: Ref[]; r: Num }
  | { t: 'shell'; faces: Ref[]; w: Num }
  | { t: 'linear'; of: string[]; axis: AxisRef | null; n: Num; d: Num; axis2: AxisRef | null; n2: Num; d2: Num }
  | { t: 'circular'; of: string[]; axis: AxisRef | null; n: Num; ang: Num }
  | { t: 'mirror'; of: string[]; plane: PlaneRef | null }
  | { t: 'combine'; op: Op; parts: string[]; keep?: boolean }
);
export type FeatureKind = Feature['t'];
export type FeatureOf<K extends FeatureKind> = Extract<Feature, { t: K }>;

/** A part placed in the assembly: moved by a turn (quaternion) and then a shift. */
export interface Inst { id: string; part: string; pos: V3; q: [number, number, number, number] }
export type MateKind = 'fastened' | 'revolute' | 'slider' | 'cylindrical' | 'ball';
/** Where a mate holds an instance: a face or edge of its part. */
export interface Grip { inst: string; ref: Ref }
export interface Mate {
  id: string; name: string; t: MateKind; a: Grip; b: Grip;
  flip: boolean;
  /** Turn (degrees) and shift (mm) along the mate's axis. */
  ang: number; off: number;
  /** Limits: degrees for a revolute mate, mm for a slider. */
  lo?: number; hi?: number;
  /** Turns (revolute, rpm) or pushes (slider, mm/s) by itself in Simulation. */
  motor?: number;
}
export interface CadDoc {
  v: 1;
  vars: { n: string; x: Num }[];
  features: Feature[];
  /** Names and colours people chose. */
  parts: Record<string, { name?: string; color?: string }>;
  /** Empty until something is moved, copied or mated: every part then stands where it was modelled. */
  asm: { insts: Inst[]; mates: Mate[]; root?: string };
}

export const emptyCad = (): CadDoc => ({ v: 1, vars: [], features: [], parts: {}, asm: { insts: [], mates: [] } });
export const LABEL: Record<FeatureKind, string> = {
  sketch: 'Sketch', plane: 'Plane', extrude: 'Extrude', revolve: 'Revolve', sweep: 'Sweep', loft: 'Loft', hole: 'Hole', fillet: 'Fillet', chamfer: 'Chamfer',
  shell: 'Shell', linear: 'Linear pattern', circular: 'Circular pattern', mirror: 'Mirror', combine: 'Combine',
};
export const PART_COLOURS = ['#8fa8c4', '#c9a26b', '#8db38b', '#b58fb0', '#c98b7e', '#7fb0b0', '#a9a9b8', '#c4bb7a'];
export const freshId = (doc: CadDoc, p: string) => {
  const used = new Set([...doc.features.map((f) => f.id), ...doc.asm.insts.map((i) => i.id), ...doc.asm.mates.map((m) => m.id)]);
  let n = 1;
  while (used.has(p + n)) n++;
  return p + n;
};
/** Sizes of all variables; each may use the ones above it. Bad ones are left out. */
export function varsOf(doc: Pick<CadDoc, 'vars'>): Vars {
  const out: Vars = {};
  for (const v of doc.vars) try {
    out[v.n] = num(v.x, out);
  } catch { /* shown where it is edited */ }
  return out;
}

/** Reads a stored document; anything that is not one gives null. */
export function readCad(raw: unknown): CadDoc | null {
  const d = raw as Partial<CadDoc> | null;
  if (!d || typeof d !== 'object' || d.v !== 1 || !Array.isArray(d.features)) return null;
  const features = d.features.filter((f): f is Feature => !!f && typeof f === 'object' && typeof f.id === 'string' && Object.hasOwn(LABEL, f.t) && (f.t !== 'sketch' || (!!f.sk?.pts && Array.isArray(f.sk.ents) && Array.isArray(f.sk.cons))));
  const mates = Array.isArray(d.asm?.mates) ? d.asm.mates.filter((m) => m?.a?.ref && m?.b?.ref) : [];
  const insts = Array.isArray(d.asm?.insts) ? d.asm.insts.filter((i) => i?.part && Array.isArray(i.pos) && Array.isArray(i.q)) : [];
  return { v: 1, vars: Array.isArray(d.vars) ? d.vars.filter((v) => typeof v?.n === 'string') : [], features, parts: d.parts && typeof d.parts === 'object' ? d.parts : {}, asm: { insts, mates, root: d.asm?.root } };
}
