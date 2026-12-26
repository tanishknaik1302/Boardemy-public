/**
 * 2D sketches: points, lines, circles and arcs held together by constraints and dimensions.
 *
 * `solve` moves the points as little as possible until every constraint holds (Levenberg–Marquardt on
 * the constraint errors). `freedom` says what can still move. `regions` finds the closed areas, which
 * are what Extrude and the other features use. No page code here, so all of it runs in tests.
 */
import * as THREE from 'three';
import { num, type Num, type Vars } from './expr';

export type V2 = [number, number];
export type Ent =
  | { id: string; t: 'line'; a: string; b: string; aux?: boolean }
  | { id: string; t: 'circle'; c: string; r: number; aux?: boolean }
  /** Runs anticlockwise from a to b. */
  | { id: string; t: 'arc'; c: string; a: string; b: string; aux?: boolean };
export type ConKind = 'h' | 'v' | 'par' | 'perp' | 'eq' | 'tan' | 'conc' | 'mid' | 'on' | 'coin' | 'fix' | 'sym' | 'dist' | 'dx' | 'dy' | 'ang' | 'dia' | 'rad';
/** `a`, `b`, `c` name points or entities; `v` is the size of a dimension; `at` where its label sits. */
export interface Con { id: string; t: ConKind; a: string; b?: string; c?: string; v?: Num; at?: V2 }
export interface Sketch { pts: Record<string, V2>; ents: Ent[]; cons: Con[] }

export const ORIGIN = 'o';
export const DIMS: ConKind[] = ['dist', 'dx', 'dy', 'ang', 'dia', 'rad'];
export const isDim = (c: Con) => DIMS.includes(c.t);
export const emptySketch = (): Sketch => ({ pts: { [ORIGIN]: [0, 0] }, ents: [], cons: [] });
export const entOf = (sk: Sketch, id: string) => sk.ents.find((e) => e.id === id);
export const newSkId = (sk: Sketch, p: string) => {
  let n = 1;
  const used = new Set([...Object.keys(sk.pts), ...sk.ents.map((e) => e.id), ...sk.cons.map((c) => c.id)]);
  while (used.has(p + n)) n++;
  return p + n;
};

/* ───────── solving ───────── */
interface Eq { vars: number[]; f(x: Float64Array): number }
interface System { x: Float64Array; eqs: Eq[]; index: Map<string, number>; write(sk: Sketch): void }

