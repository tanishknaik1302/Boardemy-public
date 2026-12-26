/**
 * Replays a CAD document in OpenCascade, one feature after another.
 *
 * Every face gets a name when it is made ("extrude 1, side from line 3") and keeps it through all the
 * later cuts, joins and fillets, using OpenCascade's own record of what became of each face. Features
 * refer to faces and edges by those names, so they stay attached when a sketch or a size changes.
 *
 * The state after each feature is kept, so editing the last one does not redo the others.
 */
import type { TopoDS_Edge, TopoDS_Shape, TopoDS_Wire } from 'replicad-opencascadejs';
import * as THREE from 'three';
import { eachFace, hashOf, items, O, positive, scoped, volumeOf, type Keep } from '../occ/csg-occ';
import { num, type Num, type Vars } from './expr';
import { emptyCad, readCad, varsOf, type Area, type AxisRef, type CadDoc, type Feature, type FeatureOf, type Op, type PlaneRef, type Ref, type V3 } from './model';
import { matchRegion, midOf, regions, solve, type Region, type Seg, type Sketch, type V2 } from './sketch';

/** A plane or axis in space: origin, x direction and normal (or axis) z. */
export interface Frame { o: THREE.Vector3; x: THREE.Vector3; z: THREE.Vector3 }
export const frameY = (f: Frame) => f.z.clone().cross(f.x);
export const to3 = (f: Frame, p: V2) => f.o.clone().addScaledVector(f.x, p[0]).addScaledVector(frameY(f), p[1]);
export const to2 = (f: Frame, p: THREE.Vector3): V2 => {
  const d = p.clone().sub(f.o);
  return [d.dot(f.x), d.dot(frameY(f))];
};
/** Upright axes for a plane: x runs level, y up (or away, for level planes). */
export function frameFor(o: THREE.Vector3, z: THREE.Vector3): Frame {
  const n = z.clone().normalize();
  const x = Math.abs(n.y) > 0.999 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0).cross(n).normalize();
  x.addScaledVector(n, -x.dot(n)).normalize();
  return { o: o.clone(), x, z: n };
}
const v3 = (a: readonly number[]) => new THREE.Vector3(a[0], a[1], a[2]);
export const BASE_PLANES = { top: frameFor(v3([0, 0, 0]), v3([0, 1, 0])), front: frameFor(v3([0, 0, 0]), v3([0, 0, 1])), right: frameFor(v3([0, 0, 0]), v3([1, 0, 0])) };

export interface FaceInfo { name: string; shape: TopoDS_Shape; kind: 'plane' | 'cylinder' | 'other'; frame: Frame; at: THREE.Vector3; area: number; r?: number }
export interface EdgeInfo { name: string; shape: TopoDS_Edge; kind: 'line' | 'circle' | 'other'; frame: Frame; at: THREE.Vector3; pts: THREE.Vector3[]; length: number; r?: number; closed: boolean }
export interface Body { shape: TopoDS_Shape; names: Map<number, string>; topo?: { faces: FaceInfo[]; edges: EdgeInfo[] }; mesh?: Mesh; box?: THREE.Box3 }
export interface Mesh { pos: Float32Array; nrm: Float32Array; idx: Uint32Array; /** face number of every triangle */ faceOf: Uint32Array }
export interface Part { id: string; body: Body }
export interface SketchState { frame: Frame; sk: Sketch; areas: Region[] }
export interface State {
  parts: Part[];
  tools: Map<string, { bodies: Body[]; op: Op }>;
  planes: Map<string, Frame>;
  sketches: Map<string, SketchState>;
  errs: Map<string, string>;
  vars: Vars;
}

class Problem extends Error {}
function need(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Problem(msg);
}
const LOST = 'Something it was attached to is gone. Edit it and pick again.';

/* ───────── small OpenCascade helpers ───────── */
const pnt = (p: THREE.Vector3, keep: Keep) => keep(new (O().gp_Pnt)(p.x, p.y, p.z));
const dir = (p: THREE.Vector3, keep: Keep) => keep(new (O().gp_Dir)(p.x, p.y, p.z));
const from = (p: { X(): number; Y(): number; Z(): number }) => new THREE.Vector3(p.X(), p.Y(), p.Z());
const go = (keep: Keep) => keep(new (O().Message_ProgressRange)());
const each = (s: TopoDS_Shape, type: 'FACE' | 'EDGE' | 'SOLID', keep: Keep): TopoDS_Shape[] => {
  const C = O();
  const T = C.TopAbs_ShapeEnum;
  const out: TopoDS_Shape[] = [];
  const ex = keep(new C.TopExp_Explorer(s, type === 'FACE' ? T.TopAbs_FACE : type === 'EDGE' ? T.TopAbs_EDGE : T.TopAbs_SOLID, T.TopAbs_SHAPE));
  for (; ex.More(); ex.Next()) out.push(ex.Current());
  return out;
};

