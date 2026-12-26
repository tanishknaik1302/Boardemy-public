/**
 * The physics of the Simulation space, on Rapier (3D rigid bodies, WebAssembly). No page code here, so
 * it can be tested on its own.
 *
 * What is modelled: real mass (volume × density of the material), gravity in m/s², friction for each pair
 * of materials, bounce, air drag and wind (½ ρ C A v²), sloping floors, wheels on hinges with motors, and
 * pushes in newtons at a chosen height, so a block slides or tips over depending on friction and shape.
 * Shapes with holes and dents keep them: they are split into convex pieces, not wrapped in one hull.
 * Limits: parts are rigid (they never bend or break), and still and sliding friction use one number.
 *
 * Units: centimetres, grams and seconds inside; the design is in millimetres.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { bounds, geoSig, ungroup, unionBounds, unitGeometry, worldGeometry, worldMatrix } from '../../shapes/geometry';
import type { Shape, ShapeJoint } from '../../shapes/types';
import { barrierPieces, type TrackKind } from './track';

export const MM = 0.1; // mm → cm
const N = 1e5; // newton → g·cm/s²

export interface Material { id: string; name: string; density: number; friction: number; bounce: number }
/** density in g/cm³; friction is the coefficient of the material on itself. Typical textbook values. */
export const MATERIALS: Material[] = [
  { id: 'plastic', name: 'Plastic (3D print)', density: 1.24, friction: 0.35, bounce: 0.3 },
  { id: 'wood', name: 'Wood', density: 0.65, friction: 0.45, bounce: 0.35 },
  { id: 'rubber', name: 'Rubber', density: 1.2, friction: 1.0, bounce: 0.75 },
  { id: 'steel', name: 'Steel', density: 7.85, friction: 0.6, bounce: 0.4 },
  { id: 'glass', name: 'Glass', density: 2.5, friction: 0.4, bounce: 0.5 },
  { id: 'foam', name: 'Foam', density: 0.05, friction: 0.6, bounce: 0.2 },
  { id: 'ice', name: 'Ice', density: 0.92, friction: 0.04, bounce: 0.1 },
];
export const materialById = (id: string) => MATERIALS.find((m) => m.id === id) ?? MATERIALS[0]!;

export const FLOORS = [
  { id: 'none', name: 'Frictionless', friction: 0 },
  { id: 'ice', name: 'Ice', friction: 0.04 },
  { id: 'wood', name: 'Smooth wood', friction: 0.35 },
  { id: 'concrete', name: 'Concrete', friction: 0.8 },
  { id: 'rubber', name: 'Rubber mat', friction: 1.2 },
] as const;
export const PLANETS = [
  { id: 'earth', name: 'Earth', g: 9.81 },
  { id: 'moon', name: 'Moon', g: 1.62 },
  { id: 'mars', name: 'Mars', g: 3.71 },
  { id: 'jupiter', name: 'Jupiter', g: 24.79 },
  { id: 'space', name: 'Space (none)', g: 0 },
] as const;
/** Air (or water) density in kg/m³. */
export const AIRS = [
  { id: 'none', name: 'No air', rho: 0 },
  { id: 'thin', name: 'Thin air', rho: 0.02 },
  { id: 'air', name: 'Air', rho: 1.2 },
  { id: 'water', name: 'Under water', rho: 1000 },
] as const;

export interface Conditions {
  /** m/s² */ gravity: number;
  /** coefficient of the floor on itself */ floor: number;
  /** how bouncy the floor is, 0..1 */ floorBounce: number;
  /** degrees, downhill towards +X */ slope: number;
  /** kg/m³ */ air: number;
  /** m/s */ wind: number;
  /** degrees, 0 blows towards +X, 90 towards the back */ windDir: number;
  /** mm from the floor to the surface, when under water */ depth: number;
  /** Walls that stop things: round the floor, or along both sides of the track. */ barrier: 'none' | 'box' | 'track';
  /** mm, inside width (left to right), depth (front to back) and height of the barrier */ wallW: number;
  wallD: number;
  wallH: number;
  /** Floor marking to drive along, and its length in mm. */ track: TrackKind | 'none';
  trackSize: number;
}
export const WATER = 500; // kg/m³: anything denser than this counts as being under water
/** mm: how high the barrier stops things, whatever height it is drawn */
const HOLD = 20000;
export const DEFAULT_CONDITIONS: Conditions = { gravity: 9.81, floor: 0.8, floorBounce: 0.3, slope: 0, air: 1.2, wind: 0, windDir: 0, depth: 400, barrier: 'none', wallW: 600, wallD: 600, wallH: 50, track: 'none', trackSize: 900 };

/** One project placed in the space. Shapes keep their design coordinates; x, z, turn move the whole thing. */
export interface Placed {
  id: string;
  name: string;
  shapes: Shape[];
  /** mm on the floor */ x: number;
  z: number;
  /** mm above the floor */ lift: number;
  /** degrees about up */ turn: number;
  material: string;
  /** Bolted to the floor. */ fixed: boolean;
  /** Stick loose parts that touch together. Left out: only when the design has wheels but was not assembled. */
  glue?: boolean;
}

/** How hard two materials grip each other: the geometric mean, so either one being frictionless wins. */
export const pairFriction = (a: number, b: number) => Math.sqrt(Math.max(0, a) * Math.max(0, b));

export interface Body {
  rb: RAPIER.RigidBody;
  item: string;
  /** Bodies with the same unit are joined together. */
  unit: number;
  parts: Shape[];
  /** Middle of the body in design mm: its meshes are drawn relative to this. */
  origin: THREE.Vector3;
  wheel: boolean;
  material: Material;
  /** Half sizes of the starting box along its own axes, cm. */
  half: THREE.Vector3;
}
export interface Wheel { body: Body; host: Body; joint: RAPIER.RevoluteImpulseJoint; sign: number; side: number; radius: number; axle: THREE.Vector3; anchor: THREE.Vector3; /** How this wheel steers: 1 front, −1 rear of a long machine, 0 fixed. */ steer: number; angle: number; powered: boolean }
/** A mate from the CAD assembly: hinge, slider and so on, with limits and a motor. */
interface Joint { t: ShapeJoint['t']; a: Body; b: Body; joint: RAPIER.ImpulseJoint; axis: THREE.Vector3; lo?: number; hi?: number; speed: number }
interface Push { body: Body; force: THREE.Vector3; local: THREE.Vector3; left: number }

