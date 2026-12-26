/**
 * The Simulation space: a second workspace beside Create. Place your saved projects, the examples and
 * props on a floor, choose the conditions (floor, slope, gravity, air, wind), then press Play.
 * Before Play things can be dragged about and changed; while it plays they can be pulled, pushed with a
 * measured force, or driven. The physics itself is in physics.ts, and each project's own
 * whenSimulates(…) program runs with it.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { outline } from '../../lab3d/models';
import { h } from '../../shapes/dialogs';
import { shapeEngineSettled } from '../../shapes/engine';
import { bounds, unitGeometry, worldMatrix } from '../../shapes/geometry';
import { kv, listDocs, loadDoc, makeId, sanitiseShape } from '../../shapes/store';
import { renderDesignThumb } from '../../shapes/thumbs';
import type { Shape } from '../../shapes/types';
import { EXAMPLES } from '../examples';
import { programKey, ProgramError, SimProgram, type SavedProgram, type SimApi } from '../program';
import { AIRS, DEFAULT_CONDITIONS, FLOORS, loadPhysics, MATERIALS, materialById, MM, Physics, PLANETS, WATER, type Body, type Conditions, type Placed } from './physics';
import { AREAS, conditionsAt, PLACES, type Area, type Place } from './places';
import { conditionsOf, EXPERIMENTS, PROPS } from './scenes';
import { groundTexture, LOOKS, paintGround, terrainOf, type Terrain } from './terrain';
import { barrierPieces, onTrack, placedTrack, ROAD, trackEdges, type TrackKind } from './track';

const KEY_WORLD = 'sandbox:last-simulation';
/** A thing in the space. `doc` links it to a saved design, so edits made in Create show up here. */
interface Item extends Placed { doc?: string; code?: string }
interface World { items: Item[]; cond: Conditions }
type Worlds = Record<Area, World>;

export interface SpaceOptions {
  /** Leave for the Create workspace, opening that design if one is given. */
  onCreate(docId?: string): void;
  /** Buttons shared with the Create bar (theme). */
  extras?: HTMLElement[];
}
export interface Space { show(place?: string): Promise<void>; hide(): void; readonly visible: boolean }

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const DIRS: [string, number][] = [['→ right', 0], ['↗ back right', 45], ['↑ back', 90], ['↖ back left', 135], ['← left', 180], ['↙ front left', 225], ['↓ front', 270], ['↘ front right', 315]];