/** Faces and edges of a body with their names and geometry, worked out once. */
export function topo(b: Body): NonNullable<Body['topo']> {
  return (b.topo ??= scoped((keep) => {
    const C = O();
    const users = new Map<number, string[]>();
    const flats = new Map<number, THREE.Vector3[]>(); // normals of the flat faces at each edge
    const faces = each(b.shape, 'FACE', keep).map((shape): FaceInfo => {
      const name = b.names.get(hashOf(shape)) ?? '?';
      for (const e of each(shape, 'EDGE', keep)) users.set(hashOf(keep(e)), [...(users.get(hashOf(e)) ?? []), name]);
      const g = keep(new C.GProp_GProps());
      C.BRepGProp.SurfaceProperties(shape, g, false, false);
      const at = from(keep(g.CentreOfMass()));
      const srf = keep(new C.BRepAdaptor_Surface(keep(C.TopoDS.Face(shape)), true));
      const type = srf.GetType();
      let frame = frameFor(at, new THREE.Vector3(0, 1, 0));
      let kind: FaceInfo['kind'] = 'other';
      let r: number | undefined;
      if (type === C.GeomAbs_SurfaceType.GeomAbs_Plane) {
        kind = 'plane';
        const p = keep(new C.gp_Pnt(0, 0, 0)), u = keep(new C.gp_Vec(0, 0, 0)), v = keep(new C.gp_Vec(0, 0, 0));
        srf.D1(0, 0, p, u, v);
        const n = from(u).cross(from(v));
        if (shape.Orientation() === C.TopAbs_Orientation.TopAbs_REVERSED) n.negate();
        frame = frameFor(at, n);
      } else if (type === C.GeomAbs_SurfaceType.GeomAbs_Cylinder) {
        kind = 'cylinder';
        const cyl = keep(srf.Cylinder());
        r = cyl.Radius();
        const ax = keep(cyl.Axis());
        const o = from(keep(ax.Location())), z = from(keep(ax.Direction()));
        const big = z.toArray().reduce((a, b) => (Math.abs(b) > Math.abs(a) + 1e-9 ? b : a));
        if (big < 0) z.negate(); // like straight edges: one way for every hole and pin
        frame = frameFor(o.addScaledVector(z, at.clone().sub(o).dot(z)), z);
      }
      if (kind === 'plane') for (const e of each(shape, 'EDGE', keep)) flats.set(hashOf(keep(e)), [...(flats.get(hashOf(e)) ?? []), frame.z]);
      return { name, shape, kind, frame, at, area: g.Mass(), r };
    });
    const seen = new Set<number>();
    const edges: EdgeInfo[] = [];
    for (const raw of each(b.shape, 'EDGE', keep)) {
      const id = hashOf(raw);
      const names = users.get(id) ?? [];
      const e = keep(raw);
      // the seam where a round face meets itself is not a real edge
      if (seen.has(id) || C.BRep_Tool.Degenerated(keep(C.TopoDS.Edge(e))) || (names.length === 2 && names[0] === names[1] && names[0] !== '?')) continue;
      seen.add(id);
      const shape = C.TopoDS.Edge(e);
      const c = keep(new C.BRepAdaptor_Curve(shape));
      const t0 = c.FirstParameter(), t1 = c.LastParameter();
      const P = (t: number) => from(keep(c.Value(t)));
      const type = c.GetType();
      const line = type === C.GeomAbs_CurveType.GeomAbs_Line, circle = type === C.GeomAbs_CurveType.GeomAbs_Circle;
      const n = line ? 1 : circle ? Math.max(3, Math.ceil(Math.abs(t1 - t0) / 0.12)) : 32;
      const pts = Array.from({ length: n + 1 }, (_, i) => P(t0 + ((t1 - t0) * i) / n));
      const at = P((t0 + t1) / 2);
      // a straight edge points along +x, +y or +z, whichever it is nearest to
      const way = pts[1]!.clone().sub(pts[0]!);
      const big = way.toArray().reduce((a, b) => (Math.abs(b) > Math.abs(a) + 1e-9 ? b : a));
      let frame = frameFor(at, line ? way.multiplyScalar(Math.sign(big) || 1) : new THREE.Vector3(0, 1, 0));
      let r: number | undefined;
      if (circle) {
        const k = keep(c.Circle());
        const ax = keep(k.Axis());
        r = k.Radius();
        const z = from(keep(ax.Direction()));
        // the rim of a hole faces out of the surface it is in
        frame = frameFor(from(keep(ax.Location())), flats.get(id)?.find((n) => Math.abs(n.dot(z)) > 0.999) ?? z);
      }
      edges.push({ name: names.slice(0, 2).sort().join('&'), shape, kind: line ? 'line' : circle ? 'circle' : 'other', frame, at, pts, r, closed: pts[0]!.distanceTo(pts[n]!) < 1e-6, length: pts.slice(1).reduce((m, p, i) => m + p.distanceTo(pts[i]!), 0) });
    }
    return { faces, edges };
  }));
}

export function meshOf(b: Body): Mesh {
  return (b.mesh ??= scoped((keep) => {
    const C = O();
    const size = boxOf(b).getSize(new THREE.Vector3());
    const d = keep(C.ReplicadMeshExtractor.extract(b.shape, Math.min(0.2, Math.max(0.02, Math.max(size.x, size.y, size.z) / 800)), 0.2, false));
    const heap = (C as unknown as { wasmMemory: WebAssembly.Memory }).wasmMemory.buffer;
    const idx = new Uint32Array(heap, d.getTrianglesPtr(), d.getTrianglesSize()).slice();
    const g = new Int32Array(heap, d.getFaceGroupsPtr(), d.getFaceGroupsSize()).slice();
    const faceOf = new Uint32Array(idx.length / 3);
    const at = new Map(topo(b).faces.map((f, i) => [hashOf(f.shape), i]));
    for (let i = 0; i + 2 < g.length; i += 3) faceOf.fill(at.get(g[i + 2]!) ?? 0, g[i]! / 3, (g[i]! + g[i + 1]!) / 3);
    return { pos: new Float32Array(heap, d.getVerticesPtr(), d.getVerticesSize()).slice(), nrm: new Float32Array(heap, d.getNormalsPtr(), d.getNormalsSize()).slice(), idx, faceOf };
  }));
}
export function boxOf(b: Body): THREE.Box3 {
  return (b.box ??= scoped((keep) => {
    const box = keep(new (O().Bnd_Box)());
    O().BRepBndLib.AddOptimal(b.shape, box, false, false);
    return new THREE.Box3(from(keep(box.CornerMin())), from(keep(box.CornerMax())));
  }));
}
export const partVolume = (b: Body) => Math.abs(volumeOf(b.shape));

