/**
 * SANDBOX's solid geometry, on OpenCascade (OCCT, LGPL 2.1, through replicad-opencascadejs).
 *
 * It takes the place of src/shapes/csg-manifold.ts: scripts/build-sandbox.mjs points the shared editor
 * and exporter at this file, so the exported names match that file. BOARDEMY itself still uses Manifold.
 *
 * Every shape is an exact solid (true cylinders, spheres and flat faces, not triangles). The transform
 * of each shape is folded into its construction: outlines are moved point by point and extruded, and
 * stretched balls and rings are NURBS surfaces with moved control points. Triangles are made only at the
 * end, for the screen and for STL / 3MF. STEP files keep the exact solids.
 */
import initOcc from 'replicad-opencascadejs';
import type { OpenCascadeInstance, TopoDS_Shape } from 'replicad-opencascadejs';
import * as THREE from 'three';
import { cadSolid } from '../cad/kernel';
import { getFont, textOf, worldMatrix, type BakeResult } from '../../shapes/geometry';
import type { Shape, Vec3 } from '../../shapes/types';

let oc: OpenCascadeInstance | null = null;
let loading: Promise<OpenCascadeInstance> | null = null;

/** Start OpenCascade once, from the bytes of its .wasm file. */
export function initOccEngine(wasm: () => Promise<Uint8Array>): Promise<OpenCascadeInstance> {
  if (oc) return Promise.resolve(oc);
  loading ??= (async () => {
    const bytes = (await wasm()) as Uint8Array<ArrayBuffer>;
    // the loader would wait for ever if the WebAssembly could not start: fail instead
    let fail: (err: unknown) => void = () => {};
    const failed = new Promise<never>((_, reject) => (fail = reject));
    const instantiateWasm = (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => {
      WebAssembly.instantiate(bytes, imports).then((r) => done(r.instance), fail);
    };
    oc = await Promise.race([initOcc({ instantiateWasm, print: () => {}, printErr: () => {} } as never), failed]);
    return oc;
  })().catch((err) => {
    loading = null; // allow a retry
    throw err;
  });
  return loading;
}
export function O(): OpenCascadeInstance {
  if (!oc) throw new Error('Call initOccEngine() first.');
  return oc;
}

/* ───────── memory: OpenCascade objects live outside JavaScript and must be deleted ───────── */
export type Del = { delete(): void };
export type Keep = <T extends Del>(x: T) => T;
/** Runs `fn`, then deletes everything it passed through `keep`. */
export function scoped<R>(fn: (keep: Keep) => R): R {
  const pool: Del[] = [];
  try {
    return fn((x) => (pool.push(x), x));
  } catch (err) {
    // OpenCascade throws C++ exceptions, which arrive as odd objects or numbers
    throw err instanceof Error && err.message ? err : new Error('OpenCascade could not build this shape');
  } finally {
    for (let i = pool.length - 1; i >= 0; i--) {
      try {
        pool[i]!.delete();
      } catch {
        /* already gone */
      }
    }
  }
}

/* ───────── one shape kind as an exact solid ───────── */
const clampInt = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
type P2 = [number, number];
interface Outline { outer: P2[]; holes: P2[][] }

/** Drop repeated points (and a last point equal to the first). */
function tidy(pts: P2[]): P2[] {
  const out: P2[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-5) out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0]![0] - out[out.length - 1]![0], out[0]![1] - out[out.length - 1]![1]) <= 1e-5) out.pop();
  return out;
}
const area = (p: P2[]) => p.reduce((s, a, i) => s + a[0] * p[(i + 1) % p.length]![1] - p[(i + 1) % p.length]![0] * a[1], 0) / 2;