const near = (a: number, b: number, t: number) => Math.abs(a - b) <= t;
const DEG = Math.PI / 180;
const ROLLING = 0.01; // rolling resistance of a small hard wheel
const quatOf = (s: Shape) => new THREE.Quaternion().setFromEuler(new THREE.Euler(s.rot.x * DEG, s.rot.y * DEG, s.rot.z * DEG, 'YXZ'));
const centreOf = (s: Shape) => new THREE.Vector3(0, 0.5, 0).applyMatrix4(worldMatrix(s));
const hasHole = (s: Shape): boolean => s.hole || (s.children ?? []).some(hasHole);
/** Rounded edges, or a part from the CAD workspace: only the group as a whole has its true shape. */
const hasRound = (s: Shape): boolean => (s.children ?? []).some((c) => !!c.round || !!c.cad || hasRound(c));
const isAssembly = (s: Shape) => s.kind === 'group' && s.assembly === true;

/** A round part lying on its side (turned 90°) that is narrow enough to be a wheel. */
export function isWheel(s: Shape): boolean {
  if (s.hole || !(s.kind === 'cylinder' || s.kind === 'torus' || s.kind === 'tube') || (s.params.sides ?? 32) < 12) return false;
  if (!near(s.size.x, s.size.z, 0.02 * s.size.x)) return false;
  return Math.abs(new THREE.Vector3(0, 1, 0).applyQuaternion(quatOf(s)).y) < 0.2;
}
/** Groups are opened into their parts, unless joining changed them: cut by holes, or with rounded edges. */
function partsOf(s: Shape): Shape[] {
  if (s.hole) return [];
  return s.kind === 'group' && s.children?.length && !hasHole(s) && !hasRound(s) ? ungroup(s).flatMap(partsOf) : [s];
}
const machineParts = (a: Shape): Shape[] => ungroup(a).flatMap((c) => (isAssembly(c) ? machineParts(c) : c.hole ? [] : isWheel(c) ? [c] : partsOf(c)));

interface Axle { parts: Shape[]; hosts: Body[]; must: boolean; centre: THREE.Vector3; axle: THREE.Vector3; radius: number }
/** Radius and middle of parts that are round about an axis and no wider than a wheel; null when they are not. */
function roundAbout(parts: Shape[], at: THREE.Vector3, axis: THREE.Vector3): { radius: number; centre: THREE.Vector3 } | null {
  const x = new THREE.Vector3(0, 1, 0).cross(axis).normalize(), y = axis.clone().cross(x);
  const rim = new Float64Array(24);
  let lo = Infinity, hi = -Infinity;
  const v = new THREE.Vector3();
  for (const s of parts) {
    const p = worldGeometry(s).getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).sub(at);
      const along = v.dot(axis), a = v.dot(x), b = v.dot(y);
      lo = Math.min(lo, along);
      hi = Math.max(hi, along);
      const k = Math.floor(((Math.atan2(b, a) / Math.PI + 1) / 2) * 24) % 24;
      rim[k] = Math.max(rim[k]!, Math.hypot(a, b));
    }
  }
  const radius = Math.max(...rim);
  if (Math.min(...rim) < radius * 0.96 || hi - lo > radius * 2.2) return null;
  return { radius, centre: at.clone().addScaledVector(axis, (lo + hi) / 2) };
}

/** Volume (mm³) enclosed by a closed triangle mesh. */
export function meshVolume(s: Shape): number {
  const g = worldGeometry(s);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let v = 0;
  for (let i = 0; i + 2 < p.count; i += 3) v += a.fromBufferAttribute(p, i).dot(b.fromBufferAttribute(p, i + 1).cross(c.fromBufferAttribute(p, i + 2))) / 6;
  g.dispose();
  return Math.abs(v);
}

/** Kinds with dents or a middle hole. The rest are convex, so one hull is exact. */
const DENTED = new Set(['torus', 'tube', 'star', 'heart', 'text', 'group']);
/** Rings and tubes split by hand: exact and instant. */
function ringPieces(s: Shape): Float32Array[] | null {
  const flip = (pts: number[][]) => new Float32Array(pts.flatMap(([x, y, z]) => [s.flip.x ? -x! : x!, s.flip.y ? 1 - y! : y!, s.flip.z ? -z! : z!]));
  if (s.kind === 'torus' || s.kind === 'tube') {
    const t = Math.min(0.6, Math.max(0.08, s.params.thickness ?? 0.25));
    const ri = 0.5 * (1 - Math.min(0.9, Math.max(0.05, s.params.wall ?? 0.3)));
    // the cut face: [distance from the middle, height]
    const face = s.kind === 'tube' ? [[ri, 0], [0.5, 0], [0.5, 1], [ri, 1]] : Array.from({ length: 12 }, (_, i) => [0.5 - t / 2 + (Math.cos((i * Math.PI) / 6) * t) / 2, 0.5 + Math.sin((i * Math.PI) / 6) / 2]);
    const n = 24;
    return Array.from({ length: n }, (_, i) => flip([i, i + 1].flatMap((k) => face.map(([r, y]) => [r! * Math.cos((k / n) * 2 * Math.PI), y!, r! * Math.sin((k / n) * 2 * Math.PI)]))));
  }
  return null;
}

const pieceCache = new Map<string, Float32Array[]>();

