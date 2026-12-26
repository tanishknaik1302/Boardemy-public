/**
 * Drawing a sketch: the tools, snapping, constraints and dimensions, drawn as SVG over the 3D view.
 * The maths lives in sketch.ts; the studio says where the sketch plane is and owns the camera.
 */
import { h } from '../../shapes/dialogs';
import { num, type Vars } from './expr';
import { icon } from './icons';
import {
  angleSides, crossings, curveDistance, curveOf, dist, emptySketch, entOf, flatten, freedom, isDim, measure, nearestT, newSkId, ORIGIN, pointAt, radius, regions, solve, sub,
  type Con, type ConKind, type Ent, type Region, type Sketch, type V2,
} from './sketch';

export type Tool = 'select' | 'line' | 'rect' | 'crect' | 'circle' | 'arc' | 'poly' | 'slot' | 'point' | 'trim' | 'dim';
export interface SketchView {
  wrap: HTMLElement;
  canvas: HTMLElement;
  svg: SVGSVGElement;
  /** Sketch mm → pixels in the view. */
  toPx(p: V2): V2;
  fromPx(x: number, y: number): V2 | null;
  /** Corners and centres of the model that lie in the sketch plane. */
  corners(): V2[];
  vars(): Vars;
  say(msg: string): void;
  onChange(): void;
}
interface Snap { p: V2; id?: string; on?: string; mid?: string; level?: 'h' | 'v' }

const TOOLS: [Tool, string, string][] = [
  ['select', 'Select', 'Pick and drag (Esc)'], ['line', 'Line', 'Click from corner to corner (L)'], ['rect', 'Rectangle', 'Two opposite corners (R)'], ['crect', 'Centre rectangle', 'The middle, then a corner'],
  ['circle', 'Circle', 'The middle, then the edge (C)'], ['arc', 'Arc', 'Both ends, then a point between (A)'], ['poly', 'Polygon', 'The middle, then a corner'], ['slot', 'Slot', 'Both middles, then the width'],
  ['point', 'Point', 'A place for a hole'], ['trim', 'Trim', 'Click the piece to cut away (T)'], ['dim', 'Dimension', 'Click a line, a circle or two things, then type the size (D)'],
];
const HINT: Record<Tool, string> = {
  select: 'Drag to move. Click things, then choose a constraint.', line: 'Click corner after corner. Esc stops.', rect: 'Click one corner, then the opposite one.', crect: 'Click the middle, then a corner.',
  circle: 'Click the middle, then the edge.', arc: 'Click both ends, then a point on the arc.', poly: 'Click the middle, then a corner.', slot: 'Click both middles, then the width.',
  point: 'Click where a hole should go.', trim: 'Click the piece to cut away.', dim: 'Click a line, a circle, or two things.',
};
const RULES: [ConKind, string, string, string][] = [
  ['coin', 'Coincident', 'Two points together, or a point on a line', '•'], ['h', 'Horizontal', 'Level', '—'], ['v', 'Vertical', 'Upright', '|'], ['par', 'Parallel', 'Two lines the same way', '∥'], ['perp', 'Perpendicular', 'Two lines at 90°', '⊥'],
  ['tan', 'Tangent', 'A curve just touching', '⌒'], ['eq', 'Equal', 'Same length or radius', '='], ['conc', 'Concentric', 'Circles with one middle', '◎'], ['mid', 'Midpoint', 'A point halfway along a line', '△'], ['sym', 'Symmetric', 'Two points mirrored in a line', '⋈'], ['fix', 'Fix', 'Pin a point where it is', '⏚'],
];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const neat = (x: number) => String(Math.round(x * 100) / 100);