/** Name the faces of `shape`: `known` says what OpenCascade remembers, the rest are numbered. */
function named(shape: TopoDS_Shape, known: Map<number, string>, prefix: string, keep: Keep): Body {
  const names = new Map<number, string>();
  let i = 0;
  eachFace(shape, keep, (f) => names.set(hashOf(f), known.get(hashOf(f)) ?? `${prefix}:u${i++}`));
  return { shape, names };
}
const solidsOf = (b: Body, keep: Keep): Body[] => each(b.shape, 'SOLID', keep).map((s) => {
  const shape = volumeOf(s) < 0 ? keep(s).Reversed() : s;
  const names = new Map<number, string>();
  eachFace(shape, keep, (f) => names.set(hashOf(f), b.names.get(hashOf(f)) ?? '?'));
  return { shape, names };
});

/** Join, cut or intersect, carrying the face names over. The result may hold several solids. */
function boolean(kind: 'add' | 'cut' | 'int', a: Body, tools: Body[], prefix: string, keep: Keep): Body {
  const C = O();
  const op = keep(kind === 'add' ? new C.BRepAlgoAPI_Fuse() : kind === 'cut' ? new C.BRepAlgoAPI_Cut() : new C.BRepAlgoAPI_Common());
  const args = keep(new C.NCollection_List_TopoDS_Shape()), with_ = keep(new C.NCollection_List_TopoDS_Shape());
  args.Append(a.shape);
  tools.forEach((t) => with_.Append(t.shape));
  op.SetArguments(args);
  op.SetTools(with_);
  op.SetNonDestructive(true);
  op.SetFuzzyValue(1e-5);
  op.Build(go(keep));
  need(op.IsDone(), 'These shapes could not be combined.');
  op.SimplifyResult(true, true, 1e-4); // flat faces that meet become one face
  const known = new Map<number, string>();
  for (const src of [a, ...tools]) eachFace(src.shape, keep, (f) => {
    const name = src.names.get(hashOf(f)) ?? '?';
    const now = items(keep(op.Modified(f)), keep);
    if (now.length) now.forEach((x) => known.has(hashOf(x)) || known.set(hashOf(x), name));
    else if (!op.IsDeleted(f)) known.has(hashOf(f)) || known.set(hashOf(f), name);
  });
  return named(keep(op.Shape()), known, prefix, keep);
}

/* ───────── from sketch to solid ───────── */
function edgeOf(s: Seg, f: Frame, keep: Keep): TopoDS_Edge {
  const C = O();
  if (s.line) return keep(keep(new C.BRepBuilderAPI_MakeEdge(pnt(to3(f, s.a), keep), pnt(to3(f, s.b), keep))).Edge());
  const z = s.sweep >= 0 ? f.z : f.z.clone().negate();
  const circle = keep(new C.gp_Circ(keep(new C.gp_Ax2(pnt(to3(f, s.c), keep), dir(z, keep), dir(f.x, keep))), s.r));
  return keep(keep(s.full ? new C.BRepBuilderAPI_MakeEdge(circle) : new C.BRepBuilderAPI_MakeEdge(circle, pnt(to3(f, s.a), keep), pnt(to3(f, s.b), keep))).Edge());
}
function wireOf(loop: Seg[], f: Frame, keep: Keep): TopoDS_Wire {
  const mk = keep(new (O().BRepBuilderAPI_MakeWire)());
  loop.forEach((s) => mk.Add(edgeOf(s, f, keep)));
  need(mk.IsDone(), 'The outline of this area has a gap.');
  return keep(mk.Wire());
}
function faceOf(r: Region, f: Frame, keep: Keep): TopoDS_Shape {
  const C = O();
  const mk = keep(new C.BRepBuilderAPI_MakeFace(keep(new C.gp_Pln(pnt(f.o, keep), dir(f.z, keep))), wireOf(r.outer, f, keep), true));
  r.holes.forEach((h) => mk.Add(wireOf(h, f, keep)));
  return keep(mk.Face());
}
/** Pushes or turns an area into a solid and names its faces after the sketch lines they come from. */
function sweepArea(r: Region, f: Frame, id: string, make: (face: TopoDS_Shape) => { Shape(): TopoDS_Shape; Generated(s: TopoDS_Shape): Parameters<typeof items>[0] & { delete(): void }; FirstShape?(): TopoDS_Shape; LastShape?(): TopoDS_Shape }, keep: Keep): Body {
  const C = O();
  const face = faceOf(r, f, keep);
  const mk = make(face);
  const known = new Map<number, string>();
  const segs = [...r.outer, ...r.holes.flat()].map((s) => ({ s, mid: to3(f, midOf(s)) }));
  for (const e of each(face, 'EDGE', keep)) {
    const c = keep(new C.BRepAdaptor_Curve(keep(C.TopoDS.Edge(keep(e)))));
    const m = from(keep(c.Value((c.FirstParameter() + c.LastParameter()) / 2)));
    const near = segs.reduce((a, b) => (b.mid.distanceToSquared(m) < a.mid.distanceToSquared(m) ? b : a));
    for (const x of items(keep(mk.Generated(e)), keep)) known.set(hashOf(x), `${id}:s:${near.s.ent}`);
  }
  for (const [end, n] of [[mk.FirstShape?.(), 0], [mk.LastShape?.(), 1]] as const) if (end) known.set(hashOf(keep(end)), `${id}:${n}`);
  return named(positive(keep(mk.Shape()), keep), known, id, keep);
}
function merged(list: Body[], id: string, keep: Keep): Body[] {
  if (list.length < 2) return list;
  return solidsOf(boolean('add', list[0]!, list.slice(1), id, keep), keep);
}

