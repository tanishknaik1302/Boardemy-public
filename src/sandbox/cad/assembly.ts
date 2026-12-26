/**
 * Assemblies: copies of parts held together by mates.
 *
 * A mate brings a face or edge of one part to a face or edge of another. Starting from the part that
 * stays put, each mate places the next part, so everything follows when a part or an angle changes.
 * A mate that closes a loop cannot place anything: it is only checked.
 */
import * as THREE from 'three';
import { makeGroup } from '../../shapes/geometry';
import type { Shape, ShapeJoint } from '../../shapes/types';
import { boxArray, boxOf, evaluate, findRef, type Frame, type State } from './kernel';
import { cholesky } from './sketch';
import { PART_COLOURS, type CadDoc, type Grip, type Inst, type Mate, type MateKind } from './model';

export const MATES: Record<MateKind, { name: string; hint: string }> = {
  fastened: { name: 'Fastened', hint: 'Glue two parts together' },
  revolute: { name: 'Revolute', hint: 'A hinge or axle: turns about one axis' },
  slider: { name: 'Slider', hint: 'Slides along one axis' },
  cylindrical: { name: 'Cylindrical', hint: 'Turns and slides, like a rod in a hole' },
  ball: { name: 'Ball', hint: 'Turns every way about a point' },
};
const DEG = Math.PI / 180;
const v3 = (a: readonly number[]) => new THREE.Vector3(a[0], a[1], a[2]);
export const poseOf = (i: Inst) => new THREE.Matrix4().compose(v3(i.pos), new THREE.Quaternion(...i.q), new THREE.Vector3(1, 1, 1));
export const setPose = (i: Inst, m: THREE.Matrix4) => {
  const p = new THREE.Vector3(), q = new THREE.Quaternion();
  m.decompose(p, q, new THREE.Vector3());
  i.pos = p.toArray();
  i.q = q.toArray() as Inst['q'];
};
const matrixOf = (f: Frame) => new THREE.Matrix4().makeBasis(f.x, f.z.clone().cross(f.x), f.z).setPosition(f.o);

/** Every part that has no copy in the assembly yet stands where it was modelled; copies of lost parts go. */
export function instances(doc: CadDoc, st: State): Inst[] {
  const alive = doc.asm.insts.filter((i) => st.parts.some((p) => p.id === i.part));
  const fresh = st.parts.filter((p) => !doc.asm.insts.some((i) => i.part === p.id)).map((p): Inst => ({ id: `i-${p.id}`, part: p.id, pos: [0, 0, 0], q: [0, 0, 0, 1] }));
  return [...alive, ...fresh];
}

/** The frame a mate holds, in the part's own space. */
export function gripFrame(st: State, insts: Inst[], g: Grip): Frame | null {
  const inst = insts.find((i) => i.id === g.inst);
  const part = inst && st.parts.find((p) => p.id === inst.part);
  if (!part) return null;
  const hit = findRef({ parts: [part] }, { ...g.ref, part: part.id });
  const f = (hit?.edge ?? hit?.face)?.frame;
  // so that parts facing each other, one up and one down, are not turned round
  return f ? { ...f, x: f.z.y < -0.999 ? f.x.clone().negate() : f.x } : null;
}

export interface Placed { /** How far each loop-closing mate is from holding: a gap (mm) and a tilt, as six numbers. */ gaps: Map<string, number[]>; insts: Inst[]; errs: Map<string, string>; /** The mate that places each instance, and the instance it hangs from. */ held: Map<string, { mate: Mate; by: string }>; root: string }