/** Fit outlines into the unit square centred on x, from 0 to 1 (or centred) in y, as the screen geometry does. */
function fitOutlines(list: Outline[], centreY: boolean): Outline[] {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const o of list) for (const [x, y] of o.outer) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const w = Math.max(1e-6, x1 - x0), h = Math.max(1e-6, y1 - y0);
  const f = ([x, y]: P2): P2 => [(x - (x0 + x1) / 2) / w, (y - y0) / h - (centreY ? 0.5 : 0)];
  const wind = (p: P2[], ccw: boolean) => (area(p) > 0 === ccw ? p : [...p].reverse());
  return list.map((o) => ({ outer: wind(tidy(o.outer).map(f), true), holes: o.holes.map((h2) => wind(tidy(h2).map(f), false)).filter((h2) => h2.length > 2) }));
}
function fromThree(shapes: THREE.Shape[], segments: number): Outline[] {
  return shapes.map((s) => {
    const { shape, holes } = s.extractPoints(segments);
    return { outer: shape.map((p): P2 => [p.x, p.y]), holes: holes.map((h) => h.map((p): P2 => [p.x, p.y])) };
  });
}
const polygon = (n: number): P2[] => Array.from({ length: n }, (_, i): P2 => [Math.sin((i / n) * Math.PI * 2) / 2, -Math.cos((i / n) * Math.PI * 2) / 2]);

/** The outlines of a flat-sided kind; `standing` ones are drawn upright and run front to back. */
function outlinesOf(s: Shape): { list: Outline[]; standing: boolean } | null {
  const p = s.params;
  const flat = (outer: P2[]) => [{ outer, holes: [] }];
  switch (s.kind) {
    case 'box':
      return { list: flat([[0, 0], [1, 0], [1, 1], [0, 1]]), standing: false };
    case 'roof':
      return { list: flat([[0, 0], [1, 0], [0.5, 1]]), standing: true };
    case 'wedge':
      return { list: flat([[0, 0], [1, 0], [0, 1]]), standing: true };
    case 'cylinder':
      return { list: flat(polygon(clampInt(p.sides ?? 32, 3, 64))), standing: false };
    case 'star': {
      const n = clampInt(p.points ?? 5, 3, 12);
      return {
        list: flat(Array.from({ length: n * 2 }, (_, i): P2 => {
          const r = i % 2 === 0 ? 0.5 : 0.225;
          const a = Math.PI / 2 + (i / (n * 2)) * Math.PI * 2;
          return [Math.cos(a) * r, Math.sin(a) * r];
        })),
        standing: false,
      };
    }
    case 'heart': {
      const sh = new THREE.Shape();
      sh.moveTo(5, 5);
      sh.bezierCurveTo(5, 5, 4, 0, 0, 0);
      sh.bezierCurveTo(-6, 0, -6, 7, -6, 7);
      sh.bezierCurveTo(-6, 11, -3, 15.4, 5, 19);
      sh.bezierCurveTo(12, 15.4, 16, 11, 16, 7);
      sh.bezierCurveTo(16, 7, 16, 0, 10, 0);
      sh.bezierCurveTo(7, 0, 5, 5, 5, 5);
      return { list: fromThree([sh], 14), standing: false };
    }
    case 'text':
      return { list: fromThree(getFont().generateShapes(textOf(p.text), 1), 6), standing: false };
    default:
      return null;
  }
}

/** True when a unit circle in the XZ plane stays a circle, square to its axis, after `m`. */
function keepsCircles(m: THREE.Matrix4): boolean {
  const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
  m.extractBasis(x, y, z);
  const e = 1e-4;
  const lx = x.length(), ly = y.length(), lz = z.length();
  return Math.abs(lx - lz) < e * lx && Math.abs(x.dot(z)) < e * lx * lz && Math.abs(x.dot(y)) < e * lx * ly && Math.abs(z.dot(y)) < e * lz * ly;
}

