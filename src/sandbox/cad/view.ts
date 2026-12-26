/**
 * The CAD stage: camera, drawing of parts, planes and sketches, and finding what is under the pointer.
 * It draws what it is given and knows nothing about features or mates. Highlights of lines are SVG on top.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { h, reducedMotion } from '../../shapes/dialogs';
import { frameY, meshOf, to2, to3, topo, type Body, type EdgeInfo, type FaceInfo, type Frame, type SketchState } from './kernel';
import { curveDistance, curveOf, flatten, inRegion, pointAt, type V2 } from './sketch';

export interface Show { key: string; part: string; body: Body; m: THREE.Matrix4; color: string; look?: 'dim' | 'cut' | 'add' }
export interface PlaneShow { key: string; frame: Frame; size: number; label: string }
export interface SketchShow { id: string; st: SketchState }
export type Kind = 'face' | 'edge' | 'area' | 'line' | 'pt' | 'plane';
export type Hit =
  | { k: 'face'; show: Show; face: FaceInfo; p: THREE.Vector3 }
  | { k: 'edge'; show: Show; edge: EdgeInfo; p: THREE.Vector3 }
  | { k: 'area'; sk: string; i: number; p: THREE.Vector3 }
  | { k: 'line' | 'pt'; sk: string; id: string; p: THREE.Vector3 }
  | { k: 'plane'; key: string; p: THREE.Vector3 };
export interface FaceMark { show: Show; face: FaceInfo; strong: boolean }

const FAR = 4000;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const ISO = new THREE.Vector3(0.62, 0.55, 0.78).normalize();

/** Distance from a point to a run of screen points, and where on it the nearest place is (index + part). */
function toRun(run: V2[], s: V2): { d: number; at: number } {
  let best = { d: Infinity, at: 0 };
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1]!, b = run[i]!, x = b[0] - a[0], y = b[1] - a[1];
    const t = Math.min(1, Math.max(0, ((s[0] - a[0]) * x + (s[1] - a[1]) * y) / Math.max(1e-9, x * x + y * y)));
    const d = Math.hypot(a[0] + x * t - s[0], a[1] + y * t - s[1]);
    if (d < best.d) best = { d, at: i - 1 + t };
  }
  return best;
}