/* ───────── finding things again ───────── */
export function findRef(st: Pick<State, 'parts'>, ref: Ref): { part: Part; face?: FaceInfo; edge?: EdgeInfo } | null {
  const at = v3(ref.at);
  type Hit = { part: Part; i: FaceInfo | EdgeInfo; d: number };
  const look = (parts: Part[], test: (name: string) => boolean) => {
    let best: Hit | null = null;
    for (const part of parts) for (const i of ref.t === 'face' ? topo(part.body).faces : topo(part.body).edges) if (test(i.name)) {
      const d = i.at.distanceTo(at);
      if (!best || d < best.d) best = { part, i, d };
    }
    return best;
  };
  const own = st.parts.filter((p) => p.id === ref.part);
  // its own part first; then any part, as joining may have renamed it; then by place alone
  const hit = look(own, (n) => n === ref.n) ?? look(st.parts, (n) => n === ref.n) ?? ((h: Hit | null) => (h && h.d < 0.05 ? h : null))(look(st.parts, () => true));
  if (!hit) return null;
  return ref.t === 'face' ? { part: hit.part, face: hit.i as FaceInfo } : { part: hit.part, edge: hit.i as EdgeInfo };
}
export function planeFrame(st: State, p: PlaneRef): Frame {
  if (p.k === 'base') return BASE_PLANES[p.n];
  if (p.k === 'plane') {
    const f = st.planes.get(p.id);
    need(f, LOST);
    return f;
  }
  const f = findRef(st, p.ref)?.face;
  need(f, LOST);
  need(f.kind === 'plane', 'That face is not flat.');
  // sketch from the middle of the model, so an edge moving does not move the sketch
  const o = f.frame.z.clone().multiplyScalar(f.at.dot(f.frame.z));
  return { ...f.frame, o };
}
function axisOf(st: State, a: AxisRef | null): { o: THREE.Vector3; d: THREE.Vector3 } {
  need(a, 'Pick a direction or an axis.');
  if (a.k === 'base') return { o: new THREE.Vector3(), d: new THREE.Vector3(a.n === 'x' ? 1 : 0, a.n === 'y' ? 1 : 0, a.n === 'z' ? 1 : 0) };
  if (a.k === 'line') {
    const s = st.sketches.get(a.sk);
    const l = s?.sk.ents.find((e) => e.id === a.id);
    need(s && l?.t === 'line', LOST);
    const p = to3(s.frame, s.sk.pts[l.a]!), q = to3(s.frame, s.sk.pts[l.b]!);
    return { o: p, d: q.sub(p).normalize() };
  }
  const hit = findRef(st, a.ref);
  need(hit, LOST);
  const f = (hit.edge ?? hit.face)!.frame;
  return { o: f.o.clone(), d: f.z.clone() };
}
function areasOf(st: State, list: Area[]): { r: Region; f: Frame }[] {
  need(list.length, 'Pick a closed area of a sketch.');
  return list.map((a) => {
    const s = st.sketches.get(a.sk);
    const r = s && matchRegion(s.areas, a.ents, a.at);
    need(s && r, 'The area it used is no longer closed. Edit the sketch, or pick another area.');
    return { r, f: s.frame };
  });
}

/* ───────── putting a tool to work ───────── */
const touches = (a: Body, b: Body) => boxOf(a).clone().expandByScalar(1e-3).intersectsBox(boxOf(b));
function apply(st: State, id: string, tools: Body[], op: Op, keep: Keep) {
  if (op === 'new') {
    tools.forEach((body, i) => st.parts.push({ id: `${id}.${i + 1}`, body }));
    return;
  }
  if (op === 'add') {
    let extra = 0;
    const hits = st.parts.filter((p) => tools.some((t) => touches(p.body, t)));
    if (hits.length === 1) {
      const p = hits[0]!;
      const all = solidsOf(boolean('add', p.body, tools, id, keep), keep);
      const mine = new Set(p.body.names.values());
      const home = all.find((b) => [...b.names.values()].some((n) => mine.has(n))) ?? all[0]!;
      st.parts = st.parts.map((x) => (x === p ? { id: p.id, body: home } : x));
      all.filter((b) => b !== home).forEach((body) => st.parts.push({ id: `${id}.${++extra}`, body }));
      return;
    }
    // several parts may be hit: only the ones that really touch become one
    for (const t of tools) {
      let now = t;
      let home = '';
      for (const p of [...st.parts]) if (touches(p.body, now)) {
        const r = solidsOf(boolean('add', p.body, [now], id, keep), keep);
        if (r.length !== 1) continue;
        now = r[0]!;
        st.parts = home ? st.parts.filter((x) => x !== p) : st.parts;
        home ||= p.id;
        st.parts = st.parts.map((x) => (x.id === home ? { id: home, body: now } : x));
      }
      if (!home) st.parts.push({ id: `${id}.${++extra}`, body: now });
    }
    return;
  }
  let changed = false;
  st.parts = st.parts.flatMap((p): Part[] => {
    if (!tools.some((t) => touches(p.body, t))) return op === 'int' ? [] : [p];
    const all = solidsOf(boolean(op, p.body, tools, id, keep), keep).sort((a, b) => partVolume(b) - partVolume(a));
    const left = all.reduce((m, b) => m + partVolume(b), 0);
    if (Math.abs(left - partVolume(p.body)) < 1e-6 * partVolume(p.body)) return [p];
    changed = true;
    return all.map((body, i) => ({ id: i ? `${p.id}~${id}.${i}` : p.id, body }));
  });
  need(changed, op === 'cut' ? 'This does not cut into anything. Try the other direction, or more depth.' : 'Nothing is left in common.');
}
/** Longer than anything in the model. */
const reach = (st: State, f: Frame) => {
  const box = new THREE.Box3().expandByPoint(f.o);
  st.parts.forEach((p) => box.union(boxOf(p.body)));
  return box.getSize(new THREE.Vector3()).length() * 2 + 100;
};

function push(st: State, id: string, list: { r: Region; f: Frame }[], t0: number, t1: number, keep: Keep): Body[] {
  const C = O();
  return merged(list.map(({ r, f }) => {
    const g = { ...f, o: f.o.clone().addScaledVector(f.z, t0) };
    const v = f.z.clone().multiplyScalar(t1 - t0);
    return sweepArea(r, g, id, (face) => keep(new C.BRepPrimAPI_MakePrism(face, keep(new C.gp_Vec(v.x, v.y, v.z)))), keep);
  }), id, keep);
}
const disc = (c: V2, r: number, ent: string): Region => ({ ents: [ent], at: c, area: Math.PI * r * r, holes: [], outer: [{ ent, line: false, a: [c[0] + r, c[1]], b: [c[0] + r, c[1]], c, r, a0: 0, sweep: Math.PI * 2, full: true }] });

