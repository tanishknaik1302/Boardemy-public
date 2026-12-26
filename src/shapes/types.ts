/** Data model for the 3D Designs workspace. Everything here is plain JSON so it can be stored and cloned. */

export type ShapeKind =
  | 'box' | 'cylinder' | 'sphere' | 'roof' | 'cone' | 'pyramid' | 'wedge'
  | 'torus' | 'tube' | 'halfsphere' | 'star' | 'heart' | 'text' | 'group';

export interface Vec3 { x: number; y: number; z: number }

export interface ShapeParams {
  sides?: number;
  text?: string;
  wall?: number;
  thickness?: number;
  points?: number;
  colors?: string[];
}

export interface Shape {
  id: string;
  kind: ShapeKind;
  /** x,z = centre on the workplane; y = elevation of the (unrotated) bottom, in mm. */
  pos: Vec3;
  /** x = width (W), y = height (H), z = depth (D), in mm. */
  size: Vec3;
  /** Degrees, Euler order 'YXZ', about the box centre. */
  rot: Vec3;
  color: string;
  hole: boolean;
  params: ShapeParams;
  flip: { x: boolean; y: boolean; z: boolean };
  /** Group: children in WORLD coordinates at grouping time. */
  children?: Shape[];
  /** Group: world bounding box of the CSG result at grouping time. */
  base?: { min: Vec3; max: Vec3 };
  multicolor?: boolean;
  /** Group made with Assemble (SANDBOX): its parts stay separate parts that move together in a simulation. */
  assembly?: boolean;
  /** Rounded edges, in mm (SANDBOX, OpenCascade): applied when the group this shape is in is baked. */
  round?: number;
  /** A part made in the CAD workspace (SANDBOX): its features as JSON, which part of them, and its box as modelled (min x y z, max x y z). */
  cad?: { doc: string; part: string; box: number[] };
  /** Assembly (SANDBOX): how its children are held together; indexes into children, points and axes as at grouping time. */
  joints?: ShapeJoint[];
}

export interface ShapeJoint {
  t: 'fastened' | 'revolute' | 'slider' | 'cylindrical' | 'ball';
  a: number;
  b: number;
  at: number[];
  axis: number[];
  /** Limits from where it stands now (degrees or mm), and a motor (rpm or mm/s). */
  lo?: number;
  hi?: number;
  motor?: number;
}

export interface ShapeDoc { id: string; name: string; shapes: Shape[]; created: number; updated: number }
export interface DocMeta { id: string; name: string; updated: number; thumb?: string }

export interface LessonStep { text: string; hint: string; done: (doc: ShapeDoc) => boolean }
export interface Lesson { id: string; title: string; blurb: string; steps: LessonStep[] }

export const DEFAULT_COLOR = '#e8453c';
export const PALETTE = [
  '#e8453c', '#f39c34', '#f7d23e', '#5bba47', '#2fb5a5', '#3c8de0',
  '#8e5cc8', '#ee6fa8', '#f2f2f2', '#8b939b', '#2b2f33', '#8b5a36',
];
export const HOLE_COLOR = '#9aa4ad';

export const KIND_LABEL: Record<ShapeKind, string> = {
  box: 'Box', cylinder: 'Cylinder', sphere: 'Sphere', roof: 'Roof', cone: 'Cone', pyramid: 'Pyramid',
  wedge: 'Wedge', torus: 'Ring', tube: 'Tube', halfsphere: 'Dome', star: 'Star', heart: 'Heart',
  text: 'Text', group: 'Group',
};