function system(sk: Sketch, vars: Vars, drag?: { id: string; to: V2 }[]): System {
  const index = new Map<string, number>();
  const start: number[] = [];
  for (const [id, p] of Object.entries(sk.pts)) if (id !== ORIGIN) {
    index.set(id, start.length);
    start.push(p[0], p[1]);
  }
  for (const e of sk.ents) if (e.t === 'circle') {
    index.set(`r:${e.id}`, start.length);
    start.push(e.r);
  }
  // the origin never moves: it is not a variable
  const X = (x: Float64Array, id: string) => (id === ORIGIN ? 0 : x[index.get(id)!]!);
  const Y = (x: Float64Array, id: string) => (id === ORIGIN ? 0 : x[index.get(id)! + 1]!);
  const ofPt = (id: string) => (id === ORIGIN ? [] : [index.get(id)!, index.get(id)! + 1]);
  const ofEnt = (e: Ent): number[] => (e.t === 'line' ? [...ofPt(e.a), ...ofPt(e.b)] : e.t === 'circle' ? [...ofPt(e.c), index.get(`r:${e.id}`)!] : [...ofPt(e.c), ...ofPt(e.a), ...ofPt(e.b)]);
  const eqs: Eq[] = [];
  const add = (v: number[], f: Eq['f']) => eqs.push({ vars: [...new Set(v)], f });
  const R = (e: Ent) => (x: Float64Array) => (e.t === 'circle' ? x[index.get(`r:${e.id}`)!]! : e.t === 'arc' ? Math.hypot(X(x, e.a) - X(x, e.c), Y(x, e.a) - Y(x, e.c)) : 0);
  const D = (x: Float64Array, l: Ent & { t: 'line' }): V2 => [X(x, l.b) - X(x, l.a), Y(x, l.b) - Y(x, l.a)];
  const L = (v: V2) => Math.max(1e-9, Math.hypot(v[0], v[1]));
  /** Signed distance of a point from a line. */
  const off = (x: Float64Array, p: string, l: Ent & { t: 'line' }) => {
    const d = D(x, l);
    return (d[0] * (Y(x, p) - Y(x, l.a)) - d[1] * (X(x, p) - X(x, l.a))) / L(d);
  };
  const ANGLE = 20; // an angle error counts as if measured 20 mm out
  for (const e of sk.ents) if (e.t === 'arc') add(ofEnt(e), (x) => Math.hypot(X(x, e.a) - X(x, e.c), Y(x, e.a) - Y(x, e.c)) - Math.hypot(X(x, e.b) - X(x, e.c), Y(x, e.b) - Y(x, e.c)));
  const flat = new Float64Array(start);
  for (const c of sk.cons) {
    const isPt = (id?: string): id is string => id !== undefined && id in sk.pts;
    const ea = entOf(sk, c.a), eb = c.b ? entOf(sk, c.b) : undefined;
    const v = c.v === undefined ? 0 : num(c.v, vars);
    const la = ea?.t === 'line' ? ea : null, lb = eb?.t === 'line' ? eb : null;
    const both = () => [...(ea ? ofEnt(ea) : isPt(c.a) ? ofPt(c.a) : []), ...(eb ? ofEnt(eb) : isPt(c.b) ? ofPt(c.b) : [])];
    switch (c.t) {
      case 'h':
      case 'v': {
        const [p, q] = la ? [la.a, la.b] : [c.a, c.b!];
        if (isPt(p) && isPt(q)) add([...ofPt(p), ...ofPt(q)], c.t === 'h' ? (x) => Y(x, p) - Y(x, q) : (x) => X(x, p) - X(x, q));
        break;
      }
      case 'coin':
        if (isPt(c.a) && isPt(c.b)) {
          const b = c.b;
          add(both(), (x) => X(x, c.a) - X(x, b));
          add(both(), (x) => Y(x, c.a) - Y(x, b));
        }
        break;
      case 'fix':
        if (isPt(c.a) && c.at) {
          const at = c.at;
          add(ofPt(c.a), (x) => X(x, c.a) - at[0]);
          add(ofPt(c.a), (x) => Y(x, c.a) - at[1]);
        }
        break;
      case 'par':
      case 'perp':
        if (la && lb) add(both(), (x) => {
          const p = D(x, la), q = D(x, lb);
          return (ANGLE * (c.t === 'par' ? p[0] * q[1] - p[1] * q[0] : p[0] * q[0] + p[1] * q[1])) / (L(p) * L(q));
        });
        break;
      case 'eq':
        if (la && lb) add(both(), (x) => L(D(x, la)) - L(D(x, lb)));
        else if (ea && eb && !la && !lb) add(both(), (x) => R(ea)(x) - R(eb)(x));
        break;
      case 'conc':
        if (ea && eb && ea.t !== 'line' && eb.t !== 'line') {
          const [p, q] = [ea.c, eb.c];
          add([...ofPt(p), ...ofPt(q)], (x) => X(x, p) - X(x, q));
          add([...ofPt(p), ...ofPt(q)], (x) => Y(x, p) - Y(x, q));
        }
        break;
      case 'tan': {
        const [l, k] = la ? [la, eb] : [lb, ea];
        const ends = (e?: Ent) => (e && e.t !== 'circle' ? [e.a, e.b] : []);
        const meet = ends(ea).find((p) => ends(eb).includes(p));
        if (meet && l && k?.t === 'arc') {
          // joined end to end: the radius there is square to the line
          add(both(), (x) => {
            const d = D(x, l), q: V2 = [X(x, meet) - X(x, k.c), Y(x, meet) - Y(x, k.c)];
            return (ANGLE * (d[0] * q[0] + d[1] * q[1])) / (L(d) * L(q));
          });
        } else if (meet && ea?.t === 'arc' && eb?.t === 'arc') {
          add(both(), (x) => {
            const p: V2 = [X(x, meet) - X(x, ea.c), Y(x, meet) - Y(x, ea.c)], q: V2 = [X(x, meet) - X(x, eb.c), Y(x, meet) - Y(x, eb.c)];
            return (ANGLE * (p[0] * q[1] - p[1] * q[0])) / (L(p) * L(q));
          });
        } else if (l && k && k.t !== 'line') {
          const side = Math.sign(off(flat, k.c, l)) || 1; // stay on the side it is on now
          add(both(), (x) => side * off(x, k.c, l) - R(k)(x));
        } else if (ea && eb && ea.t !== 'line' && eb.t !== 'line') {
          const gap = (x: Float64Array) => Math.hypot(X(x, ea.c) - X(x, eb.c), Y(x, ea.c) - Y(x, eb.c));
          const r1 = R(ea)(flat), r2 = R(eb)(flat), d = gap(flat);
          // touching from outside, or one inside the other: whichever is nearer
          const inside = Math.abs(d - Math.abs(r1 - r2)) < Math.abs(d - r1 - r2);
          const s = r1 >= r2 ? 1 : -1;
          add(both(), (x) => gap(x) - (inside ? s * (R(ea)(x) - R(eb)(x)) : R(ea)(x) + R(eb)(x)));
        }
        break;
      }
      case 'mid':
        if (isPt(c.a) && lb) {
          add(both(), (x) => X(x, c.a) - (X(x, lb.a) + X(x, lb.b)) / 2);
          add(both(), (x) => Y(x, c.a) - (Y(x, lb.a) + Y(x, lb.b)) / 2);
        }
        break;
      case 'on':
        if (isPt(c.a) && lb) add(both(), (x) => off(x, c.a, lb));
        else if (isPt(c.a) && eb && eb.t !== 'line') add(both(), (x) => Math.hypot(X(x, c.a) - X(x, eb.c), Y(x, c.a) - Y(x, eb.c)) - R(eb)(x));
        break;
      case 'sym': {
        const l = c.c ? entOf(sk, c.c) : undefined;
        if (isPt(c.a) && isPt(c.b) && l?.t === 'line') {
          const b = c.b;
          const all = [...both(), ...ofEnt(l)];
          add(all, (x) => off(x, c.a, l) + off(x, b, l));
          add(all, (x) => {
            const d = D(x, l);
            return (d[0] * (X(x, b) - X(x, c.a)) + d[1] * (Y(x, b) - Y(x, c.a))) / L(d);
          });
        }
        break;
      }
      case 'dist': {
        const [p, l] = isPt(c.a) ? [c.a, lb] : [isPt(c.b) ? c.b : lb?.a, la];
        if (la && !c.b) add(ofEnt(la), (x) => L(D(x, la)) - v);
        else if (isPt(c.a) && isPt(c.b)) {
          const b = c.b;
          add(both(), (x) => Math.hypot(X(x, c.a) - X(x, b), Y(x, c.a) - Y(x, b)) - v);
        } else if (p && l) {
          const side = Math.sign(off(flat, p, l)) || 1;
          add(both(), (x) => side * off(x, p, l) - v);
        }
        break;
      }
      case 'dx':
      case 'dy':
        if (isPt(c.a) && isPt(c.b)) {
          const b = c.b, g = c.t === 'dx' ? X : Y;
          const side = Math.sign(g(flat, b) - g(flat, c.a)) || 1;
          add(both(), (x) => side * (g(x, b) - g(x, c.a)) - v);
        }
        break;
      case 'ang':
        if (la && lb) {
          const [s1, s2] = angleSides(sk, la, lb);
          const turn = (x: Float64Array) => {
            const p = D(x, la), q = D(x, lb);
            return Math.atan2(s1 * s2 * (p[0] * q[1] - p[1] * q[0]), s1 * s2 * (p[0] * q[0] + p[1] * q[1]));
          };
          const side = Math.sign(turn(flat)) || 1;
          add(both(), (x) => {
            const d = side * turn(x) - (v * Math.PI) / 180;
            return ANGLE * Math.atan2(Math.sin(d), Math.cos(d));
          });
        }
        break;
      case 'dia':
        if (ea && !la) add(ofEnt(ea), (x) => 2 * R(ea)(x) - v);
        break;
      case 'rad':
        if (ea && !la) add(ofEnt(ea), (x) => R(ea)(x) - v);
        break;
    }
  }
  // what the pointer pulls on: weak, so constraints win
  for (const d of drag ?? []) if (d.id !== ORIGIN && index.has(d.id)) {
    add(ofPt(d.id), (x) => 0.03 * (X(x, d.id) - d.to[0]));
    add(ofPt(d.id), (x) => 0.03 * (Y(x, d.id) - d.to[1]));
  }
  return {
    x: flat, eqs, index,
    write(out) {
      for (const id of Object.keys(out.pts)) if (id !== ORIGIN) out.pts[id] = [flat[index.get(id)!]!, flat[index.get(id)! + 1]!];
      for (const e of out.ents) if (e.t === 'circle') e.r = Math.abs(flat[index.get(`r:${e.id}`)!]!);
    },
  };
}