export function moveBody(b: Body, m: THREE.Matrix4, tag: string, keep: Keep): Body {
  const C = O();
  const t = keep(new C.gp_Trsf());
  const e = m.elements;
  t.SetValues(e[0]!, e[4]!, e[8]!, e[12]!, e[1]!, e[5]!, e[9]!, e[13]!, e[2]!, e[6]!, e[10]!, e[14]!);
  const mk = keep(new C.BRepBuilderAPI_Transform(b.shape, t, true));
  const known = new Map<number, string>();
  eachFace(b.shape, keep, (f) => known.set(hashOf(keep(mk.ModifiedShape(f))), `${b.names.get(hashOf(f)) ?? '?'}${tag}`));
  return named(positive(keep(mk.Shape()), keep), known, tag, keep);
}
/** Makes copies of what earlier features did, moved by each matrix. */
function repeat(st: State, f: { id: string; of: string[] }, moves: THREE.Matrix4[], keep: Keep) {
  need(f.of.length, 'Pick the features to repeat.');
  need(moves.length <= 400, 'That is too many copies.');
  for (const id of f.of) {
    const src = st.tools.get(id);
    need(src, 'Only features that add or remove material can be repeated (not sketches, fillets or shells).');
    const copies = moves.flatMap((m, i) => src.bodies.map((b) => moveBody(b, m, `#${f.id}.${i}`, keep)));
    if (copies.length) apply(st, src.op === 'new' && f.of.length > 1 ? `${f.id}.${id}` : f.id, copies, src.op, keep);
    st.tools.set(f.id, { bodies: [...(st.tools.get(f.id)?.bodies ?? []), ...src.bodies, ...copies], op: src.op });
  }
}

const about = (o: THREE.Vector3, d: THREE.Vector3, ang: number) => new THREE.Matrix4().makeTranslation(o.x, o.y, o.z).multiply(new THREE.Matrix4().makeRotationAxis(d, ang)).multiply(new THREE.Matrix4().makeTranslation(-o.x, -o.y, -o.z));

/** Rounds or bevels edges, part by part. */
function dress(st: State, f: FeatureOf<'fillet'> | FeatureOf<'chamfer'>, size: number, keep: Keep) {
  const C = O();
  need(f.edges.length, 'Pick the edges to work on.');
  need(size > 0, 'The size must be more than 0.');
  const byPart = new Map<string, EdgeInfo[]>();
  for (const r of f.edges) {
    const hit = findRef(st, r);
    need(hit?.edge, LOST);
    byPart.set(hit.part.id, [...(byPart.get(hit.part.id) ?? []), hit.edge]);
  }
  st.parts = st.parts.map((p) => {
    const list = byPart.get(p.id);
    if (!list) return p;
    const mk = f.t === 'fillet' ? keep(new C.BRepFilletAPI_MakeFillet(p.body.shape, C.ChFi3d_FilletShape.ChFi3d_Rational)) : keep(new C.BRepFilletAPI_MakeChamfer(p.body.shape));
    for (const e of new Set(list)) mk.Add(size, e.shape);
    const tight = `There is no room for ${size} mm on these edges. Try a smaller size.`;
    try {
      mk.Build(go(keep));
    } catch {
      throw new Problem(tight);
    }
    need(mk.IsDone(), tight);
    const known = new Map<number, string>();
    list.forEach((e, i) => items(keep(mk.Generated(e.shape)), keep).forEach((x) => known.set(hashOf(x), `${f.id}:e${i}`)));
    eachFace(p.body.shape, keep, (x) => {
      const now = items(keep(mk.Modified(x)), keep);
      for (const y of now.length ? now : mk.IsDeleted(x) ? [] : [x]) known.set(hashOf(y), p.body.names.get(hashOf(x))!);
    });
    const shape = keep(mk.Shape());
    need(keep(new C.BRepCheck_Analyzer(shape, true, false, false)).IsValid(), tight);
    const out = solidsOf(named(shape, known, f.id, keep), keep);
    need(out.length === 1, tight);
    return { id: p.id, body: out[0]! };
  });
}