/** The convex pieces of a dented shape, in its unit box. Cached: splitting takes a moment. */
function piecesOf(s: Shape): Float32Array[] {
  const key = `${geoSig(s)}|${s.size.x}|${s.size.y}|${s.size.z}`;
  const hit = pieceCache.get(key);
  if (hit) return hit;
  const exact = ringPieces(s);
  if (exact) {
    pieceCache.set(key, exact);
    return exact;
  }
  const g = unitGeometry(s);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  // nothing is lost when the hull is as big as the shape: it was convex after all
  const whole = distinct(p.array as Float32Array);
  const outer = RAPIER.ColliderDesc.convexHull(whole.map((v) => v * 10));
  if (outer) {
    const probe = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const hull = probe.createCollider(outer).volume() / 1000;
    probe.free();
    if (meshVolume({ ...s, pos: { x: 0, y: 0, z: 0 }, rot: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 } }) > hull * 0.995) {
      pieceCache.set(key, [whole]);
      return [whole];
    }
  }
  // welded triangles, at the true proportions so pieces are cut sensibly
  const ids = new Map<string, number>();
  const verts: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const v = [p.getX(i) * s.size.x * MM, p.getY(i) * s.size.y * MM, p.getZ(i) * s.size.z * MM];
    const k = v.map((x) => Math.round(x * 5000)).join();
    let id = ids.get(k);
    if (id === undefined) {
      id = verts.length / 3;
      ids.set(k, id);
      verts.push(...v);
    }
    idx.push(id);
  }
  const tris: number[] = [];
  for (let i = 0; i < idx.length; i += 3) if (idx[i] !== idx[i + 1] && idx[i + 1] !== idx[i + 2] && idx[i] !== idx[i + 2]) tris.push(idx[i]!, idx[i + 1]!, idx[i + 2]!);
  let parts: Float32Array[] = [];
  const truth = meshVolume({ ...s, pos: { x: 0, y: 0, z: 0 }, rot: { x: 0, y: 0, z: 0 } }) * MM ** 3;
  // a quick split first; when its pieces fill in slots and corners, a finer one
  for (const how of [{ resolution: 64, concavity: 0.002, maxConvexHulls: 48 }, { resolution: 100, concavity: 0.0003, maxConvexHulls: 64, planeDownsampling: 2, convexHullDownsampling: 2, alpha: 0.001, beta: 0.001 }]) try {
    const d = RAPIER.ColliderDesc.convexDecomposition(new Float32Array(verts), new Uint32Array(tris), how as never);
    const found = ((d?.shape as unknown as { shapes?: { vertices?: Float32Array }[] } | undefined)?.shapes ?? []).flatMap((q) => (q.vertices?.length ? [q.vertices] : []));
    if (!found.length) continue;
    parts = found.map((q) => q.map((v, i) => v / ([s.size.x, s.size.y, s.size.z][i % 3]! * MM)));
    const probe = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const sum = found.reduce((m, q) => {
      const h = RAPIER.ColliderDesc.convexHull(q);
      return h ? m + probe.createCollider(h).volume() : m;
    }, 0);
    probe.free();
    if (sum < truth * 1.03) break;
  } catch (err) {
    console.warn('Could not split a shape into pieces; using its outer hull.', err);
  }
  if (!parts.length) parts.push(new Float32Array(p.array));
  if (pieceCache.size > 200) pieceCache.clear();
  pieceCache.set(key, parts);
  return parts;
}