function kindSolid(s: Shape, m: THREE.Matrix4, keep: Keep): TopoDS_Shape {
  const C = O();
  const v3 = new THREE.Vector3();
  const pnt = (x: number, y: number, z: number) => {
    v3.set(x, y, z).applyMatrix4(m);
    return keep(new C.gp_Pnt(v3.x, v3.y, v3.z));
  };
  const vec = (x: number, y: number, z: number) => {
    v3.set(x, y, z).transformDirection(m); // direction only: normalised
    return v3.clone();
  };
  const wire = (pts: ReturnType<typeof pnt>[]) => {
    const mk = keep(new C.BRepBuilderAPI_MakeWire());
    pts.forEach((p, i) => mk.Add(keep(keep(new C.BRepBuilderAPI_MakeEdge(p, pts[(i + 1) % pts.length]!)).Edge())));
    return keep(mk.Wire());
  };
  const p = s.params;

  const round = keepsCircles(m);
  const sides = clampInt(p.sides ?? 32, 3, 64);
  /** Circle of unit radius r at unit height y, as an exact edge → face, extruded up to y + h. */
  const disc = (r: number, y: number, h: number) => {
    const c = v3.set(0, y, 0).applyMatrix4(m).clone();
    const up = vec(0, 1, 0);
    const xs = new THREE.Vector3().setFromMatrixColumn(m, 0).length();
    const ys = new THREE.Vector3().setFromMatrixColumn(m, 1).length();
    const ax = keep(new C.gp_Ax2(keep(new C.gp_Pnt(c.x, c.y, c.z)), keep(new C.gp_Dir(up.x, up.y, up.z))));
    return keep(keep(new C.BRepPrimAPI_MakeCylinder(ax, r * xs, h * ys)).Shape());
  };
  const minus = (a: TopoDS_Shape, b: TopoDS_Shape) => keep(keep(new C.BRepAlgoAPI_Cut(a, b)).Shape());
  /** A closed one-face surface (ball, ring) with its control points moved by `m`: exact for any stretch. */
  const moved = (unit: TopoDS_Shape, pre: THREE.Matrix4) => {
    const ex = keep(new C.TopExp_Explorer(unit, C.TopAbs_ShapeEnum.TopAbs_FACE, C.TopAbs_ShapeEnum.TopAbs_SHAPE));
    const srf = keep(C.GeomConvert.SurfaceToBSplineSurface(keep(C.BRep_Tool.Surface(keep(C.TopoDS.Face(keep(ex.Current())))))));
    const full = m.clone().multiply(pre);
    for (let i = 1; i <= srf.NbUPoles(); i++) for (let j = 1; j <= srf.NbVPoles(); j++) {
      const q = keep(srf.Pole(i, j));
      v3.set(q.X(), q.Y(), q.Z()).applyMatrix4(full);
      srf.SetPole(i, j, keep(new C.gp_Pnt(v3.x, v3.y, v3.z)));
    }
    const face = keep(keep(new C.BRepBuilderAPI_MakeFace(srf as never, 1e-6)).Face());
    const sew = keep(new C.BRepBuilderAPI_Sewing(1e-5, true, true, true, false));
    sew.Add(face);
    sew.Perform(keep(new C.Message_ProgressRange()));
    let sh = keep(sew.SewedShape());
    if (sh.ShapeType() === C.TopAbs_ShapeEnum.TopAbs_FACE) {
      const b = keep(new C.TopoDS_Builder());
      const shell = keep(new C.TopoDS_Shell());
      b.MakeShell(shell);
      b.Add(shell, sh);
      shell.Closed(true);
      sh = shell;
    }
    return keep(keep(new C.BRepBuilderAPI_MakeSolid(keep(C.TopoDS.Shell(sh)))).Solid());
  };

  let out: TopoDS_Shape;
  if (s.kind === 'sphere' || s.kind === 'halfsphere') {
    const ball = keep(keep(new C.BRepPrimAPI_MakeSphere(0.5)).Shape());
    // a dome is the top half of a ball: twice as tall, cut at the floor
    const pre = s.kind === 'sphere' ? new THREE.Matrix4().makeTranslation(0, 0.5, 0) : new THREE.Matrix4().makeScale(1, 2, 1);
    out = moved(ball, pre);
    if (s.kind === 'halfsphere') {
      const base = [pnt(-0.6, -1.2, -0.6), pnt(0.6, -1.2, -0.6), pnt(0.6, -1.2, 0.6), pnt(-0.6, -1.2, 0.6)];
      const up = new THREE.Vector3().setFromMatrixColumn(m, 1).multiplyScalar(1.2);
      const f = keep(keep(new C.BRepBuilderAPI_MakeFace(wire(base), true)).Face());
      out = minus(positive(out, keep), positive(keep(keep(new C.BRepPrimAPI_MakePrism(f, keep(new C.gp_Vec(up.x, up.y, up.z)))).Shape()), keep));
    }
  } else if (s.kind === 'torus') {
    const t = Math.min(0.6, Math.max(0.08, p.thickness ?? 0.25));
    const ring = keep(keep(new C.BRepPrimAPI_MakeTorus(0.5 - t / 2, t / 2)).Shape()); // about Z, height t
    const pre = new THREE.Matrix4().makeTranslation(0, 0.5, 0).multiply(new THREE.Matrix4().makeScale(1, 1 / t, 1)).multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
    out = moved(ring, pre);
  } else if (s.kind === 'tube') {
    const ri = 0.5 * (1 - Math.min(0.9, Math.max(0.05, p.wall ?? 0.3)));
    if (round) out = minus(disc(0.5, 0, 1), disc(ri, 0, 1));
    else {
      const loop = (r: number) => polygon(40).map(([x, y]): P2 => [x * 2 * r, y * 2 * r]);
      out = prism([{ outer: loop(0.5), holes: [loop(ri).reverse()] }], false);
    }
  } else if (s.kind === 'cone' || s.kind === 'pyramid') {
    if (s.kind === 'cone' && round && sides >= 32) {
      const f = keep(keep(new C.BRepBuilderAPI_MakeFace(wire([pnt(0, 0, 0), pnt(0.5, 0, 0), pnt(0, 1, 0)]), true)).Face());
      const c = v3.set(0, 0, 0).applyMatrix4(m).clone();
      const up = vec(0, 1, 0);
      const ax = keep(new C.gp_Ax1(keep(new C.gp_Pnt(c.x, c.y, c.z)), keep(new C.gp_Dir(up.x, up.y, up.z))));
      out = keep(keep(new C.BRepPrimAPI_MakeRevol(f, ax)).Shape());
    } else {
      const base: P2[] = s.kind === 'pyramid' ? [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] : fitOutlines([{ outer: polygon(sides), holes: [] }], true)[0]!.outer;
      // fitting a polygon with an odd number of sides shifts it a little; the point shifts with it
      const ys = s.kind === 'cone' ? polygon(sides).map(([, y]) => y) : [-0.5, 0.5];
      const lo = Math.min(...ys), hi = Math.max(...ys);
      const mk = keep(new C.BRepOffsetAPI_ThruSections(true, true, 1e-6));
      mk.AddWire(wire(base.map(([x, y]) => pnt(x, 0, -y))));
      mk.AddVertex(keep(keep(new C.BRepBuilderAPI_MakeVertex(pnt(0, 1, (lo + hi) / 2 / (hi - lo)))).Vertex()));
      mk.Build(keep(new C.Message_ProgressRange()));
      out = keep(mk.Shape());
    }
  } else if (s.kind === 'cylinder' && round && sides >= 32) {
    out = disc(0.5, 0, 1);
  } else {
    const o = outlinesOf(s) ?? outlinesOf({ ...s, kind: 'box' })!;
    out = prism(fitOutlines(o.list, !o.standing), o.standing);
  }
  return positive(out, keep);

  /** Flat outlines extruded along the (moved) third axis. Several outlines (letters) become one compound. */
  function prism(list: Outline[], standing: boolean): TopoDS_Shape {
    // lying outlines: x → x, y → −z, extruded up. Standing outlines: x → x, y → y, extruded along z.
    const at = ([x, y]: P2) => (standing ? pnt(x, y, -0.5) : pnt(x, 0, -y));
    const a = v3.set(0, 0, 0).applyMatrix4(m).clone();
    const d = v3.set(0, standing ? 0 : 1, standing ? 1 : 0).applyMatrix4(m).clone().sub(a);
    const dir = keep(new C.gp_Vec(d.x, d.y, d.z));
    const solids = list.filter((o) => o.outer.length > 2).map((o) => {
      const mk = keep(new C.BRepBuilderAPI_MakeFace(wire(o.outer.map(at)), true));
      for (const h of o.holes) mk.Add(wire(h.map(at)));
      return positive(keep(keep(new C.BRepPrimAPI_MakePrism(keep(mk.Face()), dir)).Shape()), keep);
    });
    if (solids.length === 1) return solids[0]!;
    const b = keep(new C.TopoDS_Builder());
    const comp = keep(new C.TopoDS_Compound());
    b.MakeCompound(comp);
    solids.forEach((x) => b.Add(comp, x));
    return comp;
  }
}