function run(st: State, f: Feature, keep: Keep) {
  const C = O();
  const V = (x: Num) => num(x, st.vars);
  const cut = (op: Op) => (op !== 'new' && !st.parts.length ? (need(op === 'add', 'There is no part to cut yet.'), 'new' as Op) : op);
  const work = (bodies: Body[], op: Op) => {
    st.tools.set(f.id, { bodies, op });
    apply(st, f.id, bodies, op, keep);
  };
  switch (f.t) {
    case 'sketch': {
      const frame = planeFrame(st, f.plane);
      const sk = structuredClone(f.sk);
      const ok = solve(sk, st.vars);
      st.sketches.set(f.id, { frame, sk, areas: regions(sk) });
      need(ok, 'Its dimensions no longer fit together. Edit the sketch and change one.');
      return;
    }
    case 'plane': {
      const b = planeFrame(st, f.base);
      st.planes.set(f.id, { ...b, o: b.o.clone().addScaledVector(b.z, V(f.d)) });
      return;
    }
    case 'extrude': {
      const list = areasOf(st, f.areas);
      const op = cut(f.op);
      const d = f.end === 'all' ? reach(st, list[0]!.f) : V(f.d);
      need(Math.abs(d) > 1e-4, 'The depth must be more than 0.');
      // cutting goes into the part, joining comes out of it
      const s = (f.dir === 'down' ? -1 : 1) * (op === 'cut' || op === 'int' ? -1 : 1);
      return work(f.dir === 'both' ? push(st, f.id, list, -d / (f.end === 'all' ? 1 : 2), d / (f.end === 'all' ? 1 : 2), keep) : push(st, f.id, list, 0, s * d, keep), op);
    }
    case 'revolve': {
      const list = areasOf(st, f.areas);
      const a = axisOf(st, f.axis);
      const ang = Math.min(360, Math.abs(V(f.ang)));
      need(ang > 0, 'The angle must be more than 0.');
      for (const { r, f: fr } of list) {
        const side = [...r.outer].map((s) => to3(fr, midOf(s)).sub(a.o).cross(a.d).dot(fr.z)).filter((x) => Math.abs(x) > 1e-3);
        need(side.every((x) => x > 0) || side.every((x) => x < 0), 'The axis runs through the area. Move it to one side.');
      }
      const ax = keep(new C.gp_Ax1(pnt(a.o, keep), dir(a.d, keep)));
      return work(merged(list.map(({ r, f: fr }) => sweepArea(r, fr, f.id, (face) => keep(ang >= 360 ? new C.BRepPrimAPI_MakeRevol(face, ax, true) : new C.BRepPrimAPI_MakeRevol(face, ax, (ang * Math.PI) / 180, true)), keep)), f.id, keep), cut(f.op));
    }
    case 'sweep': {
      const list = areasOf(st, f.areas);
      const p = st.sketches.get(f.path);
      need(p, 'Pick a sketch to follow.');
      const { wire, sharp } = pathWire(p, list[0]!, keep);
      if (sharp) {
        // round a sharp corner the two straight runs meet in a mitre
        const pipe = (loop: Seg[], fr: Frame, n: string) => {
          const mk = keep(new C.BRepOffsetAPI_MakePipeShell(wire));
          mk.SetTransitionMode(C.BRepBuilderAPI_TransitionMode.BRepBuilderAPI_RightCorner);
          mk.Add(wireOf(loop, fr, keep), false, false);
          mk.Build(go(keep));
          need(mk.IsDone() && mk.MakeSolid(), 'This area does not fit along the path. Try gentler bends.');
          return named(positive(keep(mk.Shape()), keep), new Map(), n, keep);
        };
        const bodies = list.map(({ r, f: fr }) => {
          const outer = pipe(r.outer, fr, f.id);
          return r.holes.length ? boolean('cut', outer, r.holes.map((x, i) => pipe(x, fr, `${f.id}h${i}`)), f.id, keep) : outer;
        });
        return work(merged(bodies, f.id, keep), cut(f.op));
      }
      return work(merged(list.map(({ r, f: fr }) => sweepArea(r, fr, f.id, (face) => keep(new C.BRepOffsetAPI_MakePipe(wire, face)), keep)), f.id, keep), cut(f.op));
    }
    case 'loft': {
      const list = areasOf(st, f.areas);
      need(list.length > 1, 'Pick two or more areas, on different planes.');
      const mk = keep(new C.BRepOffsetAPI_ThruSections(true, false, 1e-6));
      list.forEach(({ r, f: fr }) => mk.AddWire(wireOf(r.outer, fr, keep)));
      mk.CheckCompatibility(true);
      mk.Build(go(keep));
      need(mk.IsDone(), 'These areas could not be joined. Check that they are on different planes.');
      return work(solidsOf(named(positive(keep(mk.Shape()), keep), new Map(), f.id, keep), keep), cut(f.op));
    }
    case 'hole': {
      const s = st.sketches.get(f.sk);
      need(s && f.pts.length, 'Pick the sketch points to drill at.');
      const d = V(f.d), depth = f.end === 'all' ? reach(st, s.frame) : V(f.depth);
      need(d > 0 && depth > 0, 'The hole needs a size and a depth above 0.');
      const tools = f.pts.flatMap((id) => {
        const c = s.sk.pts[id];
        need(c, LOST);
        const main = push(st, f.id, [{ r: disc(c, d / 2, id), f: s.frame }], 0, -depth, keep);
        if (f.bore === 'none') return main;
        const bd = V(f.bd), bh = V(f.bh);
        need(bd > d && bh > 0, 'The wider part must be wider than the hole, and deeper than 0.');
        if (f.bore === 'flat') return merged([...main, ...push(st, `${f.id}b`, [{ r: disc(c, bd / 2, id), f: s.frame }], 0, -bh, keep)], f.id, keep);
        // a countersink: its sloping outline turned about the hole's axis
        const down = s.frame.z.clone().negate();
        const side: Frame = { o: to3(s.frame, c), x: s.frame.x, z: s.frame.x.clone().cross(down) };
        const outline: V2[] = [[0, 0], [bd / 2, 0], [d / 2, bh], [0, bh]];
        const segs = outline.map((p, i): Seg => ({ ent: `${id}k${i}`, line: true, a: p, b: outline[(i + 1) % 4]!, c: [0, 0], r: 0, a0: 0, sweep: 0, full: false }));
        const ax = keep(new C.gp_Ax1(pnt(side.o, keep), dir(down, keep)));
        const cone = sweepArea({ ents: [], at: [0, 0], area: 1, outer: segs, holes: [] }, side, `${f.id}b`, (face) => keep(new C.BRepPrimAPI_MakeRevol(face, ax, true)), keep);
        return merged([...main, cone], f.id, keep);
      });
      return work(tools, cut('cut'));
    }
    case 'fillet':
    case 'chamfer':
      return dress(st, f, V(f.r), keep);
    case 'shell': {
      need(f.faces.length, 'Pick the faces to leave open.');
      const w = V(f.w);
      need(w > 0, 'The wall must be thicker than 0.');
      const byPart = new Map<string, FaceInfo[]>();
      for (const r of f.faces) {
        const hit = findRef(st, r);
        need(hit?.face, LOST);
        byPart.set(hit.part.id, [...(byPart.get(hit.part.id) ?? []), hit.face]);
      }
      st.parts = st.parts.map((p) => {
        const open = byPart.get(p.id);
        if (!open) return p;
        const list = keep(new C.NCollection_List_TopoDS_Shape());
        open.forEach((x) => list.Append(x.shape));
        const mk = keep(new C.BRepOffsetAPI_MakeThickSolid());
        const thick = 'The walls do not fit. Try a thinner wall.';
        try {
          mk.MakeThickSolidByJoin(p.body.shape, list, -w, 1e-4, C.BRepOffset_Mode.BRepOffset_Skin, false, false, C.GeomAbs_JoinType.GeomAbs_Intersection, false, go(keep));
        } catch {
          throw new Problem(thick);
        }
        need(mk.IsDone(), thick);
        const known = new Map<number, string>();
        eachFace(p.body.shape, keep, (x) => {
          const name = p.body.names.get(hashOf(x))!;
          items(keep(mk.Generated(x)), keep).forEach((y) => known.set(hashOf(y), `${f.id}:in:${name}`));
          const now = items(keep(mk.Modified(x)), keep);
          for (const y of now.length ? now : [x]) known.has(hashOf(y)) || known.set(hashOf(y), name);
        });
        const out = solidsOf(named(positive(keep(mk.Shape()), keep), known, f.id, keep), keep);
        need(out.length === 1 && partVolume(out[0]!) < partVolume(p.body) - 1e-6, thick);
        return { id: p.id, body: out[0]! };
      });
      return;
    }
    case 'linear': {
      const a = axisOf(st, f.axis), n = Math.round(V(f.n)), d = V(f.d);
      const two = f.axis2 ? axisOf(st, f.axis2) : null;
      const m = two ? Math.round(V(f.n2)) : 1, d2 = two ? V(f.d2) : 0;
      need(n >= 1 && m >= 1 && n * m > 1, 'Make at least 2.');
      const moves: THREE.Matrix4[] = [];
      for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) if (i || j) {
        const v = a.d.clone().multiplyScalar(d * i).addScaledVector(two?.d ?? a.d, d2 * j);
        moves.push(new THREE.Matrix4().makeTranslation(v.x, v.y, v.z));
      }
      return repeat(st, f, moves, keep);
    }
    case 'circular': {
      const a = axisOf(st, f.axis), n = Math.round(V(f.n)), ang = V(f.ang);
      need(n >= 2, 'Make at least 2.');
      // all the way round: evenly spaced; part of a turn: the last copy stands at the end of it
      const step = ((Math.abs(ang) >= 359.99 ? ang / n : ang / (n - 1)) * Math.PI) / 180;
      return repeat(st, f, Array.from({ length: n - 1 }, (_, i) => about(a.o, a.d, step * (i + 1))), keep);
    }
    case 'mirror': {
      need(f.plane, 'Pick the plane to mirror in.');
      const p = planeFrame(st, f.plane);
      const z = p.z, k = 2 * p.o.dot(z);
      const m = new THREE.Matrix4().set(1 - 2 * z.x * z.x, -2 * z.x * z.y, -2 * z.x * z.z, k * z.x, -2 * z.x * z.y, 1 - 2 * z.y * z.y, -2 * z.y * z.z, k * z.y, -2 * z.x * z.z, -2 * z.y * z.z, 1 - 2 * z.z * z.z, k * z.z, 0, 0, 0, 1);
      return repeat(st, f, [m], keep);
    }
    case 'combine': {
      const list = f.parts.map((id) => st.parts.find((p) => p.id === id));
      need(list.length > 1, 'Pick two or more parts.');
      need(list.every((p) => p), 'One of its parts is gone. Edit it and pick again.');
      const [a, ...rest] = list as Part[];
      const out = solidsOf(boolean(f.op === 'new' ? 'add' : f.op, a!.body, rest.map((p) => p.body), f.id, keep), keep).sort((x, y) => partVolume(y) - partVolume(x));
      need(out.length, 'Nothing would be left.');
      const gone = f.op === 'cut' && f.keep ? [] : rest;
      st.parts = st.parts.filter((p) => !gone.includes(p)).flatMap((p) => (p === a ? out.map((body, i) => ({ id: i ? `${p.id}~${f.id}.${i}` : p.id, body })) : [p]));
      return;
    }
  }
}