/** Where every instance ends up. */
export function place(doc: CadDoc, st: State): Placed {
  const insts = structuredClone(instances(doc, st));
  const errs = new Map<string, string>();
  const held: Placed['held'] = new Map();
  const root = insts.some((i) => i.id === doc.asm.root) ? doc.asm.root! : (insts[0]?.id ?? '');
  const frames = new Map<Mate, [THREE.Matrix4, THREE.Matrix4]>();
  for (const m of doc.asm.mates) {
    const a = gripFrame(st, insts, m.a), b = gripFrame(st, insts, m.b);
    if (a && b) frames.set(m, [matrixOf(a), matrixOf(b)]);
    else errs.set(m.id, 'The face or edge it held is gone. Delete it and mate again.');
  }
  const done = new Set<string>();
  const byId = new Map(insts.map((i) => [i.id, i]));
  const spread = (from: string) => {
    const queue = [from];
    done.add(from);
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) for (const [m, [fa, fb]] of frames) {
      const other = m.a.inst === at ? m.b.inst : m.b.inst === at ? m.a.inst : null;
      if (!other || done.has(other)) continue;
      const step = between(m, byId.get(m.a.inst)!, byId.get(m.b.inst)!, fa, fb);
      const mine = poseOf(byId.get(at)!);
      // A · fa · step = B · fb
      setPose(byId.get(other)!, m.a.inst === at ? mine.multiply(fa).multiply(step).multiply(fb.clone().invert()) : mine.multiply(fb).multiply(step.invert()).multiply(fa.clone().invert()));
      held.set(other, { mate: m, by: at });
      done.add(other);
      queue.push(other);
    }
  };
  if (root) spread(root);
  for (const i of insts) if (!done.has(i.id)) spread(i.id);
  // mates that closed a loop: do they hold where things ended up?
  const gaps: Placed['gaps'] = new Map();
  const used = new Set([...held.values()].map((h) => h.mate));
  for (const [m, [fa, fb]] of frames) if (!used.has(m)) {
    if (m.a.inst === m.b.inst) {
      errs.set(m.id, 'Both sides are on the same part.');
      continue;
    }
    const A = poseOf(byId.get(m.a.inst)!).multiply(fa), B = poseOf(byId.get(m.b.inst)!).multiply(fb);
    const pa = new THREE.Vector3().setFromMatrixPosition(A), pb = new THREE.Vector3().setFromMatrixPosition(B);
    const za = new THREE.Vector3().setFromMatrixColumn(A, 2), zb = new THREE.Vector3().setFromMatrixColumn(B, 2);
    const pbA = pb.clone().sub(pa);
    const d = pb.sub(pa), along = d.dot(za), aside = d.addScaledVector(za, -along).length();
    // measured in A's own axes, so what a mate leaves free can be left out
    const ax = new THREE.Vector3().setFromMatrixColumn(A, 0), ay = new THREE.Vector3().setFromMatrixColumn(A, 1);
    const raw = pbA.clone();
    const lean = za.clone().cross(zb).multiplyScalar(20);
    const free = m.t === 'slider' || m.t === 'cylindrical';
    const turn = m.t === 'ball' ? [0, 0, 0] : lean.toArray();
    gaps.set(m.id, [raw.dot(ax), raw.dot(ay), free ? 0 : raw.dot(za) - (m.t === 'ball' ? 0 : m.off), ...turn]);
    const gap = m.t === 'slider' || m.t === 'cylindrical' ? aside : Math.hypot(m.t === 'ball' ? along : along - m.off, aside);
    if (gap > 0.2 || (m.t !== 'ball' && Math.abs(za.dot(zb)) < 0.999)) errs.set(m.id, 'These parts are already held by other mates, and they do not meet here.');
  }
  return { insts, errs, held, root, gaps };
}

/**
 * Turns and slides the mates that are free to move until every loop closes, as in a crank and piston.
 * `keep` names a mate that stays as it is (the one being dragged). Changes the document's mates.
 */
export function settle(doc: CadDoc, st: State, keep?: string): void {
  let at = place(doc, st);
  if (!at.gaps.size) return;
  const used = new Set([...at.held.values()].map((h) => h.mate.id));
  const free = doc.asm.mates.filter((m) => used.has(m.id) && m.id !== keep).flatMap((m) => [...(m.t === 'revolute' || m.t === 'cylindrical' ? [[m, 'ang'] as const] : []), ...(m.t === 'slider' || m.t === 'cylindrical' ? [[m, 'off'] as const] : [])]);
  if (!free.length) return;
  const before = free.map(([m, k]) => m[k]);
  const error = (p: Placed) => [...p.gaps.values()].flat();
  const sum = (e: number[]) => e.reduce((a, b) => a + b * b, 0);
  let e = error(at), lam = 1e-3;
  const first = sum(e);
  for (let it = 0; it < 40 && sum(e) > 1e-10; it++) {
    const J = free.map(([m, k]) => {
      const was = m[k];
      m[k] = was + 1e-3;
      const e2 = error(place(doc, st));
      m[k] = was;
      return e2.map((v, i) => (v - e[i]!) / 1e-3);
    });
    const g = new Float64Array(J.map((c) => -c.reduce((a, v, i) => a + v * e[i]!, 0)));
    let better = false;
    for (let k = 0; k < 8 && !better; k++, lam *= 10) {
      const d = cholesky(J.map((a, i) => new Float64Array(J.map((b, j) => a.reduce((x, v, q) => x + v * b[q]!, 0) + (i === j ? lam : 0)))), g);
      if (!d) continue;
      const old = free.map(([m, w]) => m[w]);
      free.forEach(([m, w], i) => (m[w] += d[i]!));
      const next = error(place(doc, st));
      if (sum(next) < sum(e)) {
        e = next;
        better = true;
        lam = Math.max(1e-9, lam / 100);
      } else free.forEach(([m, w], i) => (m[w] = old[i]!));
    }
    if (!better) break;
  }
  // no way to close it: leave everything where it was, and let the check say so
  if (sum(e) > 1e-4 && sum(e) > first * 0.01) free.forEach(([m, k], i) => (m[k] = before[i]!));
  else for (const [m, k] of free) m[k] = Math.round((k === 'ang' ? ((((m[k] + 180) % 360) + 360) % 360) - 180 : m[k]) * 1e6) / 1e6;
  at = place(doc, st);
}