/** An angle is measured between the directions leading away from the corner the two lines share. */
export function angleSides(sk: Sketch, a: Ent & { t: 'line' }, b: Ent & { t: 'line' }): [number, number] {
  if (a.a === b.a) return [1, 1];
  if (a.a === b.b) return [1, -1];
  if (a.b === b.a) return [-1, 1];
  if (a.b === b.b) return [-1, -1];
  return [1, 1];
}

function jacobian(s: System): Float64Array[] {
  const H = 1e-6;
  return s.eqs.map((e) => {
    const row = new Float64Array(s.x.length);
    for (const v of e.vars) {
      const keep = s.x[v]!;
      s.x[v] = keep + H;
      const hi = e.f(s.x);
      s.x[v] = keep - H;
      row[v] = (hi - e.f(s.x)) / (2 * H);
      s.x[v] = keep;
    }
    return row;
  });
}
const errorOf = (s: System) => s.eqs.reduce((m, e) => m + e.f(s.x) ** 2, 0);

/** Solve A y = b for a symmetric positive A (Cholesky). Null when it is not positive. */
export function cholesky(A: Float64Array[], b: Float64Array): Float64Array | null {
  const n = b.length;
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = A[i]![j]!;
    for (let k = 0; k < j; k++) s -= A[i]![k]! * A[j]![k]!;
    if (i === j) {
      if (s <= 0) return null;
      A[i]![i] = Math.sqrt(s);
    } else A[i]![j] = s / A[j]![j]!;
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i]!;
    for (let k = 0; k < i; k++) s -= A[i]![k]! * y[k]!;
    y[i] = s / A[i]![i]!;
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i]!;
    for (let k = i + 1; k < n; k++) s -= A[k]![i]! * y[k]!;
    y[i] = s / A[i]![i]!;
  }
  return y;
}

