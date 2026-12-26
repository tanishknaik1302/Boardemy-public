/** What the ground looks like. It is worked out from the conditions, so Moon gravity gives Moon ground however it was chosen. */
import * as THREE from 'three';
import { FLOORS, WATER, type Conditions } from './physics';

export type Terrain = 'concrete' | 'polished' | 'ice' | 'wood' | 'mat' | 'moon' | 'mars' | 'jupiter' | 'void' | 'seabed' | 'rock' | 'sand' | 'grass';

/** The strongest thing about the place decides: water, then gravity, then the surface, then slope and wind. */
export function terrainOf(c: Pick<Conditions, 'gravity' | 'floor' | 'slope' | 'air' | 'wind'>, race = false): Terrain {
  if (c.air >= WATER) return 'seabed';
  if (c.gravity < 0.3) return 'void';
  if (c.gravity < 2.7) return 'moon';
  if (c.gravity < 6) return 'mars';
  if (c.gravity > 15) return 'jupiter';
  const named = FLOORS.find((f) => f.friction === c.floor)?.id;
  if (named === 'none') return 'polished';
  if (c.floor <= 0.1) return 'ice';
  if (named === 'wood') return 'wood';
  if (named === 'rubber') return 'mat';
  if (c.slope >= 12) return 'rock';
  if (c.wind >= 8 && c.air > 0) return 'sand';
  return race ? 'grass' : 'concrete';
}

/** [light page, dark page] for each: the ground, the empty room round it, and how hard the sun is (1 = usual). */
interface Look { ground: [string, string]; room: [string, string]; sun?: number; grid?: boolean }
export const LOOKS: Record<Terrain, Look> = {
  concrete: { ground: ['#eceded', '#3a3d41'], room: ['#dcdde0', '#212326'], grid: true },
  polished: { ground: ['#f4f7fa', '#454a51'], room: ['#e0e4e9', '#212428'], grid: true },
  mat: { ground: ['#8d9298', '#2d2f33'], room: ['#dcdde0', '#1f2124'], grid: true },
  ice: { ground: ['#e3f1f8', '#4a5e6b'], room: ['#d8e4eb', '#1e262c'] },
  wood: { ground: ['#e2c9a2', '#5c4a35'], room: ['#e6e0d7', '#25221e'] },
  moon: { ground: ['#c3c4c8', '#64666b'], room: ['#dcdde3', '#121316'], sun: 1.25 },
  mars: { ground: ['#dba183', '#7b4a36'], room: ['#f0dfd4', '#241a16'] },
  jupiter: { ground: ['#e6cfae', '#6f5a43'], room: ['#efe6da', '#231f1a'] },
  void: { ground: ['#d3d8e4', '#2b2f3b'], room: ['#c5cad8', '#0e0f14'], sun: 1.15 },
  seabed: { ground: ['#dfd7b4', '#46524c'], room: ['#c4dde4', '#12303a'] },
  rock: { ground: ['#cfd3cb', '#474b48'], room: ['#dfe6eb', '#1f252a'] },
  sand: { ground: ['#ecdbb5', '#5a4e39'], room: ['#f1e8d8', '#2a251e'] },
  grass: { ground: ['#cfddc4', '#37463a'], room: ['#e2e8de', '#1e2420'] },
};

/** One picture covers this many mm, and repeats without a seam. */
const TILE = 800;
const PX = 1024;