export function volumeOf(s: TopoDS_Shape): number {
  return scoped((keep) => {
    const g = keep(new (O().GProp_GProps)());
    O().BRepGProp.VolumeProperties(s, g, false, false, false);
    return g.Mass();
  });
}
/** Turn a solid the right way round (a mirrored outline comes out inside-out). */
export function positive(s: TopoDS_Shape, keep: Keep): TopoDS_Shape {
  return volumeOf(s) < 0 ? keep(s.Reversed()) : s;
}

/** The flip of a shape, as a mirror inside the unit box (y mirrors about 0.5). */
function flipMatrix(f: Shape['flip']): THREE.Matrix4 {
  return new THREE.Matrix4()
    .makeTranslation(0, 0.5, 0)
    .multiply(new THREE.Matrix4().makeScale(f.x ? -1 : 1, f.y ? -1 : 1, f.z ? -1 : 1))
    .multiply(new THREE.Matrix4().makeTranslation(0, -0.5, 0));
}

/* ───────── joining and cutting, with a colour for every face ───────── */
interface Solid { shape: TopoDS_Shape; colour: Map<number, string>; hole: boolean }
const HASH = 2147483647;
export const hashOf = (s: TopoDS_Shape) => O().ReplicadShapeHasher.HashCode(s, HASH);