function minimise(s: System, rounds: number): void {
  let lam = 1e-4;
  let err = errorOf(s);
  const n = s.x.length;
  for (let it = 0; it < rounds && err > 1e-18; it++) {
    const J = jacobian(s);
    const A = Array.from({ length: n }, () => new Float64Array(n));
    const g = new Float64Array(n);
    J.forEach((row, r) => {
      const f = s.eqs[r]!.f(s.x);
      for (const i of s.eqs[r]!.vars) {
        g[i]! -= row[i]! * f;
        for (const j of s.eqs[r]!.vars) A[i]![j]! += row[i]! * row[j]!;
      }
    });
    let better = false;
    for (let k = 0; k < 9 && !better; k++) {
      const M = A.map((r, i) => {
        const c = r.slice();
        c[i]! += lam;
        return c;
      });
      const d = cholesky(M, g);
      if (d) {
        const old = s.x.slice();
        for (let i = 0; i < n; i++) s.x[i]! += d[i]!;
        const e = errorOf(s);
        if (e < err) {
          better = true;
          if (err - e < 1e-15 * err) it = rounds;
          err = e;
          lam = Math.max(1e-12, lam / 10);
          break;
        }
        s.x.set(old);
      }
      lam *= 8;
    }
    if (!better) break;
  }
}

/** Moves the sketch until its constraints hold. False (and nothing moved) when they cannot all hold. */
export function solve(sk: Sketch, vars: Vars = {}, drag?: { id: string; to: V2 }[]): boolean {
  const copy = structuredClone(sk);
  if (drag?.length) {
    const pulled = system(copy, vars, drag);
    minimise(pulled, 25);
    pulled.write(copy);
  }
  const s = system(copy, vars);
  minimise(s, 80);
  if (s.eqs.some((e) => Math.abs(e.f(s.x)) > 1e-5) || s.x.some((v) => !Number.isFinite(v))) return false;
  s.write(copy);
  Object.assign(sk.pts, copy.pts);
  sk.ents = copy.ents;
  return true;
}

