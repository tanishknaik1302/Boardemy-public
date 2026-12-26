/**
 * SANDBOX programs: the typed code library, and what the blocks turn into.
 *
 * A program is plain JavaScript (a safe subset, run by the small interpreter below, never by eval), with
 * commands such as add("box", …), turn("y", 45) and push(2). Commands outside whenSimulates(…) build the
 * design. The ones inside run in the Simulation space, where wait(1) really waits a second.
 */
import { parse } from 'acorn';
import { makeGroup, newId } from '../shapes/geometry';
import { HOLE_COLOR, KIND_LABEL, PALETTE, type Shape, type ShapeKind } from '../shapes/types';
import { FLOORS, MATERIALS, PLANETS } from './sim/physics';

export const COLOURS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'white', 'grey', 'black', 'brown'];
export const KINDS = (Object.keys(KIND_LABEL) as ShapeKind[]).filter((k) => k !== 'text' && k !== 'group');
const MAX_SHAPES = 400;
const MAX_STEPS = 300000;
const MAX_DEPTH = 80;

export class ProgramError extends Error {
  constructor(msg: string, public line = 0) {
    super(msg);
  }
}

/* ───────── the interpreter ───────── */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;
type Value = unknown;
/** What a running program hands back when it pauses: seconds to wait. */
type Run<T> = Generator<number, T, void>;
type Native = (...args: Value[]) => Value;
class Wait { constructor(readonly seconds: number) {} }
class Fn { constructor(readonly node: Node, readonly scope: Scope) {} }
class Scope {
  readonly vars = new Map<string, { v: Value; fixed: boolean }>();
  constructor(readonly up: Scope | null) {}
  find(name: string): { v: Value; fixed: boolean } | undefined {
    return this.vars.get(name) ?? this.up?.find(name);
  }
}
type Signal = { t: 'break' } | { t: 'continue' } | { t: 'return'; v: Value } | null;
const BANNED = new Set(['constructor', '__proto__', 'prototype', 'caller', 'callee', 'arguments']);
const MATHS = new Set(['abs', 'ceil', 'floor', 'round', 'sqrt', 'min', 'max', 'pow', 'random', 'sin', 'cos', 'tan', 'atan2', 'hypot', 'sign', 'log', 'exp', 'log10']);

export class Interpreter {
  steps = 0;
  private depth = 0;
  /** Building stops a program that never ends; a simulation lets it carry on in the next frame instead. */
  live = false;
  readonly globals = new Scope(null);
  constructor(natives: Record<string, Native>) {
    for (const [k, v] of Object.entries(natives)) this.globals.vars.set(k, { v, fixed: true });
    this.globals.vars.set('Math', { v: Math, fixed: true });
    this.globals.vars.set('undefined', { v: undefined, fixed: true });
  }

  *run(code: string): Run<void> {
    let ast: Node;
    try {
      ast = parse(code, { ecmaVersion: 2022, locations: true });
    } catch (err) {
      const e = err as { loc?: { line: number }; message: string };
      throw new ProgramError(`I can't read line ${e.loc?.line ?? '?'}: ${e.message.replace(/\s*\(\d+:\d+\)/, '').toLowerCase()}`, e.loc?.line);
    }
    const s = yield* this.block(ast.body, new Scope(this.globals));
    if (s) throw new ProgramError(`"${s.t}" only works inside a loop or a function.`);
  }
  *callFn(f: Value, args: Value[], at?: Node): Run<Value> {
    if (f instanceof Fn) {
      if (++this.depth > MAX_DEPTH) throw this.err('This function keeps running itself. Stop it sooner.', at);
      const s = new Scope(f.scope);
      (f.node.params as Node[]).forEach((p, i) => {
        const id = p.type === 'AssignmentPattern' ? p.left : p;
        if (id.type !== 'Identifier') throw this.err('Give the inputs of a function simple names.', p);
        s.vars.set(id.name, { v: args[i], fixed: false });
      });
      for (const [i, p] of (f.node.params as Node[]).entries()) if (p.type === 'AssignmentPattern' && args[i] === undefined) s.vars.get(p.left.name)!.v = yield* this.ev(p.right, s);
      try {
        if (f.node.body.type !== 'BlockStatement') return yield* this.ev(f.node.body, s);
        const r = yield* this.block(f.node.body.body, s);
        return r?.t === 'return' ? r.v : undefined;
      } finally {
        this.depth--;
      }
    }
    if (typeof f !== 'function') throw this.err('That is not something you can run.', at);
    let out: Value;
    try {
      out = (f as Native)(...args);
    } catch (e) {
      throw e instanceof ProgramError && !e.line ? new ProgramError(e.message, at?.loc?.start.line) : e;
    }
    if (out instanceof Wait) {
      this.steps = 0;
      yield out.seconds;
      return undefined;
    }
    return out;
  }