/** Each corner once: triangles repeat them, which makes hulls slow to build. */
function distinct(a: Float32Array): Float32Array {
  const seen = new Set<string>();
  const out: number[] = [];
  for (let i = 0; i + 2 < a.length; i += 3) {
    const k = `${Math.round(a[i]! * 1e4)},${Math.round(a[i + 1]! * 1e4)},${Math.round(a[i + 2]! * 1e4)}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(a[i]!, a[i + 1]!, a[i + 2]!);
    }
  }
  return new Float32Array(out);
}

let ready: Promise<void> | null = null;
export const loadPhysics = () => (ready ??= RAPIER.init().then(() => undefined));

export class Physics {
  readonly world: RAPIER.World;
  readonly bodies: Body[] = [];
  readonly wheels: Wheel[] = [];
  private joints: Joint[] = [];
  /** Parts of machines with motors: resting bodies are put to sleep to save time, but these must not be. */
  private tireless = new Set<string>();
  readonly cond: Conditions;
  /** Turns the level setup into the sloped floor: apply it to anything drawn on the floor. */
  readonly tilt: THREE.Quaternion;
  time = 0;
  private ground: RAPIER.Collider;
  private pushes: Push[] = [];
  private unitSeq = 0;
  private drives = new Map<string, { speed: number; steer: number; brake: boolean }>();
  static readonly STEP = 1 / 240;

  constructor(items: Placed[], cond: Conditions) {
    this.cond = { ...cond };
    this.tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -cond.slope * DEG);
    this.world = new RAPIER.World({ x: 0, y: -cond.gravity * 100, z: 0 });
    this.world.lengthUnit = 10; // objects are a few cm across; contacts may sink about 0.1 mm
    this.world.timestep = Physics.STEP;
    this.world.numSolverIterations = 8;
    this.world.integrationParameters.contact_natural_frequency = 100; // stiff contacts: stacks do not sag
    // a true flat plane: against a huge box, many-sided parts lose precision and get kicked into the air
    this.ground = this.world.createCollider(this.surface(new RAPIER.ColliderDesc(new RAPIER.HalfSpace({ x: 0, y: 1, z: 0 })), cond.floor, cond.floorBounce).setRotation(this.tilt));
    const tall = Math.max(cond.wallH, HOLD);
    for (const w of barrierPieces(cond)) {
      const at = new THREE.Vector3(w.x, tall / 2, w.z).multiplyScalar(MM).applyQuaternion(this.tilt);
      const q = this.tilt.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), w.turn));
      this.world.createCollider(this.surface(RAPIER.ColliderDesc.cuboid((w.length * MM) / 2, (tall * MM) / 2, (w.thick * MM) / 2), 0.3, 0.2).setTranslation(at.x, at.y, at.z).setRotation(q));
    }
    for (const it of items) this.place(it);
    this.wheels.forEach((w) => this.free(w));
  }

  /** Friction multiplies, so each side carries the square root; and so does bounce */
  private surface(d: RAPIER.ColliderDesc, friction: number, bounce: number) {
    return d
      .setFriction(Math.sqrt(Math.max(0, friction)))
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
      .setRestitution(Math.sqrt(Math.max(0, bounce)))
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Multiply);
  }

  setGravity(g: number) {
    this.cond.gravity = g;
    this.world.gravity = { x: 0, y: -g * 100, z: 0 };
    this.wheels.forEach((w) => !w.powered && this.free(w));
    this.wake();
  }
  setFloor(friction: number, bounce = this.cond.floorBounce) {
    this.cond.floor = friction;
    this.cond.floorBounce = bounce;
    this.ground.setFriction(Math.sqrt(Math.max(0, friction)));
    this.ground.setRestitution(Math.sqrt(Math.max(0, bounce)));
    this.wake();
  }
  setAir(rho: number, wind: number, windDir: number, depth = this.cond.depth) {
    Object.assign(this.cond, { air: rho, wind, windDir, depth });
    this.wake();
  }
  private wake() {
    this.bodies.forEach((b) => b.rb.isDynamic() && b.rb.wakeUp());
  }

  /* ───────── building ───────── */
  private place(it: Placed) {
    const mat = materialById(it.material);
    // where the project stands: turned about its own middle, moved to (x, z), then tilted with the floor
    const box = new THREE.Box3();
    it.shapes.filter((s) => !s.hole).forEach((s) => box.union(bounds(s)));
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), it.turn * DEG);
    const rot = this.tilt.clone().multiply(turn);
    const at = (p: THREE.Vector3) => p.clone().sub(new THREE.Vector3(c.x, box.min.y, c.z)).applyQuaternion(turn).add(new THREE.Vector3(it.x, it.lift, it.z)).applyQuaternion(this.tilt).multiplyScalar(MM);

    const top = it.shapes.filter((s) => !s.hole);
    const machines = top.filter(isAssembly);
    const loose = top.filter((s) => !isAssembly(s));
    const wheelMat = (w: Shape) => (w.kind === 'torus' ? materialById('rubber') : { ...mat, friction: Math.max(mat.friction, 1), bounce: 0.1 }); // tyres grip
    const pending: Axle[] = [];
    const make = (parts: Shape[], unit: number, wheel = false, origin?: THREE.Vector3, fixed = it.fixed) => this.body(parts, it, wheel ? wheelMat(parts[0]!) : mat, rot, at, unit, wheel, origin, fixed);
    const axleOf = (w: Shape, hosts: Body[], must: boolean): Axle => ({ parts: [w], hosts, must, centre: centreOf(w), axle: new THREE.Vector3(0, 1, 0).applyQuaternion(quatOf(w)).normalize(), radius: w.size.x / 2 });

    for (const a of machines) {
      const unit = ++this.unitSeq;
      if (a.joints?.length) {
        pending.push(...this.mated(a, unit, it, make));
        continue;
      }
      const kids = machineParts(a);
      const rest = kids.filter((k) => !isWheel(k));
      const b = rest.length ? make(rest, unit) : null;
      for (const w of kids.filter(isWheel)) pending.push(axleOf(w, b ? [b] : [], true));
    }
    // no assembly but there are wheels: parts that touch become the chassis, so a quick car just works
    const looseParts = loose.flatMap((s) => (isWheel(s) ? [s] : partsOf(s)));
    if (it.glue ?? (!machines.length && looseParts.some(isWheel) && looseParts.some((s) => !isWheel(s)))) {
      const solid = looseParts.filter((s) => !isWheel(s));
      const boxes = solid.map((s) => bounds(s).expandByScalar(0.3));
      const root = solid.map((_, i) => i);
      const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
      for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) if (boxes[i]!.intersectsBox(boxes[j]!)) root[find(i)] = find(j);
      const groups = new Map<number, Shape[]>();
      solid.forEach((s, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), s]));
      const hosts = [...groups.values()].map((g) => make(g, ++this.unitSeq)).filter((b): b is Body => b !== null);
      for (const w of looseParts.filter(isWheel)) pending.push(axleOf(w, hosts, false));
    } else for (const s of loose) make(isWheel(s) ? [s] : partsOf(s), ++this.unitSeq, isWheel(s));

    // forward is across the axles
    const axles = new THREE.Vector3();
    for (const { axle } of pending) {
      const a = axle.clone();
      axles.add(axles.dot(a) < 0 ? a.negate() : a);
    }
    axles.y = 0;
    const fwd = axles.lengthSq() > 1e-6 ? new THREE.Vector3(-axles.z, 0, axles.x).normalize() : new THREE.Vector3(1, 0, 0);
    if (fwd.x < -1e-6 || (Math.abs(fwd.x) < 1e-6 && fwd.z < 0)) fwd.negate();
    const left = new THREE.Vector3(0, 1, 0).cross(fwd);

    const mine: { wheel: Wheel; along: number }[] = [];
    for (const { parts, hosts, must, centre, axle, radius } of pending) {
      const wb = unionBounds(parts).expandByScalar(1.5);
      const host = hosts.find((h) => h.parts.some((p) => bounds(p).intersectsBox(wb))) ?? (must ? hosts[0] : undefined);
      const b = make(parts, host ? host.unit : ++this.unitSeq, true, centre, it.fixed && !machines.some((m) => m.joints?.length));
      if (!b || !host || !b.rb.isDynamic()) continue;
      const a1 = centre.clone().sub(host.origin).multiplyScalar(MM);
      const wheel: Wheel = {
        body: b, host, joint: this.hinge(host, b, a1, axle, axle), axle, anchor: a1, steer: 0, angle: 0, powered: false,
        sign: axle.clone().cross(new THREE.Vector3(0, 1, 0)).dot(fwd) >= 0 ? 1 : -1,
        side: centre.clone().sub(host.origin).dot(left) >= 0 ? 1 : -1,
        radius: radius * MM,
      };
      this.wheels.push(wheel);
      mine.push({ wheel, along: centre.dot(fwd) });
    }
    // rows of wheels along the machine: the front row steers, and the back row of a long one steers the other way
    const lo = Math.min(...mine.map((m) => m.along)), hi = Math.max(...mine.map((m) => m.along));
    if (hi - lo > 8) {
      const middle = mine.some((m) => m.along > lo + (hi - lo) * 0.25 && m.along < hi - (hi - lo) * 0.25);
      for (const m of mine) m.wheel.steer = m.along > hi - (hi - lo) * 0.25 ? 1 : middle && m.along < lo + (hi - lo) * 0.25 ? -1 : 0;
    }
  }

  /** A machine from the CAD assembly: one body for every set of fastened parts, joined by its mates. */
  private mated(a: Shape, unit: number, it: Placed, make: (parts: Shape[], unit: number, wheel?: boolean, origin?: THREE.Vector3, fixed?: boolean) => Body | null): Axle[] {
    const kids = ungroup(a);
    const joints = a.joints!;
    if (joints.some((j) => j.motor)) kids.forEach((k) => this.tireless.add(k.id));
    // the assembly may have been moved, turned or scaled since: carry the joints along
    const b = a.base!;
    const lift = worldMatrix(a).multiply(new THREE.Matrix4().makeTranslation((b.min.x + b.max.x) / 2, b.min.y, (b.min.z + b.max.z) / 2).multiply(new THREE.Matrix4().makeScale(Math.max(1e-6, b.max.x - b.min.x), Math.max(1e-6, b.max.y - b.min.y), Math.max(1e-6, b.max.z - b.min.z))).invert());
    const root = kids.map((_, i) => i);
    const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
    for (const j of joints) if (j.t === 'fastened') root[find(j.b)] = find(j.a);
    const base = find(0);
    const live = joints.filter((j) => j.t !== 'fastened' && find(j.a) !== find(j.b)).map((j) => ({ j, a: find(j.a), b: find(j.b), at: new THREE.Vector3(...j.at).applyMatrix4(lift), axis: new THREE.Vector3(...j.axis).transformDirection(lift) }));
    const parts = (i: number) => kids.filter((_, k) => find(k) === i);
    // a round part that only turns on an axle is a wheel: it can be driven and steered
    const axles = new Map<number, { l: (typeof live)[number]; host: number; radius: number; centre: THREE.Vector3 }>();
    for (const l of live) if (l.j.t === 'revolute' && !l.j.motor && l.j.lo === undefined && l.j.hi === undefined && Math.abs(l.axis.y) < 0.2) for (const [i, host] of [[l.b, l.a], [l.a, l.b]] as const) {
      if (i === base || axles.has(host) || live.some((o) => o !== l && (o.a === i || o.b === i))) continue;
      const round = roundAbout(parts(i), l.at, l.axis);
      if (round) {
        axles.set(i, { l, host, ...round });
        break;
      }
    }
    const bodies = new Map<number, Body>();
    for (const i of new Set(kids.map((_, k) => find(k)))) if (!axles.has(i)) {
      const body = make(parts(i), unit, false, undefined, it.fixed && i === base);
      if (body) bodies.set(i, body);
    }
    for (const { j, a: ia, b: ib, at, axis } of live) {
      const A = bodies.get(ia), B = bodies.get(ib);
      if (!A || !B) continue;
      // every body starts turned the same way, so one axis serves both sides
      const p = at.clone().sub(A.origin).multiplyScalar(MM), q = at.clone().sub(B.origin).multiplyScalar(MM);
      const x = axis.clone().normalize();
      const data = j.t === 'revolute' ? RAPIER.JointData.revoluteWithAxes(p, q, x, x) : j.t === 'slider' ? RAPIER.JointData.prismatic(p, q, x) : j.t === 'ball' ? RAPIER.JointData.spherical(p, q)
        : RAPIER.JointData.generic(p, q, x, RAPIER.JointAxesMask.LinY | RAPIER.JointAxesMask.LinZ | RAPIER.JointAxesMask.AngY | RAPIER.JointAxesMask.AngZ);
      const joint = this.world.createImpulseJoint(data, A.rb, B.rb, true);
      joint.setContactsEnabled(false); // a pin sits inside its hole
      const k = j.t === 'revolute' ? DEG : MM;
      const lo = j.lo === undefined ? undefined : j.lo * k, hi = j.hi === undefined ? undefined : j.hi * k;
      const speed = !j.motor ? 0 : j.t === 'revolute' ? (j.motor * Math.PI) / 30 : j.t === 'slider' ? j.motor * MM : 0;
      const one = joint as RAPIER.UnitImpulseJoint;
      if ((j.t === 'revolute' || j.t === 'slider') && (lo !== undefined || hi !== undefined)) one.setLimits(lo ?? -1e4, hi ?? 1e4);
      if (speed) one.configureMotorVelocity(speed, 2000);
      this.joints.push({ t: j.t, a: A, b: B, joint, axis: x, lo, hi, speed });
    }
    return [...axles].map(([i, x]) => ({ parts: parts(i), hosts: bodies.has(x.host) ? [bodies.get(x.host)!] : [], must: true, centre: x.centre, axle: x.l.axis.clone().normalize(), radius: x.radius }));
  }

  /** How far a hinge has turned (radians) or a slider has moved (cm) since the start. */
  private travel(j: Joint): number {
    const ra = j.a.rb.rotation(), rb = j.b.rb.rotation();
    const qa = new THREE.Quaternion(ra.x, ra.y, ra.z, ra.w), qb = new THREE.Quaternion(rb.x, rb.y, rb.z, rb.w);
    if (j.t === 'revolute') {
      const q = qa.invert().multiply(qb);
      const a = 2 * Math.atan2(q.x * j.axis.x + q.y * j.axis.y + q.z * j.axis.z, q.w);
      return Math.atan2(Math.sin(a), Math.cos(a));
    }
    const pa = j.a.rb.translation(), pb = j.b.rb.translation();
    const d = new THREE.Vector3(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z).applyQuaternion(qa.invert());
    return d.sub(j.b.origin.clone().sub(j.a.origin).multiplyScalar(MM)).dot(j.axis);
  }
  /** Motors that reach a limit turn back, so a mechanism goes to and fro. */
  private motors() {
    for (const j of this.joints) if (j.speed) {
      j.b.rb.wakeUp();
      if (j.lo === undefined || j.hi === undefined) continue;
      const at = this.travel(j), edge = (j.hi - j.lo) * 0.02;
      const turn = j.speed > 0 ? at > j.hi - edge : at < j.lo + edge;
      if (!turn) continue;
      j.speed = -j.speed;
      (j.joint as RAPIER.UnitImpulseJoint).configureMotorVelocity(j.speed, 2000);
    }
  }

  private hinge(host: Body, wheel: Body, anchor: THREE.Vector3, axisOnHost: THREE.Vector3, axisOnWheel: THREE.Vector3) {
    const j = this.world.createImpulseJoint(RAPIER.JointData.revoluteWithAxes(anchor, { x: 0, y: 0, z: 0 }, axisOnHost, axisOnWheel), host.rb, wheel.rb, true) as RAPIER.RevoluteImpulseJoint;
    j.setContactsEnabled(false);
    return j;
  }

  /** A new hinge at the wheel's present steering angle, turning freely but for a little rolling resistance. */
  private rehinge(w: Wheel) {
    this.world.removeImpulseJoint(w.joint, true);
    w.joint = this.hinge(w.host, w.body, w.anchor, w.axle.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), w.angle * DEG), w.axle);
    this.free(w);
  }
  /** Real wheels lose about 1% of their load to rolling: a brake too weak to notice, except that it stops creeping. */
  private free(w: Wheel) {
    const load = (this.massOf(w.body) * this.cond.gravity * 100) / Math.max(1, this.wheels.filter((x) => x.host === w.host).length);
    w.joint.configureMotorVelocity(0, 2000);
    w.joint.setMotorMaxForce(Math.max(1e-3, ROLLING * load * w.radius));
    w.powered = false;
  }

  private body(parts: Shape[], it: Placed, mat: Material, rot: THREE.Quaternion, at: (p: THREE.Vector3) => THREE.Vector3, unit: number, wheel: boolean, middle?: THREE.Vector3, fixed = it.fixed): Body | null {
    if (!parts.length) return null;
    const box = new THREE.Box3();
    parts.forEach((p) => box.union(bounds(p)));
    const origin = middle ?? (wheel ? centreOf(parts[0]!) : box.getCenter(new THREE.Vector3()));
    const t = at(origin);
    const rb = this.world.createRigidBody((fixed ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic()).setTranslation(t.x, t.y, t.z).setRotation(rot).setCcdEnabled(true).setCanSleep(!parts.some((p) => this.tireless.has(p.id))));
    for (const s of parts) for (const d of this.colliders(s, origin, mat)) this.world.createCollider(d, rb);
    rb.recomputeMassPropertiesFromColliders();
    const body: Body = { rb, item: it.id, unit, parts, origin, wheel, material: mat, half: box.getSize(new THREE.Vector3()).multiplyScalar(MM / 2) };
    this.bodies.push(body);
    return body;
  }

  private colliders(s: Shape, originMM: THREE.Vector3, mat: Material): RAPIER.ColliderDesc[] {
    const c = centreOf(s).sub(originMM).multiplyScalar(MM);
    const q = quatOf(s);
    const [hx, hy, hz] = [s.size.x, s.size.y, s.size.z].map((v) => (v * MM) / 2) as [number, number, number];
    const round = near(hx, hz, 0.01 * hx);
    const exact =
      s.kind === 'box' ? RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      : s.kind === 'sphere' && round && near(hx, hy, 0.01 * hx) ? RAPIER.ColliderDesc.ball(hx)
      : s.kind === 'cylinder' && round && (s.params.sides ?? 32) >= 24 ? RAPIER.ColliderDesc.cylinder(hy, hx)
      : null;
    if (exact) return [this.surface(exact, mat.friction, mat.bounce).setTranslation(c.x, c.y, c.z).setRotation(q).setDensity(mat.density)];
    // the real outline: one hull for a convex shape, several pieces for one with dents or holes
    const m = worldMatrix(s);
    const g = unitGeometry(s);
    const units = (DENTED.has(s.kind) ? piecesOf(s) : [g.getAttribute('position').array as Float32Array]).map(distinct);
    const v = new THREE.Vector3();
    const out: { d: RAPIER.ColliderDesc; vol: number }[] = [];
    for (const u of units) {
      const pts = new Float32Array(u.length);
      for (let i = 0; i + 2 < u.length; i += 3) v.set(u[i]!, u[i + 1]!, u[i + 2]!).applyMatrix4(m).sub(originMM).multiplyScalar(MM).toArray(pts, i);
      const d = RAPIER.ColliderDesc.convexHull(pts);
      if (d) out.push({ d: this.surface(d, mat.friction, mat.bounce), vol: 0 });
    }
    // pieces only approximate the shape, so scale their density to give the true mass
    const probe = new RAPIER.World({ x: 0, y: 0, z: 0 });
    let sum = 0;
    for (const o of out) sum += o.vol = probe.createCollider(o.d.setDensity(1)).volume();
    probe.free();
    const k = sum > 0 ? (meshVolume(s) * MM ** 3) / sum : 1;
    return out.map((o) => o.d.setDensity(mat.density * k));
  }

  /* ───────── making things move ───────── */
  unitOf = (b: Body) => this.bodies.filter((x) => x.unit === b.unit);
  massOf = (b: Body) => this.unitOf(b).reduce((m, x) => m + x.rb.mass(), 0); // grams
  main = (b: Body) => this.unitOf(b).reduce((a, x) => (!x.wheel && (a.wheel || x.rb.mass() > a.rb.mass()) ? x : a), b);

  /** Lowest and highest point of a joined thing measured square to the floor, and its reach along `dir`, in cm. */
  extent(b: Body, dir: THREE.Vector3) {
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tilt);
    let lo = Infinity, hi = -Infinity, front = -Infinity, back = Infinity;
    const p = new THREE.Vector3();
    for (const x of this.unitOf(b)) {
      const t = x.rb.translation(), r = x.rb.rotation();
      const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
      for (const s of x.parts) {
        const m = worldMatrix(s);
        const a = unitGeometry(s).getAttribute('position') as THREE.BufferAttribute;
        const step = Math.max(1, Math.floor(a.count / 1500));
        for (let i = 0; i < a.count; i += step) {
          p.fromBufferAttribute(a, i).applyMatrix4(m).sub(x.origin).multiplyScalar(MM).applyQuaternion(q);
          p.x += t.x; p.y += t.y; p.z += t.z;
          const h = p.dot(up), d = p.dot(dir);
          if (h < lo) lo = h;
          if (h > hi) hi = h;
          if (d > front) front = d;
          if (d < back) back = d;
        }
      }
    }
    return { lo, hi, front, back };
  }
  /** Direction along the floor: 0° is +X, 90° is towards the back. */
  along(deg: number) {
    return new THREE.Vector3(Math.cos(deg * DEG), 0, -Math.sin(deg * DEG)).applyQuaternion(this.tilt);
  }
  centreOfMass(b: Body) {
    const c = new THREE.Vector3();
    let m = 0;
    for (const x of this.unitOf(b)) {
      const w = x.rb.worldCom(), k = x.rb.mass();
      c.add(new THREE.Vector3(w.x, w.y, w.z).multiplyScalar(k));
      m += k;
    }
    return c.multiplyScalar(1 / Math.max(m, 1e-9));
  }

  /** Where a push in this direction touches the thing, in cm. */
  pushPoint(b: Body, deg: number, height: number) {
    const dir = this.along(deg);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tilt);
    const { lo, hi, back } = this.extent(b, dir);
    const com = this.centreOfMass(b);
    return com.clone().addScaledVector(up, lo + (hi - lo) * height - com.dot(up)).addScaledVector(dir, back - com.dot(dir));
  }

  /** Push with `newtons` for `seconds`, `height` (0 bottom … 1 top) up the side of the thing. */
  push(b: Body, newtons: number, deg: number, height: number, seconds: number) {
    const body = this.main(b);
    const dir = this.along(deg);
    const p = this.pushPoint(b, deg, height);
    const t = body.rb.translation(), r = body.rb.rotation();
    const local = p.sub(new THREE.Vector3(t.x, t.y, t.z)).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w).invert());
    this.pushes.push({ body, force: dir.multiplyScalar(newtons * N), local, left: seconds });
  }
  activePushes = () => this.pushes.map((p) => ({ body: p.body, at: this.pointOf(p), dir: p.force.clone().normalize() }));
  private pointOf(p: Push) {
    const t = p.body.rb.translation(), r = p.body.rb.rotation();
    return p.local.clone().applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w)).add(new THREE.Vector3(t.x, t.y, t.z));
  }

  /**
   * What a push should do, from the textbook: it slides once F > μ(N), and tips once the push's turning
   * effect beats the weight's, F·h > W·(distance from the centre of mass to the front edge).
   */
  predict(b: Body, deg: number, height: number): { slide: number; tip: number; weight: number; mu: number; rolls: boolean; both: number } {
    const dir = this.along(deg);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tilt);
    const { lo, hi, front, back } = this.extent(b, dir);
    const c = this.centreOfMass(b);
    const m = this.massOf(b) / 1000; // kg
    const g = this.cond.gravity;
    const W = m * g;
    const normal = W * up.y;
    const down = -W * dir.y; // the part of the weight that pulls along the push (downhill)
    const mu = pairFriction(this.main(b).material.friction, this.cond.floor);
    const h = (hi - lo) * height;
    const lever = front - c.dot(dir);
    const comH = c.dot(up) - lo;
    const rolls = this.wheels.some((w) => w.body.unit === b.unit) || this.unitOf(b).some((x) => x.wheel || x.parts.every((p) => p.kind === 'sphere'));
    // once sliding, a push above the centre of mass can tip it forwards: F·(h − c) + μN·c > N·lever;
    // a hard push below the centre kicks its feet away and tips it backwards
    const heel = c.dot(dir) - back;
    const both = Math.abs(h - comH) < 1e-6 ? Infinity : h > comH ? (normal * (lever - mu * comH)) / (h - comH) : (normal * (heel + mu * comH)) / (comH - h);
    return { both, slide: Math.max(0, mu * normal - down), tip: h > 1e-6 ? Math.max(0, (normal * lever - down * comH) / h) : Infinity, weight: W, mu, rolls };
  }

  /* pulling something about with the mouse: a damped spring from the held point to the pointer */
  private held: { body: Body; local: THREE.Vector3; target: THREE.Vector3 } | null = null;
  grab(body: Body, at: THREE.Vector3) {
    const t = body.rb.translation(), r = body.rb.rotation();
    this.held = { body, target: at.clone(), local: at.clone().sub(new THREE.Vector3(t.x, t.y, t.z)).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w).invert()) };
    body.rb.wakeUp();
  }
  pull(to: THREE.Vector3) {
    this.held?.target.copy(to);
  }
  letGo() {
    this.held = null;
  }
  private pullForce() {
    if (!this.held || !this.held.body.rb.isDynamic()) return;
    const { body, local, target } = this.held;
    const t = body.rb.translation(), r = body.rb.rotation(), v = body.rb.linvel(), w = body.rb.angvel();
    const p = local.clone().applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w)).add(new THREE.Vector3(t.x, t.y, t.z));
    const m = this.massOf(body);
    const f = target.clone().sub(p).multiplyScalar(80).sub(new THREE.Vector3(v.x, v.y, v.z).multiplyScalar(18)).multiplyScalar(m);
    f.clampLength(0, m * 20000);
    body.rb.addForceAtPoint(f, p, true);
    body.rb.setAngvel({ x: w.x * 0.97, y: w.y * 0.97, z: w.z * 0.97 }, true);
  }

  /** Wheel motors of one project: speed in turns per second, steer −1 (right) … 1 (left). */
  drive(item: string, speed: number, steer = 0, brake = false) {
    this.drives.set(item, { speed, steer, brake });
  }

  step() {
    const dt = Physics.STEP;
    this.bodies.forEach((b) => {
      b.rb.resetForces(false);
      b.rb.resetTorques(false);
    });
    for (const p of this.pushes) {
      const at = this.pointOf(p);
      p.body.rb.addForceAtPoint(p.force, at, true);
      p.left -= dt;
    }
    this.pushes = this.pushes.filter((p) => p.left > dt / 2);
    for (const w of this.wheels) {
      const d = this.drives.get(w.body.item);
      // steering wheels swing to their angle (at most 28°, 90° a second) by turning the hinge
      const goal = w.steer * (d?.steer ?? 0) * 28;
      if (Math.abs(goal - w.angle) > 0.01) {
        w.angle += Math.max(-90 * dt, Math.min(90 * dt, goal - w.angle));
        this.rehinge(w);
      }
      const canSteer = this.wheels.some((x) => x.host === w.host && x.steer);
      const on = !!d && (d.speed !== 0 || (d.steer !== 0 && !canSteer) || d.brake);
      if (!on) {
        // a motor set to nothing still holds the wheel, so rolling freely needs a hinge without one
        if (w.powered) this.rehinge(w);
        continue;
      }
      if (!w.powered) w.joint.setMotorMaxForce(1e12);
      w.powered = true;
      // with steering, the inside wheels run a little slower; without, the two sides run at different speeds
      const turn = d.steer * w.side * (canSteer ? 0.2 * d.speed : d.speed === 0 ? 1.5 : 0.6 * Math.abs(d.speed));
      const speed = d.brake ? 0 : (d.speed - turn) * Math.PI * 2;
      w.joint.configureMotorVelocity(w.sign * speed, 2000);
      w.body.rb.wakeUp();
    }
    this.motors();
    this.pullForce();
    this.airDrag();
    this.world.step();
    this.time += dt;
  }

  /** Drag ½ ρ C A v² against the air moving past, with A the shadow each body shows to the wind. */
  private airDrag() {
    const { air, wind, windDir, gravity, depth } = this.cond;
    const wet = air >= WATER;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tilt);
    if (!air) return;
    const w = this.along(windDir).multiplyScalar(wind * 100);
    const v = new THREE.Vector3();
    const q = new THREE.Quaternion();
    for (const b of this.bodies) {
      if (!b.rb.isDynamic()) continue;
      const r = b.rb.rotation();
      q.set(r.x, r.y, r.z, r.w).invert();
      // how much of it is under the surface: all of it in air
      let under = 1;
      if (wet) {
        const u = up.clone().applyQuaternion(q);
        const tall = Math.abs(u.x) * b.half.x + Math.abs(u.y) * b.half.y + Math.abs(u.z) * b.half.z;
        const c = b.rb.worldCom();
        const h = c.x * up.x + c.y * up.y + c.z * up.z;
        under = Math.min(1, Math.max(0, (depth * MM - (h - tall)) / (2 * tall)));
        // turning in water is slow
        const w = b.rb.angvel(), k = 1 - 3 * under * Physics.STEP;
        b.rb.setAngvel({ x: w.x * k, y: w.y * k, z: w.z * k }, false);
      }
      if (!under) continue;
      // Archimedes: pushed up by the weight of what it pushes aside
      b.rb.addForce({ x: 0, y: (b.rb.mass() / b.material.density) * (air / 1000) * gravity * 100 * under, z: 0 }, false);
      let l = b.rb.linvel();
      if (wet && under < 1) {
        // something bobbing at the surface makes waves, which carry its energy away
        const k = 1 / (1 + (4 * under * (air / 1000) * Physics.STEP) / b.material.density);
        b.rb.setLinvel({ x: l.x * k, y: l.y * k, z: l.z * k }, false);
        l = b.rb.linvel();
      }
      v.set(w.x - l.x, w.y - l.y, w.z - l.z);
      const s = v.length();
      if (s < 1) continue;
      const n = v.clone().divideScalar(s).applyQuaternion(q);
      const A = 4 * (Math.abs(n.x) * b.half.y * b.half.z + Math.abs(n.y) * b.half.x * b.half.z + Math.abs(n.z) * b.half.x * b.half.y);
      // kg/m³ is 0.001 g/cm³. Never more than would stop the body relative to the air in one step.
      const f = Math.min(0.5 * (air / 1000) * 1.05 * A * under * s * s, (b.rb.mass() * s) / Physics.STEP);
      if (wind) b.rb.wakeUp();
      b.rb.addForce(v.multiplyScalar(f / s), wind > 0);
    }
  }

  /** How far a body has tipped from how it started, degrees. */
  tiltOf(b: Body) {
    const r = b.rb.rotation();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w));
    return up.angleTo(new THREE.Vector3(0, 1, 0).applyQuaternion(this.tilt)) / DEG;
  }
  dispose() {
    this.world.free();
  }
}