/** How many ways the sketch can still move, which points and circles are settled, and the rank of its constraints. */
export function freedom(sk: Sketch, vars: Vars = {}): { free: number; rank: number; settled: Set<string> } {
  const s = system(sk, vars);
  const J = jacobian(s).map((r) => {
    const big = Math.max(...r.map(Math.abs), 1e-12);
    return r.map((v) => v / big);
  });
  const n = s.x.length;
  // reduce to row echelon form; a variable is settled when its row names nothing else
  const pivots: number[] = [];
  let row = 0;
  for (let col = 0; col < n && row < J.length; col++) {
    let best = row;
    for (let i = row + 1; i < J.length; i++) if (Math.abs(J[i]![col]!) > Math.abs(J[best]![col]!)) best = i;
    if (Math.abs(J[best]?.[col] ?? 0) < 1e-6) continue;
    [J[row], J[best]] = [J[best]!, J[row]!];
    const p = J[row]![col]!;
    for (let k = col; k < n; k++) J[row]![k]! /= p;
    for (let i = 0; i < J.length; i++) if (i !== row && J[i]![col]) {
      const f = J[i]![col]!;
      for (let k = col; k < n; k++) J[i]![k]! -= f * J[row]![k]!;
    }
    pivots.push(col);
    row++;
  }
  const isSet = new Uint8Array(n);
  pivots.forEach((c, r) => {
    let alone = true;
    for (let k = 0; k < n; k++) if (k !== c && Math.abs(J[r]![k]!) > 1e-5) alone = false;
    if (alone) isSet[c] = 1;
  });
  const settled = new Set<string>([ORIGIN]);
  for (const [id, i] of s.index) if (isSet[i] && (id.startsWith('r:') || isSet[i + 1])) settled.add(id);
  for (const e of sk.ents) {
    const pts = e.t === 'line' ? [e.a, e.b] : e.t === 'circle' ? [e.c, `r:${e.id}`] : [e.c, e.a, e.b];
    if (pts.every((p) => settled.has(p))) settled.add(e.id);
  }
  return { free: n - pivots.length, rank: pivots.length, settled };
}

/** The present size of what a dimension measures. */
export function measure(sk: Sketch, c: Con): number {
  const x = { ...c, v: 0 };
  const P = (id: string) => sk.pts[id]!;
  const ea = entOf(sk, c.a), eb = c.b ? entOf(sk, c.b) : undefined;
  if (c.t === 'dia' || c.t === 'rad') return ea && ea.t !== 'line' ? radius(sk, ea) * (c.t === 'dia' ? 2 : 1) : 0;
  if (c.t === 'dx') return Math.abs(P(c.b!)[0] - P(c.a)[0]);
  if (c.t === 'dy') return Math.abs(P(c.b!)[1] - P(c.a)[1]);
  if (c.t === 'ang' && ea?.t === 'line' && eb?.t === 'line') {
    const [s1, s2] = angleSides(sk, ea, eb);
    const p = sub(P(ea.b), P(ea.a)), q = sub(P(eb.b), P(eb.a));
    return (Math.abs(Math.atan2(s1 * s2 * (p[0] * q[1] - p[1] * q[0]), s1 * s2 * (p[0] * q[0] + p[1] * q[1]))) * 180) / Math.PI;
  }
  if (ea?.t === 'line' && !x.b) return dist(P(ea.a), P(ea.b));
  const line = ea?.t === 'line' ? ea : eb?.t === 'line' ? eb : null;
  if (line) {
    const other = ea === line ? c.b! : c.a;
    const p = other in sk.pts ? P(other) : P((entOf(sk, other) as Ent & { t: 'line' }).a);
    const d = sub(P(line.b), P(line.a)), w = sub(p, P(line.a));
    return Math.abs(d[0] * w[1] - d[1] * w[0]) / Math.max(1e-9, Math.hypot(...d));
  }
  return dist(P(c.a), P(c.b!));
}

/* ───────── plane geometry ───────── */
export const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
export const dist = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const radius = (sk: Sketch, e: Ent) => (e.t === 'circle' ? e.r : e.t === 'arc' ? dist(sk.pts[e.c]!, sk.pts[e.a]!) : 0);
const TAU = Math.PI * 2;
const mod = (a: number) => ((a % TAU) + TAU) % TAU;