  private err(msg: string, n?: Node) {
    return new ProgramError(msg, n?.loc?.start.line ?? 0);
  }
  private *tick(n: Node): Run<void> {
    if (++this.steps <= (this.live ? 20000 : MAX_STEPS)) return;
    if (!this.live) throw this.err('That is a lot of steps! Try a smaller loop.', n);
    this.steps = 0;
    yield 0;
  }

  private *block(body: Node[], s: Scope): Run<Signal> {
    for (const n of body) if (n.type === 'FunctionDeclaration') s.vars.set(n.id.name, { v: new Fn(n, s), fixed: false });
    for (const n of body) {
      const r = yield* this.exec(n, s);
      if (r) return r;
    }
    return null;
  }
  private declare(kind: string, id: Node, v: Value, s: Scope) {
    if (id.type !== 'Identifier') throw this.err('Use simple variable names here.', id);
    s.vars.set(id.name, { v, fixed: kind === 'const' });
  }

  private *exec(n: Node, s: Scope): Run<Signal> {
    yield* this.tick(n);
    switch (n.type) {
      case 'ExpressionStatement':
        yield* this.ev(n.expression, s);
        return null;
      case 'VariableDeclaration':
        for (const d of n.declarations) this.declare(n.kind, d.id, d.init ? yield* this.ev(d.init, s) : undefined, s);
        return null;
      case 'FunctionDeclaration':
      case 'EmptyStatement':
        return null;
      case 'BlockStatement':
        return yield* this.block(n.body, new Scope(s));
      case 'IfStatement':
        return (yield* this.ev(n.test, s)) ? yield* this.exec(n.consequent, s) : n.alternate ? yield* this.exec(n.alternate, s) : null;
      case 'ReturnStatement':
        return { t: 'return', v: n.argument ? yield* this.ev(n.argument, s) : undefined };
      case 'BreakStatement':
        return { t: 'break' };
      case 'ContinueStatement':
        return { t: 'continue' };
      case 'WhileStatement':
      case 'DoWhileStatement':
        for (let first = n.type === 'DoWhileStatement'; first || (yield* this.ev(n.test, s)); first = false) {
          const r = yield* this.exec(n.body, s);
          if (r?.t === 'break') break;
          if (r?.t === 'return') return r;
          yield* this.tick(n);
        }
        return null;
      case 'ForStatement': {
        let l = new Scope(s);
        if (n.init) yield* n.init.type === 'VariableDeclaration' ? this.exec(n.init, l) : this.ev(n.init, l);
        while (!n.test || (yield* this.ev(n.test, l))) {
          const r = yield* this.exec(n.body, l);
          if (r?.t === 'break') break;
          if (r?.t === 'return') return r;
          // a fresh copy of the loop variable each time round, as in real JavaScript
          const next = new Scope(s);
          l.vars.forEach((v, k) => next.vars.set(k, { ...v }));
          l = next;
          if (n.update) yield* this.ev(n.update, l);
          yield* this.tick(n);
        }
        return null;
      }
      case 'ForOfStatement': {
        const list = yield* this.ev(n.right, s);
        if (!Array.isArray(list)) throw this.err('"for … of" needs a list, such as count(1, 5).', n);
        for (const v of list) {
          const l = new Scope(s);
          if (n.left.type === 'VariableDeclaration') this.declare(n.left.kind, n.left.declarations[0].id, v, l);
          else yield* this.assign(n.left, v, s);
          const r = yield* this.exec(n.body, l);
          if (r?.t === 'break') break;
          if (r?.t === 'return') return r;
          yield* this.tick(n);
        }
        return null;
      }
    }
    throw this.err(`"${n.type.replace(/Statement|Declaration/, '').toLowerCase()}" does not work here.`, n);
  }