export function eachFace(s: TopoDS_Shape, keep: Keep, fn: (f: TopoDS_Shape) => void) {
  const C = O();
  const ex = keep(new C.TopExp_Explorer(s, C.TopAbs_ShapeEnum.TopAbs_FACE, C.TopAbs_ShapeEnum.TopAbs_SHAPE));
  for (; ex.More(); ex.Next()) fn(keep(ex.Current()));
}
export function items(list: { Size?(): number; First(): TopoDS_Shape; RemoveFirst(): void; IsEmpty?(): boolean }, keep: Keep): TopoDS_Shape[] {
  const out: TopoDS_Shape[] = [];
  const C = O();
  const none = keep(new C.TopLoc_Location());
  const copy = keep(new C.NCollection_List_TopoDS_Shape(list as never)) as unknown as { Size(): number; First(): TopoDS_Shape; RemoveFirst(): void };
  while (copy.Size() > 0) {
    out.push(keep(copy.First().Moved(none)));
    copy.RemoveFirst();
  }
  return out;
}

/** `first` joined with (or cut by) all of `rest`, in one go. `cutColour`: colour for faces a hole leaves. */
function boolean(kind: 'fuse' | 'cut', first: Solid, rest: Solid[], keep: Keep, cutColour?: string): Solid {
  if (!rest.length) return first;
  const C = O();
  const op = keep(kind === 'fuse' ? new C.BRepAlgoAPI_Fuse() : new C.BRepAlgoAPI_Cut());
  const args = keep(new C.NCollection_List_TopoDS_Shape());
  const tools = keep(new C.NCollection_List_TopoDS_Shape());
  args.Append(first.shape);
  rest.forEach((r) => tools.Append(r.shape));
  op.SetArguments(args);
  op.SetTools(tools);
  op.SetNonDestructive(true);
  op.SetCheckInverted(false); // every input is already the right way round
  op.SetFuzzyValue(1e-5); // faces that touch count as touching
  op.Build(keep(new C.Message_ProgressRange()));
  if (!op.IsDone()) throw new Error('OpenCascade could not join these shapes');
  const colour = new Map<number, string>();
  for (const src of [first, ...rest]) {
    eachFace(src.shape, keep, (f) => {
      const c = src !== first && cutColour ? cutColour : (src.colour.get(hashOf(f)) ?? '');
      const mod = items(keep(op.Modified(f)), keep);
      if (mod.length) mod.forEach((x) => colour.has(hashOf(x)) || colour.set(hashOf(x), c));
      else if (!op.IsDeleted(f)) colour.set(hashOf(f), c);
    });
  }
  return { shape: keep(op.Shape()), colour, hole: first.hole };
}

function painted(shape: TopoDS_Shape, c: string, hole: boolean, keep: Keep): Solid {
  const colour = new Map<number, string>();
  eachFace(shape, keep, (f) => colour.set(hashOf(f), c));
  return { shape, colour, hole };
}