/** A curve with a parameter from 0 to 1. */
export interface Curve { id: string; line: boolean; a: V2; b: V2; c: V2; r: number; a0: number; sweep: number; full: boolean }
export function curveOf(sk: Sketch, e: Ent): Curve {
  const P = (id: string) => sk.pts[id]!;
  if (e.t === 'line') return { id: e.id, line: true, a: P(e.a), b: P(e.b), c: [0, 0], r: 0, a0: 0, sweep: 0, full: false };
  const c = P(e.c);
  if (e.t === 'circle') return { id: e.id, line: false, a: [c[0] + e.r, c[1]], b: [c[0] + e.r, c[1]], c, r: e.r, a0: 0, sweep: TAU, full: true };
  const a = P(e.a), b = P(e.b);
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  return { id: e.id, line: false, a, b, c, r: dist(a, c), a0, sweep: mod(Math.atan2(b[1] - c[1], b[0] - c[0]) - a0) || TAU, full: false };
}
export const pointAt = (k: Curve, t: number): V2 => (k.line ? [k.a[0] + (k.b[0] - k.a[0]) * t, k.a[1] + (k.b[1] - k.a[1]) * t] : [k.c[0] + k.r * Math.cos(k.a0 + k.sweep * t), k.c[1] + k.r * Math.sin(k.a0 + k.sweep * t)]);
/** Parameter of the nearest point of a curve. */
export function nearestT(k: Curve, p: V2): number {
  if (k.line) {
    const d = sub(k.b, k.a);
    return Math.min(1, Math.max(0, ((p[0] - k.a[0]) * d[0] + (p[1] - k.a[1]) * d[1]) / Math.max(1e-12, d[0] ** 2 + d[1] ** 2)));
  }
  const t = mod(Math.atan2(p[1] - k.c[1], p[0] - k.c[0]) - k.a0) / k.sweep;
  return t <= 1 ? t : t - 1 < (TAU / k.sweep - 1) / 2 ? 1 : 0;
}
export const curveDistance = (k: Curve, p: V2) => dist(p, pointAt(k, nearestT(k, p)));
const TOL = 1e-3;

/** Where two curves meet, as points. */
export function crossings(p: Curve, q: Curve): V2[] {
  const found: V2[] = [];
  if (p.line && q.line) {
    const d = sub(p.b, p.a), e = sub(q.b, q.a), w = sub(q.a, p.a);
    const k = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(k) > 1e-9 * Math.hypot(...d) * Math.hypot(...e)) found.push(pointAt(p, (w[0] * e[1] - w[1] * e[0]) / k));
  } else if (p.line || q.line) {
    const [l, c] = p.line ? [p, q] : [q, p];
    const d = sub(l.b, l.a), len = Math.hypot(...d) || 1, u: V2 = [d[0] / len, d[1] / len];
    const w = sub(c.c, l.a), s = w[0] * u[0] + w[1] * u[1], h = Math.abs(w[0] * u[1] - w[1] * u[0]);
    if (h < c.r + TOL) {
      const k = Math.sqrt(Math.max(0, c.r ** 2 - h ** 2));
      // nearly touching counts as touching once
      for (const m of k < Math.sqrt(2 * c.r * TOL) * 0.5 ? [s] : [s - k, s + k]) found.push([l.a[0] + u[0] * m, l.a[1] + u[1] * m]);
    }
  } else {
    const d = dist(p.c, q.c);
    if (d > 1e-7 && d < p.r + q.r + TOL && d > Math.abs(p.r - q.r) - TOL) {
      const s = (d * d + p.r ** 2 - q.r ** 2) / (2 * d), k = Math.sqrt(Math.max(0, p.r ** 2 - s ** 2));
      const u: V2 = [(q.c[0] - p.c[0]) / d, (q.c[1] - p.c[1]) / d];
      const touch = d > p.r + q.r - TOL || d < Math.abs(p.r - q.r) + TOL;
      for (const m of touch ? [0] : [-k, k]) found.push([p.c[0] + u[0] * s - u[1] * m, p.c[1] + u[1] * s + u[0] * m]);
    }
  }
  // the ends of one on the other, for curves that overlap or only just touch
  for (const [k, o] of [[p, q], [q, p]] as const) if (!k.full) for (const e of [k.a, k.b]) if (curveDistance(o, e) < TOL) found.push(e);
  const hits = found.filter((x) => curveDistance(p, x) < TOL * 2 && curveDistance(q, x) < TOL * 2);
  return hits.filter((x, i) => hits.findIndex((y) => dist(x, y) < TOL * 2) === i);
}

/* ───────── closed areas ───────── */
/** One piece of a boundary, walked from a to b. */
export interface Seg { ent: string; line: boolean; a: V2; b: V2; c: V2; r: number; a0: number; /** negative: clockwise */ sweep: number; full: boolean }
export interface Region { ents: string[]; at: V2; area: number; outer: Seg[]; holes: Seg[][] }