export function createView(onDraw: () => void) {
  const canvas = h('canvas', { tabindex: '-1' });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'cad-over');
  const stage = h('div', { class: 'cad-stage' }, canvas, svg);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, FAR * 2.5);
  camera.position.copy(ISO).multiplyScalar(FAR);
  camera.zoom = 4; // pixels per mm
  const sky = new THREE.HemisphereLight('#ffffff', '#8b8f96', 1.7);
  const lamp = new THREE.DirectionalLight('#ffffff', 1.7);
  scene.add(sky, lamp, lamp.target);
  const world = new THREE.Group(), planes = new THREE.Group(), drawn = new THREE.Group(), marks = new THREE.Group();
  scene.add(world, planes, drawn, marks);

  let on = false;
  let dirty = true;
  let size = { w: 1, h: 1 };
  let colours = { edge: '#26282c', accent: '#2f6fd0', bad: '#b92a20', plane: '#85898f', dark: false };
  const kick = () => (dirty = true);

  /* ───────── parts ───────── */
  interface Made { geo: THREE.BufferGeometry; lines: THREE.BufferGeometry }
  const made = new Map<Body, Made>();
  const geometry = (b: Body): Made => {
    let g = made.get(b);
    if (g) return g;
    const m = meshOf(b);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(m.nrm, 3));
    geo.setIndex(new THREE.BufferAttribute(m.idx, 1));
    const run = topo(b).edges.flatMap((e) => e.pts.slice(1).flatMap((p, i) => [e.pts[i]!, p]));
    g = { geo, lines: new THREE.BufferGeometry().setFromPoints(run) };
    made.set(b, g);
    return g;
  };
  let shows: Show[] = [];
  let pickable: Show[] = [];
  const free = (o: THREE.Object3D) => o.traverse((x) => {
    const m = (x as THREE.Mesh).material as THREE.Material | undefined;
    m?.dispose();
  });
  function empty(g: THREE.Group, geos = true) {
    for (const c of [...g.children]) {
      free(c);
      if (geos) c.traverse((x) => (x as THREE.Mesh).geometry?.dispose());
      g.remove(c);
    }
  }
  /** Nearly black parts get light outlines, or their edges would not show. */
  const edgeOn = (color: string) => {
    const c = new THREE.Color(color).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
    return c.l < 0.26 ? '#8b9199' : colours.edge;
  };
  function build() {
    empty(world, false);
    for (const s of shows) {
      const { geo, lines } = geometry(s.body);
      const thin = s.look === 'cut' || s.look === 'add';
      const mat = new THREE.MeshStandardMaterial({
        color: s.look === 'cut' ? colours.bad : s.look === 'add' ? colours.accent : s.color, roughness: 0.62, metalness: 0.05, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, transparent: !!s.look, opacity: thin ? 0.22 : s.look === 'dim' ? 0.35 : 1, depthWrite: !thin,
      });
      const g = new THREE.Group();
      g.add(new THREE.Mesh(geo, mat), new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: thin ? (s.look === 'cut' ? colours.bad : colours.accent) : edgeOn(s.color), transparent: !!s.look, opacity: s.look ? 0.5 : 1 })));
      g.matrixAutoUpdate = false;
      g.matrix.copy(s.m);
      g.name = s.key;
      world.add(g);
    }
    kick();
  }
  function setParts(list: Show[], pick: Show[] = list) {
    // only moved: keep the meshes, change where they stand
    const same = list.length === shows.length && list.every((s, i) => s.key === shows[i]!.key && s.body === shows[i]!.body && s.color === shows[i]!.color && s.look === shows[i]!.look);
    shows = list;
    pickable = pick.filter((s) => s.look !== 'cut' && s.look !== 'add');
    if (same) list.forEach((s, i) => {
      world.children[i]!.matrix.copy(s.m);
      world.children[i]!.matrixWorldNeedsUpdate = true;
    });
    else build();
    const used = new Set([...shows, ...pickable].map((s) => s.body));
    if (made.size > used.size + 40) for (const [b, g] of made) if (!used.has(b)) {
      g.geo.dispose();
      g.lines.dispose();
      made.delete(b);
    }
    kick();
  }

  /* ───────── planes and sketches ───────── */
  let planeList: PlaneShow[] = [];
  let sketchList: SketchShow[] = [];
  const corners = (p: PlaneShow) => ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as V2[]).map(([x, y]) => to3(p.frame, [(x * p.size) / 2, (y * p.size) / 2]));
  function setPlanes(list: PlaneShow[]) {
    planeList = list;
    empty(planes);
    for (const p of list) {
      const c = corners(p);
      const geo = new THREE.BufferGeometry().setFromPoints(c);
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      planes.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: colours.accent, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })));
      planes.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(c), new THREE.LineBasicMaterial({ color: colours.plane })));
    }
    kick();
  }
  const runOf = (s: SketchShow, id: string): THREE.Vector3[] => {
    const k = curveOf(s.st.sk, s.st.sk.ents.find((e) => e.id === id)!);
    const n = k.line ? 1 : Math.max(8, Math.ceil(Math.abs(k.sweep) / 0.1));
    return Array.from({ length: n + 1 }, (_, i) => to3(s.st.frame, pointAt(k, i / n)));
  };
  function setSketches(list: SketchShow[]) {
    sketchList = list;
    empty(drawn);
    for (const s of list) {
      const f = s.st.frame;
      const pts = s.st.sk.ents.filter((e) => !e.aux).flatMap((e) => {
        const r = runOf(s, e.id);
        return r.slice(1).flatMap((p, i) => [r[i]!, p]);
      });
      drawn.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: colours.accent })));
      const m = new THREE.Matrix4().makeBasis(f.x, frameY(f), f.z).setPosition(f.o);
      for (const r of s.st.areas) {
        const v = (l: V2[]) => l.map((p) => new THREE.Vector2(...p));
        const shape = new THREE.Shape(v(flatten(r.outer)));
        shape.holes = r.holes.map((x) => new THREE.Path(v(flatten(x))));
        const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: colours.accent, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
        mesh.applyMatrix4(m);
        drawn.add(mesh);
      }
    }
    kick();
  }
  /** Tints faces: strongly when picked, lightly under the pointer. */
  function setFaces(list: FaceMark[]) {
    empty(marks);
    for (const { show, face, strong } of list) {
      const m = meshOf(show.body), i = topo(show.body).faces.indexOf(face);
      if (i < 0) continue;
      const idx: number[] = [];
      m.faceOf.forEach((f, t) => f === i && idx.push(m.idx[t * 3]!, m.idx[t * 3 + 1]!, m.idx[t * 3 + 2]!));
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: colours.accent, transparent: true, opacity: strong ? 0.6 : 0.28, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(show.m);
      marks.add(mesh);
    }
    kick();
  }

  /* ───────── camera ───────── */
  const toPx = (p: THREE.Vector3): V2 => {
    const q = p.clone().project(camera);
    return [((q.x + 1) / 2) * size.w, ((1 - q.y) / 2) * size.h];
  };
  const caster = new THREE.Raycaster();
  const rayAt = (x: number, y: number): THREE.Ray => {
    caster.setFromCamera(new THREE.Vector2((x / size.w) * 2 - 1, 1 - (y / size.h) * 2), camera);
    return caster.ray.clone();
  };
  const onPlane = (f: Frame, x: number, y: number): THREE.Vector3 | null => {
    const r = rayAt(x, y), k = r.direction.dot(f.z);
    return Math.abs(k) < 1e-4 ? null : r.at(f.o.clone().sub(r.origin).dot(f.z) / k, new THREE.Vector3());
  };
  // `controls` is made last, so that the studio's own capture listeners on `stage` run first
  const controls = new OrbitControls(camera, stage);
  controls.enableDamping = false;
  controls.zoomToCursor = true;
  controls.minZoom = 0.05;
  controls.maxZoom = 400;
  controls.addEventListener('change', kick);
  function turning(ok: boolean) {
    controls.enableRotate = ok;
    controls.mouseButtons = ok ? { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE } : { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
  }
  turning(true);
  let tween: { t: number; a: THREE.Spherical; b: THREE.Spherical; ta: THREE.Vector3; tb: THREE.Vector3; za: number; zb: number } | null = null;
  const placeAt = (s: THREE.Spherical, target: THREE.Vector3, zoom: number) => {
    controls.target.copy(target);
    camera.position.setFromSpherical(s).add(target);
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    controls.update();
    kick();
  };
  /** Looks from `dir` with `box` filling the view (or keeping the zoom when there is none). */
  function look(dir: THREE.Vector3, box?: THREE.Box3 | null, now = false) {
    const b = new THREE.Spherical().setFromVector3(dir.clone().normalize().multiplyScalar(FAR));
    const a = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    // straight up or down has no left and right of its own: x to the right, like the plane itself
    if (Math.abs(dir.clone().normalize().y) > 0.9999) b.theta = 0;
    b.phi = Math.min(Math.PI - 1e-5, Math.max(1e-5, b.phi));
    while (b.theta - a.theta > Math.PI) b.theta -= 2 * Math.PI;
    while (b.theta - a.theta < -Math.PI) b.theta += 2 * Math.PI;
    let target = controls.target.clone(), zoom = camera.zoom;
    if (box && !box.isEmpty()) {
      target = box.getCenter(new THREE.Vector3());
      const z = new THREE.Vector3().setFromSpherical(b).normalize();
      const x = new THREE.Vector3(Math.cos(b.theta), 0, -Math.sin(b.theta)), y = z.clone().cross(x);
      const d = box.getSize(new THREE.Vector3());
      const wide = (v: THREE.Vector3) => Math.abs(v.x) * d.x + Math.abs(v.y) * d.y + Math.abs(v.z) * d.z;
      zoom = Math.min(60, Math.min(size.w / Math.max(1, wide(x)), size.h / Math.max(1, wide(y))) * 0.68);
    }
    if (now || reducedMotion() || !on) {
      tween = null;
      placeAt(b, target, zoom);
    } else tween = { t: 0, a, b, ta: controls.target.clone(), tb: target, za: camera.zoom, zb: zoom };
  }
  function resize() {
    const r = stage.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    size = { w: r.width, h: r.height };
    renderer.setSize(r.width, r.height, false);
    svg.setAttribute('viewBox', `0 0 ${r.width} ${r.height}`);
    Object.assign(camera, { left: -r.width / 2, right: r.width / 2, top: r.height / 2, bottom: -r.height / 2 });
    camera.updateProjectionMatrix();
    kick();
  }
  new ResizeObserver(resize).observe(stage);

  function theme() {
    colours = { edge: css('--ws-edge') || '#26282c', accent: css('--accent') || '#2f6fd0', bad: css('--bad') || '#b92a20', plane: css('--ws-plane') || '#85898f', dark: css('--is-dark') === '1' };
    if (colours.dark) colours.edge = '#0c0d0e';
    build();
    setPlanes(planeList);
    setSketches(sketchList);
  }
  new MutationObserver(theme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', theme);

  function loop() {
    if (!on) return;
    requestAnimationFrame(loop);
    if (tween) {
      tween.t = Math.min(1, tween.t + 0.07);
      const k = 1 - (1 - tween.t) ** 3, mix = (a: number, b: number) => a + (b - a) * k;
      placeAt(new THREE.Spherical(FAR, mix(tween.a.phi, tween.b.phi), mix(tween.a.theta, tween.b.theta)), tween.ta.clone().lerp(tween.tb, k), mix(tween.za, tween.zb));
      if (tween.t >= 1) tween = null;
    }
    if (!dirty) return;
    dirty = false;
    camera.updateMatrixWorld();
    lamp.position.copy(camera.position).addScaledVector(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1), FAR * 0.5).addScaledVector(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), -FAR * 0.35);
    lamp.target.position.copy(controls.target);
    lamp.target.updateMatrixWorld();
    renderer.render(scene, camera);
    onDraw();
  }

  /* ───────── what is under the pointer ───────── */
  const probe = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  probe.matrixAutoUpdate = false;
  function faceAt(x: number, y: number): { show: Show; tri: number; d: number; p: THREE.Vector3 } | null {
    rayAt(x, y);
    let best: ReturnType<typeof faceAt> = null;
    for (const show of pickable) {
      probe.geometry = geometry(show.body).geo;
      probe.matrixWorld.copy(show.m);
      const hit = caster.intersectObject(probe, false)[0];
      if (hit && (!best || hit.distance < best.d)) best = { show, tri: hit.faceIndex!, d: hit.distance, p: hit.point };
    }
    return best;
  }
  const depthOf = (p: THREE.Vector3) => p.clone().sub(camera.position).dot(camera.getWorldDirection(new THREE.Vector3()));
  /** Is this point in front of every part (or on its surface)? */
  const seen = (p: THREE.Vector3) => {
    const s = toPx(p), f = faceAt(s[0], s[1]);
    return !f || depthOf(f.p) > depthOf(p) - 0.05 - 0.6 / camera.zoom;
  };
  function pick(x: number, y: number, want: Set<Kind>): Hit | null {
    const s: V2 = [x, y];
    const solid = want.has('face');
    if (want.has('pt')) {
      let best: { d: number; hit: Hit } | null = null;
      for (const k of sketchList) for (const [id, q] of Object.entries(k.st.sk.pts)) {
        const p = to3(k.st.frame, q), a = toPx(p), d = Math.hypot(a[0] - x, a[1] - y);
        if (d < 10 && (!best || d < best.d)) best = { d, hit: { k: 'pt', sk: k.id, id, p } };
      }
      if (best) return best.hit;
    }
    const near: { d: number; hit: Hit }[] = [];
    if (want.has('edge')) for (const show of pickable) for (const edge of topo(show.body).edges) {
      const run = edge.pts.map((p) => p.clone().applyMatrix4(show.m));
      const { d, at } = toRun(run.map(toPx), s);
      if (d < 7) near.push({ d, hit: { k: 'edge', show, edge, p: run[Math.floor(at)]!.clone().lerp(run[Math.min(run.length - 1, Math.floor(at) + 1)]!, at % 1) } });
    }
    if (want.has('line')) for (const k of sketchList) for (const e of k.st.sk.ents) {
      const run = runOf(k, e.id), { d, at } = toRun(run.map(toPx), s);
      // where a sketch line and an edge lie together, the edge is meant
      if (d < 7) near.push({ d: d + 1.5, hit: { k: 'line', sk: k.id, id: e.id, p: run[Math.floor(at)]! } });
    }
    for (const n of near.sort((a, b) => a.d - b.d).slice(0, 6)) if ((n.hit.k === 'line' && !solid) || seen(n.hit.p)) return n.hit;
    const f = want.has('face') || want.has('area') ? faceAt(x, y) : null;
    if (want.has('area')) {
      let best: { d: number; area: number; hit: Hit } | null = null;
      for (const k of sketchList) {
        const p = onPlane(k.st.frame, x, y);
        if (!p) continue;
        const q = to2(k.st.frame, p), d = depthOf(p);
        k.st.areas.forEach((r, i) => {
          if (inRegion(r, q) && (!best || d < best.d - 0.01 || (d < best.d + 0.01 && r.area < best.area))) best = { d, area: r.area, hit: { k: 'area', sk: k.id, i, p } };
        });
      }
      const b = best as { d: number; hit: Hit } | null;
      if (b && (!solid || !f || depthOf(f.p) > b.d - 0.05)) return b.hit;
    }
    if (f && solid) return { k: 'face', show: f.show, face: topo(f.show.body).faces[meshOf(f.show.body).faceOf[f.tri]!]!, p: f.p };
    if (want.has('plane')) {
      let best: { d: number; edge: number; hit: Hit } | null = null;
      for (const l of planeList) {
        const p = onPlane(l.frame, x, y);
        if (!p) continue;
        const q = to2(l.frame, p), out = Math.max(Math.abs(q[0]), Math.abs(q[1])) - l.size / 2;
        if (out > 0 && out * camera.zoom > 5) continue;
        const d = depthOf(p);
        // planes cross each other: near an outline means that plane, else the nearest one
        const edge = Math.abs(out) * camera.zoom < 6 ? 0 : 1;
        if (!best || edge < best.edge || (edge === best.edge && d < best.d)) best = { d, edge, hit: { k: 'plane', key: l.key, p } };
      }
      if (best) return (best as { hit: Hit }).hit;
    }
    return null;
  }

  return {
    stage, svg, controls, setParts, setPlanes, setSketches, setFaces, toPx, rayAt, onPlane, look, pick, runOf, kick, turning, resize,
    planeCorners: corners,
    get zoom() { return camera.zoom; },
    get shows() { return shows; },
    get pickable() { return pickable; },
    /** The direction from the model to the eye. */
    get eye() { return camera.position.clone().sub(controls.target).normalize(); },
    show() {
      if (on) return;
      on = true;
      resize();
      theme();
      loop();
    },
    hide() { on = false; },
    /** Distance on the sketch plane, for tests of what is near. */
    near: curveDistance,
  };
}
export type View = ReturnType<typeof createView>;