/** A shape as a solid after `outer` (world mm). Groups are rebuilt from their children, moved with them. */
function solidOf(s: Shape, outer: THREE.Matrix4, keep: Keep): Solid {
  const plain = sharpSolid(s, outer, keep);
  return s.round ? rounded(plain, Math.min(s.round, Math.min(s.size.x, s.size.y, s.size.z) * 0.45), keep) : plain;
}

/** Round every edge by `r` mm. Tries a smaller radius when the shape has no room for the one asked for. */
function rounded(s: Solid, r: number, keep: Keep): Solid {
  const C = O();
  for (const radius of [r, r * 0.6, r * 0.3]) {
    try {
      const mk = keep(new C.BRepFilletAPI_MakeFillet(s.shape, C.ChFi3d_FilletShape.ChFi3d_Rational));
      const ex = keep(new C.TopExp_Explorer(s.shape, C.TopAbs_ShapeEnum.TopAbs_EDGE, C.TopAbs_ShapeEnum.TopAbs_SHAPE));
      const seen = new Set<number>();
      for (; ex.More(); ex.Next()) {
        const e = keep(ex.Current());
        const id = hashOf(e);
        if (seen.has(id)) continue; // each edge belongs to two faces
        seen.add(id);
        mk.Add(radius, keep(C.TopoDS.Edge(e)));
      }
      mk.Build(keep(new C.Message_ProgressRange()));
      if (!mk.IsDone()) continue;
      const shape = keep(mk.Shape());
      if (volumeOf(shape) <= 0 || !keep(new C.BRepCheck_Analyzer(shape, true, false, false)).IsValid()) continue;
      return painted(shape, [...s.colour.values()][0] ?? '#e8453c', s.hole, keep);
    } catch {
      /* no room for this radius: try a smaller one */
    }
  }
  throw new Error('These edges are too tight to round. Try a smaller number.');
}

function sharpSolid(s: Shape, outer: THREE.Matrix4, keep: Keep): Solid {
  const placed = outer.clone().multiply(worldMatrix(s)).multiply(flipMatrix(s.flip));
  if (s.kind === 'group' && s.children?.length && s.base) {
    const b = s.base;
    const e = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z].map((v) => Math.max(v, 1e-6));
    const box = new THREE.Matrix4()
      .makeTranslation((b.min.x + b.max.x) / 2, b.min.y, (b.min.z + b.max.z) / 2)
      .multiply(new THREE.Matrix4().makeScale(e[0]!, e[1]!, e[2]!));
    const inner = combine(s.children, placed.multiply(box.invert()), keep);
    return s.multicolor && !s.hole ? { ...inner, hole: false } : painted(inner.shape, s.color, s.hole, keep);
  }
  // a part from the CAD workspace: replayed from its features, then moved like any other shape
  if (s.cad) return painted(cadSolid(s.cad, placed, keep), s.color, s.hole, keep);
  return painted(kindSolid(s, placed, keep), s.color, s.hole, keep);
}

/** Union of the solids minus the holes (or the union of the holes when there are no solids). */
function combine(children: Shape[], outer: THREE.Matrix4, keep: Keep): Solid {
  const solids = children.filter((c) => !c.hole);
  const holes = children.filter((c) => c.hole);
  const parts = (solids.length ? solids : holes).map((c) => solidOf(c, outer, keep));
  const body = boolean('fuse', parts[0]!, parts.slice(1), keep);
  if (!solids.length || !holes.length) return body;
  return boolean('cut', body, holes.map((c) => solidOf(c, outer, keep)), keep, solids[0]!.color);
}