/** From the frame on A to the frame on B: faces meet, then the turn and the shift of the mate. */
function between(m: Mate, a: Inst, b: Inst, fa: THREE.Matrix4, fb: THREE.Matrix4): THREE.Matrix4 {
  if (m.t === 'ball') {
    // keeps the way B is turned now; only the points meet
    const rel = new THREE.Matrix4().extractRotation(poseOf(a).multiply(fa)).invert().multiply(new THREE.Matrix4().extractRotation(poseOf(b).multiply(fb)));
    return rel;
  }
  const out = new THREE.Matrix4().makeTranslation(0, 0, m.off).multiply(new THREE.Matrix4().makeRotationZ(m.ang * DEG));
  return m.flip ? out : out.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
}

export const partName = (doc: CadDoc, st: State, id: string) => doc.parts[id]?.name ?? `Part ${st.parts.findIndex((p) => p.id === id) + 1}`;
export const partColour = (doc: CadDoc, st: State, id: string) => doc.parts[id]?.color ?? PART_COLOURS[Math.max(0, st.parts.findIndex((p) => p.id === id)) % PART_COLOURS.length]!;

const cm = (x: number) => Math.round(x * 100) / 100;
/** The design as ordinary shapes: one per loose part, and one assembly for each set of mated parts. */
export function toShapes(doc: CadDoc): Shape[] {
  const st = evaluate(doc);
  const { insts, errs } = place(doc, st);
  const json = JSON.stringify({ v: 1, vars: doc.vars, features: doc.features, parts: {}, asm: { insts: [], mates: [] } });
  const plain = { rot: { x: 0, y: 0, z: 0 }, hole: false, params: {}, flip: { x: false, y: false, z: false } };
  const solo = (i: Inst): Shape => {
    const part = st.parts.find((p) => p.id === i.part)!;
    const b = boxOf(part.body);
    const size = b.getSize(new THREE.Vector3());
    const color = partColour(doc, st, i.part);
    const where = { pos: { x: (b.min.x + b.max.x) / 2, y: b.min.y, z: (b.min.z + b.max.z) / 2 }, size: { x: size.x, y: size.y, z: size.z } };
    const child: Shape = { ...plain, id: `${i.id}-c`, kind: 'box', color, ...where, cad: { doc: json, part: i.part, box: boxArray(part.body) } };
    const m = poseOf(i);
    const mid = b.getCenter(new THREE.Vector3()).applyMatrix4(m);
    const e = new THREE.Euler().setFromRotationMatrix(m, 'YXZ');
    const g = makeGroup([child]);
    if (!g) return child;
    return { ...g, id: `cad-${i.id}`, color, pos: { x: cm(mid.x), y: cm(mid.y - g.size.y / 2), z: cm(mid.z) }, rot: { x: cm(e.x / DEG), y: cm(e.y / DEG), z: cm(e.z / DEG) } };
  };
  const mates = doc.asm.mates.filter((m) => !errs.has(m.id));
  const root = new Map(insts.map((i) => [i.id, i.id]));
  const find = (x: string): string => (root.get(x) === x ? x : find(root.get(x)!));
  for (const m of mates) root.set(find(m.a.inst), find(m.b.inst));
  const sets = new Map<string, Inst[]>();
  for (const i of insts) sets.set(find(i.id), [...(sets.get(find(i.id)) ?? []), i]);
  return [...sets.values()].map((set): Shape => {
    if (set.length === 1) return solo(set[0]!);
    // the part that stays put comes first: it is the one bolted down when the machine is
    const first = place(doc, st).root;
    set.sort((a, b) => Number(b.id === first) - Number(a.id === first));
    const kids = set.map(solo);
    const joints = mates.filter((m) => set.some((i) => i.id === m.a.inst)).map((m): ShapeJoint => {
      const a = set.findIndex((i) => i.id === m.a.inst), b = set.findIndex((i) => i.id === m.b.inst);
      // held at B's frame: with a slider moved along, that is where the two really meet
      const f = matrixOf(gripFrame(st, insts, m.b)!).premultiply(poseOf(set[b]!));
      const axis = matrixOf(gripFrame(st, insts, m.a)!).premultiply(poseOf(set[a]!));
      const now = m.t === 'slider' ? m.off : m.ang;
      return {
        t: m.t, a, b, at: new THREE.Vector3().setFromMatrixPosition(f).toArray(), axis: new THREE.Vector3().setFromMatrixColumn(axis, 2).toArray(),
        ...(m.lo !== undefined && (m.t === 'slider' || m.t === 'revolute') ? { lo: m.lo - now } : {}),
        ...(m.hi !== undefined && (m.t === 'slider' || m.t === 'revolute') ? { hi: m.hi - now } : {}),
        ...(m.motor ? { motor: m.motor } : {}),
      };
    });
    const g = makeGroup(kids);
    return g ? { ...g, id: `cad-${set[0]!.id}`, assembly: true, joints } : kids[0]!;
  });
}