const segMid = (s: Seg): V2 => (s.line ? [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2] : [s.c[0] + s.r * Math.cos(s.a0 + s.sweep / 2), s.c[1] + s.r * Math.sin(s.a0 + s.sweep / 2)]);
export const midOf = segMid;
const flipSeg = (s: Seg): Seg => ({ ...s, a: s.b, b: s.a, a0: s.a0 + s.sweep, sweep: -s.sweep });
export const flipLoop = (l: Seg[]) => l.map(flipSeg).reverse();
/** A loop as a polygon, fine enough to draw. */
export function flatten(loop: Seg[], step = Math.PI / 36): V2[] {
  return loop.flatMap((s): V2[] => {
    if (s.line) return [s.a];
    const n = Math.max(2, Math.ceil(Math.abs(s.sweep) / step));
    return Array.from({ length: n }, (_, i): V2 => [s.c[0] + s.r * Math.cos(s.a0 + (s.sweep * i) / n), s.c[1] + s.r * Math.sin(s.a0 + (s.sweep * i) / n)]);
  });
}
const loopArea = (loop: Seg[]) => {
  let A = 0;
  for (const s of loop) {
    if (!s.full) A += (s.a[0] * s.b[1] - s.b[0] * s.a[1]) / 2;
    if (!s.line) A += (s.r ** 2 * (s.sweep - (s.full ? 0 : Math.sin(s.sweep)))) / 2;
  }
  return A;
};
function inside(poly: V2[], p: V2): boolean {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd;
  }
  return odd;
}
export const inRegion = (r: Region, p: V2) => inside(flatten(r.outer), p) && !r.holes.some((h) => inside(flatten(h), p));