  private *key(n: Node, s: Scope): Run<string | number> {
    const k = n.computed ? yield* this.ev(n.property, s) : n.property.name;
    if (typeof k !== 'number' && typeof k !== 'string') throw this.err('Use a number or a name inside [ ].', n);
    if (BANNED.has(String(k))) throw this.err(`"${k}" is not allowed.`, n);
    return k;
  }
  private *assign(n: Node, v: Value, s: Scope): Run<void> {
    if (n.type === 'Identifier') {
      const slot = s.find(n.name);
      if (!slot) throw this.err(`There is no "${n.name}" yet. Make it first with: let ${n.name} = 0;`, n);
      if (slot.fixed) throw this.err(`"${n.name}" can't be changed.`, n);
      slot.v = v;
    } else if (n.type === 'MemberExpression') {
      const o = yield* this.ev(n.object, s);
      const k = yield* this.key(n, s);
      const plain = Array.isArray(o) || (o !== null && typeof o === 'object' && Object.getPrototypeOf(o) === null);
      if (!plain) throw this.err("You can't change that.", n);
      if (Array.isArray(o) && !(typeof k === 'number' && k >= 0 && k < 100000)) throw this.err('That is not a place in the list.', n);
      (o as Record<string | number, Value>)[k] = v;
    } else throw this.err("You can't put a value there.", n);
  }