export function createSpace(host: HTMLElement, opts: SpaceOptions): Space {
  /* ───────── state ───────── */
  // the floor starts empty; what was on it last time is one click away
  const lastTime: Partial<Worlds> = readWorlds();
  const fresh = (a: Area): World => ({ items: [], cond: { ...AREAS[a].cond } });
  // two areas, each with its own things and conditions; `world` is the one on screen
  const worlds: Worlds = { space: fresh('space'), race: fresh('race') };
  let area: Area = 'space';
  let world = worlds.space;
  let physics: Physics | null = null;
  let playing = false;
  let started = false; // pressed Play since the last reset
  let speed = 1;
  let picked: { item: string; body: number } | null = null;
  let following = false;
  let four = false;
  let visible = false;
  const pushing = { force: 0.2, angle: 0, height: 0.9, time: 0.5 };
  let motor = 2;
  let programs: { item: Item; run: SimProgram }[] = [];
  let homes = new Map<string, THREE.Vector3>();
  const itemOf = (id: string | undefined) => world.items.find((i) => i.id === id);

  function readWorlds(): Partial<Worlds> {
    const raw = kv.get<(Partial<Worlds> & Partial<World>) | null>(KEY_WORLD, null);
    // before there were two areas, one world was saved, sometimes with a track on it
    const old = Array.isArray(raw?.items) ? { [raw.cond?.track && raw.cond.track !== 'none' ? 'race' : 'space']: raw } : raw;
    const out: Partial<Worlds> = {};
    for (const a of ['space', 'race'] as const) {
      const w = readWorld((old as Partial<Worlds> | null)?.[a], a);
      if (w.items.length) out[a] = w;
    }
    return out;
  }
  function readWorld(raw: Partial<World> | undefined, a: Area): World {
    const num = (v: unknown, d: number, lo = -1e5, hi = 1e5) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
    const c = (raw?.cond ?? {}) as Partial<Conditions>;
    const items: Item[] = [];
    for (const i of Array.isArray(raw?.items) ? raw.items : []) {
      const shapes = (Array.isArray(i?.shapes) ? i.shapes : []).map((s) => sanitiseShape(s)).filter((s): s is Shape => s !== null);
      if (!shapes.length) continue;
      items.push({
        id: makeId(), name: String(i.name ?? 'Project').slice(0, 60), shapes,
        x: num(i.x, 0), z: num(i.z, 0), lift: num(i.lift, 0, 0, 5000), turn: num(i.turn, 0), material: materialById(String(i.material)).id, fixed: i.fixed === true,
        ...(typeof i.glue === 'boolean' ? { glue: i.glue } : {}), ...(typeof i.doc === 'string' ? { doc: i.doc } : {}), ...(typeof i.code === 'string' ? { code: i.code } : {}),
      });
    }
    const D = AREAS[a].cond;
    return {
      items,
      cond: { gravity: num(c.gravity, D.gravity, 0, 100), floor: num(c.floor, D.floor, 0, 3), floorBounce: num(c.floorBounce, D.floorBounce, 0, 1), slope: num(c.slope, 0, 0, 60), air: num(c.air, D.air, 0, 2000), wind: num(c.wind, 0, 0, 100), windDir: num(c.windDir, 0), depth: num(c.depth, D.depth, 20, 2000), barrier: D.barrier, wallW: num(c.wallW, D.wallW, 200, 3000), wallD: num(c.wallD, D.wallD, 200, 3000), wallH: num(c.wallH, D.wallH, 10, 500), track: a === 'race' && (c.track === 'circle' || c.track === 'rectangle' || c.track === 'stadium') ? c.track : D.track, trackSize: num(c.trackSize, D.trackSize, 400, 4000) },
    };
  }
  let saveTimer = 0;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveNow, 300);
  };
  const saveNow = () => {
    clearTimeout(saveTimer);
    // an area left empty this time keeps what it had last time
    const keep = Object.fromEntries((['space', 'race'] as const).map((a) => [a, worlds[a].items.length ? worlds[a] : lastTime[a]]).filter(([, w]) => w));
    if (!Object.keys(keep).length) return;
    if (!kv.set(KEY_WORLD, keep)) say('Your browser storage is full, so this simulation is not saved.');
  };

  /* ───────── page ───────── */
  const btn = (text: string, title: string, fn: () => void, cls = 'btn small') => {
    const b = h('button', { class: cls, type: 'button', title }, text);
    b.addEventListener('click', fn);
    return b;
  };
  const canvas = h('canvas', { tabindex: '0', 'aria-label': 'Simulation space' });
  const cell = (cls: string, name: string) => h('div', { class: `sim-cell ${cls}` }, h('span', { class: 'sim-label' }, name));
  const cells = { persp: cell('sim-3d', ''), top: cell('sim-flat', 'Top'), front: cell('sim-flat', 'Front'), side: cell('sim-flat', 'Side') };
  cells.persp.replaceChildren();
  const gridEl = h('div', { class: 'sim-grid one' }, cells.persp, cells.top, cells.front, cells.side);
  const message = h('div', { class: 'sim-say', role: 'status' });
  const backBtn = btn('Bring back last time', 'Put back what was on the floor last time', () => {
    Object.assign(world, lastTime[area]);
    delete lastTime[area];
    rebuild();
    paintConditions();
    frameAll();
  });
  const emptyName = h('b', {});
  const empty = h('div', { class: 'sim-empty' }, emptyName, h('span', {}, 'Click something on the left to place it here.'), backBtn);

  const playBtn = btn('▶ Play', 'Play or pause (Space bar when nothing is typed)', () => setPlaying(!playing), 'btn primary sim-play');
  const stepBtn = btn('Step', 'Move on by a sixtieth of a second', () => {
    setPlaying(false);
    begin();
    advance(1 / 60);
  });
  const resetBtn = btn('↺ Reset', 'Put everything back where it was (R)', () => reset());
  const select = (label: string, items: [string, string][], value: string, fn: (v: string) => void) => {
    const s = h('select', { 'aria-label': label });
    for (const [v, t] of items) s.append(h('option', { value: v }, t));
    s.value = value;
    s.addEventListener('change', () => fn(s.value));
    return s;
  };
  const speedSel = select('Time', [['1', '1× speed'], ['0.5', '½× slow'], ['0.25', '¼× slow'], ['0.1', '⅒× slow']], '1', (v) => (speed = Number(v)));
  const clock = h('output', { class: 'sim-clock' }, '0.0 s');
  const views = (['Angle', 'Top', 'Front', 'Side'] as const).map((v) => btn(v, `Look from ${v === 'Angle' ? 'an angle' : `the ${v.toLowerCase()}`}`, () => lookFrom(v), 'cad-mini'));
  const followBtn = btn('Follow', 'Keep the camera on the picked thing', () => {
    following = !following;
    followBtn.setAttribute('aria-pressed', String(following));
  }, 'cad-mini');
  const fourBtn = btn('4 views', 'Show the top, front and side views as well', () => {
    four = !four;
    gridEl.classList.toggle('one', !four);
    fourBtn.setAttribute('aria-pressed', String(four));
  }, 'cad-mini');
  const bar = h('div', { class: 'sim-bar' }, playBtn, resetBtn, stepBtn, h('span', { class: 'sim-spacer' }), clock, speedSel);
  const stage = h('div', { class: 'sim-stage' }, canvas, gridEl, message, empty, h('div', { class: 'cad-looks', role: 'group', 'aria-label': 'View' }, ...views, followBtn, fourBtn));

  /** A row of names that shows one page at a time. */
  function pages<T extends string>(label: string, list: [T, string, HTMLElement][], cls: string) {
    const tabs = list.map(([id, name, el]) => {
      const b = h('button', { type: 'button' }, name);
      b.addEventListener('click', () => show(id));
      return { id, b, el };
    });
    const show = (id: T) => tabs.forEach((t) => {
      t.b.setAttribute('aria-pressed', String(t.id === id));
      t.el.hidden = t.id !== id;
    });
    show(list[0]![0]);
    return { el: h('aside', { class: cls, 'aria-label': label }, h('div', { class: 'sim-tabs', role: 'group', 'aria-label': label }, ...tabs.map((t) => t.b)), h('div', { class: 'sim-page' }, ...list.map((l) => l[2]))), show };
  }
  const libProjects = h('div', { class: 'sim-tiles' });
  const libExamples = h('div', { class: 'sim-tiles' });
  const libProps = h('div', { class: 'sim-tiles' });
  const libTests = h('div', { class: 'sim-tests' });
  const lib = pages('Things to place', [['mine', 'Mine', libProjects], ['props', 'Props', libProps], ['examples', 'Models', libExamples], ['tests', 'Tests', libTests]], 'sim-lib');
  const libPlaces = h('div', { class: 'sim-places' });
  const condEl = h('div', { class: 'sim-form' });
  const itemEl = h('div', { class: 'sim-form' });
  const side = pages('Settings', [['world', 'World', h('div', { class: 'sim-form' }, libPlaces, condEl)], ['thing', 'Picked thing', itemEl]], 'sim-side');

  const areaBtns = (Object.keys(AREAS) as Area[]).map((a) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(a === area), 'data-area': a }, AREAS[a].name);
    b.addEventListener('click', () => a !== area && enter(a));
    return b;
  });
  const createTab = h('button', { type: 'button', 'aria-pressed': 'false', title: 'Back to designing' }, 'Create');
  createTab.addEventListener('click', () => opts.onCreate());
  const head = h(
    'header', { class: 'sim-head' },
    h('span', { class: 'sb-brand' }, 'SANDBOX'),
    h('div', { class: 'sb-seg', role: 'group', 'aria-label': 'Workspace' }, createTab, h('button', { type: 'button', 'aria-pressed': 'true' }, 'Simulation')),
    h('span', { class: 'sim-spacer' }),
    h('div', { class: 'sb-seg quiet', role: 'group', 'aria-label': 'Area' }, ...areaBtns),
    h('span', { class: 'sim-spacer' }),
    btn('Clear', 'Take everything out of this area. Your saved projects stay.', () => {
      const before = [...world.items];
      if (!before.length) return;
      world.items = [];
      picked = null;
      side.show('world');
      rebuild();
      say('Cleared. Your saved projects are still in the list.');
    }, 'btn'),
    ...(opts.extras ?? []),
  );
  const root = h('div', { class: 'sim', hidden: '' }, head, h('div', { class: 'sim-main' }, lib.el, h('div', { class: 'sim-mid' }, stage, bar), side.el));
  host.append(root);

  let sayTimer = 0;
  function say(text: string, ms = 4500) {
    message.textContent = text;
    message.classList.add('on');
    clearTimeout(sayTimer);
    sayTimer = window.setTimeout(() => message.classList.remove('on'), ms);
  }

  /* ───────── the 3D scene ───────── */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setScissorTest(true);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight(0xffffff, 0xb9b4aa, 1.3);
  const sun = new THREE.DirectionalLight(0xffffff, 1.7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 0.6;
  Object.assign(sun.shadow.camera, { left: -500, right: 500, top: 500, bottom: -500, near: 10, far: 3000 });
  scene.add(hemi, new THREE.AmbientLight(0xffffff, 0.35), sun, sun.target);
  const floor = new THREE.Group(); // tilts with the slope
  /** The ground: exactly as big as the space, with nothing beyond it. */
  const ground = new THREE.Group();
  const marks = new THREE.Group();
  const walls = new THREE.Group();
  const water = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ color: '#5fa8bd', transparent: true, opacity: 0.26, roughness: 0.2, side: THREE.DoubleSide, depthWrite: false }));
  water.rotation.x = -Math.PI / 2;
  const breeze = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.4 }));
  breeze.frustumCulled = false;
  floor.add(ground, marks, walls, water, breeze);
  scene.add(floor);
  const things = new THREE.Group();
  scene.add(things);
  const arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 50, 0xe8453c, 14, 9);
  const selBox = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#1a6ae0'));
  scene.add(arrow, selBox);
  const persp = new THREE.PerspectiveCamera(38, 1, 2, 30000);
  persp.position.set(190, 210, 330);
  const flat = { top: new THREE.OrthographicCamera(), front: new THREE.OrthographicCamera(), side: new THREE.OrthographicCamera() };
  const controls = new OrbitControls(persp, canvas);
  controls.enableDamping = true;
  controls.maxDistance = 8000;
  controls.maxPolarAngle = Math.PI * 0.95;
  controls.target.set(0, 20, 0);
  const background = new THREE.Color();
  let shown: Terrain | null = null;
  const isDark = () => css('--is-dark') === '1';
  /** What the place is like this moment: a program may have changed it. */
  const nowLike = () => terrainOf(physics?.cond ?? world.cond, area === 'race');

  function paintTheme() {
    const dark = isDark();
    shown = nowLike();
    const look = LOOKS[shown];
    background.set(look.room[dark ? 1 : 0]);
    hemi.intensity = (dark ? 0.9 : 1.3) / (look.sun ?? 1);
    sun.intensity = 1.7 * (look.sun ?? 1);
    (breeze.material as THREE.LineBasicMaterial).color.set(dark || shown === 'seabed' ? '#ffffff' : '#6f757c');
    (selBox.material as THREE.LineBasicMaterial).color.set(css('--sel') || '#1a6ae0');
    // only one environment can match, and none does after a mix of your own
    const base = area === 'race' ? 'grass' : 'concrete';
    libPlaces.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      const t = terrainOf({ ...AREAS[area].cond, ...PLACES.find((p) => p.id === b.dataset.place)!.cond }, area === 'race');
      b.setAttribute('aria-pressed', String(t === shown || (b.dataset.place === 'lab' && shown === base)));
    });
  }
  /** Changes the look when the conditions have made it a different kind of place. */
  function match() {
    if (nowLike() !== shown) dress();
  }

  interface Drawn { body: Body; obj: THREE.Group }
  let drawn: Drawn[] = [];
  const bodyOf = new Map<THREE.Object3D, Body>();
  const mats = new Map<string, THREE.Material>();
  function look(color: string, material: string): THREE.Material {
    const key = `${color}|${material}`;
    let m = mats.get(key);
    if (!m) {
      const o = { color, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
      m = new THREE.MeshStandardMaterial(
        material === 'steel' ? { ...o, roughness: 0.28, metalness: 0.45 }
        : material === 'glass' ? { ...o, roughness: 0.05, transparent: true, opacity: 0.5 }
        : material === 'ice' ? { ...o, roughness: 0.12, transparent: true, opacity: 0.75 }
        : { ...o, roughness: material === 'plastic' ? 0.5 : 0.9 },
      );
      mats.set(key, m);
    }
    return m;
  }
  function rebuildMeshes() {
    things.traverse((o) => (o as THREE.LineSegments).isLineSegments && (o as THREE.LineSegments).geometry.dispose());
    things.clear();
    bodyOf.clear();
    drawn = [];
    const edge = css('--ws-edge') || '#23262b';
    for (const body of physics?.bodies ?? []) {
      const obj = new THREE.Group();
      for (const s of body.parts) {
        const g = new THREE.Group();
        const colors = s.kind === 'group' && s.multicolor && s.params.colors?.length ? s.params.colors : null;
        const m = new THREE.Mesh(unitGeometry(s), colors ? colors.map((c) => look(c, body.material.id)) : look(s.color, body.material.id));
        m.castShadow = m.receiveShadow = true;
        g.add(m);
        g.matrixAutoUpdate = false;
        g.matrix.makeTranslation(-body.origin.x, -body.origin.y, -body.origin.z).multiply(worldMatrix(s));
        outline(g, edge);
        bodyOf.set(m, body);
        obj.add(g);
      }
      things.add(obj);
      drawn.push({ body, obj });
    }
    sync();
  }
  function sync() {
    for (const { body, obj } of drawn) {
      const t = body.rb.translation(), r = body.rb.rotation();
      obj.position.set(t.x / MM, t.y / MM, t.z / MM);
      obj.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }
  const wipe = (g: THREE.Group) => {
    g.traverse((o) => {
      (o as THREE.Mesh).geometry?.dispose();
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      for (const x of m ? [m].flat() : []) x.dispose();
    });
    g.clear();
  };
  /** The edge of the space, wall and all, seen from above (y points away from you). */
  function outlineOf(c: Conditions): THREE.Shape {
    const T = 10;
    if (c.track !== 'none') {
      const area2 = (p: THREE.Vector2[]) => Math.abs(THREE.ShapeUtils.area(p));
      const [a, b] = trackEdges(placedTrack(c.track, c.trackSize), ROAD + T);
      const pts = (area2(a) > area2(b) ? a : b).filter((p, i, all) => p.distanceTo(all[(i + 1) % all.length]!) > 0.01);
      return new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, -p.y)));
    }
    const w = c.wallW / 2 + T, d = c.wallD / 2 + T;
    return new THREE.Shape([new THREE.Vector2(-w, -d), new THREE.Vector2(w, -d), new THREE.Vector2(w, d), new THREE.Vector2(-w, d)]);
  }
  const THICK = 12;
  function drawGround(c: Conditions) {
    const dark = isDark();
    const t = shown ?? 'concrete';
    wipe(ground);
    const shape = outlineOf(c);
    const slab = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: THICK, bevelEnabled: false }), [
      new THREE.MeshStandardMaterial({ map: groundTexture(t, dark, renderer.capabilities.getMaxAnisotropy()), roughness: 1 }),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(LOOKS[t].ground[dark ? 1 : 0]).multiplyScalar(0.8), roughness: 1 }),
    ]);
    slab.rotation.x = -Math.PI / 2;
    slab.position.y = -THICK - 0.4;
    slab.receiveShadow = true;
    ground.add(slab);
    if (LOOKS[t].grid && c.track === 'none') {
      const w = c.wallW / 2, d = c.wallD / 2, step = Math.max(w, d) > 700 ? 100 : 50;
      const p: number[] = [];
      for (let x = -Math.floor(w / step) * step; x <= w; x += step) p.push(x, 0, -d, x, 0, d);
      for (let z = -Math.floor(d / step) * step; z <= d; z += step) p.push(-w, 0, z, w, 0, z);
      ground.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)), new THREE.LineBasicMaterial({ color: dark ? '#ffffff' : '#000000', transparent: true, opacity: 0.09 })));
    }
    water.geometry.dispose();
    water.geometry = new THREE.ShapeGeometry(shape);
  }
  /** Streaks that drift with the wind: longer and faster as it grows. */
  let streaks: { x: number; y: number; z: number }[] = [];
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  function blow(dt: number) {
    const c = physics?.cond ?? world.cond;
    breeze.visible = c.wind > 0 && c.air > 0;
    if (!breeze.visible) return;
    const w = c.track === 'none' ? c.wallW / 2 : c.trackSize / 2, d = c.track === 'none' ? c.wallD / 2 : c.trackSize / 4;
    const mid = c.track === 'none' ? 0 : ((ground.children[0] as THREE.Mesh).geometry.boundingSphere?.center.y ?? 0);
    while (streaks.length < 26) streaks.push({ x: Math.random() * 2 - 1, y: Math.random(), z: Math.random() * 2 - 1 });
    const a = (c.windDir * Math.PI) / 180, vx = Math.cos(a), vz = -Math.sin(a), v = calm.matches ? 0 : 60 + c.wind * 34, len = 14 + c.wind * 4;
    const wrap = (k: number) => ((((k + 1) % 2) + 2) % 2) - 1;
    const top = clamp(water.visible ? c.depth : c.wallH, 30, 200) - 8; // no higher than the walls, so none show outside
    const p: number[] = [];
    for (const s of streaks) {
      s.x = wrap(s.x + (vx * v * dt) / w);
      s.z = wrap(s.z + (vz * v * dt) / d);
      const x = s.x * w, z = s.z * d - mid, x2 = clamp(x - vx * len, -w, w), z2 = clamp(z - vz * len, -d - mid, d - mid);
      p.push(x, 4 + s.y * top, z, x2, 4 + s.y * top, z2);
    }
    breeze.geometry.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  }
  /** Ground, track, barrier and water: everything that belongs to the conditions. */
  function drawFloor() {
    const dark = isDark();
    const c = world.cond;
    drawGround(c);
    wipe(marks);
    wipe(walls);
    water.visible = c.air >= WATER;
    water.position.y = c.depth;
    if (c.track !== 'none') {
      const pts = placedTrack(c.track, c.trackSize);
      const [a, b] = trackEdges(pts, ROAD);
      const v = pts.flatMap((_, i) => [a[i]!.x, 0, a[i]!.y, b[i]!.x, 0, b[i]!.y]);
      const idx = pts.flatMap((_, i) => {
        const j = (i + 1) % pts.length;
        return [i * 2, j * 2, i * 2 + 1, i * 2 + 1, j * 2, j * 2 + 1];
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(v.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
      g.setIndex(idx);
      const road = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: dark ? '#24262a' : '#777b81', roughness: 1, side: THREE.DoubleSide }));
      road.receiveShadow = true;
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x, 0.3, p.y))), new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 12, gapSize: 10 }));
      line.computeLineDistances();
      marks.add(road, line);
      marks.position.y = 0.1;
    }
    // tall walls are see-through, so they never hide what is inside; water needs walls up to its surface
    const high = water.visible ? Math.max(c.wallH, c.depth) : c.wallH;
    const clear = high > 60;
    const m = new THREE.MeshStandardMaterial({ color: dark ? '#8d9299' : '#c3c7cc', roughness: 0.7, transparent: clear, opacity: clear ? 0.2 : 1, depthWrite: !clear });
    const stripe = new THREE.MeshStandardMaterial({ color: '#c94a3d', roughness: 0.7 });
    // long straight walls are drawn in short lengths, so the stripes go all the way round
    const drawnWalls = barrierPieces(c).flatMap((w) => {
      const n = c.barrier === 'track' ? Math.max(1, Math.round(w.length / 45)) : 1;
      return Array.from({ length: n }, (_, k) => {
        const at = ((k + 0.5) / n - 0.5) * w.length;
        return { ...w, length: w.length / n, x: w.x + Math.cos(w.turn) * at, z: w.z - Math.sin(w.turn) * at };
      });
    });
    drawnWalls.forEach((w, i) => {
      const box = new THREE.Mesh(new THREE.BoxGeometry(w.length, high + (i % 2) * 0.5, w.thick), c.barrier === 'track' && i % 2 && !clear ? stripe : m);
      box.position.set(w.x, high / 2 + (i % 2) * 0.25, w.z); // where pieces overlap in a bend, one is a hair taller: no flicker
      box.rotation.y = w.turn;
      box.castShadow = !clear;
      box.receiveShadow = true;
      walls.add(box);
    });
  }
  /** Everything about the look of the place. */
  function dress() {
    paintTheme();
    drawFloor();
    if (visible) rebuildMeshes();
  }
  function goTo(p: Place) {
    world.cond = conditionsAt(p, area, world.cond);
    rebuild(true);
    paintConditions();
    if (!world.items.length) frameAll();
    say(`${p.name}: ${p.hint.charAt(0).toLowerCase()}${p.hint.slice(1)}.`);
  }
  /** Goes to the other area. What stands in this one stays there. */
  function enter(a: Area) {
    area = a;
    world = worlds[a];
    picked = null;
    areaBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.area === a)));
    paintPlaces();
    rebuild();
    side.show('world');
    paintConditions();
    frameAll();
  }

  /* ───────── building the world ───────── */
  /** Make everything again from the list of items, at time 0. */
  function rebuild(keepForm = false) {
    playing = started = false;
    programs = [];
    keepInside();
    physics?.dispose();
    physics = new Physics(world.items, world.cond);
    floor.quaternion.copy(physics.tilt);
    paintTheme();
    drawFloor();
    homes = new Map(world.items.map((i) => [i.id, middle(i.id)]));
    rebuildMeshes();
    if (picked && !physics.bodies.some((b) => b.item === picked!.item)) picked = null;
    empty.hidden = world.items.length > 0;
    emptyName.textContent = AREAS[area].empty;
    backBtn.hidden = !lastTime[area];
    paintPlay();
    if (!keepForm) paintItem();
    paintLive();
    save();
  }
  const reset = () => rebuild();
  const bodiesOf = (id: string) => physics?.bodies.filter((b) => b.item === id) ?? [];
  /** The heaviest body of an item stands for the whole of it. */
  const mainOf = (id: string) => bodiesOf(id).reduce<Body | null>((a, b) => (!a || (a.wheel && !b.wheel) || (a.wheel === b.wheel && b.rb.mass() > a.rb.mass() + 1e-6) ? b : a), null);
  function middle(id: string): THREE.Vector3 {
    const b = mainOf(id);
    return b ? physics!.centreOfMass(b).multiplyScalar(1 / MM) : new THREE.Vector3();
  }
  const pickedBody = (): Body | null => (picked && physics ? bodiesOf(picked.item)[picked.body] ?? mainOf(picked.item) : null);

  function footprint(i: { shapes: Shape[]; turn: number }) {
    const box = new THREE.Box3();
    i.shapes.filter((s) => !s.hole).forEach((s) => box.union(bounds(s)));
    const s = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3());
    const a = (i.turn * Math.PI) / 180;
    return { w: Math.abs(s.x * Math.cos(a)) + Math.abs(s.z * Math.sin(a)), d: Math.abs(s.x * Math.sin(a)) + Math.abs(s.z * Math.cos(a)) };
  }
  /** Nothing may stand outside the space: the space grows if it must, and things move in from the edge. */
  function keepInside() {
    const c = world.cond;
    if (c.track !== 'none') {
      const pts = placedTrack(c.track, c.trackSize);
      for (const it of world.items) {
        const at = onTrack(pts, it.x, it.z), f = footprint(it);
        if (!at.inside && at.off > Math.max(0, ROAD - Math.min(f.w, f.d) / 2)) Object.assign(it, freeSpot(it, 0, 0));
      }
      return;
    }
    const sizes = world.items.map((it) => ({ it, f: footprint(it) }));
    c.wallW = Math.max(c.wallW, ...sizes.map(({ f }) => Math.ceil((f.w + 20) / 20) * 20));
    c.wallD = Math.max(c.wallD, ...sizes.map(({ f }) => Math.ceil((f.d + 20) / 20) * 20));
    for (const { it, f } of sizes) {
      const w = (c.wallW - f.w) / 2 - 1, d = (c.wallD - f.d) / 2 - 1;
      if (Math.abs(it.x) > w || Math.abs(it.z) > d) Object.assign(it, freeSpot(it, clamp(it.x, -w, w), clamp(it.z, -d, d)));
    }
  }
  /** The free place on the floor nearest to (x, z). */
  function freeSpot(it: Item, x: number, z: number) {
    const a = footprint(it);
    const others = world.items.filter((o) => o !== it).map((o) => ({ o, f: footprint(o) }));
    // inside the barrier, if there is room
    const c = world.cond;
    const fits = c.barrier === 'box' && a.w < c.wallW - 4 && a.d < c.wallD - 4;
    const road = c.track === 'none' ? null : placedTrack(c.track, c.trackSize);
    const inside = (px: number, pz: number) => road ? onTrack(road, px, pz).off <= Math.max(6, ROAD - Math.min(a.w, a.d) / 2 - 4) : !fits || (Math.abs(px) <= (c.wallW - a.w) / 2 - 2 && Math.abs(pz) <= (c.wallD - a.d) / 2 - 2);
    const free = (px: number, pz: number) => inside(px, pz) && others.every(({ o, f }) => Math.abs(o.x - px) > (f.w + a.w) / 2 + 8 || Math.abs(o.z - pz) > (f.d + a.d) / 2 + 8);
    for (let r = 0; r < 60; r++) {
      const n = r ? r * 8 : 1;
      for (let k = 0; k < n; k++) {
        const t = (k / n) * Math.PI * 2;
        const px = Math.round((x + Math.cos(t) * r * 20) / 5) * 5, pz = Math.round((z + Math.sin(t) * r * 20) / 5) * 5;
        if (free(px, pz)) return { x: px, z: pz };
      }
    }
    return { x, z };
  }
  function place(it: Omit<Item, 'id' | 'x' | 'z'>, at?: THREE.Vector3) {
    if (!it.shapes.some((s) => !s.hole)) return say('That project is empty. Add some shapes to it in Create first.');
    if (started) rebuild(); // new things join at the start, not in the middle of a run
    const item: Item = { ...it, id: makeId(), x: 0, z: 0 };
    Object.assign(item, at && area === 'race' ? { x: at.x, z: at.z } : freeSpot(item, at?.x ?? 0, at?.z ?? 0));
    world.items.push(item);
    picked = { item: item.id, body: -1 };
    side.show('thing');
    rebuild();
  }
  function projectItem(id: string): Omit<Item, 'id' | 'x' | 'z'> | null {
    const doc = loadDoc(id);
    if (!doc) return null;
    const p = kv.get<SavedProgram | null>(programKey(id), null);
    return { name: doc.name, shapes: doc.shapes, lift: 0, turn: 0, material: p?.material ?? 'plastic', fixed: false, doc: id };
  }

  /* ───────── running ───────── */
  function begin() {
    if (started || !physics) return;
    started = true;
    programs = [];
    for (const it of world.items) {
      const code = it.code ?? (it.doc ? kv.get<SavedProgram | null>(programKey(it.doc), null)?.code : undefined);
      if (!code?.includes('whenSimulates')) continue;
      try {
        programs.push({ item: it, run: new SimProgram(code, apiFor(it)) });
      } catch (err) {
        trouble(it, err);
      }
    }
  }
  function trouble(it: Item, err: unknown) {
    if (!(err instanceof ProgramError)) console.error(err);
    say(`${it.name}: ${err instanceof ProgramError ? `${err.message}${err.line ? ` (line ${err.line})` : ''}` : 'its program stopped working.'}`, 9000);
  }
  function apiFor(it: Item): SimApi {
    const state = { speed: 0, steer: 0 };
    const main = () => mainOf(it.id);
    const go = () => physics?.drive(it.id, state.speed, state.steer);
    return {
      push: (f, a, height, t) => {
        const b = main();
        if (b && !it.fixed) physics!.push(b, f, a, height, t);
      },
      drive: (v) => {
        state.speed = v;
        go();
      },
      steer: (v) => {
        state.steer = v;
        go();
      },
      brake: () => {
        state.speed = 0;
        physics?.drive(it.id, 0, 0, true);
      },
      gravity: (g) => (physics?.setGravity(g), match()),
      floor: (f) => (physics?.setFloor(f), match()),
      wind: (v, a) => (physics?.setAir(physics.cond.air || 1.2, v, a), match()),
      say: (t) => say(`${it.name}: ${t.slice(0, 200)}`),
      speed: () => {
        const v = main()?.rb.linvel();
        return v ? Math.hypot(v.x, v.y, v.z) / 100 : 0;
      },
      tilt: () => (main() ? physics!.tiltOf(main()!) : 0),
      distance: () => middle(it.id).distanceTo(homes.get(it.id) ?? new THREE.Vector3()),
      time: () => physics?.time ?? 0,
    };
  }
  function advance(seconds: number) {
    if (!physics) return;
    const until = performance.now() + 24; // a very busy scene runs slower than real time instead of freezing
    for (let n = Math.round(seconds / Physics.STEP), k = 0; k < n; k++) {
      if (programs.length && Math.round(physics.time / Physics.STEP) % 4 === 0) {
        for (const p of [...programs]) {
          try {
            p.run.tick(physics.time);
          } catch (err) {
            programs = programs.filter((x) => x !== p);
            trouble(p.item, err);
          }
        }
      }
      steerByKeys();
      physics.step();
      if (performance.now() > until) break;
    }
  }
  function setPlaying(on: boolean) {
    if (on && !world.items.length) return say('Place something first: pick a project or a prop on the left.');
    playing = on;
    if (on) begin();
    paintPlay();
  }
  function paintPlay() {
    playBtn.textContent = playing ? '❚❚ Pause' : '▶ Play';
    stepBtn.hidden = playing || !started; // only useful in the middle of a paused run
    root.classList.toggle('running', started);
  }

  /* driving with the keyboard */
  const keys = new Set<string>();
  let driven: string | null = null;
  const canDrive = (id: string | undefined) => !!id && !!physics?.wheels.some((w) => w.body.item === id);
  const driver = () => (canDrive(picked?.item) ? picked!.item : physics?.wheels[0]?.body.item ?? null);
  function steerByKeys() {
    const has = (...k: string[]) => k.some((x) => keys.has(x));
    const go = (has('w', 'arrowup') ? 1 : 0) - (has('s', 'arrowdown') ? 1 : 0);
    const turn = (has('a', 'arrowleft') ? 1 : 0) - (has('d', 'arrowright') ? 1 : 0);
    const brake = keys.has('b');
    if (!go && !turn && !brake) {
      if (driven) physics!.drive(driven, 0, 0);
      driven = null;
      return;
    }
    driven = driver();
    if (driven) physics!.drive(driven, go * motor, turn, brake);
  }

  /* ───────── left: the library ───────── */
  const thumbs = new Map<string, string>();
  const thumb = (key: string, shapes: () => Shape[]) => {
    if (!thumbs.has(key)) thumbs.set(key, renderDesignThumb(`sim-${key}`, shapes(), 160, 110) || '');
    return thumbs.get(key)!;
  };
  let dragged: (() => Omit<Item, 'id' | 'x' | 'z'> | null) | null = null;
  function tile(name: string, pic: string, make: () => Omit<Item, 'id' | 'x' | 'z'> | null) {
    const b = h('button', { class: 'sim-tile', type: 'button', title: `Place ${name}`, draggable: 'true' }, pic ? h('img', { src: pic, alt: '', draggable: 'false' }) : h('i', {}), h('span', {}, name));
    b.addEventListener('click', () => {
      const it = make();
      if (it) place(it);
    });
    b.addEventListener('dragstart', (e) => {
      dragged = make;
      e.dataTransfer?.setData('text/plain', name);
    });
    b.addEventListener('dragend', () => (dragged = null));
    return b;
  }
  function paintPlaces() {
    libPlaces.replaceChildren(...PLACES.map((p) => {
      const c = { ...AREAS[area].cond, ...p.cond };
      const b = h('button', { type: 'button', class: 'sim-place', title: p.hint, 'data-place': p.id }, h('i', {}), h('span', {}, p.id === 'lab' && area === 'race' ? 'Field' : p.name));
      const key = terrainOf(c, area === 'race');
      if (!swatches.has(key)) swatches.set(key, paintGround(key, false, 200).toDataURL('image/jpeg', 0.8));
      (b.firstChild as HTMLElement).style.backgroundImage = `url(${swatches.get(key)})`;
      b.addEventListener('click', () => goTo(p));
      return b;
    }));
  }
  const swatches = new Map<Terrain, string>();
  function paintLibrary() {
    if (!libPlaces.childElementCount) paintPlaces();
    const docs = listDocs().slice(0, 40);
    libProjects.replaceChildren(...docs.map((d) => tile(d.name, d.thumb ?? '', () => projectItem(d.id))));
    if (!docs.length) libProjects.append(h('p', { class: 'hint' }, 'Designs you make in Create appear here.'));
    if (libProps.childElementCount) return;
    if (!docs.length) lib.show('props');
    libProps.append(...PROPS.map((p) => tile(p.name, thumb(p.id, p.shapes), () => ({ name: p.name, shapes: p.shapes(), lift: 0, turn: 0, material: p.material, fixed: p.fixed }))));
    libExamples.append(...EXAMPLES.map((e) => tile(e.title, thumb(`x-${e.id}`, e.shapes), () => ({ name: e.title, shapes: e.shapes(), lift: 0, turn: 0, material: 'plastic', fixed: false }))));
    libTests.append(
      ...EXPERIMENTS.map((e) => {
        const b = h('button', { class: 'sim-test', type: 'button' }, h('b', {}, e.name), h('span', {}, e.blurb));
        b.addEventListener('click', () => {
          if (area !== 'space') enter('space');
          const old = structuredClone(world);
          Object.assign(world, { items: e.items().map((i) => ({ ...i, id: makeId() })), cond: { ...conditionsOf(e), barrier: 'box', wallW: 1600, wallD: 600, wallH: 40 } });
          picked = null;
          side.show('world');
          rebuild();
          paintConditions();
          frameAll(300);
          if (old.items.length) offerBack(old);
          else say(`${e.blurb} Press Play.`, 7000);
        });
        return b;
      }),
    );
  }
  /** An experiment replaces what was on the floor: keep it one click away. */
  function offerBack(old: World) {
    const back = btn('Bring back what I had', 'Undo opening this experiment', () => {
      Object.assign(world, old);
      picked = null;
      rebuild();
      paintConditions();
      message.classList.remove('on');
    });
    say('');
    message.replaceChildren('Experiment ready. Press Play. ', back);
    clearTimeout(sayTimer);
    sayTimer = window.setTimeout(() => message.classList.remove('on'), 12000);
  }

  /* ───────── right: conditions and the picked thing ───────── */
  const row = (label: string, ...els: (HTMLElement | string)[]) => h('label', { class: 'sim-field' }, h('span', {}, label), ...els);
  function slider(label: string, min: number, max: number, step: number, value: number, show: (v: number) => string, fn: (v: number) => void) {
    const r = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': label });
    r.value = String(value);
    const out = h('output', {}, show(value));
    r.addEventListener('input', () => {
      out.textContent = show(Number(r.value));
      fn(Number(r.value));
    });
    return { el: row(label, r, out), set: (v: number) => ((r.value = String(v)), (out.textContent = show(v))) };
  }
  function numberBox(label: string, value: number, unit: string, fn: (v: number) => void) {
    const i = h('input', { type: 'number', step: '5', 'aria-label': `${label} (${unit})` });
    i.value = String(Math.round(value * 10) / 10);
    i.addEventListener('change', () => Number.isFinite(i.valueAsNumber) && fn(clamp(i.valueAsNumber, -5000, 5000)));
    return h('label', { class: 'sim-num' }, h('span', {}, label), i);
  }
  const custom = (list: readonly { id: string }[], hit: string | undefined): [string, string][] => [...list.map((x): [string, string] => [x.id, (x as unknown as { name: string }).name]), ...(hit ? [] : [['custom', 'My own'] as [string, string]])];

  function paintConditions() {
    const c = world.cond;
    const values: (() => void)[] = [];
    /** A folded group whose title says what it is set to now. */
    const fold = (id: string, title: string, now: () => string, ...els: HTMLElement[]) => {
      const v = h('span', {}, now());
      values.push(() => (v.textContent = now()));
      const d = h('details', { class: 'sim-fold' }, h('summary', {}, title, v), h('div', { class: 'sim-form' }, ...els));
      d.open = unfolded.has(id);
      d.addEventListener('toggle', () => (d.open ? unfolded.add(id) : unfolded.delete(id)));
      return d;
    };
    const nameIn = (list: readonly { id: string }[], id: string | undefined, other: string) => (list.find((x) => x.id === id) as { name: string } | undefined)?.name ?? other;
    const live = () => {
      // gravity, floor and air change straight away, even while it plays
      physics?.setGravity(c.gravity);
      physics?.setFloor(c.floor, c.floorBounce);
      physics?.setAir(c.air, c.wind, c.windDir, c.depth);
      water.visible = c.air >= WATER;
      water.position.y = c.depth;
      match();
      values.forEach((v) => v());
      paintLive();
      save();
    };
    const floorId = () => FLOORS.find((f) => f.friction === c.floor)?.id;
    const planetId = () => PLANETS.find((p) => p.g === c.gravity)?.id;
    const airId = () => AIRS.find((a) => a.rho === c.air)?.id;
    const pick = <T extends { id: string }>(label: string, list: readonly T[], id: string | undefined, fn: (t: T) => void) =>
      select(label, custom(list, id), id ?? 'custom', (v) => {
        const t = list.find((x) => x.id === v);
        if (t) fn(t);
        live();
        paintConditions();
      });
    const mm = (v: number) => `${v} mm`;
    /** Sizes belong to the floor itself, so the run starts again. */
    const size = (label: string, key: 'wallW' | 'wallD' | 'wallH' | 'trackSize', lo: number, hi: number, step: number) => {
      const s = slider(label, lo, hi, step, c[key], mm, (v) => {
        c[key] = v;
        rebuild(true);
      }).el;
      s.addEventListener('change', () => {
        paintConditions(); // the space may not get smaller than the things in it
        if (key !== 'wallH') frameSpace();
      });
      return s;
    };
    const shape = select('Track', [['stadium', 'Racetrack'], ['circle', 'Circle'], ['rectangle', 'Rectangle']], c.track, (v) => {
      c.track = v as Conditions['track'];
      rebuild(true);
      frameSpace();
    });
    condEl.replaceChildren(
      h('div', { class: 'sim-form sim-size' },
        h('b', {}, area === 'race' ? 'Track' : 'Size of the space'),
        ...(area === 'race' ? [row('Shape', shape), size('Length', 'trackSize', 600, 3000, 50)] : [size('Width', 'wallW', 200, 3000, 20), size('Depth', 'wallD', 200, 3000, 20)]),
        size('Walls', 'wallH', 10, 500, 5)),
      fold('floor', 'Floor', () => `${nameIn(FLOORS, floorId(), `grip ${c.floor.toFixed(2)}`)}${c.slope ? `, ${c.slope}°` : ''}`,
        row('Surface', pick('Surface', FLOORS, floorId(), (f) => (c.floor = f.friction))),
        slider('Friction', 0, 1.5, 0.01, c.floor, (v) => v.toFixed(2), (v) => ((c.floor = v), live())).el,
        slider('Bounce', 0, 1, 0.05, c.floorBounce, (v) => `${Math.round(v * 100)}%`, (v) => ((c.floorBounce = v), live())).el,
        slider('Slope', 0, 45, 1, c.slope, (v) => `${v}°`, (v) => {
          c.slope = v;
          rebuild(true); // the floor itself moves, so the run starts again
          values.forEach((x) => x());
        }).el),
      fold('gravity', 'Gravity', () => nameIn(PLANETS, planetId(), `${c.gravity.toFixed(1)} m/s²`),
        row('Like on', pick('Gravity', PLANETS, planetId(), (p) => (c.gravity = p.g))),
        slider('Strength', 0, 25, 0.01, c.gravity, (v) => `${v.toFixed(2)} m/s²`, (v) => ((c.gravity = v), live())).el),
      fold('air', 'Air and wind', () => `${nameIn(AIRS, airId(), 'My own')}${c.wind ? `, ${c.wind} m/s` : ''}`,
        row('Filled with', pick('Air', AIRS, airId(), (a) => (c.air = a.rho))),
        ...(c.air >= WATER ? [slider('Water', 50, 1000, 10, c.depth, (v) => `${v} mm`, (v) => ((c.depth = v), drawFloor(), live())).el] : []),
        slider(c.air >= WATER ? 'Current' : 'Wind', 0, 30, 0.5, c.wind, (v) => `${v} m/s`, (v) => {
          c.wind = v;
          if (v && !c.air) c.air = 1.2; // wind needs air
          live();
        }).el,
        row('Blows to', select('Wind direction', DIRS.map(([t, a]) => [String(a), t]), String(c.windDir), (v) => ((c.windDir = Number(v)), live())))),
    );
  }
  const unfolded = new Set<string>();

  const liveEl = h('p', { class: 'sim-live' });
  const verdictEl = h('p', { class: 'sim-verdict' });
  function paintItem() {
    const it = itemOf(picked?.item);
    if (!it) {
      itemEl.replaceChildren(h('p', { class: 'hint' }, 'Nothing is picked. Click a thing to pick it. Drag it to move it, or to pull it about while it plays.'));
      return;
    }
    const change = (patch: Partial<Item>) => {
      Object.assign(it, patch);
      rebuild();
    };
    const fixed = h('input', { type: 'checkbox' });
    fixed.checked = it.fixed;
    fixed.addEventListener('change', () => change({ fixed: fixed.checked }));
    const glue = h('input', { type: 'checkbox' });
    const joined = new Set(bodiesOf(it.id).map((b) => b.unit)).size === 1;
    glue.checked = it.glue ?? joined;
    glue.addEventListener('change', () => change({ glue: glue.checked }));
    const loose = it.shapes.filter((s) => !s.hole).length > 1;
    // the force slider runs from a gentle touch to a hard shove, so it is logarithmic
    const force = slider('Force', -2, 2, 0.02, Math.log10(pushing.force), (v) => newtons(10 ** v), (v) => ((pushing.force = 10 ** v), paintLive()));
    const push = btn('Push', 'Push it now', () => {
      const b = pickedBody();
      if (!b || !physics) return;
      setPlaying(true);
      physics.push(b, pushing.force, pushing.angle, pushing.height, pushing.time);
    }, 'btn primary');
    const place4 = h('details', { class: 'sim-fold' }, h('summary', {}, 'Position', h('span', {}, it.fixed ? 'fixed' : `${Math.round(it.x)}, ${Math.round(-it.z)}`)), h('div', { class: 'sim-form' },
      h('div', { class: 'sim-nums' },
        numberBox('X', it.x, 'mm', (v) => change({ x: v })),
        numberBox('Y', -it.z, 'mm', (v) => change({ z: -v })),
        numberBox('Up', it.lift, 'mm', (v) => change({ lift: Math.max(0, v) })),
        numberBox('Turn', it.turn, 'degrees', (v) => change({ turn: ((v % 360) + 360) % 360 }))),
      h('label', { class: 'check' }, fixed, 'Fixed to the floor'),
      ...(loose ? [h('label', { class: 'check', title: 'Off: every loose part moves on its own. Parts joined with Assemble always stay together.' }, glue, 'Touching parts stick together')] : [])));
    place4.open = unfolded.has('position');
    place4.addEventListener('toggle', () => (place4.open ? unfolded.add('position') : unfolded.delete('position')));
    itemEl.replaceChildren(
      h('b', { class: 'sim-name' }, it.name),
      liveEl,
      row('Material', select('Material', MATERIALS.map((m) => [m.id, m.name]), it.material, (v) => change({ material: v }))),
      h('div', { class: 'sim-btns' },
        ...(it.doc ? [btn('Edit', 'Open this design in Create', () => opts.onCreate(it.doc))] : []),
        btn('Copy', 'Place another one', () => place({ ...structuredClone(it) }, new THREE.Vector3(it.x, 0, it.z))),
        btn('Remove', 'Take it out of the simulation (Delete)', () => removePicked())),
      ...(it.fixed ? [] : [
        h('h4', {}, 'Push it'),
        force.el,
        slider('Height', 0.05, 0.95, 0.05, pushing.height, (v) => `${Math.round(v * 100)}% up`, (v) => ((pushing.height = v), paintLive())).el,
        slider('For', 0.05, 3, 0.05, pushing.time, (v) => `${v.toFixed(2)} s`, (v) => (pushing.time = v)).el,
        row('Towards', select('Push direction', DIRS.map(([t, a]) => [String(a), t]), String(pushing.angle), (v) => ((pushing.angle = Number(v)), paintLive()))),
        verdictEl, push,
      ]),
      ...(canDrive(it.id) ? [h('h4', {}, 'Drive it'), h('p', { class: 'hint' }, 'W A S D or the arrow keys. B brakes.'), slider('Motor', 0.5, 10, 0.5, motor, (v) => `${v} turns/s`, (v) => (motor = v)).el] : []),
      place4,
    );
  }
  function removePicked() {
    if (!picked) return;
    world.items = world.items.filter((i) => i.id !== picked!.item);
    picked = null;
    side.show('world');
    rebuild();
  }
  const newtons = (f: number) => `${f < 0.1 ? f.toFixed(3) : f < 10 ? f.toFixed(2) : f.toFixed(0)} N`;
  /** The numbers that change as things move. */
  function paintLive() {
    clock.textContent = `${(physics?.time ?? 0).toFixed(1)} s`;
    const b = pickedBody();
    const it = itemOf(picked?.item);
    if (!b || !it || !physics) return;
    const v = physics.main(b).rb.linvel();
    const m = physics.massOf(b);
    liveEl.textContent = `${m < 1000 ? `${m.toFixed(1)} g` : `${(m / 1000).toFixed(2)} kg`} · speed ${(Math.hypot(v.x, v.y, v.z) / 100).toFixed(2)} m/s · tilt ${Math.round(physics.tiltOf(physics.main(b)))}°`;
    if (it.fixed) return;
    const p = physics.predict(b, pushing.angle, pushing.height);
    const F = pushing.force;
    const first = Math.min(p.slide, p.tip);
    verdictEl.textContent =
      p.weight === 0 ? 'With no gravity, any push sends it floating away.'
      : p.rolls ? 'It rolls, so even a small push moves it.'
      : F <= first ? `Too gentle: it stays put. It needs more than ${newtons(first)}.`
      : p.tip < p.slide ? `It starts to tip over. (Tips at ${newtons(p.tip)}, would slide at ${Number.isFinite(p.slide) ? newtons(p.slide) : 'never'}.)`
      : F > p.both ? `It slides, and starts to tip as well. (Slides at ${newtons(p.slide)}.)`
      : `It slides. (Slides at ${newtons(p.slide)}${Number.isFinite(p.tip) ? `, tips at ${newtons(p.both)}` : ''}.)`;
  }

  /* ───────── the mouse ───────── */
  const ray = new THREE.Raycaster();
  function aim(e: { clientX: number; clientY: number }) {
    const r = cells.persp.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), persp);
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }
  const up = () => new THREE.Vector3(0, 1, 0).applyQuaternion(physics!.tilt);
  /** Where the pointer meets the floor, in floor coordinates (mm). */
  function floorPoint(through?: THREE.Vector3) {
    const p = new THREE.Vector3();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(up(), through ?? new THREE.Vector3());
    return ray.ray.intersectPlane(plane, p) ? p.applyQuaternion(physics!.tilt.clone().invert()) : null;
  }
  let drag: { mode: 'move'; it: Item; from: THREE.Vector3; hit: THREE.Vector3; dx: number; dz: number } | { mode: 'pull'; plane: THREE.Plane } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    if (e.button !== 0 || !physics || !aim(e)) return;
    const hit = ray.intersectObjects([...bodyOf.keys()], false)[0];
    const body = hit && bodyOf.get(hit.object);
    if (!hit || !body) {
      if (picked) {
        picked = null;
        paintItem();
        side.show('world');
      }
      return; // dragging the empty floor turns the view
    }
    picked = { item: body.item, body: bodiesOf(body.item).indexOf(body) };
    side.show('thing');
    paintItem();
    paintLive();
    const it = itemOf(body.item)!;
    if (started && body.rb.isDynamic()) {
      const normal = e.shiftKey ? persp.getWorldDirection(new THREE.Vector3()).setY(0).normalize().negate() : up();
      drag = { mode: 'pull', plane: new THREE.Plane().setFromNormalAndCoplanarPoint(normal, hit.point) };
      physics.grab(body, hit.point.clone().multiplyScalar(MM));
      setPlaying(true);
    } else if (!started) {
      const from = floorPoint(hit.point);
      if (from) drag = { mode: 'move', it, from, hit: hit.point.clone(), dx: 0, dz: 0 };
    }
    if (drag) {
      e.stopImmediatePropagation();
      canvas.setPointerCapture(e.pointerId);
    }
  }, { capture: true });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || !physics) return;
    aim(e);
    if (drag.mode === 'pull') {
      const p = new THREE.Vector3();
      if (ray.ray.intersectPlane(drag.plane, p)) physics.pull(p.multiplyScalar(MM));
      return;
    }
    const p = floorPoint(drag.hit);
    if (!p) return;
    drag.dx = clamp(Math.round((p.x - drag.from.x) / 5) * 5, -3000, 3000);
    drag.dz = clamp(Math.round((p.z - drag.from.z) / 5) * 5, -3000, 3000);
    sync();
    const by = new THREE.Vector3(drag.dx, 0, drag.dz).applyQuaternion(physics.tilt);
    for (const d of drawn) if (d.body.item === drag.it.id) d.obj.position.add(by);
  });
  const release = () => {
    const d = drag;
    drag = null;
    physics?.letGo();
    if (d?.mode === 'move' && (d.dx || d.dz)) {
      d.it.x += d.dx;
      d.it.z += d.dz;
      rebuild();
    }
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  stage.addEventListener('dragover', (e) => dragged && e.preventDefault());
  stage.addEventListener('drop', (e) => {
    const it = dragged?.();
    dragged = null;
    if (!it || !physics) return;
    e.preventDefault();
    place(it, aim(e) ? floorPoint() ?? undefined : undefined);
  });

  /* ───────── keyboard ───────── */
  const typing = (e: KeyboardEvent) => (e.target as HTMLElement).matches?.('input:not([type="range"]):not([type="checkbox"]), select, textarea');
  window.addEventListener('keydown', (e) => {
    if (!visible || typing(e) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if (k === ' ') {
      if ((e.target as HTMLElement).matches?.('button, summary, input')) return; // the space bar presses the focused button
      e.preventDefault();
      setPlaying(!playing);
    } else if (k === 'r') reset();
    else if (k === 'delete' || k === 'backspace') removePicked();
    else if (['w', 'a', 's', 'd', 'b', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
      if (k.startsWith('arrow') && (e.target as HTMLElement).matches?.('input')) return; // arrows move a slider
      if (!driver()) return;
      e.preventDefault();
      keys.add(k);
      if (!playing) setPlaying(true);
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
  window.addEventListener('blur', () => keys.clear());

  /* ───────── cameras and drawing ───────── */
  let glide: { p0: THREE.Vector3; t0: THREE.Vector3; p: THREE.Vector3; t: THREE.Vector3; k: number } | null = null;
  function sceneBox() {
    const box = new THREE.Box3();
    drawn.forEach((d) => box.expandByObject(d.obj));
    return box.isEmpty() ? new THREE.Box3(new THREE.Vector3(-60, 0, -60), new THREE.Vector3(60, 60, 60)) : box;
  }
  function lookFrom(v: 'Angle' | 'Top' | 'Front' | 'Side', room = 0, all = false) {
    const target = all ? null : pickedBody();
    const box = target ? new THREE.Box3() : sceneBox();
    const whole = all || (!target && !world.items.length);
    if (whole) box.setFromObject(ground); // the whole space
    if (target) drawn.filter((d) => d.body.unit === target.unit).forEach((d) => box.expandByObject(d.obj));
    box.max.x += room; // experiments travel to the right: leave space for it
    const s = box.getBoundingSphere(new THREE.Sphere());
    const dir = { Angle: new THREE.Vector3(0.5, 0.55, 0.85), Top: new THREE.Vector3(0, 1, 0.001), Front: new THREE.Vector3(0, 0.08, 1), Side: new THREE.Vector3(1, 0.08, 0) }[v].normalize();
    const fit = Math.min(1, persp.aspect);
    glide = { p0: persp.position.clone(), t0: controls.target.clone(), p: s.center.clone().addScaledVector(dir, (Math.max(s.radius, 40) * (whole ? 1.02 : room ? 1.2 : 1.9)) / Math.sin((persp.fov * Math.PI) / 360) / fit), t: s.center, k: 0 };
  }
  const frameAll = (room = 0) => {
    const keep = picked;
    picked = null;
    lookFrom('Angle', room);
    picked = keep;
  };

  const frameSpace = () => lookFrom('Angle', 0, true);

  let raf = 0;
  let last = 0;
  let owed = 0;
  let paintAt = 0;
  function frame(now: number) {
    raf = requestAnimationFrame(frame);
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    if (playing && physics) {
      owed += dt * speed;
      const n = Math.floor(owed / Physics.STEP);
      owed -= n * Physics.STEP;
      advance(n * Physics.STEP);
      sync();
    } else if (!drag) sync();
    if (now > paintAt && started) {
      paintAt = now + 120;
      paintLive();
    }
    blow(dt);
    const b = pickedBody();
    if (glide) {
      glide.k = Math.min(1, glide.k + dt * 3);
      const e = 1 - (1 - glide.k) ** 3;
      persp.position.lerpVectors(glide.p0, glide.p, e);
      controls.target.lerpVectors(glide.t0, glide.t, e);
      if (glide.k >= 1) glide = null;
    } else if (following && physics) {
      const f = b ?? physics.bodies[0];
      if (f) {
        const by = physics.centreOfMass(f).multiplyScalar(1 / MM).sub(controls.target);
        controls.target.add(by);
        persp.position.add(by);
      }
    }
    controls.update();
    selBox.visible = !!b;
    arrow.visible = false;
    if (b && physics) {
      selBox.box.makeEmpty();
      drawn.filter((d) => d.body.unit === b.unit).forEach((d) => selBox.box.expandByObject(d.obj));
      const hot = physics.activePushes().find((p) => p.body === physics!.main(b));
      if (hot || (!started && !b.rb.isFixed())) {
        const at = (hot ? hot.at : physics.pushPoint(b, pushing.angle, pushing.height)).clone().multiplyScalar(1 / MM);
        const dir = hot ? hot.dir : physics.along(pushing.angle);
        const len = 34 + 14 * (Math.log10(pushing.force) + 2);
        arrow.visible = true;
        arrow.position.copy(at.addScaledVector(dir, -len));
        arrow.setDirection(dir);
        arrow.setLength(len, 14, 9);
      }
    }
    draw();
  }
  function draw() {
    const base = stage.getBoundingClientRect();
    if (base.width < 2 || base.height < 2) return;
    renderer.setSize(base.width, base.height, false);
    const mid = controls.target;
    sun.position.copy(mid).add(new THREE.Vector3(350, 800, 450));
    sun.target.position.copy(mid);
    const list: [THREE.Camera, HTMLElement][] = [[persp, cells.persp]];
    if (four) list.push([flat.top, cells.top], [flat.front, cells.front], [flat.side, cells.side]);
    for (const [cam, el] of list) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const aspect = r.width / r.height;
      if (cam === persp) {
        persp.aspect = aspect;
        persp.updateProjectionMatrix();
      } else {
        const o = cam as THREE.OrthographicCamera;
        const half = Math.max(120, persp.position.distanceTo(mid) * 0.35);
        Object.assign(o, { left: -half * aspect, right: half * aspect, top: half, bottom: -half, near: -20000, far: 20000 });
        o.up.set(0, cam === flat.top ? 0 : 1, cam === flat.top ? -1 : 0);
        o.position.copy(mid).add(cam === flat.top ? new THREE.Vector3(0, 100, 0) : cam === flat.front ? new THREE.Vector3(0, 0, 100) : new THREE.Vector3(100, 0, 0));
        o.lookAt(mid);
        o.updateProjectionMatrix();
      }
      const y = base.bottom - r.bottom;
      renderer.setViewport(r.left - base.left, y, r.width, r.height);
      renderer.setScissor(r.left - base.left, y, r.width, r.height);
      renderer.setClearColor(background, 1);
      renderer.render(scene, cam);
    }
  }

  new MutationObserver(() => {
    dress();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', dress);
  window.addEventListener('pagehide', () => visible && saveNow());

  return {
    get visible() {
      return visible;
    },
    async show(put?: string) {
      root.hidden = false;
      visible = true;
      message.textContent = 'Getting the physics ready…';
      message.classList.add('on');
      await Promise.all([loadPhysics(), shapeEngineSettled()]);
      message.classList.remove('on');
      if (!visible) return;
      // projects may have changed in Create since they were placed
      for (const it of [...worlds.space.items, ...worlds.race.items]) {
        const fresh = it.doc ? projectItem(it.doc) : null;
        if (fresh?.shapes.some((s) => !s.hole)) Object.assign(it, { name: fresh.name, shapes: fresh.shapes });
      }
      paintLibrary();
      rebuild();
      paintConditions();
      if (put) {
        const there = world.items.find((i) => i.doc === put);
        const fresh = there ? null : projectItem(put);
        if (there) {
          picked = { item: there.id, body: -1 };
          side.show('thing');
        } else if (fresh?.shapes.length) place(fresh, new THREE.Vector3());
        paintItem();
        paintLive();
      }
      frameAll();
      cancelAnimationFrame(raf);
      last = performance.now();
      raf = requestAnimationFrame(frame);
    },
    hide() {
      if (!visible) return;
      visible = false;
      playing = false;
      keys.clear();
      cancelAnimationFrame(raf);
      root.hidden = true;
      saveNow();
    },
  };
}