/* ───────── triangles ───────── */
interface Tris { pos: Float32Array; colour: string[] }
function triangles(s: Solid, fallback: string): Tris {
  return scoped((keep) => {
    const C = O();
    let faces = 0;
    eachFace(s.shape, keep, () => faces++);
    if (!faces) return { pos: new Float32Array(0), colour: [] }; // a hole cut everything away
    const box = keep(new C.Bnd_Box());
    C.BRepBndLib.Add(s.shape, box, false);
    const lo = keep(box.CornerMin()), hi = keep(box.CornerMax());
    const size = Math.max(hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z());
    // fine enough to look round, coarse enough to stay quick: 0.03 to 0.2 mm off the true surface
    const d = keep(C.ReplicadMeshExtractor.extract(s.shape, Math.min(0.2, Math.max(0.03, size / 500)), 0.25, true));
    // the heap can grow (and move) while meshing, so look at it only now
    const heap = (C as unknown as { wasmMemory: WebAssembly.Memory }).wasmMemory.buffer;
    const v = new Float32Array(heap, d.getVerticesPtr(), d.getVerticesSize()).slice();
    const t = new Uint32Array(heap, d.getTrianglesPtr(), d.getTrianglesSize()).slice();
    const g = new Int32Array(heap, d.getFaceGroupsPtr(), d.getFaceGroupsSize()).slice();
    const n = t.length / 3;
    const pos = new Float32Array(n * 9);
    for (let i = 0; i < t.length; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = v[t[i]! * 3 + k]!;
    const colour = new Array<string>(n).fill(fallback);
    // face groups: [first index, index count, face hash] for every face
    for (let i = 0; i + 2 < g.length; i += 3) {
      const c = s.colour.get(g[i + 2]!);
      if (c) for (let k = g[i]! / 3; k < (g[i]! + g[i + 1]!) / 3; k++) colour[k] = c;
    }
    return { pos, colour };
  });
}

const toV3 = (v: THREE.Vector3): Vec3 => ({ x: v.x, y: v.y, z: v.z });

/** The same job (and result) as bakeGroup in geometry.ts: a group as one solid, in its unit box. */
export function bakeGroupOcc(children: Shape[]): BakeResult | null {
  if (!children.length) return null;
  const allHoles = children.every((c) => c.hole);
  return scoped((keep) => {
    const first = children.find((c) => !c.hole)?.color ?? children[0]!.color;
    const { pos, colour } = triangles(combine(children, new THREE.Matrix4(), keep), first);
    if (!pos.length) return null;
    const colors: string[] = [];
    const idx = colour.map((c) => (colors.includes(c) || colors.push(c), colors.indexOf(c)));
    const multi = !allHoles && colors.length > 1;
    const order = [...idx.keys()];
    if (multi) order.sort((a, b) => idx[a]! - idx[b]! || a - b);
    const P = new Float32Array(pos.length);
    order.forEach((t, o) => P.set(pos.subarray(t * 9, t * 9 + 9), o * 9));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
    if (multi) {
      let start = 0;
      for (let o = 1; o <= order.length; o++) if (o === order.length || idx[order[o]!] !== idx[order[start]!]) {
        geo.addGroup(start * 3, (o - start) * 3, idx[order[start]!]!);
        start = o;
      }
    }
    geo.computeBoundingBox();
    const bb = geo.boundingBox!;
    const base = { min: toV3(bb.min), max: toV3(bb.max) };
    const e = [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z].map((v) => (v > 1e-6 ? 1 / v : 1));
    geo.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
    geo.scale(e[0]!, e[1]!, e[2]!);
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return { geometry: geo, base, hole: allHoles, colors: multi ? colors : [colors[0] ?? first] };
  });
}

/** A top-level shape as the solid a 3D printer gets: triangles in world mm with a colour each. */
export function printSolidManifold(s: Shape): { positions: Float32Array; colors: string[]; status: string } | null {
  return scoped((keep) => {
    const { pos, colour } = triangles(solidOf(s, new THREE.Matrix4(), keep), s.params.colors?.[0] ?? s.color);
    return pos.length ? { positions: pos, colors: colour, status: 'NoError' } : null;
  });
}

/** Volume of a shape in mm³. */
export function shapeVolume(s: Shape): number {
  return scoped((keep) => Math.abs(volumeOf(solidOf(s, new THREE.Matrix4(), keep).shape)));
}

/** The design as a STEP file (exact solids, mm, Z up), for Onshape, Fusion, FreeCAD and others. */
export function stepFile(shapes: Shape[]): Uint8Array | null {
  const list = shapes.filter((s) => !s.hole);
  if (!list.length) return null;
  return scoped((keep) => {
    const C = O();
    const w = keep(new C.STEPControl_Writer());
    const up = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    for (const s of list) w.Transfer(solidOf(s, up, keep).shape, C.STEPControl_StepModelType.STEPControl_AsIs, true, keep(new C.Message_ProgressRange()));
    w.Write('design.step');
    const data = C.FS.readFile('design.step') as Uint8Array;
    C.FS.unlink('design.step');
    return data;
  });
}