/** Every closed area the sketch's curves enclose. Areas inside others become their holes. */
export function regions(sk: Sketch): Region[] {
  const curves = sk.ents.filter((e) => !e.aux).map((e) => curveOf(sk, e)).filter((k) => (k.line ? dist(k.a, k.b) > TOL : k.r > TOL));
  const verts: V2[] = [];
  const vert = (p: V2) => {
    const i = verts.findIndex((q) => dist(p, q) < TOL * 2);
    return i >= 0 ? i : verts.push(p) - 1;
  };
  interface Edge { s: Seg; u: number; v: number }
  let edges: Edge[] = [];
  const rings: Seg[] = [];
  const cuts = curves.map(() => new Set<number>());
  for (let i = 0; i < curves.length; i++) for (let j = i + 1; j < curves.length; j++) for (const x of crossings(curves[i]!, curves[j]!)) {
    const t = (k: Curve) => {
      const v = nearestT(k, x);
      return k.full && v > 1 - 1e-9 ? 0 : v;
    };
    cuts[i]!.add(t(curves[i]!));
    cuts[j]!.add(t(curves[j]!));
  }
  curves.forEach((k, i) => {
    const seg = (t0: number, t1: number): Seg => ({ ent: k.id, line: k.line, a: pointAt(k, t0), b: pointAt(k, t1), c: k.c, r: k.r, a0: k.a0 + k.sweep * t0, sweep: k.sweep * (t1 - t0), full: false });
    const ts = [...cuts[i]!].sort((a, b) => a - b);
    if (k.full) {
      if (!ts.length) return void rings.push({ ...seg(0, 1), full: true });
      ts.push(ts[0]! + 1);
    } else {
      ts.unshift(0);
      ts.push(1);
    }
    const size = k.line ? dist(k.a, k.b) : k.r * k.sweep;
    for (let j = 0; j + 1 < ts.length; j++) {
      if ((ts[j + 1]! - ts[j]!) * size < TOL * 3) continue;
      const s = seg(ts[j]!, ts[j + 1]!);
      const u = vert(s.a), v = vert(s.b);
      // a line drawn twice counts once
      if (edges.some((e) => ((e.u === u && e.v === v) || (e.u === v && e.v === u)) && dist(segMid(e.s), segMid(s)) < TOL * 4)) continue;
      edges.push({ s: { ...s, a: verts[u]!, b: verts[v]! }, u, v });
    }
  });

  interface Half { s: Seg; from: number; to: number; edge: Edge; ang: number; bend: number; face: number }
  let loops: { segs: Seg[]; area: number; comp: number }[] = [];
  for (;;) {
    // loose ends enclose nothing
    for (;;) {
      const deg = new Map<number, number>();
      for (const e of edges) for (const x of [e.u, e.v]) deg.set(x, (deg.get(x) ?? 0) + 1);
      const keep = edges.filter((e) => deg.get(e.u)! > 1 && deg.get(e.v)! > 1);
      if (keep.length === edges.length) break;
      edges = keep;
    }
    const halves: Half[] = [];
    for (const e of edges) for (const [s, from, to] of [[e.s, e.u, e.v], [flipSeg(e.s), e.v, e.u]] as const) {
      const ang = s.line ? Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]) : s.a0 + (Math.sign(s.sweep) * Math.PI) / 2;
      halves.push({ s, from, to, edge: e, ang: mod(ang + 1e-7), bend: s.line ? 0 : Math.sign(s.sweep) / s.r, face: -1 });
    }
    const out = new Map<number, Half[]>();
    for (const h of halves) out.set(h.from, [...(out.get(h.from) ?? []), h]);
    // around each corner, by direction; curves that start the same way are told apart by how they bend
    for (const l of out.values()) l.sort((a, b) => (Math.abs(a.ang - b.ang) < 1e-4 ? a.bend - b.bend : a.ang - b.ang));
    const twin = new Map<Half, Half>();
    for (let i = 0; i < halves.length; i += 2) {
      twin.set(halves[i]!, halves[i + 1]!);
      twin.set(halves[i + 1]!, halves[i]!);
    }
    const root = verts.map((_, i) => i);
    const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
    edges.forEach((e) => (root[find(e.u)] = find(e.v)));
    loops = [];
    for (const h of halves) if (h.face < 0) {
      const segs: Seg[] = [];
      let at = h;
      for (let guard = 0; at.face < 0 && guard < 1e5; guard++) {
        at.face = loops.length;
        segs.push(at.s);
        const around = out.get(at.to)!;
        at = around[(around.indexOf(twin.get(at)!) - 1 + around.length) % around.length]!; // turn as far left as possible
      }
      loops.push({ segs, area: loopArea(segs), comp: find(h.from) });
    }
    // a line with the same area on both sides only bridges two shapes
    const bridge = edges.filter((_, i) => halves[i * 2]!.face === halves[i * 2 + 1]!.face);
    if (!bridge.length) break;
    edges = edges.filter((e) => !bridge.includes(e));
  }
  rings.forEach((s, i) => {
    loops.push({ segs: [s], area: loopArea([s]), comp: -1 - i }, { segs: [flipSeg(s)], area: -loopArea([s]), comp: -1 - i });
  });
  const faces = loops.filter((l) => l.area > TOL).map((l) => ({ ...l, holes: [] as Seg[][], poly: flatten(l.segs) }));
  for (const hole of loops.filter((l) => l.area < 0)) {
    const p = segMid(hole.segs[0]!);
    const host = faces.filter((f) => f.comp !== hole.comp && inside(f.poly, p)).sort((a, b) => a.area - b.area)[0];
    host?.holes.push(hole.segs);
  }
  return faces.map((f) => {
    const outline = f.poly.map((p) => new THREE.Vector2(...p));
    const cut = f.holes.map((h) => flatten(h).map((p) => new THREE.Vector2(...p)));
    // a point well inside: the middle of the largest triangle
    const all = [...outline, ...cut.flat()];
    let at: V2 = f.poly[0]!, big = -1;
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outline, cut) as [number, number, number][]) {
      const [p, q, r] = [all[a]!, all[b]!, all[c]!];
      const A = Math.abs((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
      if (A > big) [big, at] = [A, [(p.x + q.x + r.x) / 3, (p.y + q.y + r.y) / 3]];
    }
    return { ents: [...new Set(f.segs.map((s) => s.ent))].sort(), at, area: f.area + f.holes.reduce((m, h) => m + loopArea(h), 0), outer: f.segs, holes: f.holes };
  });
}

/** The area a feature picked earlier, found again after the sketch changed. */
export function matchRegion(list: Region[], ents: string[], at: V2): Region | null {
  const score = (r: Region) => {
    const both = r.ents.filter((e) => ents.includes(e)).length;
    return both / (r.ents.length + ents.length - both);
  };
  const best = Math.max(0, ...list.map(score));
  if (best < 0.34) return null;
  return list.filter((r) => score(r) > best - 1e-9).sort((a, b) => Number(inRegion(b, at)) - Number(inRegion(a, at)) || dist(a.at, at) - dist(b.at, at))[0]!;
}