  private *ev(n: Node, s: Scope): Run<Value> {
    switch (n.type) {
      case 'Literal':
        if (n.regex) throw this.err('Patterns do not work here.', n);
        return n.value;
      case 'TemplateLiteral': {
        let out = '';
        for (let i = 0; i < n.quasis.length; i++) out += n.quasis[i].value.cooked + (i < n.expressions.length ? String(yield* this.ev(n.expressions[i], s)) : '');
        return out;
      }
      case 'Identifier': {
        const slot = s.find(n.name);
        if (!slot) throw this.err(`I don't know "${n.name}". Check the spelling.`, n);
        return slot.v;
      }
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return new Fn(n, s);
      case 'ArrayExpression': {
        const out: Value[] = [];
        for (const e of n.elements) out.push(e ? yield* this.ev(e, s) : undefined);
        return out;
      }
      case 'ObjectExpression': {
        const out = Object.create(null) as Record<string, Value>;
        for (const p of n.properties) {
          if (p.type !== 'Property' || p.computed) throw this.err('Use simple names in { }.', p);
          const k = String(p.key.name ?? p.key.value);
          if (BANNED.has(k)) throw this.err(`"${k}" is not allowed.`, p);
          out[k] = yield* this.ev(p.value, s);
        }
        return out;
      }
      case 'UnaryExpression': {
        const v = yield* this.ev(n.argument, s);
        if (n.operator === '-') return -(v as number);
        if (n.operator === '+') return +(v as number);
        if (n.operator === '!') return !v;
        if (n.operator === 'typeof') return v instanceof Fn ? 'function' : typeof v;
        break;
      }
      case 'UpdateExpression': {
        const old = Number(yield* this.ev(n.argument, s));
        const v = n.operator === '++' ? old + 1 : old - 1;
        yield* this.assign(n.argument, v, s);
        return n.prefix ? v : old;
      }
      case 'BinaryExpression': {
        const v = this.op(n.operator, yield* this.ev(n.left, s), yield* this.ev(n.right, s));
        if (v === undefined) break;
        return v;
      }
      case 'LogicalExpression': {
        const a = yield* this.ev(n.left, s);
        if (n.operator === '&&' ? !a : n.operator === '||' ? a : a !== null && a !== undefined) return a;
        return yield* this.ev(n.right, s);
      }
      case 'ConditionalExpression':
        return (yield* this.ev(n.test, s)) ? yield* this.ev(n.consequent, s) : yield* this.ev(n.alternate, s);
      case 'AssignmentExpression': {
        let v = n.operator === '=' ? undefined : yield* this.ev(n.left, s);
        const r = yield* this.ev(n.right, s);
        v = n.operator === '=' ? r : this.op(n.operator.slice(0, -1), v, r);
        yield* this.assign(n.left, v, s);
        return v;
      }
      case 'MemberExpression': {
        const o = yield* this.ev(n.object, s);
        const k = yield* this.key(n, s);
        if (o === null || o === undefined) throw this.err('There is nothing there to look inside.', n);
        if ((Array.isArray(o) || typeof o === 'string') && (k === 'length' || typeof k === 'number')) return o[k as number];
        if (o === Math && typeof k === 'string' && (MATHS.has(k) || k === 'PI' || k === 'E')) return Math[k as 'PI'];
        if (typeof o === 'object' && Object.getPrototypeOf(o) === null) return (o as Record<string, Value>)[k];
        throw this.err(`I don't know ".${k}" here.`, n);
      }
      case 'CallExpression': {
        yield* this.tick(n);
        const args: Value[] = [];
        // list.push(x) and list.pop()
        if (n.callee.type === 'MemberExpression' && !n.callee.computed && ['push', 'pop'].includes(n.callee.property.name)) {
          const o = yield* this.ev(n.callee.object, s);
          if (!Array.isArray(o)) throw this.err('Only lists have that.', n);
          if (n.callee.property.name === 'pop') return o.pop();
          for (const a of n.arguments) o.push(yield* this.ev(a, s));
          if (o.length > 100000) throw this.err('That list is too long.', n);
          return o.length;
        }
        const f = yield* this.ev(n.callee, s);
        for (const a of n.arguments) args.push(yield* this.ev(a, s));
        return yield* this.callFn(f, args, n);
      }
    }
    throw this.err('This bit of code does not work here.', n);
  }
  private op(o: string, a: Value, b: Value): Value {
    const x = a as number, y = b as number;
    switch (o) {
      case '+': return typeof a === 'string' || typeof b === 'string' ? `${a}${b}`.slice(0, 10000) : x + y;
      case '-': return x - y;
      case '*': return x * y;
      case '/': return x / y;
      case '%': return x % y;
      case '**': return x ** y;
      case '<': return x < y;
      case '<=': return x <= y;
      case '>': return x > y;
      case '>=': return x >= y;
      // eslint-disable-next-line eqeqeq
      case '==': return a == b;
      // eslint-disable-next-line eqeqeq
      case '!=': return a != b;
      case '===': return a === b;
      case '!==': return a !== b;
    }
    return undefined;
  }
}

