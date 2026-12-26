/** Optional floor markings to drive along: a circle, a rectangle or a racetrack. */
import * as THREE from 'three';

export type TrackKind = 'circle' | 'rectangle' | 'stadium';
/** A rounded rectangle W × H (mm): a circle, a rectangle with small corners, or a stadium. */
export function makeTrack(kind: TrackKind, size: number): THREE.Vector2[] {
  const W = size;
  const H = kind === 'circle' ? size : kind === 'stadium' ? size * 0.46 : size * 0.62;
  const r = kind === 'circle' ? size / 2 : kind === 'stadium' ? H / 2 : Math.min(W, H) * 0.12;
  const pts: THREE.Vector2[] = [];
  const hw = W / 2 - r;
  const hh = H / 2 - r;
  const corners: [number, number, number][] = [[hw, -hh, -Math.PI / 2], [hw, hh, 0], [-hw, hh, Math.PI / 2], [-hw, -hh, Math.PI]];
  for (const [cx, cz, a0] of corners) for (let i = 0; i <= 48; i++) {
    const a = a0 + (i / 48) * (Math.PI / 2);
    pts.push(new THREE.Vector2(cx + r * Math.cos(a), cz + r * Math.sin(a)));
  }
  return pts;
}

/** Half the width of the road, mm. */
export const ROAD = 60;
/** Track outline with its start line in the middle of the floor. */
export function placedTrack(kind: TrackKind, size: number): THREE.Vector2[] {
  const pts = makeTrack(kind, size);
  const start = pts[0]!.clone();
  return pts.map((p) => p.clone().sub(start));
}
/** The two edges of the road, `half` mm either side of its middle. */
export function trackEdges(pts: THREE.Vector2[], half: number): [THREE.Vector2[], THREE.Vector2[]] {
  const n = pts.length;
  const a: THREE.Vector2[] = [], b: THREE.Vector2[] = [];
  pts.forEach((p, i) => {
    let k = 1;
    const d = new THREE.Vector2();
    while (d.lengthSq() < 1e-6 && k < n) d.copy(pts[(i + k) % n]!).sub(pts[(i - k++ + n) % n]!); // corners repeat a point
    d.normalize();
    a.push(new THREE.Vector2(p.x - d.y * half, p.y + d.x * half));
    b.push(new THREE.Vector2(p.x + d.y * half, p.y - d.x * half));
  });
  return [a, b];
}

/** One straight piece of barrier standing on the floor (mm; `turn` in radians about up). */
export interface WallPiece { x: number; z: number; length: number; thick: number; turn: number }
export function barrierPieces(c: { barrier: 'none' | 'box' | 'track'; wallW: number; wallD: number; track: TrackKind | 'none'; trackSize: number }): WallPiece[] {
  const T = 10;
  if (c.barrier === 'box') {
    const w = c.wallW / 2, d = c.wallD / 2;
    // the inside faces are exactly the chosen size apart
    return [
      { x: 0, z: -d - T / 2, length: c.wallW + 2 * T, thick: T, turn: 0 }, { x: 0, z: d + T / 2, length: c.wallW + 2 * T, thick: T, turn: 0 },
      { x: -w - T / 2, z: 0, length: c.wallD, thick: T, turn: Math.PI / 2 }, { x: w + T / 2, z: 0, length: c.wallD, thick: T, turn: Math.PI / 2 },
    ];
  }
  if (c.barrier !== 'track' || c.track === 'none') return [];
  const out: WallPiece[] = [];
  for (const edge of trackEdges(placedTrack(c.track, c.trackSize), ROAD + T / 2)) {
    // join points until a piece is long enough to be worth a wall
    let from = edge[0]!;
    for (let i = 1; i <= edge.length; i++) {
      const to = edge[i % edge.length]!;
      const len = to.distanceTo(from);
      if (len < 22 && i < edge.length) continue;
      if (len > 0.5) out.push({ x: (from.x + to.x) / 2, z: (from.y + to.y) / 2, length: len + 3, thick: T, turn: -Math.atan2(to.y - from.y, to.x - from.x) });
      from = to;
    }
  }
  return out;
}

/** Where (x, z) is: how far from the middle of the road, and whether it is inside the loop. */
export function onTrack(pts: THREE.Vector2[], x: number, z: number): { off: number; inside: boolean } {
  let off = Infinity, inside = false;
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.y) * dy) / l)) : 0;
    off = Math.min(off, Math.hypot(x - a.x - dx * t, z - a.y - dy * t));
    if (a.y > z !== b.y > z && x < a.x + ((z - a.y) / (b.y - a.y)) * dx) inside = !inside;
  });
  return { off, inside };
}