/** The lines of a sketch, end to end, starting from the end nearest the area that follows them. */
function pathWire(p: SketchState, start: { r: Region; f: Frame }, keep: Keep): { wire: TopoDS_Wire; sharp: boolean } {
  const at = to3(start.f, start.r.at);
  let left = p.sk.ents.filter((e): e is Extract<typeof e, { t: 'line' | 'arc' }> => !e.aux && e.t !== 'circle').map((e): Seg => {
    const a = p.sk.pts[e.a]!, b = p.sk.pts[e.b]!;
    if (e.t === 'line') return { ent: e.id, line: true, a, b, c: [0, 0], r: 0, a0: 0, sweep: 0, full: false };
    const c = p.sk.pts[e.c]!, a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
    const s = (Math.atan2(b[1] - c[1], b[0] - c[0]) - a0 + Math.PI * 4) % (Math.PI * 2);
    return { ent: e.id, line: false, a, b, c, r: Math.hypot(a[0] - c[0], a[1] - c[1]), a0, sweep: s || Math.PI * 2, full: false };
  });
  const same = (x: V2, y: V2) => Math.hypot(x[0] - y[0], x[1] - y[1]) < 2e-3;
  const back = (s: Seg): Seg => ({ ...s, a: s.b, b: s.a, a0: s.a0 + s.sweep, sweep: -s.sweep });
  const ends = left.flatMap((s) => [s, back(s)]).filter((s) => left.filter((o) => same(o.a, s.a) || same(o.b, s.a)).length === 1);
  need(ends.length === 2, 'The path must be one open line, without branches.');
  const chain = [ends.sort((x, y) => to3(p.frame, x.a).distanceTo(at) - to3(p.frame, y.a).distanceTo(at))[0]!];
  left = left.filter((s) => s.ent !== chain[0]!.ent);
  while (left.length) {
    const tip = chain[chain.length - 1]!.b;
    const next = left.find((s) => same(s.a, tip) || same(s.b, tip));
    need(next, 'The path must be one open line, without gaps.');
    chain.push(same(next.a, tip) ? next : back(next));
    left = left.filter((s) => s !== next);
  }
  const heading = (s: Seg, end: boolean) => (s.line ? Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]) : s.a0 + (end ? s.sweep : 0) + (Math.sign(s.sweep) * Math.PI) / 2);
  const sharp = chain.some((s, i) => i > 0 && Math.cos(heading(s, false) - heading(chain[i - 1]!, true)) < 0.9998);
  return { wire: wireOf(chain, p.frame, keep), sharp };
}