/* ───────── values handed to commands ───────── */
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r2 = (v: number) => Math.round(v * 100) / 100;
const RAD = Math.PI / 180;
const num = (v: Value, d = 0) => {
  if (v === undefined) return d;
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
function oneOf<T>(v: Value, list: readonly T[], names: (t: T) => string[], what: string): T {
  const w = String(v).toLowerCase();
  const hit = list.find((t) => names(t).includes(w));
  if (hit === undefined) throw new ProgramError(`I don't know the ${what} "${v}". Try ${list.slice(0, 6).map((t) => `"${names(t)[0]}"`).join(', ')}.`);
  return hit;
}
const colourOf = (v: Value): string => {
  const w = String(v ?? 'blue').toLowerCase();
  if (w === 'random') return PALETTE[Math.floor(Math.random() * 8)]!;
  if (/^#[0-9a-f]{6}$/.test(w)) return w;
  return PALETTE[COLOURS.indexOf(oneOf(w === 'gray' ? 'grey' : w, COLOURS, (c) => [c], 'colour'))]!;
};
const kindOf = (v: Value): ShapeKind => {
  const w = String(v).toLowerCase();
  return oneOf(({ ball: 'sphere', ring: 'torus', dome: 'halfsphere', cube: 'box' } as Record<string, string>)[w] ?? w, KINDS, (k) => [k], 'shape');
};

/** Plain helpers that work everywhere. Angles are in degrees. */
const HELPERS: Record<string, Native> = {
  sin: (a) => Math.round(Math.sin(num(a) * RAD) * 1e9) / 1e9,
  cos: (a) => Math.round(Math.cos(num(a) * RAD) * 1e9) / 1e9,
  tan: (a) => Math.round(Math.tan(num(a) * RAD) * 1e9) / 1e9,
  asin: (x) => Math.asin(num(x)) / RAD,
  acos: (x) => Math.acos(num(x)) / RAD,
  atan: (x) => Math.atan(num(x)) / RAD,
  random: (a, b) => {
    const lo = Math.ceil(Math.min(num(a), num(b))), hi = Math.floor(Math.max(num(a), num(b)));
    return lo + Math.floor(Math.random() * (hi - lo + 1));
  },
  limit: (v, lo, hi) => clamp(num(v), num(lo), num(hi)),
  isPrime: (v) => {
    const n = num(v);
    if (n < 2 || !Number.isInteger(n)) return false;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) return false;
    return true;
  },
  count: (a, b, by) => {
    const from = num(a), to = num(b), st = Math.abs(num(by, 1)) || 1;
    if (Math.abs(to - from) / st > 50000) throw new ProgramError('That is a lot of steps! Try a smaller loop.');
    const out: number[] = [];
    if (from <= to) for (let v = from; v <= to + 1e-9; v += st) out.push(v);
    else for (let v = from; v >= to - 1e-9; v -= st) out.push(v);
    return out;
  },
};

/* ───────── building ───────── */
class Builder {
  shapes: Shape[] = [];
  last: Shape | null = null;
  material: string | null = null;
  handlers: Fn[] = [];

  private it(): Shape {
    if (!this.last) throw new ProgramError('Add a shape first, then change it.');
    return this.last;
  }
  private push(s: Shape) {
    if (this.shapes.length >= MAX_SHAPES) throw new ProgramError(`That is more than ${MAX_SHAPES} shapes. Try a smaller number.`);
    this.shapes.push(s);
    this.last = s;
  }
  private make(kind: ShapeKind, w: number, d: number, hh: number, x: number, y: number, up: number, color: string): Shape {
    const sz = (v: number) => r2(clamp(v, 0.5, 400));
    const s: Shape = {
      id: newId(), kind,
      // people's x / y are left-right / front-back on the workplane; the editor's z axis points to the front
      pos: { x: r2(clamp(x, -500, 500)), y: r2(clamp(up, -200, 500)), z: r2(clamp(-y, -500, 500)) },
      size: { x: sz(w), y: sz(hh), z: sz(d) },
      rot: { x: 0, y: 0, z: 0 },
      color, hole: false,
      params: kind === 'cylinder' || kind === 'cone' ? { sides: 32 } : {},
      flip: { x: false, y: false, z: false },
    };
    this.push(s);
    return s;
  }
  /** Shapes with rounded edges become one-part groups: the shape engine rounds them when it bakes the group. */
  finish() {
    this.shapes = this.shapes.map((s) => (s.round && s.kind !== 'group' ? makeGroup([s]) ?? s : s));
  }
  private join(assembly: boolean) {
    const parts = this.shapes;
    if (parts.length < 2) throw new ProgramError(`Add two or more shapes before you ${assembly ? 'assemble' : 'group'} them.`);
    const g = makeGroup(assembly ? parts.map((s) => (s.round && s.kind !== 'group' ? makeGroup([s]) ?? s : s)) : parts);
    if (!g) throw new ProgramError('The holes cut everything away.');
    if (assembly) g.assembly = true;
    this.shapes = [g];
    this.last = g;
  }

  readonly commands: Record<string, Native> = {
    add: (kind, w, d, hh, x, y, up, c) => void this.make(kindOf(kind), num(w, 20), num(d, 20), num(hh, 20), num(x), num(y), num(up), colourOf(c)),
    wheel: (dia, width, x, y, c) => {
      const D = num(dia, 24), W = num(width, 8);
      this.make('cylinder', D, D, W, num(x), num(y), D / 2 - W / 2, colourOf(c ?? 'black')).rot.x = 90;
    },
    turn: (axis, deg) => {
      const s = this.it();
      const a = oneOf(axis, ['x', 'y', 'z'] as const, (k) => [k, { x: 'forwards', y: 'spin', z: 'sideways' }[k]], 'way to turn');
      s.rot[a] = r2((((s.rot[a] + num(deg)) % 360) + 360) % 360);
    },
    move: (x, y, up) => {
      const s = this.it();
      s.pos = { x: r2(s.pos.x + num(x)), y: r2(s.pos.y + num(up)), z: r2(s.pos.z - num(y)) };
    },
    resize: (w, d, hh) => {
      const sz = (v: Value) => r2(clamp(num(v), 0.5, 400));
      this.it().size = { x: sz(w), y: sz(hh), z: sz(d) };
    },
    paint: (c) => {
      const s = this.it();
      if (!s.hole) s.color = colourOf(c);
    },
    hole: () => {
      const s = this.it();
      s.hole = true;
      s.color = HOLE_COLOR;
    },
    roundEdges: (mm) => {
      const r = clamp(num(mm, 2), 0, 50);
      if (r > 0) this.it().round = r;
      else delete this.it().round;
    },
    copy: (x, y, up) => {
      const s = this.it();
      const c: Shape = { ...structuredClone(s), id: newId() };
      c.pos = { x: r2(s.pos.x + num(x)), y: r2(s.pos.y + num(up)), z: r2(s.pos.z - num(y)) };
      this.push(c);
    },
    group: () => this.join(false),
    assemble: () => this.join(true),
    clear: () => {
      this.shapes = [];
      this.last = null;
    },
    ring: (n, kind, radius, size, up, c) => {
      const N = this.amount(n), S = num(size, 10), R = num(radius, 40);
      for (let k = 0; k < N; k++) {
        const a = (360 * k) / N;
        this.make(kindOf(kind), S, S, S, R * Math.cos(a * RAD), R * Math.sin(a * RAD), num(up), colourOf(c)).rot.y = r2(a);
      }
    },
    row: (n, kind, size, gap, y, c) => {
      const N = this.amount(n), S = num(size, 10), step = S + num(gap);
      for (let k = 0; k < N; k++) this.make(kindOf(kind), S, S, S, (k - (N - 1) / 2) * step, num(y), 0, colourOf(c));
    },
    grid: (a, b, kind, size, gap, c) => {
      const A = this.amount(a), B = this.amount(b), S = num(size, 10), step = S + num(gap);
      for (let i = 0; i < A; i++) for (let j = 0; j < B; j++) this.make(kindOf(kind), S, S, S, (i - (A - 1) / 2) * step, -(j - (B - 1) / 2) * step, 0, colourOf(c));
    },
    stack: (n, kind, size, x, y, c) => {
      const N = this.amount(n), S = num(size, 10);
      for (let k = 0; k < N; k++) this.make(kindOf(kind), S, S, S, num(x), num(y), k * S, colourOf(c));
    },
    material: (m) => {
      this.material = oneOf(m, MATERIALS, (t) => [t.id], 'material').id;
    },
    whenSimulates: (f) => {
      if (!(f instanceof Fn)) throw new ProgramError('Write it like this: whenSimulates(() => { drive(2); });');
      this.handlers.push(f);
    },
  };
  private amount = (v: Value) => clamp(Math.floor(num(v)), 0, MAX_SHAPES);
}

/* ───────── the simulation side ───────── */
/** What a running program can do to the project it belongs to (see sim/space.ts). */
export interface SimApi {
  push(newtons: number, angle: number, height: number, seconds: number): void;
  drive(turnsPerSecond: number): void;
  steer(amount: number): void;
  brake(): void;
  gravity(g: number): void;
  floor(mu: number): void;
  wind(speed: number, angle: number): void;
  say(text: string): void;
  /** m/s */ speed(): number;
  /** degrees */ tilt(): number;
  /** mm from where it started */ distance(): number;
  /** seconds */ time(): number;
}
const SIM_NAMES = ['push', 'drive', 'steer', 'brake', 'gravity', 'floor', 'wind', 'speed', 'tilt', 'distance', 'time', 'wait'] as const;
const HEIGHTS: Record<string, number> = { bottom: 0.1, middle: 0.5, top: 0.95 };

export interface Built { shapes: Shape[]; material: string | null; simulates: boolean }

function prepare(code: string, api: SimApi | null) {
  const b = new Builder();
  const only = (): SimApi => {
    if (!api || !interp.live) throw new ProgramError('This command only works inside whenSimulates(() => { … }).');
    return api;
  };
  const sim: Record<string, Native> = {
    push: (f, angle, height, secs) => only().push(clamp(num(f, 1), 0, 10000), num(angle), typeof height === 'string' ? HEIGHTS[height] ?? 0.5 : clamp(num(height, 0.5), 0, 1), clamp(num(secs, 0.5), 0.01, 60)),
    drive: (v) => only().drive(clamp(num(v, 2), -20, 20)),
    steer: (v) => only().steer(v === 'left' ? 1 : v === 'right' ? -1 : v === 'straight' ? 0 : clamp(num(v), -1, 1)),
    brake: () => only().brake(),
    gravity: (g) => only().gravity(typeof g === 'string' ? oneOf(g, PLANETS, (p) => [p.id], 'place').g : clamp(num(g, 9.81), 0, 100)),
    floor: (f) => only().floor(typeof f === 'string' ? oneOf(f, FLOORS, (p) => [p.id, p.name.toLowerCase()], 'floor').friction : clamp(num(f), 0, 3)),
    wind: (v, a) => only().wind(clamp(num(v), 0, 100), num(a)),
    speed: () => only().speed(),
    tilt: () => only().tilt(),
    distance: () => only().distance(),
    time: () => only().time(),
    wait: (t) => {
      only();
      return new Wait(clamp(num(t, 1), 0, 3600));
    },
  };
  const said: string[] = [];
  const interp: Interpreter = new Interpreter({ ...HELPERS, ...b.commands, ...sim, say: (t) => (api && interp.live ? api.say(String(t)) : void said.push(String(t))) });
  const it = interp.run(code);
  while (!it.next().done);
  b.finish();
  return { b, interp, said };
}

/** Run the building part of a program. Throws a ProgramError with a line number when something is wrong. */
export function buildProgram(code: string): Built & { said: string[] } {
  const { b, said } = prepare(code, null);
  return { shapes: b.shapes, material: b.material, simulates: b.handlers.length > 0, said };
}

/** The whenSimulates parts of a program, ready to run alongside the physics. */
export class SimProgram {
  private threads: { it: Run<Value>; wake: number }[];
  constructor(code: string, api: SimApi) {
    const { b, interp } = prepare(code, api);
    interp.live = true;
    this.threads = b.handlers.map((f) => ({ it: interp.callFn(f, []), wake: 0 }));
  }
  /** Carry on every part that is not waiting. `t` is the simulation time in seconds. */
  tick(t: number) {
    for (const th of this.threads) {
      while (th.wake <= t) {
        const r = th.it.next();
        if (r.done) {
          th.wake = Infinity;
          break;
        }
        th.wake = Math.max(th.wake, t - 0.1) + r.value;
        if (r.value === 0) break; // took its share of this moment
      }
    }
    this.threads = this.threads.filter((x) => x.wake !== Infinity);
  }
}

/* ───────── the library shown beside the code editor ───────── */
export interface Command { name: string; use: string; does: string }
export const LIBRARY: { title: string; list: Command[] }[] = [
  { title: 'Shapes', list: [
    { name: 'add', use: 'add("box", 20, 20, 20, 0, 0, 0, "blue");', does: 'A shape: kind, width, depth, height, x, y, up, colour. Sizes in mm.' },
    { name: 'wheel', use: 'wheel(24, 8, 26, 24);', does: 'A wheel standing on the floor: diameter, width, x, y.' },
    { name: 'group', use: 'group();', does: 'Join everything so far into one solid. Holes cut.' },
    { name: 'assemble', use: 'assemble();', does: 'Join everything so far into a machine. Its wheels turn.' },
    { name: 'clear', use: 'clear();', does: 'Throw away the shapes made so far.' },
  ] },
  { title: 'Change the last shape', list: [
    { name: 'turn', use: 'turn("y", 45);', does: 'Turn it about "x", "y" (spin) or "z", in degrees.' },
    { name: 'move', use: 'move(10, 0, 0);', does: 'Slide it by x, y, up.' },
    { name: 'resize', use: 'resize(20, 20, 20);', does: 'New width, depth, height.' },
    { name: 'paint', use: 'paint("red");', does: 'New colour. "random" picks one.' },
    { name: 'hole', use: 'hole();', does: 'Make it a hole. Group to cut it out.' },
    { name: 'roundEdges', use: 'roundEdges(2);', does: 'Round its edges, in mm.' },
    { name: 'copy', use: 'copy(25, 0, 0);', does: 'Copy it and move the copy by x, y, up.' },
  ] },
  { title: 'Patterns', list: [
    { name: 'ring', use: 'ring(8, "box", 40, 12, 0, "blue");', does: 'Shapes in a circle: how many, kind, radius, size, up, colour.' },
    { name: 'row', use: 'row(5, "box", 12, 6, 0, "red");', does: 'A line: how many, kind, size, gap, y, colour.' },
    { name: 'grid', use: 'grid(4, 4, "box", 12, 6, "green");', does: 'A grid: across, back, kind, size, gap, colour.' },
    { name: 'stack', use: 'stack(5, "box", 15, 0, 0, "orange");', does: 'A tower: how many, kind, size, x, y, colour.' },
  ] },
  { title: 'Loops and maths', list: [
    { name: 'for', use: 'for (let i of count(1, 5)) {\n  add("box", 10, 10, 10, i * 15);\n}', does: 'Repeat with a counter.' },
    { name: 'if', use: 'if (random(1, 6) == 6) {\n  paint("yellow");\n}', does: 'Do something only sometimes.' },
    { name: 'function', use: 'function tree(x, y) {\n  add("cylinder", 5, 5, 12, x, y, 0, "brown");\n  add("cone", 18, 18, 26, x, y, 12, "green");\n}\ntree(0, 0);', does: 'Make a command of your own.' },
    { name: 'sin, cos', use: 'let x = 40 * cos(45);', does: 'Angles in degrees.' },
  ] },
  { title: 'In the simulation', list: [
    { name: 'material', use: 'material("wood");', does: `What it is made of: ${MATERIALS.map((m) => m.id).join(', ')}.` },
    { name: 'whenSimulates', use: 'whenSimulates(() => {\n  drive(2);\n});', does: 'Runs when you press Play in Simulation.' },
    { name: 'push', use: 'push(0.5, 0, "top", 1);', does: 'Push it: newtons, direction in degrees, "bottom", "middle" or "top", seconds.' },
    { name: 'drive', use: 'drive(2);', does: 'Turn the wheels, in turns per second. Minus goes back.' },
    { name: 'steer', use: 'steer("left");', does: '"left", "right" or "straight".' },
    { name: 'brake', use: 'brake();', does: 'Stop the wheels.' },
    { name: 'wait', use: 'wait(1);', does: 'Wait, in seconds.' },
    { name: 'gravity', use: 'gravity("moon");', does: '"earth", "moon", "mars", "jupiter", "space", or a number in m/s².' },
    { name: 'floor', use: 'floor("ice");', does: '"none" (frictionless), "ice", "wood", "concrete", "rubber", or a number.' },
    { name: 'wind', use: 'wind(5, 0);', does: 'Wind speed in m/s and its direction.' },
    { name: 'speed, tilt, distance', use: 'if (tilt() > 45) {\n  say("It tipped over!");\n}', does: 'Speed in m/s, tilt in degrees, distance in mm, and time() in seconds.' },
    { name: 'say', use: 'say("Hello!");', does: 'Show a message.' },
  ] },
];

/* ───────── each design keeps its program ───────── */
export const programKey = (docId: string) => `sandbox:program:${docId}`;
export interface SavedProgram { code: string; from: 'blocks' | 'code'; material: string | null }