/** Draws one tile of ground. Everything stays pale: things standing on it must be easy to see. */
export function paintGround(id: Terrain, dark: boolean, px = PX): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = cv.height = px;
  const g = cv.getContext('2d')!;
  const base = LOOKS[id].ground[dark ? 1 : 0];
  g.fillStyle = base;
  g.fillRect(0, 0, px, px);
  g.scale(px / TILE, px / TILE);
  let seed = 7;
  const rnd = (lo = 0, hi = 1) => lo + ((seed = (seed * 16807) % 2147483647) / 2147483647) * (hi - lo);
  const ink = (a: number) => `rgba(0,0,0,${a})`, lit = (a: number) => `rgba(255,255,255,${dark ? a * 0.45 : a})`;
  /** Draws something of radius r again on the far side when it crosses an edge. */
  const at = (x: number, y: number, r: number, fn: () => void) => {
    for (const dx of [-TILE, 0, TILE]) for (const dy of [-TILE, 0, TILE]) {
      if (x + dx + r < 0 || x + dx - r > TILE || y + dy + r < 0 || y + dy - r > TILE) continue;
      g.save();
      g.translate(x + dx, y + dy);
      fn();
      g.restore();
    }
  };
  const blob = (r: number, fill: string, squash = 1) => {
    g.beginPath();
    g.ellipse(0, 0, r, r * squash, 0, 0, 7);
    g.fillStyle = fill;
    g.fill();
  };
  const specks = (n: number, lo: number, hi: number, a: number) => {
    for (let i = 0; i < n; i++) {
      const r = rnd(lo, hi), f = rnd() < 0.5 ? ink(a) : lit(a * 2);
      at(rnd(0, TILE), rnd(0, TILE), r, () => blob(r, f));
    }
  };
  const patches = (n: number, lo: number, hi: number, a: number) => {
    for (let i = 0; i < n; i++) {
      const r = rnd(lo, hi), up = rnd() < 0.5;
      at(rnd(0, TILE), rnd(0, TILE), r, () => {
        const f = g.createRadialGradient(0, 0, 0, 0, 0, r);
        f.addColorStop(0, up ? lit(a * 1.6) : ink(a));
        f.addColorStop(1, up ? 'rgba(255,255,255,0)' : 'rgba(0,0,0,0)');
        blob(r, f as unknown as string);
      });
    }
  };
  /** Wavy lines across the whole tile; whole numbers of waves, so the edges meet. */
  const waves = (rows: number, high: number, width: number, colour: (i: number) => string) => {
    for (let i = 0; i < rows; i++) {
      const y0 = ((i + 0.5) / rows) * TILE, p = rnd(0, 7), q = rnd(0, 7), k = 1 + Math.floor(rnd(0, 3));
      g.beginPath();
      for (let x = -10; x <= TILE + 10; x += 10) {
        const t = (x / TILE) * Math.PI * 2;
        g.lineTo(x, y0 + Math.sin(t * k + p) * high + Math.sin(t * (k + 2) + q) * high * 0.5);
      }
      g.lineWidth = width;
      g.strokeStyle = colour(i);
      g.stroke();
    }
  };
  const craters = (n: number, lo: number, hi: number, a: number) => {
    for (let i = 0; i < n; i++) {
      const r = lo + (hi - lo) * rnd() ** 3;
      at(rnd(0, TILE), rnd(0, TILE), r * 1.4, () => {
        const rim = g.createRadialGradient(0, 0, r * 0.8, 0, 0, r * 1.35);
        rim.addColorStop(0, lit(a * 2.6));
        rim.addColorStop(1, 'rgba(255,255,255,0)');
        blob(r * 1.35, rim as unknown as string);
        // light from the right: the wall on that side lies in shadow
        const bowl = g.createLinearGradient(r, -r * 0.7, -r, r * 0.7);
        bowl.addColorStop(0, ink(a * 1.9));
        bowl.addColorStop(0.6, ink(a * 0.7));
        bowl.addColorStop(1, lit(a * 2));
        blob(r, base);
        blob(r, bowl as unknown as string);
      });
    }
  };

  if (id === 'concrete') patches(14, 60, 170, 0.025);
  else if (id === 'polished') patches(8, 120, 260, 0.02);
  else if (id === 'mat') specks(2600, 0.6, 1.5, 0.09);
  else if (id === 'ice') {
    patches(12, 70, 200, 0.03);
    for (let i = 0; i < 46; i++) {
      const len = rnd(60, 260), a = rnd(0, 7), bend = rnd(-30, 30);
      at(rnd(0, TILE), rnd(0, TILE), len, () => {
        g.rotate(a);
        g.beginPath();
        g.moveTo(-len / 2, 0);
        g.quadraticCurveTo(0, bend, len / 2, 0);
        g.lineWidth = rnd(0.6, 1.8);
        g.strokeStyle = lit(0.75);
        g.stroke();
      });
    }
  } else if (id === 'wood') {
    for (let i = 0; i < 10; i++) {
      g.fillStyle = i % 2 ? ink(rnd(0.01, 0.05)) : lit(rnd(0.02, 0.14));
      g.fillRect(0, i * 80, TILE, 80);
    }
    waves(80, 1.6, 0.9, () => ink(0.07));
    g.fillStyle = ink(0.2);
    for (let i = 0; i < 10; i++) {
      g.fillRect(0, i * 80, TILE, 1.4);
      g.fillRect(rnd(40, 760), i * 80, 1.4, 80);
    }
  } else if (id === 'moon') {
    patches(16, 60, 190, 0.06);
    specks(900, 0.6, 2.2, 0.07);
    craters(34, 7, 78, 0.1);
  } else if (id === 'mars') {
    patches(14, 60, 200, 0.05);
    waves(16, 9, 5, () => ink(0.035));
    specks(420, 0.8, 4, 0.09);
    craters(7, 10, 46, 0.07);
  } else if (id === 'jupiter') {
    waves(9, 14, 48, (i) => (i % 2 ? ink(0.06) : lit(0.3)));
    waves(18, 10, 7, (i) => (i % 3 ? lit(0.22) : ink(0.06)));
  } else if (id === 'void') {
    g.strokeStyle = ink(dark ? 0.3 : 0.1);
    g.lineWidth = 1.6;
    for (let x = 0; x < TILE; x += 200) for (let y = 0; y < TILE; y += 200) {
      g.fillStyle = (x + y) % 400 ? lit(0.16) : ink(0.012);
      g.fillRect(x, y, 200, 200);
      g.strokeRect(x, y, 200, 200);
      for (const [a, b] of [[14, 14], [186, 14], [14, 186], [186, 186]] as const) at(x + a, y + b, 3, () => blob(2.4, ink(0.16)));
    }
  } else if (id === 'seabed') {
    waves(20, 8, 5, (i) => (i % 2 ? ink(0.05) : lit(0.3)));
    // light through the waves: a loose net of pale cells
    for (let i = 0; i < 26; i++) {
      const r = rnd(30, 74), k = rnd(0.55, 1);
      at(rnd(0, TILE), rnd(0, TILE), r, () => {
        g.rotate(k * 9);
        g.beginPath();
        g.ellipse(0, 0, r, r * k, 0, 0, 7);
        g.lineWidth = 7;
        g.strokeStyle = lit(0.1);
        g.stroke();
      });
    }
    specks(160, 1, 3.4, 0.08);
  } else if (id === 'rock') {
    for (let i = 0; i < 150; i++) {
      const r = rnd(24, 96), n = 5 + Math.floor(rnd(0, 3)), a = rnd(0, 7), f = rnd() < 0.5 ? ink(rnd(0.02, 0.06)) : lit(rnd(0.08, 0.3));
      at(rnd(0, TILE), rnd(0, TILE), r, () => {
        g.beginPath();
        for (let k = 0; k < n; k++) g.lineTo(Math.cos(a + (k / n) * 6.283) * r * (k % 2 ? 0.7 : 1), Math.sin(a + (k / n) * 6.283) * r * (k % 2 ? 1 : 0.75));
        g.closePath();
        g.fillStyle = f;
        g.fill();
      });
    }
    specks(300, 1, 3, 0.08);
  } else if (id === 'sand') {
    patches(10, 90, 220, 0.03);
    waves(34, 9, 4, (i) => (i % 2 ? ink(0.045) : lit(0.34)));
    specks(500, 0.5, 1.2, 0.08);
  } else if (id === 'grass') {
    patches(18, 50, 150, 0.035);
    for (let i = 0; i < 2600; i++) {
      const lean = rnd(-2, 2), len = rnd(2.5, 5), f = rnd() < 0.5 ? ink(0.06) : lit(0.24);
      at(rnd(0, TILE), rnd(0, TILE), 10, () => {
        g.beginPath();
        g.moveTo(0, 0);
        g.lineTo(lean, -len);
        g.lineWidth = 0.9;
        g.strokeStyle = f;
        g.stroke();
      });
    }
  }
  return cv;
}

const made = new Map<string, THREE.CanvasTexture>();
/** The ground as a texture for a flat shape measured in mm. */
export function groundTexture(id: Terrain, dark: boolean, sharp: number): THREE.CanvasTexture {
  const key = `${id}|${dark}`;
  let t = made.get(key);
  if (!t) {
    t = new THREE.CanvasTexture(paintGround(id, dark));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1 / TILE, 1 / TILE);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = sharp;
    made.set(key, t);
  }
  return t;
}