/* ───────── replaying, with a memory ───────── */
const LIMIT = 90;
const cache = new Map<string, State>();
const bodiesIn = (s: State) => [...s.parts.map((p) => p.body), ...[...s.tools.values()].flatMap((t) => t.bodies)];
function trim() {
  if (cache.size <= LIMIT) return;
  const old = [...cache.keys()].slice(0, cache.size - LIMIT + 20).map((k) => {
    const s = cache.get(k)!;
    cache.delete(k);
    return s;
  });
  const used = new Set([...cache.values()].flatMap(bodiesIn));
  for (const b of new Set(old.flatMap(bodiesIn))) if (!used.has(b)) {
    b.topo?.faces.forEach((f) => f.shape.delete());
    b.topo?.edges.forEach((e) => e.shape.delete());
    b.topo = undefined;
    b.shape.delete();
  }
}

/** The model after its first `count` features (all of them when left out). */
export function evaluate(doc: Pick<CadDoc, 'vars' | 'features'>, count = doc.features.length): State {
  const vars = varsOf(doc);
  let st: State = { parts: [], tools: new Map(), planes: new Map(), sketches: new Map(), errs: new Map(), vars };
  let key = JSON.stringify(vars);
  for (const f of doc.features.slice(0, count)) {
    if (f.off) continue;
    const { name: _, ...rest } = f;
    key += JSON.stringify(rest);
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key); // last used goes to the end
      cache.set(key, hit);
      st = hit;
      continue;
    }
    const next: State = { parts: [...st.parts], tools: new Map(st.tools), planes: new Map(st.planes), sketches: new Map(st.sketches), errs: new Map(st.errs), vars };
    try {
      // shapes in the new state must outlive this scope: they are copied out of it
      scoped((keep) => {
        run(next, f, keep);
        const own = new Map<Body, Body>();
        const old = new Set(bodiesIn(st));
        const copy = (b: Body): Body => {
          if (old.has(b)) return b;
          if (!own.has(b)) own.set(b, { shape: b.shape.Moved(keep(new (O().TopLoc_Location)())), names: b.names });
          return own.get(b)!;
        };
        next.parts = next.parts.map((p) => ({ id: p.id, body: copy(p.body) }));
        for (const [id, t] of next.tools) next.tools.set(id, { op: t.op, bodies: t.bodies.map(copy) });
      });
      st = next;
    } catch (err) {
      if (!(err instanceof Problem) && !/OpenCascade could not/.test(String(err))) {
        const plain = err instanceof Error && /size|variable|bracket/.test(err.message);
        if (!plain) console.warn('CAD feature failed', f.t, err);
        next.errs.set(f.id, plain ? err.message : 'This could not be built. Try other sizes or picks.');
      } else next.errs.set(f.id, err instanceof Problem ? err.message : 'This could not be built. Try other sizes or picks.');
      // keep what was there before; a sketch that no longer solves is still shown
      st = { ...st, errs: next.errs, sketches: next.sketches };
    }
    cache.set(key, st);
  }
  trim();
  return st;
}

/* ───────── parts as shapes, for the rest of the app ───────── */
const docs = new Map<string, CadDoc>();
/** A CAD part as a solid, for grouping, printing and STEP. `placed` maps the unit box to the world. */
export function cadSolid(cad: { doc: string; part: string; box: number[] }, placed: THREE.Matrix4, keep: Keep): TopoDS_Shape {
  let doc = docs.get(cad.doc);
  if (!doc) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(cad.doc);
    } catch { /* not a document */ }
    doc = readCad(raw) ?? emptyCad();
    if (docs.size > 20) docs.clear();
    docs.set(cad.doc, doc);
  }
  const part = evaluate(doc).parts.find((p) => p.id === cad.part);
  if (!part) throw new Error('This CAD part could not be rebuilt.');
  const [x0, y0, z0, x1, y1, z1] = cad.box as [number, number, number, number, number, number];
  const unit = new THREE.Matrix4().makeTranslation((x0 + x1) / 2, y0, (z0 + z1) / 2).multiply(new THREE.Matrix4().makeScale(Math.max(1e-6, x1 - x0), Math.max(1e-6, y1 - y0), Math.max(1e-6, z1 - z0)));
  const m = placed.clone().multiply(unit.invert());
  if (m.elements.every((v, i) => Math.abs(v - (i % 5 ? 0 : 1)) < 1e-6)) return part.body.shape;
  // sizes are stored rounded, so clean the matrix: one scale for all directions
  const t = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  m.decompose(t, q, s);
  const k = Math.cbrt(Math.abs(s.x * s.y * s.z));
  const clean = new THREE.Matrix4().compose(t, q, new THREE.Vector3(Math.sign(s.x) * (Math.abs(k - 1) < 0.002 ? 1 : k), Math.abs(k - 1) < 0.002 ? 1 : k, Math.abs(k - 1) < 0.002 ? 1 : k));
  return moveBody(part.body, clean, '', keep).shape;
}
export const boxArray = (b: Body): number[] => {
  const x = boxOf(b);
  return [...x.min.toArray(), ...x.max.toArray()];
};
export type { V3 };