export function createSketcher(view: SketchView) {
  let sk = emptySketch();
  let on = false;
  let tool: Tool = 'select';
  let sel = new Set<string>();
  let hover: string | null = null;
  let start: Snap[] = [];
  let now: Snap | null = null;
  let aux = false;
  let sides = 6;
  let pend: string[] = [];
  let areas: Region[] = [];
  let state = { free: 0, rank: 0, settled: new Set<string>() };
  let undo: string[] = [], redo: string[] = [];
  let drag: { ids: { id: string; from: V2 }[]; at: V2; con?: Con; circle?: string; moved: boolean; before: string } | null = null;
  let input: HTMLInputElement | null = null;

  /* ───────── changing the sketch ───────── */
  function refresh() {
    areas = regions(sk);
    state = freedom(sk, view.vars());
    paintBar();
    render();
    view.onChange();
  }
  const keep = () => {
    undo.push(JSON.stringify(sk));
    if (undo.length > 100) undo.shift();
    redo = [];
  };
  /** Runs a change; puts everything back when the constraints cannot hold afterwards. */
  function change(fn: () => void, complaint = 'That does not fit with the other constraints.'): boolean {
    keep();
    const before = undo[undo.length - 1]!;
    fn();
    if (solve(sk, view.vars())) {
      refresh();
      return true;
    }
    sk = JSON.parse(before) as Sketch;
    undo.pop();
    view.say(complaint);
    refresh();
    return false;
  }
  function step(from: string[], to: string[]) {
    const s = from.pop();
    if (!s) return;
    to.push(JSON.stringify(sk));
    sk = JSON.parse(s) as Sketch;
    sel.clear();
    start = [];
    refresh();
  }
  const addCon = (c: Omit<Con, 'id'>) => sk.cons.push({ ...c, id: newSkId(sk, 'k') });
  const addPt = (p: V2): string => {
    const id = newSkId(sk, 'p');
    sk.pts[id] = [...p];
    return id;
  };
  /** The point a click means: an existing one, or a new one held to whatever it snapped to. */
  function point(s: Snap): string {
    if (s.id) return s.id;
    const id = addPt(s.p);
    if (s.mid) addCon({ t: 'mid', a: id, b: s.mid });
    else if (s.on) addCon({ t: 'on', a: id, b: s.on });
    return id;
  }
  type NewEnt = { t: 'line'; a: string; b: string } | { t: 'circle'; c: string; r: number } | { t: 'arc'; c: string; a: string; b: string };
  const addEnt = (e: NewEnt, construction = aux): string => {
    const id = newSkId(sk, e.t === 'line' ? 'l' : e.t === 'circle' ? 'c' : 'r');
    sk.ents.push({ ...e, id, ...(construction ? { aux: true } : {}) } as Ent);
    return id;
  };
  const ptsOf = (e: Ent) => (e.t === 'line' ? [e.a, e.b] : e.t === 'circle' ? [e.c] : [e.c, e.a, e.b]);
  function remove(ids: Iterable<string>) {
    const gone = new Set(ids);
    gone.delete(ORIGIN);
    const loose = new Set<string>();
    for (const e of sk.ents) if (gone.has(e.id) || ptsOf(e).some((p) => gone.has(p))) {
      gone.add(e.id);
      ptsOf(e).forEach((p) => loose.add(p));
    }
    sk.ents = sk.ents.filter((e) => !gone.has(e.id));
    const used = new Set(sk.ents.flatMap(ptsOf));
    for (const p of loose) if (!used.has(p) && p !== ORIGIN) gone.add(p);
    for (const p of gone) delete sk.pts[p];
    sk.cons = sk.cons.filter((c) => !gone.has(c.id) && ![c.a, c.b, c.c].some((x) => x !== undefined && gone.has(x)));
  }

  /* ───────── pointing ───────── */
  const px = (p: V2) => view.toPx(p);
  const mmPerPx = () => 1 / Math.max(1e-9, dist(px([0, 0]), px([1, 0])));
  function hit(at: V2, what: 'any' | 'curve' = 'any'): string | null {
    const s = px(at);
    if (what === 'any') {
      const near = Object.entries(sk.pts).map(([id, p]) => ({ id, d: dist(px(p), s) })).filter((x) => x.d < 9).sort((a, b) => a.d - b.d)[0];
      if (near) return near.id;
    }
    const mm = mmPerPx();
    return sk.ents.map((e) => ({ id: e.id, d: curveDistance(curveOf(sk, e), at) / mm })).filter((x) => x.d < 7).sort((a, b) => a.d - b.d)[0]?.id ?? null;
  }
  function snap(at: V2, e: { shiftKey: boolean }): Snap {
    const s = px(at), mm = mmPerPx();
    const last = start[start.length - 1];
    const near = Object.entries(sk.pts).map(([id, p]) => ({ id, p, d: dist(px(p), s) })).filter((x) => x.d < 10).sort((a, b) => a.d - b.d)[0];
    if (near) return { p: near.p, id: near.id };
    if (e.shiftKey) return { p: at };
    const corner = view.corners().map((p) => ({ p, d: dist(px(p), s) })).filter((x) => x.d < 9).sort((a, b) => a.d - b.d)[0];
    if (corner) return { p: corner.p };
    let level: Snap['level'];
    let p = at;
    if (last && (tool === 'line' || tool === 'slot') && start.length) {
      const d = sub(at, last.p);
      if (Math.abs(d[1]) < Math.abs(d[0]) * 0.06) [level, p] = ['h', [at[0], last.p[1]]];
      else if (Math.abs(d[0]) < Math.abs(d[1]) * 0.06) [level, p] = ['v', [last.p[0], at[1]]];
    }
    const id = hit(at, 'curve');
    if (id) {
      const ent = entOf(sk, id)!, k = curveOf(sk, ent);
      if (k.line && dist(px(pointAt(k, 0.5)), s) < 10) return { p: pointAt(k, 0.5), mid: id };
      return { p: pointAt(k, nearestT(k, at)), on: id, level: undefined };
    }
    // otherwise a tidy grid, as fine as can be told apart
    const grid = [0.1, 0.5, 1, 5, 10, 50, 100].find((g) => g / mm >= 5) ?? 100;
    const r = (v: number) => Math.round(v / grid) * grid;
    return { p: level === 'h' ? [r(p[0]), p[1]] : level === 'v' ? [p[0], r(p[1])] : [r(p[0]), r(p[1])], level };
  }

  /* ───────── the drawing tools ───────── */
  function click(s: Snap) {
    const [a, b] = start;
    switch (tool) {
      case 'line':
        if (!a) return void (start = [s]);
        if (dist(a.p, s.p) < 1e-6) return;
        change(() => {
          const p = point(a), q = point(s);
          const id = addEnt({ t: 'line', a: p, b: q });
          if (s.level && !s.id) addCon({ t: s.level, a: id });
          start = s.id || s.on ? [] : [{ p: sk.pts[q]!, id: q }];
        });
        if (start[0]?.id && sk.pts[start[0].id]) start[0].p = sk.pts[start[0].id]!;
        return;
      case 'rect':
      case 'crect':
        if (!a) return void (start = [s]);
        if (Math.abs(a.p[0] - s.p[0]) < 1e-6 || Math.abs(a.p[1] - s.p[1]) < 1e-6) return;
        start = [];
        return void change(() => {
          const c: V2 = tool === 'rect' ? a.p : [2 * a.p[0] - s.p[0], 2 * a.p[1] - s.p[1]];
          const p1 = tool === 'rect' ? point(a) : addPt(c), p3 = point(s);
          const p2 = addPt([s.p[0], c[1]]), p4 = addPt([c[0], s.p[1]]);
          const l = [[p1, p2], [p2, p3], [p3, p4], [p4, p1]].map(([x, y]) => addEnt({ t: 'line', a: x!, b: y! }));
          l.forEach((id, i) => addCon({ t: i % 2 ? 'v' : 'h', a: id }));
          if (tool === 'crect') addCon({ t: 'mid', a: point(a), b: addEnt({ t: 'line', a: p1, b: p3 }, true) });
        });
      case 'circle':
        if (!a) return void (start = [s]);
        if (dist(a.p, s.p) < 1e-6) return;
        start = [];
        return void change(() => {
          const id = addEnt({ t: 'circle', c: point(a), r: dist(a.p, s.p) });
          if (s.id) addCon({ t: 'on', a: s.id, b: id });
        });
      case 'arc': {
        if (start.length < 2) return void (start = [...start, s]);
        const c = circleThrough(a!.p, b!.p, s.p);
        if (!c) return;
        start = [];
        return void change(() => {
          const p = point(a!), q = point(b!);
          // arcs run anticlockwise, so swap the ends when the third point says otherwise
          const turn = (b!.p[0] - a!.p[0]) * (s.p[1] - a!.p[1]) - (b!.p[1] - a!.p[1]) * (s.p[0] - a!.p[0]);
          addEnt({ t: 'arc', c: addPt(c), a: turn < 0 ? p : q, b: turn < 0 ? q : p });
        });
      }
      case 'poly':
        if (!a) return void (start = [s]);
        if (dist(a.p, s.p) < 1e-6) return;
        start = [];
        return void change(() => {
          const c = point(a), r = dist(a.p, s.p), a0 = Math.atan2(s.p[1] - a.p[1], s.p[0] - a.p[0]);
          const ring = addEnt({ t: 'circle', c, r }, true);
          const ps = Array.from({ length: sides }, (_, i) => (i ? addPt([a.p[0] + r * Math.cos(a0 + (i / sides) * Math.PI * 2), a.p[1] + r * Math.sin(a0 + (i / sides) * Math.PI * 2)]) : point(s)));
          const ls = ps.map((p, i) => addEnt({ t: 'line', a: p, b: ps[(i + 1) % sides]! }));
          ps.forEach((p) => addCon({ t: 'on', a: p, b: ring }));
          ls.slice(1).forEach((l) => addCon({ t: 'eq', a: ls[0]!, b: l }));
        });
      case 'slot': {
        if (start.length < 2) return void (start = [...start, s]);
        const k = slotShape(a!.p, b!.p, s.p);
        if (!k) return;
        start = [];
        return void change(() => {
          const p = point(a!), q = point(b!);
          const [p1, p2, p3, p4] = k.corners.map(addPt) as [string, string, string, string];
          const l1 = addEnt({ t: 'line', a: p1, b: p2 }), l2 = addEnt({ t: 'line', a: p3, b: p4 });
          const r1 = addEnt({ t: 'arc', c: q, a: p2, b: p3 }), r2 = addEnt({ t: 'arc', c: p, a: p4, b: p1 });
          for (const l of [l1, l2]) for (const r of [r1, r2]) addCon({ t: 'tan', a: l, b: r });
          addCon({ t: 'eq', a: r1, b: r2 });
          if (b!.level && !b!.id) addCon({ t: b!.level, a: p, b: q });
        });
      }
      case 'point':
        return void change(() => point(s));
    }
  }
  const circleThrough = (a: V2, b: V2, c: V2): V2 | null => {
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if (Math.abs(d) < 1e-6) return null;
    const q = (p: V2) => p[0] ** 2 + p[1] ** 2;
    return [(q(a) * (b[1] - c[1]) + q(b) * (c[1] - a[1]) + q(c) * (a[1] - b[1])) / d, (q(a) * (c[0] - b[0]) + q(b) * (a[0] - c[0]) + q(c) * (b[0] - a[0])) / d];
  };
  const slotShape = (a: V2, b: V2, w: V2) => {
    const d = sub(b, a), len = Math.hypot(...d);
    if (len < 1e-6) return null;
    const n: V2 = [d[1] / len, -d[0] / len]; // to the right of a → b
    const r = Math.abs((w[0] - a[0]) * n[0] + (w[1] - a[1]) * n[1]);
    if (r < 0.05) return null;
    const at = (p: V2, s: number): V2 => [p[0] + n[0] * r * s, p[1] + n[1] * r * s];
    return { r, corners: [at(a, 1), at(b, 1), at(b, -1), at(a, -1)] };
  };

  /** Cuts away the piece of a curve between its nearest crossings. */
  function trim(id: string, at: V2) {
    const e = entOf(sk, id)!, k = curveOf(sk, e);
    const cuts = sk.ents.filter((o) => o.id !== id).flatMap((o) => crossings(k, curveOf(sk, o)).map((p) => ({ t: nearestT(k, p), p, by: o.id }))).sort((a, b) => a.t - b.t);
    const t = nearestT(k, at), E = 1e-4;
    change(() => {
      if (k.full) {
        if (cuts.length < 2) return remove([id]);
        const next = cuts.find((c) => c.t > t) ?? cuts[0]!, last = [...cuts].reverse().find((c) => c.t < t) ?? cuts[cuts.length - 1]!;
        const c = (e as Ent & { t: 'circle' }).c;
        const from = addPt(next.p), to = addPt(last.p);
        const arc = addEnt({ t: 'arc', c, a: from, b: to }, !!e.aux);
        for (const q of sk.cons) for (const w of ['a', 'b'] as const) if (q[w] === id) q[w] = arc;
        sk.ents = sk.ents.filter((x) => x.id !== id);
        addCon({ t: 'on', a: from, b: next.by });
        addCon({ t: 'on', a: to, b: last.by });
        return;
      }
      const ent = e as Exclude<Ent, { t: 'circle' }>;
      const lo = [...cuts].reverse().find((c) => c.t < t && c.t > E), hi = cuts.find((c) => c.t > t && c.t < 1 - E);
      if (!lo && !hi) return remove([id]);
      const end = ent.b;
      const spare = (p: string) => !sk.ents.some((o) => ptsOf(o).includes(p)) && remove([p]);
      if (lo) {
        const p = addPt(lo.p);
        addCon({ t: 'on', a: p, b: lo.by });
        ent.b = p;
      }
      if (hi) {
        const p = addPt(hi.p);
        addCon({ t: 'on', a: p, b: hi.by });
        if (lo) {
          const other = addEnt(ent.t === 'line' ? { t: 'line', a: p, b: end } : { t: 'arc', c: ent.c, a: p, b: end }, !!ent.aux);
          if (ent.t === 'line') addCon({ t: 'par', a: id, b: other });
        } else {
          const old = ent.a;
          ent.a = p;
          spare(old);
        }
      } else spare(end);
      // a length no longer means what it did
      sk.cons = sk.cons.filter((c) => !(c.t === 'dist' && c.a === id && !c.b) && !(c.t === 'mid' && c.b === id));
    }, 'That piece could not be cut away.');
  }

  /* ───────── constraints ───────── */
  function ruleFor(t: ConKind): Omit<Con, 'id'>[] | null {
    const ids = [...sel];
    const ps = ids.filter((i) => i in sk.pts), es = ids.map((i) => entOf(sk, i)).filter((e): e is Ent => !!e);
    const lines = es.filter((e) => e.t === 'line'), rounds = es.filter((e) => e.t !== 'line');
    if (ids.some((i) => sk.cons.some((c) => c.id === i))) return null;
    const pairs = <T extends { id: string }>(l: T[]) => l.slice(1).map((e) => ({ t, a: l[0]!.id, b: e.id }));
    switch (t) {
      case 'h':
      case 'v':
        if (lines.length && !ps.length && !rounds.length) return lines.map((l) => ({ t, a: l.id }));
        return ps.length > 1 && !es.length ? ps.slice(1).map((p) => ({ t, a: ps[0]!, b: p })) : null;
      case 'par':
        return lines.length > 1 && lines.length === ids.length ? pairs(lines) : null;
      case 'perp':
        return lines.length === 2 && ids.length === 2 ? pairs(lines) : null;
      case 'eq':
        return ids.length > 1 && (lines.length === ids.length || rounds.length === ids.length) ? pairs(es) : null;
      case 'tan':
        return ids.length === 2 && es.length === 2 && rounds.length ? pairs(es) : null;
      case 'conc':
        return rounds.length > 1 && rounds.length === ids.length ? pairs(rounds) : null;
      case 'mid':
        return ps.length === 1 && lines.length === 1 && ids.length === 2 ? [{ t, a: ps[0]!, b: lines[0]!.id }] : null;
      case 'coin':
        if (ps.length > 1 && !es.length) return ps.slice(1).map((p) => ({ t, a: ps[0]!, b: p }));
        return ps.length === 1 && es.length === 1 ? [{ t: 'on', a: ps[0]!, b: es[0]!.id }] : null;
      case 'sym':
        return ps.length === 2 && lines.length === 1 && ids.length === 3 ? [{ t, a: ps[0]!, b: ps[1]!, c: lines[0]!.id }] : null;
      case 'fix':
        return ps.length && ps.length === ids.length && !ps.includes(ORIGIN) ? ps.map((p) => ({ t, a: p, at: [...sk.pts[p]!] as V2 })) : null;
      default:
        return null;
    }
  }
  function applyRule(t: ConKind) {
    const list = ruleFor(t);
    if (!list) return view.say(`Pick what it is for first: ${RULES.find((r) => r[0] === t)![2].toLowerCase()}.`);
    change(() => list.forEach(addCon));
    sel.clear();
    render();
    paintBar();
  }

  /* ───────── dimensions ───────── */
  /** What to measure between the picked things, given where the label goes. */
  function dimFor(ids: string[], at: V2): Omit<Con, 'id'> | null {
    const [x, y] = ids as [string, string?];
    const ex = entOf(sk, x), ey = y ? entOf(sk, y) : undefined;
    if (ex && !y) return ex.t === 'line' ? { t: 'dist', a: x, at } : { t: ex.t === 'circle' ? 'dia' : 'rad', a: x, at };
    if (!y) return null;
    // a circle counts as its middle
    const pt = (id: string, e?: Ent) => (e && e.t !== 'line' ? e.c : id);
    const a = pt(x, ex), b = pt(y, ey);
    const la = ex?.t === 'line' ? ex : null, lb = ey?.t === 'line' ? ey : null;
    if (la && lb) {
      const p = sub(sk.pts[la.b]!, sk.pts[la.a]!), q = sub(sk.pts[lb.b]!, sk.pts[lb.a]!);
      const flat = Math.abs(p[0] * q[1] - p[1] * q[0]) < 0.01 * Math.hypot(...p) * Math.hypot(...q);
      return flat ? { t: 'dist', a: la.a, b: lb.id, at } : { t: 'ang', a: x, b: y, at };
    }
    if (la) return { t: 'dist', a: b, b: x, at };
    if (lb) return { t: 'dist', a, b: y, at };
    if (a === b) return null;
    const p = sk.pts[a]!, q = sk.pts[b]!;
    // beside the two points: up and down only; above or below: left to right only; between: straight across
    const inX = at[0] > Math.min(p[0], q[0]) && at[0] < Math.max(p[0], q[0]), inY = at[1] > Math.min(p[1], q[1]) && at[1] < Math.max(p[1], q[1]);
    return { t: inX && !inY ? 'dx' : inY && !inX ? 'dy' : 'dist', a, b, at };
  }
  function makeDim(ids: string[], at: V2) {
    pend = [];
    const c = dimFor(ids, at);
    if (!c) return render();
    const con: Con = { ...c, id: newSkId(sk, 'd') };
    con.v = Math.round(measure(sk, con) * 100) / 100;
    keep();
    const before = state.rank;
    sk.cons.push(con);
    solve(sk, view.vars());
    if (freedom(sk, view.vars()).rank === before) {
      sk = JSON.parse(undo.pop()!) as Sketch;
      refresh();
      return view.say('The rest of the sketch already decides this size.');
    }
    refresh();
    editDim(con.id);
  }
  function editDim(id: string) {
    const c = sk.cons.find((x) => x.id === id);
    if (!c) return;
    closeInput();
    const at = px(dimShape(c).label);
    const box = h('input', { class: 'cad-dim', type: 'text', 'aria-label': 'Size', spellcheck: 'false' });
    box.value = String(c.v ?? '');
    box.style.left = `${at[0]}px`;
    box.style.top = `${at[1]}px`;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      const text = box.value.trim();
      input = null;
      box.remove();
      if (!ok || !text || text === String(c.v)) return render();
      try {
        const v = num(text, view.vars());
        if (v <= 0 && c.t !== 'dx' && c.t !== 'dy') throw new Error('A size must be more than 0.');
        change(() => (sk.cons.find((x) => x.id === id)!.v = /^\d*\.?\d+$/.test(text) ? v : text), 'That size does not fit with the others.');
      } catch (err) {
        view.say((err as Error).message);
        render();
      }
    };
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    box.addEventListener('blur', () => finish(true));
    view.wrap.append(box);
    input = box;
    box.focus();
    box.select();
  }
  function closeInput() {
    input?.blur();
  }
  /** Lines of a dimension, and where its number goes (sketch mm). */
  function dimShape(c: Con): { lines: V2[][]; label: V2 } {
    const P = (id: string) => sk.pts[id]!;
    const gap = 26 * mmPerPx();
    const across = (p: V2, q: V2, u: V2): { lines: V2[][]; label: V2 } => {
      const n: V2 = [-u[1], u[0]];
      const mid: V2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      const at = c.at ?? [mid[0] + n[0] * gap, mid[1] + n[1] * gap];
      const o = (x: V2): V2 => {
        const s = (at[0] - x[0]) * n[0] + (at[1] - x[1]) * n[1];
        return [x[0] + n[0] * s, x[1] + n[1] * s];
      };
      const a = o(p), b = o(q);
      const t = (x: V2) => (x[0] - a[0]) * u[0] + (x[1] - a[1]) * u[1];
      // a label outside the two arrows gets a longer line
      const ends = [a, b, at].sort((x, y) => t(x) - t(y));
      return { lines: [[p, a], [q, b], [ends[0]!, ends[2]!]], label: at };
    };
    const ea = entOf(sk, c.a), eb = c.b ? entOf(sk, c.b) : undefined;
    const unit = (p: V2, q: V2): V2 => {
      const d = sub(q, p), l = Math.hypot(...d) || 1;
      return [d[0] / l, d[1] / l];
    };
    if (c.t === 'dx') return across(P(c.a), P(c.b!), [1, 0]);
    if (c.t === 'dy') return across(P(c.a), P(c.b!), [0, 1]);
    if ((c.t === 'dia' || c.t === 'rad') && ea && ea.t !== 'line') {
      const m = P(ea.c), r = radius(sk, ea);
      const at = c.at ?? [m[0] + (r + gap) * 0.7, m[1] + (r + gap) * 0.7];
      const u = unit(m, at);
      const edge: V2 = [m[0] + u[0] * r, m[1] + u[1] * r];
      return { lines: [[c.t === 'dia' ? [m[0] - u[0] * r, m[1] - u[1] * r] : m, dist(m, at) > r ? at : edge]], label: at };
    }
    if (c.t === 'ang' && ea?.t === 'line' && eb?.t === 'line') {
      const [s1, s2] = angleSides(sk, ea, eb);
      const p = P(ea.a), d = sub(P(ea.b), p), q = P(eb.a), e = sub(P(eb.b), q), k = d[0] * e[1] - d[1] * e[0];
      const w = sub(q, p), t = Math.abs(k) < 1e-9 ? 0 : (w[0] * e[1] - w[1] * e[0]) / k;
      const x: V2 = [p[0] + d[0] * t, p[1] + d[1] * t];
      const a0 = Math.atan2(d[1] * s1, d[0] * s1), a1 = Math.atan2(e[1] * s2, e[0] * s2);
      const turn = Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0));
      const at = c.at ?? [x[0] + 1.6 * gap * Math.cos(a0 + turn / 2), x[1] + 1.6 * gap * Math.sin(a0 + turn / 2)];
      const r = dist(x, at);
      return { lines: [Array.from({ length: 19 }, (_, i): V2 => [x[0] + r * Math.cos(a0 + (turn * i) / 18), x[1] + r * Math.sin(a0 + (turn * i) / 18)])], label: at };
    }
    if (ea?.t === 'line' && !c.b) return across(P(ea.a), P(ea.b), unit(P(ea.a), P(ea.b)));
    const l = eb?.t === 'line' ? eb : ea?.t === 'line' ? ea : null;
    if (l) {
      const p = P(l === eb ? c.a : c.b!), a = P(l.a), u = unit(a, P(l.b)), s = (p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1];
      return across(p, [a[0] + u[0] * s, a[1] + u[1] * s], [-u[1], u[0]]);
    }
    return across(P(c.a), P(c.b!), unit(P(c.a), P(c.b!)));
  }

  /* ───────── drawing it ───────── */
  const path = (pts: V2[], close = false) => pts.map((p, i) => {
    const [x, y] = px(p);
    return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join('') + (close ? 'Z' : '');
  const curve = (e: Ent) => {
    const k = curveOf(sk, e);
    const n = k.line ? 1 : Math.max(8, Math.ceil(Math.abs(k.sweep) / 0.09));
    return path(Array.from({ length: n + 1 }, (_, i) => pointAt(k, i / n)));
  };
  function render() {
    if (!on) return void view.svg.replaceChildren();
    let out = '';
    for (const r of areas) out += `<path class="area" fill-rule="evenodd" d="${path(flatten(r.outer), true)}${r.holes.map((x) => path(flatten(x), true)).join('')}"/>`;
    const far = 4000;
    out += `<path class="axis" d="${path([[-far, 0], [far, 0]])}${path([[0, -far], [0, far]])}"/>`;
    const mark = (id: string) => `${sel.has(id) || pend.includes(id) ? ' sel' : ''}${hover === id ? ' hot' : ''}${state.settled.has(id) ? ' set' : ''}`;
    for (const e of sk.ents) out += `<path class="ent${e.aux ? ' aux' : ''}${mark(e.id)}" d="${curve(e)}"/>`;
    const used = new Set(sk.ents.flatMap(ptsOf));
    for (const [id, p] of Object.entries(sk.pts)) {
      const [x, y] = px(p);
      out += id === ORIGIN ? `<circle class="origin${mark(id)}" cx="${x}" cy="${y}" r="5"/>` : used.has(id) ? `<circle class="pt${mark(id)}" cx="${x}" cy="${y}" r="3.2"/>` : `<path class="pt lone${mark(id)}" d="M${x - 6} ${y}h12M${x} ${y - 6}v12"/>`;
    }
    // constraint badges, side by side next to what they hold
    const spots = new Map<string, number>();
    for (const c of sk.cons) if (!isDim(c) && c.t !== 'coin' && c.t !== 'on') {
      for (const id of c.t === 'eq' || c.t === 'par' ? [c.a, c.b!] : [c.a]) {
        const e = entOf(sk, id);
        const at = e ? px(pointAt(curveOf(sk, e), 0.5)) : sk.pts[id] ? px(sk.pts[id]!) : null;
        if (!at) continue;
        const n = spots.get(id) ?? 0;
        spots.set(id, n + 1);
        out += `<g class="rule${mark(c.id)}" data-con="${c.id}" transform="translate(${(at[0] + 11 + n * 17).toFixed(1)} ${(at[1] - 13).toFixed(1)})"><rect x="-8" y="-8" width="16" height="16" rx="4"/><text y="4">${RULES.find((r) => r[0] === c.t)?.[3] ?? ''}</text></g>`;
      }
    }
    const vars = view.vars();
    for (const c of sk.cons) if (isDim(c)) {
      const d = dimShape(c), [x, y] = px(d.label);
      let v = '?';
      try {
        v = neat(num(c.v ?? 0, vars));
      } catch { /* a missing variable */ }
      const text = `${c.t === 'dia' ? '⌀' : c.t === 'rad' ? 'R' : ''}${v}${c.t === 'ang' ? '°' : ''}${typeof c.v === 'string' && /[\p{L}]/u.test(c.v) ? ' ƒ' : ''}`;
      const w = text.length * 7.4 + 12;
      out += `<g class="dim${mark(c.id)}" data-con="${c.id}"><path d="${d.lines.map((l) => path(l)).join('')}"/><rect x="${x - w / 2}" y="${y - 10}" width="${w}" height="20" rx="5"/><text x="${x}" y="${y + 4.5}">${esc(text)}</text></g>`;
    }
    out += ghost();
    view.svg.innerHTML = out;
  }
  /** What the next click would make. */
  function ghost(): string {
    if (!now || tool === 'select' || tool === 'trim') return '';
    const [a, b] = start, p = now.p;
    let d = '';
    const ring = (c: V2, r: number) => path(Array.from({ length: 49 }, (_, i): V2 => [c[0] + r * Math.cos((i * Math.PI) / 24), c[1] + r * Math.sin((i * Math.PI) / 24)]));
    if (a && tool === 'line') d = path([a.p, p]);
    if (a && tool === 'rect') d = path([a.p, [p[0], a.p[1]], p, [a.p[0], p[1]]], true);
    if (a && tool === 'crect') d = path([p, [2 * a.p[0] - p[0], p[1]], [2 * a.p[0] - p[0], 2 * a.p[1] - p[1]], [p[0], 2 * a.p[1] - p[1]]], true);
    if (a && tool === 'circle') d = ring(a.p, dist(a.p, p));
    if (a && tool === 'poly') {
      const r = dist(a.p, p), a0 = Math.atan2(p[1] - a.p[1], p[0] - a.p[0]);
      d = path(Array.from({ length: sides }, (_, i): V2 => [a.p[0] + r * Math.cos(a0 + (i / sides) * Math.PI * 2), a.p[1] + r * Math.sin(a0 + (i / sides) * Math.PI * 2)]), true);
    }
    if (a && (tool === 'arc' || tool === 'slot')) {
      d = path([a.p, b?.p ?? p]);
      const c = b && tool === 'arc' ? circleThrough(a.p, b.p, p) : null;
      if (b && c) {
        const r = dist(a.p, c), A = Math.atan2(a.p[1] - c[1], a.p[0] - c[0]);
        const to = (q: V2) => ((Math.atan2(q[1] - c[1], q[0] - c[0]) - A) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        const s = to(p) < to(b.p) ? to(b.p) : to(b.p) - 2 * Math.PI;
        d = path(Array.from({ length: 33 }, (_, i): V2 => [c[0] + r * Math.cos(A + (s * i) / 32), c[1] + r * Math.sin(A + (s * i) / 32)]));
      }
      const k = b && tool === 'slot' ? slotShape(a.p, b.p, p) : null;
      if (b && k) d = path(k.corners, true) + ring(a.p, k.r) + ring(b.p, k.r);
    }
    const [x, y] = px(p);
    let size = '';
    if (a) {
      const L = dist(a.p, p);
      size = tool === 'line' ? neat(L) : tool === 'circle' ? `⌀${neat(2 * L)}` : tool === 'rect' ? `${neat(Math.abs(p[0] - a.p[0]))} × ${neat(Math.abs(p[1] - a.p[1]))}` : tool === 'crect' ? `${neat(2 * Math.abs(p[0] - a.p[0]))} × ${neat(2 * Math.abs(p[1] - a.p[1]))}` : '';
    }
    const kind = now.id ? 'point' : now.mid ? 'mid' : now.on ? 'on' : now.level ? 'level' : '';
    return `<path class="ghost" d="${d}"/>${tool === 'dim' ? '' : `<circle class="aim ${kind}" cx="${x}" cy="${y}" r="${kind && kind !== 'level' ? 7 : 3}"/>`}${size ? `<text class="size" x="${x + 14}" y="${y - 10}">${size}</text>` : ''}`;
  }

  /* ───────── the toolbar ───────── */
  const bar = h('div', { class: 'cad-tools' });
  const status = h('span', { class: 'cad-state' });
  const toolBtns = new Map<Tool, HTMLButtonElement>();
  const ruleBtns = new Map<ConKind, HTMLButtonElement>();
  const n = h('input', { type: 'number', min: '3', max: '24', value: '6', class: 'cad-n', title: 'Number of sides', 'aria-label': 'Number of sides' });
  n.addEventListener('input', () => (sides = Math.min(24, Math.max(3, Math.round(n.valueAsNumber) || 6))));
  const auxBtn = h('button', { type: 'button', class: 'cad-tool', title: 'Construction: a helper line that makes no shape (Q)' }, icon('aux'), h('span', {}, 'Construction'));
  auxBtn.addEventListener('click', toggleAux);
  function build() {
    const make = h('div', { class: 'cad-group' });
    for (const [t, name, tip] of TOOLS) {
      const b = h('button', { type: 'button', class: 'cad-tool', title: `${name}. ${tip}` }, icon(t), h('span', {}, name));
      b.addEventListener('click', () => use(t));
      toolBtns.set(t, b);
      make.append(b);
      if (t === 'poly') make.append(n);
    }
    make.append(auxBtn);
    const rules = h('div', { class: 'cad-group cad-rules', role: 'group', 'aria-label': 'Constraints' });
    for (const [t, name, tip, sign] of RULES) {
      const b = h('button', { type: 'button', class: 'cad-rule', title: `${name}. ${tip}` }, sign);
      b.setAttribute('aria-label', name);
      b.addEventListener('click', () => applyRule(t));
      ruleBtns.set(t, b);
      rules.append(b);
    }
    bar.append(make, rules, status);
  }
  build();
  function paintBar() {
    toolBtns.forEach((b, t) => b.setAttribute('aria-pressed', String(t === tool)));
    ruleBtns.forEach((b, t) => b.classList.toggle('dim-out', !ruleFor(t)));
    n.hidden = tool !== 'poly';
    auxBtn.setAttribute('aria-pressed', String(aux));
    status.textContent = !sk.ents.length ? '' : state.free === 0 ? '✓ Fully defined' : `${state.free} still free`;
    status.classList.toggle('ok', state.free === 0);
    status.title = state.free === 0 ? 'Every size and place is decided' : 'Blue lines can still move. Add dimensions or constraints to decide them.';
  }
  function use(t: Tool) {
    closeInput();
    tool = t;
    start = [];
    pend = [];
    sel.clear();
    view.canvas.style.cursor = t === 'select' ? '' : 'crosshair';
    paintBar();
    render();
    view.onChange();
  }
  function toggleAux() {
    const es = sk.ents.filter((e) => sel.has(e.id));
    if (es.length) {
      const to = !es.every((e) => e.aux);
      return void change(() => es.forEach((e) => (to ? (e.aux = true) : delete e.aux)));
    }
    aux = !aux;
    paintBar();
  }

  /* ───────── events from the studio ───────── */
  const conAt = (e: PointerEvent) => (document.elementsFromPoint(e.clientX, e.clientY).map((x) => (x as Element).closest?.('[data-con]')).find(Boolean) as SVGElement | undefined)?.dataset.con;
  return {
    bar,
    get tool() { return tool; },
    get hint() { return tool === 'dim' && pend.length ? 'Click a second thing, or click where the size should go.' : HINT[tool]; },
    get sketch() { return sk; },
    render,
    use,
    open(s: Sketch) {
      sk = structuredClone(s);
      solve(sk, view.vars());
      on = true;
      aux = false;
      undo = [];
      redo = [];
      hover = null;
      now = null;
      use(sk.ents.length ? 'select' : 'line');
      refresh();
    },
    close() {
      closeInput();
      on = false;
      view.canvas.style.cursor = '';
      view.svg.replaceChildren();
    },
    undo: () => step(undo, redo),
    redo: () => step(redo, undo),
    canUndo: () => undo.length > 0,
    canRedo: () => redo.length > 0,
    down(e: PointerEvent, at: V2): boolean {
      closeInput();
      const con = tool === 'select' || tool === 'dim' ? conAt(e) : undefined;
      if (con) {
        const c = sk.cons.find((x) => x.id === con)!;
        drag = { ids: [], at, con: c, moved: false, before: JSON.stringify(sk) };
        return true;
      }
      if (tool !== 'select') return true;
      const id = hit(at);
      if (!id) return false;
      const ent = entOf(sk, id);
      const group = sel.has(id) ? [...sel] : [id];
      const ids = new Set(group.flatMap((g) => {
        const x = entOf(sk, g);
        return x ? ptsOf(x) : g in sk.pts ? [g] : [];
      }));
      // dragging the rim of a circle changes its size
      const rim = ent?.t === 'circle' && group.length === 1 ? ent.id : undefined;
      drag = { ids: rim ? [] : [...ids].map((p) => ({ id: p, from: [...sk.pts[p]!] as V2 })), at, circle: rim, moved: false, before: JSON.stringify(sk) };
      return true;
    },
    move(e: PointerEvent, at: V2) {
      if (drag) {
        if (!drag.moved && dist(px(at), px(drag.at)) < 4) return;
        drag.moved = true;
        if (drag.con) {
          if (isDim(drag.con)) drag.con.at = at;
          return render();
        }
        if (drag.circle) {
          const c = entOf(sk, drag.circle) as Ent & { t: 'circle' };
          const was = c.r;
          c.r = Math.max(0.05, dist(sk.pts[c.c]!, at));
          if (!solve(sk, view.vars())) c.r = was;
        } else {
          const d = sub(at, drag.at);
          solve(sk, view.vars(), drag.ids.map((p) => ({ id: p.id, to: [p.from[0] + d[0], p.from[1] + d[1]] })));
        }
        areas = regions(sk);
        return render();
      }
      now = snap(at, e);
      hover = tool === 'select' || tool === 'dim' ? (conAt(e) ?? hit(at)) : tool === 'trim' ? hit(at, 'curve') : null;
      view.canvas.style.cursor = tool !== 'select' ? 'crosshair' : hover ? 'pointer' : '';
      render();
    },
    up(e: PointerEvent, at: V2, clicked: boolean) {
      const d = drag;
      drag = null;
      if (d?.moved) {
        undo.push(d.before);
        redo = [];
        return refresh();
      }
      if (!clicked) return;
      if (d?.con) {
        if (isDim(d.con)) return editDim(d.con.id);
        if (!e.shiftKey) sel.clear();
        sel.add(d.con.id);
        paintBar();
        return render();
      }
      if (tool === 'select') {
        const id = hit(at);
        if (!e.shiftKey && !e.ctrlKey && !id) sel.clear();
        // clicking adds to the selection, clicking again takes away: constraints often need two things
        if (id) sel.has(id) ? sel.delete(id) : sel.add(id);
        paintBar();
        render();
        return view.onChange();
      }
      if (tool === 'trim') {
        const id = hit(at, 'curve');
        if (id) trim(id, at);
        return;
      }
      if (tool === 'dim') {
        const id = hit(at);
        if (id && !pend.includes(id)) pend.push(id);
        const first = pend[0] && entOf(sk, pend[0]);
        if (pend.length && (!id || (first && first.t !== 'line' && pend.length === 1 && false))) return makeDim(pend, at);
        if (pend.length === 2 && id) {
          const [p, q] = pend.map((x) => entOf(sk, x));
          // two points wait for a third click, which says which way to measure
          if (p?.t === 'line' || q?.t === 'line') return makeDim(pend, now?.p ?? at);
        }
        if (pend.length > 2) pend = pend.slice(-2);
        render();
        return view.onChange();
      }
      now = snap(at, e);
      click(now);
      render();
    },
    leave() {
      now = null;
      hover = null;
      render();
    },
    /** True when the key was used. */
    key(e: KeyboardEvent): boolean {
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (k === 'escape') {
        if (start.length || pend.length) {
          start = [];
          pend = [];
          render();
        } else if (tool !== 'select') use('select');
        else {
          sel.clear();
          paintBar();
          render();
        }
        return true;
      }
      if (k === 'delete' || k === 'backspace') {
        if (sel.size) change(() => remove(sel));
        sel.clear();
        refresh();
        return true;
      }
      const t = ({ l: 'line', r: 'rect', c: 'circle', a: 'arc', t: 'trim', d: 'dim', s: 'select' } as Record<string, Tool>)[k];
      if (t) return use(t), true;
      if (k === 'q') return toggleAux(), true;
      return false;
    },
  };
}
export type Sketcher = ReturnType<typeof createSketcher>;
