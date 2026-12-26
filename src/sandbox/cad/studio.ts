/**
 * The CAD workspace: a toolbar of features, the list of what was made, and an assembly of the parts.
 * Models live in kernel.ts, mates in assembly.ts, sketching in sketcher.ts, the 3D stage in view.ts.
 */
import * as THREE from 'three';
import { h } from '../../shapes/dialogs';
import { shapeEngineSettled, shapeEngineState } from '../../shapes/engine';
import { gripFrame, instances, MATES, partColour, partName, place, poseOf, setPose, settle, type Placed } from './assembly';
import { num, RESERVED, type Num } from './expr';
import { FIELDS, fresh, keyOf, picksIn, putPick, REPEATS, type Field, type Pick } from './fields';
import { icon } from './icons';
import { BASE_PLANES, boxOf, evaluate, findRef, partVolume, planeFrame, to2, to3, topo, type Frame, type State } from './kernel';
import { emptyCad, freshId, LABEL, varsOf, type AxisRef, type CadDoc, type Feature, type FeatureKind, type FeatureOf, type Inst, type Mate, type MateKind, type PlaneRef } from './model';
import { SAMPLES } from './samples';
import { flatten, ORIGIN, type V2 } from './sketch';
import { createSketcher } from './sketcher';
import { createView, ISO, type FaceMark, type Hit, type Kind, type PlaneShow, type Show } from './view';

export interface StudioHost { say(msg: string): void; changed(doc: CadDoc): void }

const TOOLS: [FeatureKind, string][][] = [
  [['sketch', 'Draw lines and circles on a plane or a flat face (S)']],
  [['extrude', 'Pull a flat area into a solid, or cut with it (E)'], ['revolve', 'Spin an area round an axis'], ['sweep', 'Pull an area along a path'], ['loft', 'Blend between areas on different planes'], ['hole', 'Drill at sketch points, with room for screw heads']],
  [['fillet', 'Round off edges'], ['chamfer', 'Bevel edges'], ['shell', 'Hollow a part out']],
  [['linear', 'Repeat in rows'], ['circular', 'Repeat round an axis'], ['mirror', 'Repeat as a mirror image'], ['combine', 'Join parts, or cut one with another'], ['plane', 'A new plane to draw on']],
];
const SHORT: Partial<Record<FeatureKind, string>> = { linear: 'Pattern', circular: 'Circular' };
const PREFIX: Record<FeatureKind, string> = { sketch: 'S', plane: 'P', extrude: 'E', revolve: 'R', sweep: 'W', loft: 'L', hole: 'H', fillet: 'F', chamfer: 'C', shell: 'V', linear: 'N', circular: 'O', mirror: 'M', combine: 'B' };
const ALL: Kind[] = ['pt', 'edge', 'line', 'area', 'face', 'plane'];
const DEG = Math.PI / 180;
const neat = (x: number, n = 2) => String(Math.round(x * 10 ** n) / 10 ** n);
const button = (text: string, title: string, fn: () => void, cls = 'cad-mini') => {
  const b = h('button', { type: 'button', class: cls, title, 'aria-label': title }, text);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    fn();
  });
  return b;
};

interface Edit { f: Feature; at: number; isNew: boolean; field: string }
interface Joining { m: Mate; isNew: boolean; side: 'a' | 'b'; a: Pick | null; b: Pick | null }

export function createStudio(out: StudioHost) {
  let doc = emptyCad();
  let past: string[] = [], future: string[] = [];
  let tab: 'parts' | 'asm' = 'parts';
  let sel: Pick[] = [];
  let hover: Pick | null = null;
  let row: string | null = null; // the feature, mate or copy picked in the list
  let edit: Edit | null = null;
  let joining: Joining | null = null;
  let drawing: { f: FeatureOf<'sketch'>; at: number; isNew: boolean; frame: Frame } | null = null;
  let showPlanes: boolean | null = null; // null: only while they are useful
  let live: CadDoc | null = null; // while a part is dragged
  let on = false;

  /* ───────── page ───────── */
  const tools = h('div', { class: 'cad-bar' });
  const list = h('aside', { class: 'cad-list', 'aria-label': 'Features and parts' });
  const card = h('form', { class: 'cad-card', hidden: '', autocomplete: 'off' });
  const start = h('div', { class: 'cad-start', hidden: '' });
  const wait = h('div', { class: 'cad-start', hidden: '' });
  const hint = h('span', { class: 'cad-hint' });
  const size = h('span', { class: 'cad-size', 'aria-live': 'polite' });
  const view = createView(paint);
  const wrap = h('div', { class: 'cad-wrap' }, view.stage, card, start, wait);
  const fit = () => view.look(drawing ? drawing.frame.z : view.eye, extent());
  const looks = h('div', { class: 'cad-looks', role: 'group', 'aria-label': 'View' });
  const planesBtn = button('Planes', 'Show or hide the three main planes', () => {
    showPlanes = !planesOn();
    refresh();
  });
  for (const [name, dir] of [['Home', ISO], ['Top', BASE_PLANES.top.z], ['Front', BASE_PLANES.front.z], ['Right', BASE_PLANES.right.z]] as const) looks.append(button(name, `Look from: ${name.toLowerCase()}`, () => view.look(dir, extent())));
  looks.append(button('Fit', 'Fit everything in the view (F)', fit), planesBtn);
  wrap.append(looks);
  const foot = h('div', { class: 'cad-foot' }, hint, size);
  const el = h('section', { id: 'cad', 'aria-label': 'CAD workspace' }, tools, h('div', { class: 'cad-main' }, list, h('div', { class: 'cad-mid' }, wrap, foot)));

  /* ───────── the document ───────── */
  const ready = () => shapeEngineState() === 'ready';
  const shown = () => live ?? doc;
  /** The document with the feature being edited in it. */
  const draft = (): CadDoc => (edit ? { ...doc, features: [...doc.features.slice(0, edit.at), edit.f, ...doc.features.slice(edit.at + (edit.isNew ? 0 : 1))] } : doc);
  /** What picks refer to: the model before the feature being edited. */
  const before = (): State => (drawing ? evaluate(doc, drawing.at) : edit ? evaluate(draft(), edit.at) : evaluate(doc));
  const after = (): State => (edit ? evaluate(draft(), edit.at + 1) : before());
  function commit(next: CadDoc) {
    past.push(JSON.stringify(doc));
    if (past.length > 100) past.shift();
    future = [];
    doc = next;
    if (doc.asm.mates.length) settle(doc, evaluate(doc));
    sel = [];
    hover = null;
    refresh();
    out.changed(doc);
  }
  function step(from: string[], to: string[]) {
    const s = from.pop();
    if (!s) return;
    to.push(JSON.stringify(doc));
    doc = JSON.parse(s) as CadDoc;
    sel = [];
    hover = null;
    refresh();
    out.changed(doc);
  }
  const undo = () => (drawing ? sketcher.undo() : edit || joining ? undefined : step(past, future));
  const redo = () => (drawing ? sketcher.redo() : edit || joining ? undefined : step(future, past));
  /** The assembly as it stands, with a mate being made or a part being dragged. */
  function assembled(): { d: CadDoc; st: State; p: Placed } {
    const st = evaluate(doc);
    let d = shown();
    if (joining?.a && joining.b) {
      d = structuredClone({ ...doc, asm: { ...doc.asm, insts: place(doc, st).insts, mates: [...doc.asm.mates.filter((m) => m.id !== joining!.m.id), joining.m] } });
      settle(d, st);
    }
    return { d, st, p: place(d, st) };
  }
  const extent = (): THREE.Box3 => {
    const box = new THREE.Box3();
    for (const s of view.shows) if (s.look !== 'cut') box.union(boxOf(s.body).clone().applyMatrix4(s.m));
    if (!view.shows.length) for (const s of before().sketches.values()) for (const r of s.areas) for (const p of flatten(r.outer)) box.expandByPoint(to3(s.frame, p));
    return box.isEmpty() ? new THREE.Box3(new THREE.Vector3(-45, -45, -45), new THREE.Vector3(45, 45, 45)) : box;
  };

  /* ───────── sketching ───────── */
  const frameOf = () => drawing!.frame;
  const sketcher = createSketcher({
    wrap, canvas: view.stage, svg: view.svg,
    toPx: (p) => view.toPx(to3(frameOf(), p)),
    fromPx: (x, y) => {
      const p = view.onPlane(frameOf(), x, y);
      return p && to2(frameOf(), p);
    },
    corners: () => flatCorners,
    vars: () => varsOf(doc),
    say: out.say,
    onChange: () => paintFoot(),
  });
  let flatCorners: V2[] = [];
  function openSketch(f: FeatureOf<'sketch'>, at: number, isNew: boolean) {
    const st = evaluate(doc, at);
    let frame: Frame;
    try {
      frame = planeFrame(st, f.plane);
    } catch (err) {
      return out.say((err as Error).message);
    }
    edit = null;
    drawing = { f, at, isNew, frame };
    // corners and centres of the model in this plane can be snapped to
    flatCorners = [];
    const inPlane = (p: THREE.Vector3) => Math.abs(p.clone().sub(frame.o).dot(frame.z)) < 1e-3;
    for (const p of st.parts) for (const e of topo(p.body).edges) {
      for (const q of e.closed ? [] : [e.pts[0]!, e.pts[e.pts.length - 1]!]) if (inPlane(q)) flatCorners.push(to2(frame, q));
      if (e.kind === 'circle' && inPlane(e.frame.o)) flatCorners.push(to2(frame, e.frame.o));
    }
    view.turning(false);
    refresh();
    sketcher.open(f.sk);
    const box = extent();
    if (box.getSize(new THREE.Vector3()).length() < 60) box.expandByScalar(25);
    view.look(frame.z, box);
  }
  function closeSketch(keepIt: boolean) {
    const d = drawing!;
    const sk = structuredClone(sketcher.sketch);
    sketcher.close();
    drawing = null;
    view.turning(true);
    const used = sk.ents.length > 0 || Object.keys(sk.pts).length > 1;
    if (!keepIt || (d.isNew && !used)) {
      refresh();
      return view.look(ISO, extent());
    }
    const f = { ...d.f, sk };
    commit({ ...doc, features: d.isNew ? [...doc.features, f] : doc.features.map((x) => (x.id === f.id ? f : x)) });
    const areas = evaluate(doc).sketches.get(f.id)?.areas ?? [];
    if (d.isNew && areas.length === 1) sel = [{ k: 'area', area: { sk: f.id, ents: areas[0]!.ents, at: areas[0]!.at } }];
    refresh();
    view.look(ISO, extent());
    if (d.isNew) out.say(areas.length ? 'Sketch done. Press Extrude to pull it into a solid.' : sk.ents.length ? 'Sketch done. It has no closed area yet, so it can only be a path or an axis.' : 'Sketch done. Press Hole to drill at its points.');
  }

  /* ───────── features ───────── */
  const nameFor = (t: FeatureKind) => {
    let n = 1;
    while (doc.features.some((f) => f.name === `${LABEL[t]} ${n}`)) n++;
    return `${LABEL[t]} ${n}`;
  };
  function begin(t: FeatureKind) {
    if (!ready() || drawing) return;
    if (edit || joining) cancel();
    if (tab === 'asm') setTab('parts');
    const f = fresh(t, freshId(doc, PREFIX[t]), nameFor(t), doc);
    const st = evaluate(doc);
    const picks = FIELDS[t].filter((x): x is Field & { f: 'pick' } => x.f === 'pick' && !x.optional);
    let placed = false;
    // what is picked already goes where it fits
    for (const p of sel) for (const x of picks) if (x.want.includes(p.k)) {
      if (putPick(f, x.key, p) === null) placed = true;
      break;
    }
    if (t === 'sketch' && placed && sel.length === 1) {
      sel = [];
      return openSketch(f as FeatureOf<'sketch'>, doc.features.length, true);
    }
    if ('areas' in f && !f.areas.length && t !== 'loft') {
      // the newest sketch, when there is no doubt which area is meant
      const last = [...doc.features].reverse().find((x) => x.t === 'sketch' && !x.off);
      const areas = last ? (st.sketches.get(last.id)?.areas ?? []) : [];
      if (areas.length === 1 && !usedSketches(doc).has(last!.id)) f.areas = [{ sk: last!.id, ents: areas[0]!.ents, at: areas[0]!.at }];
    }
    if (f.t === 'hole' && !f.pts.length) {
      const s = [...doc.features].reverse().find((x): x is FeatureOf<'sketch'> => x.t === 'sketch' && !x.off && !!lonePoints(x).length);
      if (s) Object.assign(f, { sk: s.id, pts: lonePoints(s) });
    }
    if (f.t === 'combine' && !f.parts.length && st.parts.length === 2) f.parts = st.parts.map((p) => p.id);
    sel = [];
    row = null;
    edit = { f, at: doc.features.length, isNew: true, field: picks[0]?.key ?? '' };
    // go straight to the next thing to pick when the first is there
    edit.field = picks.find((x) => !hasValue(f, x.key))?.key ?? edit.field;
    refresh();
  }
  const lonePoints = (s: FeatureOf<'sketch'>) => {
    const used = new Set(s.sk.ents.flatMap((e) => (e.t === 'line' ? [e.a, e.b] : e.t === 'circle' ? [e.c] : [e.c, e.a, e.b])));
    return Object.keys(s.sk.pts).filter((p) => p !== ORIGIN && !used.has(p));
  };
  const hasValue = (f: Feature, key: string) => {
    if (key === 'plane' && f.t === 'sketch') return false;
    const v = (f as unknown as Record<string, unknown>)[key];
    return Array.isArray(v) ? v.length > 0 : !!v;
  };
  function reopen(id: string) {
    const at = doc.features.findIndex((f) => f.id === id);
    const f = doc.features[at];
    if (!f || drawing || !ready()) return;
    if (edit || joining) cancel();
    if (tab === 'asm') setTab('parts');
    sel = [];
    if (f.t === 'sketch') return openSketch(f, at, false);
    edit = { f: structuredClone(f), at, isNew: false, field: '' };
    const first = FIELDS[f.t].find((x) => x.f === 'pick');
    edit.field = first?.key ?? '';
    refresh();
  }
  function cancel() {
    edit = null;
    joining = null;
    sel = [];
    hover = null;
    refresh();
  }
  function accept() {
    if (joining) return acceptMate();
    if (!edit) return;
    const { f, isNew } = edit;
    const err = after().errs.get(f.id);
    if (err) return out.say(err);
    f.name = f.name.trim() || nameFor(f.t);
    const next = isNew ? [...doc.features, f] : doc.features.map((x) => (x.id === f.id ? f : x));
    const first = !evaluate(doc).parts.length;
    edit = null;
    commit({ ...doc, features: next });
    if (first && isNew) view.look(view.eye, extent());
  }
  const usedSketches = (d: CadDoc) => new Set(d.features.flatMap((f) => (f.off ? [] : ['areas' in f ? f.areas.map((a) => a.sk) : [], f.t === 'sweep' ? [f.path] : [], f.t === 'hole' ? [f.sk] : []].flat())));
  function remove(id: string) {
    if (tab === 'asm') {
      const m = doc.asm.mates.some((x) => x.id === id);
      const st = evaluate(doc);
      const { insts } = place(doc, st); // parts it held stay where they are now
      const i = insts.find((x) => x.id === id);
      row = null;
      if (m) return commit({ ...doc, asm: { ...doc.asm, insts, mates: doc.asm.mates.filter((x) => x.id !== id) } });
      if (i && insts.filter((x) => x.part === i.part).length < 2) return out.say('This is the only copy of this part. Delete its features to remove it.');
      if (i) commit({ ...doc, asm: { ...doc.asm, insts: insts.filter((x) => x !== i), mates: doc.asm.mates.filter((x) => x.a.inst !== id && x.b.inst !== id) } });
      return;
    }
    if (!doc.features.some((f) => f.id === id)) return;
    row = null;
    commit({ ...doc, features: doc.features.filter((f) => f.id !== id) });
    const broken = evaluate(doc).errs.size;
    if (broken) out.say(`Deleted. ${broken === 1 ? 'One feature' : `${broken} features`} used it and need${broken === 1 ? 's' : ''} a new pick (Ctrl+Z brings it back).`);
  }

  /* ───────── the feature dialog ───────── */
  const text = (label: string, value: Num, unit: string, set: (v: Num) => void) => {
    const box = h('input', { type: 'text', spellcheck: 'false' });
    box.value = String(value);
    const says = h('output', {});
    const show = () => {
      box.classList.remove('bad');
      says.textContent = unit;
      try {
        const v = num(box.value, varsOf(doc));
        if (!/^\s*-?\d*\.?\d+\s*$/.test(box.value)) says.textContent = `= ${neat(v)}${unit ? ` ${unit}` : ''}`;
        return true;
      } catch (err) {
        box.classList.add('bad');
        box.title = (err as Error).message;
        return false;
      }
    };
    let timer = 0;
    box.addEventListener('input', () => {
      if (!show()) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => set(/^\s*-?\d*\.?\d+\s*$/.test(box.value) ? Number(box.value) : box.value.trim()), 160);
    });
    show();
    return h('label', { class: 'cad-field' }, h('span', {}, label), box, says);
  };
  const choice = (label: string, options: [string, string][], value: string, set: (v: string) => void) => {
    const s = h('div', { class: 'cad-choice', role: 'group', 'aria-label': label });
    for (const [v, name] of options) {
      const b = h('button', { type: 'button', 'aria-pressed': String(v === value) }, name);
      b.addEventListener('click', () => set(v));
      s.append(b);
    }
    return h('div', { class: 'cad-field wide' }, h('span', {}, label), s);
  };
  function cardFrame(kind: string, title: string, name: string, rename: (v: string) => void, body: HTMLElement[], err: string | undefined) {
    const nameBox = h('input', { type: 'text', class: 'cad-title', 'aria-label': `Name of this ${title.toLowerCase()}` });
    nameBox.value = name;
    nameBox.addEventListener('input', () => rename(nameBox.value));
    const ok = h('button', { type: 'submit', class: 'btn primary small' }, 'Done');
    const no = h('button', { type: 'button', class: 'btn small' }, 'Cancel');
    no.addEventListener('click', cancel);
    card.replaceChildren(h('div', { class: 'cad-head' }, icon(kind), nameBox), ...body, ...(err ? [h('p', { class: 'cad-err', role: 'alert' }, err)] : []), h('div', { class: 'cad-actions' }, no, ok));
    card.hidden = false;
  }
  card.addEventListener('submit', (e) => {
    e.preventDefault();
    // a size typed just now is still waiting for its short delay
    setTimeout(accept, document.activeElement instanceof HTMLInputElement ? 180 : 0);
  });
  function paintCard() {
    if (!edit && !joining) {
      if (card.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      card.hidden = true;
      return;
    }
    // typing must not lose its place when the preview changes
    const typed = document.activeElement instanceof HTMLInputElement && card.contains(document.activeElement) ? [...card.querySelectorAll('input')].indexOf(document.activeElement) : -1;
    if (typed >= 0) {
      const old = card.querySelector('.cad-err');
      const err = edit ? cardError() : joining ? mateError() : undefined;
      if (err && old) old.textContent = err;
      else if (err) card.querySelector('.cad-actions')?.before(h('p', { class: 'cad-err', role: 'alert' }, err));
      else old?.remove();
      return;
    }
    if (joining) return paintMate();
    if (!edit) return;
    const { f } = edit;
    const o = f as unknown as Record<string, unknown>;
    const put = (key: string, v: unknown) => {
      o[key] = v;
      refresh();
    };
    const st = before();
    const body = FIELDS[f.t].filter((x) => !x.when || x.when(o)).map((x): HTMLElement => {
      if (x.f === 'num') return text(x.label, o[x.key] as Num, x.unit, (v) => put(x.key, v));
      if (x.f === 'choice') return choice(x.label, x.options, String(o[x.key]), (v) => {
        (document.activeElement as HTMLElement | null)?.blur();
        put(x.key, v);
      });
      if (x.f === 'tick') {
        const b = h('input', { type: 'checkbox' });
        b.checked = !!o[x.key];
        b.addEventListener('change', () => put(x.key, b.checked));
        return h('label', { class: 'check' }, b, x.label);
      }
      if (x.f === 'features') {
        const of = o.of as string[];
        const can = doc.features.slice(0, edit!.at).filter((y) => !y.off && REPEATS.includes(y.t));
        const box = h('div', { class: 'cad-ticks' }, ...can.map((y) => {
          const b = h('input', { type: 'checkbox' });
          b.checked = of.includes(y.id);
          b.addEventListener('change', () => put('of', can.map((c) => c.id).filter((c) => (c === y.id ? b.checked : of.includes(c)))));
          return h('label', { class: 'check' }, b, y.name);
        }));
        return h('div', { class: 'cad-field tall' }, h('span', {}, x.label), can.length ? box : h('small', {}, 'Make a feature first'));
      }
      const active = edit!.field === x.key;
      const n = x.key === 'parts' ? (o.parts as string[]).length : x.key === 'path' ? Number(!!o.path) : picksIn(f, x.key, st).length;
      const a = x.axis ? (o[x.key] as AxisRef | null) : null;
      const what = x.key === 'path' ? (n ? (doc.features.find((y) => y.id === o.path)?.name ?? '') : '')
        : x.key === 'parts' ? (o.parts as string[]).map((p) => partName(doc, st, p)).join(', ')
        : a?.k === 'base' ? `${a.n.toUpperCase()} direction`
        : (x.key === 'plane' || x.key === 'base') && o[x.key] ? planeName(o[x.key] as PlaneRef)
        : n ? (x.many ? `${n} picked` : 'Picked') : '';
      const b = h('button', { type: 'button', class: `cad-pick${active ? ' on' : ''}`, 'aria-pressed': String(active) }, what || x.ask);
      b.addEventListener('click', () => {
        edit!.field = x.key;
        refresh();
      });
      const rowEl = h('div', { class: 'cad-field wide' }, h('span', {}, x.label), h('div', { class: 'cad-pickrow' }, b));
      const r = rowEl.lastElementChild!;
      if (x.many && n) r.append(button('Clear', 'Take everything out', () => put(x.key, [])));
      if (x.axis) for (const k of ['x', 'y', 'z'] as const) r.append(button(k.toUpperCase(), `The ${k.toUpperCase()} direction`, () => put(x.key, a?.k === 'base' && a.n === k && x.optional ? null : { k: 'base', n: k })));
      return rowEl;
    });
    cardFrame(f.t, LABEL[f.t], f.name, (v) => (f.name = v), body, cardError());
  }
  const planeName = (p: PlaneRef) => (p.k === 'base' ? `${p.n[0]!.toUpperCase()}${p.n.slice(1)} plane` : p.k === 'plane' ? (doc.features.find((f) => f.id === p.id)?.name ?? 'Plane') : 'A flat face');
  /** What is wrong, unless it is only that nothing was picked yet. */
  const cardError = () => {
    if (!edit) return undefined;
    const waiting = FIELDS[edit.f.t].some((x) => x.f === 'pick' && !x.optional && x.key !== 'plane' && !hasValue(edit!.f, x.key)) || (edit.f.t === 'mirror' && !edit.f.plane);
    return waiting ? undefined : after().errs.get(edit.f.id);
  };

  /* ───────── mates ───────── */
  function beginMate(t: MateKind) {
    if (!ready()) return;
    if (evaluate(doc).parts.length + doc.asm.insts.length < 2) return out.say('A mate needs two parts. Make another part, or add a copy.');
    if (joining) cancel();
    const n = doc.asm.mates.filter((m) => m.t === t).length + 1;
    const nil = { inst: '', ref: { part: '', t: 'face' as const, n: '', at: [0, 0, 0] as [number, number, number] } };
    joining = { m: { id: freshId(doc, 'M'), name: `${MATES[t].name} ${n}`, t, a: nil, b: nil, flip: false, ang: 0, off: 0 }, isNew: true, side: 'a', a: null, b: null };
    const grips = sel.filter((p) => p.k === 'face' || p.k === 'edge').slice(0, 2);
    sel = [];
    row = null;
    grips.forEach(grip);
    refresh();
  }
  function grip(p: Pick) {
    if (!joining || (p.k !== 'face' && p.k !== 'edge') || !p.inst) return;
    const other = joining.side === 'a' ? joining.b : joining.a;
    if (other && 'inst' in other && other.inst === p.inst) return out.say('That is the same part. Click a face or edge of another part.');
    joining[joining.side] = p;
    joining.m[joining.side] = { inst: p.inst, ref: p.ref };
    if (joining.side === 'a' && !joining.b) joining.side = 'b';
  }
  const mateError = () => (joining?.a && joining.b ? assembled().p.errs.get(joining.m.id) : undefined);
  function paintMate() {
    const { m } = joining!;
    const put = (v: Partial<Mate>) => {
      Object.assign(m, v);
      refresh();
    };
    const n = (v: Num) => num(v, varsOf(doc));
    const side = (k: 'a' | 'b', label: string) => {
      const p = joining![k];
      const name = p && 'inst' in p && p.inst ? instName(p.inst) : '';
      const b = h('button', { type: 'button', class: `cad-pick${joining!.side === k ? ' on' : ''}` }, name || 'Click a face or an edge');
      b.addEventListener('click', () => {
        joining!.side = k;
        refresh();
      });
      return h('div', { class: 'cad-field wide' }, h('span', {}, label), h('div', { class: 'cad-pickrow' }, b));
    };
    const body: HTMLElement[] = [side('a', 'This'), side('b', 'to this')];
    if (joining!.a && joining!.b) {
      const turns = m.t === 'revolute' || m.t === 'cylindrical', slides = m.t === 'slider' || m.t === 'cylindrical';
      if (m.t !== 'ball') {
        const flip = h('button', { type: 'button', class: 'btn small' }, 'Flip over');
        flip.addEventListener('click', () => put({ flip: !m.flip }));
        body.push(h('div', { class: 'cad-field wide' }, h('span', {}, 'Facing'), h('div', {}, flip)));
        body.push(text(turns ? 'Angle now' : 'Angle', m.ang, '°', (v) => put({ ang: n(v) })), text(slides ? 'Place now' : 'Gap', m.off, 'mm', (v) => put({ off: n(v) })));
      }
      if (m.t === 'revolute' || m.t === 'slider') {
        const u = m.t === 'revolute' ? '°' : 'mm';
        const lim = h('input', { type: 'checkbox' });
        lim.checked = m.lo !== undefined;
        const now = m.t === 'revolute' ? m.ang : m.off;
        lim.addEventListener('change', () => put(lim.checked ? { lo: now - (u === '°' ? 45 : 10), hi: now + (u === '°' ? 45 : 10) } : { lo: undefined, hi: undefined }));
        body.push(h('label', { class: 'check' }, lim, 'Stop at limits'));
        if (m.lo !== undefined) body.push(text('From', m.lo, u, (v) => put({ lo: n(v) })), text('To', m.hi ?? 0, u, (v) => put({ hi: n(v) })));
        const mot = h('input', { type: 'checkbox' });
        mot.checked = !!m.motor;
        mot.addEventListener('change', () => put({ motor: mot.checked ? (m.t === 'revolute' ? 60 : 20) : undefined }));
        body.push(h('label', { class: 'check', title: 'Moves by itself in Simulation' }, mot, 'Motor'));
        if (m.motor) body.push(text('Speed', m.motor, m.t === 'revolute' ? 'rpm' : 'mm/s', (v) => put({ motor: n(v) || 0.1 })));
      }
    }
    cardFrame(m.t, MATES[m.t].name, m.name, (v) => (m.name = v), body, mateError());
  }
  function acceptMate() {
    if (!joining) return;
    if (!joining.a || !joining.b) return out.say('Click a face or an edge on two different parts.');
    const err = mateError();
    if (err) return out.say(err);
    const { m } = joining;
    if (m.lo !== undefined && m.hi !== undefined && m.lo > m.hi) [m.lo, m.hi] = [m.hi, m.lo];
    joining = null;
    const st = evaluate(doc);
    commit({ ...doc, asm: { ...doc.asm, insts: place(doc, st).insts, mates: doc.asm.mates.some((x) => x.id === m.id) ? doc.asm.mates.map((x) => (x.id === m.id ? m : x)) : [...doc.asm.mates, m] } });
  }
  function reopenMate(id: string) {
    const m = doc.asm.mates.find((x) => x.id === id);
    if (!m) return;
    if (joining) cancel();
    const p = (g: Mate['a']): Pick => ({ k: g.ref.t, ref: g.ref, kind: 'other', inst: g.inst });
    joining = { m: structuredClone(m), isNew: false, side: 'a', a: p(m.a), b: p(m.b) };
    refresh();
  }
  function instName(id: string) {
    const st = evaluate(doc), insts = instances(doc, st), i = insts.find((x) => x.id === id);
    if (!i) return '';
    const twins = insts.filter((x) => x.part === i.part);
    return partName(doc, st, i.part) + (twins.length > 1 ? ` ${twins.indexOf(i) + 1}` : '');
  }
  const pickedInst = () => row ?? ((sel.find((p) => (p.k === 'face' || p.k === 'edge') && p.inst) as { inst?: string } | undefined)?.inst ?? null);
  function copyPart() {
    const st = evaluate(doc);
    const insts = structuredClone(place(doc, st).insts);
    const i = insts.find((x) => x.id === pickedInst()) ?? (insts.length === 1 ? insts[0] : undefined);
    if (!i) return out.say('Click the part to copy first.');
    const w = boxOf(st.parts.find((p) => p.id === i.part)!.body).getSize(new THREE.Vector3());
    const id = freshId({ ...doc, asm: { ...doc.asm, insts } }, 'I');
    insts.push({ ...i, id, pos: [i.pos[0] + w.x + 10, i.pos[1], i.pos[2]] });
    commit({ ...doc, asm: { ...doc.asm, insts } });
    row = id;
    refresh();
    view.look(view.eye, extent());
  }
  function fixPart(id: string | null) {
    if (!id) return out.say('Click the part that should stay put first.');
    const st = evaluate(doc);
    commit({ ...doc, asm: { ...doc.asm, insts: place(doc, st).insts, root: doc.asm.root === id ? undefined : id } });
  }

  /* ───────── dragging parts in the assembly ───────── */
  type Move = (x: number, y: number) => void;
  function dragPart(inst: string, grab: THREE.Vector3, x0: number, y0: number): Move | null {
    const st = evaluate(doc);
    const base = place(doc, st);
    let id = inst;
    let held = base.held.get(id);
    while (held?.mate.t === 'fastened') {
      id = held.by;
      held = base.held.get(id);
    }
    const flat: Frame = { o: grab.clone(), z: view.eye, x: new THREE.Vector3(1, 0, 0) };
    const begin0 = structuredClone({ ...doc, asm: { ...doc.asm, insts: base.insts } });
    const redo0 = (fn: (d: CadDoc) => void, keep?: string) => {
      live = structuredClone(begin0);
      fn(live);
      settle(live, st, keep);
      refresh(true);
    };
    if (!held) {
      if (doc.asm.root === id) {
        out.say('This part is fixed in place. Press Fix again to free it.');
        return null;
      }
      return (x, y) => {
        const p = view.onPlane(flat, x, y);
        if (p) redo0((d) => {
          const i = d.asm.insts.find((k) => k.id === id)!;
          const v = p.sub(grab);
          i.pos = [i.pos[0] + v.x, i.pos[1] + v.y, i.pos[2] + v.z].map((k) => Math.round(k * 10) / 10) as Inst['pos'];
        });
      };
    }
    const { mate, by } = held;
    const parent = base.insts.find((i) => i.id === mate.a.inst)!;
    const f = gripFrame(st, base.insts, mate.a)!;
    const M = poseOf(parent);
    const o = f.o.clone().applyMatrix4(M), z = f.z.clone().transformDirection(M);
    const sign = mate.b.inst === id && mate.a.inst === by ? 1 : -1;
    const clamp = (v: number) => Math.min(mate.hi ?? Infinity, Math.max(mate.lo ?? -Infinity, v));
    if (mate.t === 'ball') {
      const child = base.insts.find((i) => i.id === id)!;
      const own = gripFrame(st, base.insts, mate.a.inst === id ? mate.a : mate.b)!.o;
      const c = own.clone().applyMatrix4(poseOf(child)), arm = grab.clone().sub(c);
      return (x, y) => {
        const p = view.onPlane(flat, x, y)?.sub(c);
        if (!p || p.length() < 1e-3) return;
        const q = new THREE.Quaternion().setFromUnitVectors(arm.clone().normalize(), p.normalize());
        redo0((d) => {
          const i = d.asm.insts.find((k) => k.id === id)!;
          setPose(i, new THREE.Matrix4().makeRotationFromQuaternion(q.multiply(new THREE.Quaternion(...i.q))).setPosition(new THREE.Vector3(...i.pos)));
        });
      };
    }
    const px0 = view.toPx(o), px1 = view.toPx(o.clone().add(z)), ax: V2 = [px1[0] - px0[0], px1[1] - px0[1]], al = ax[0] ** 2 + ax[1] ** 2;
    const ring: Frame = { o: grab, z, x: f.x };
    const facing = Math.abs(view.eye.dot(z));
    const a0 = grab.clone().sub(o);
    a0.addScaledVector(z, -a0.dot(z));
    return (x, y) => redo0((d) => {
      const m = d.asm.mates.find((k) => k.id === mate.id)!;
      if (m.t !== 'revolute' && al > (view.zoom * 0.15) ** 2) m.off = Math.round(clamp(mate.off + (sign * ((x - x0) * ax[0] + (y - y0) * ax[1])) / al) * 100) / 100;
      if (m.t === 'slider') return;
      let turn = (x - x0) * 0.6;
      const p = facing > 0.2 ? view.onPlane(ring, x, y)?.sub(o) : null;
      if (p && a0.length() > 1e-3) {
        p.addScaledVector(z, -p.dot(z));
        turn = Math.atan2(a0.clone().cross(p).dot(z), a0.dot(p)) / DEG;
      }
      if (m.t === 'cylindrical' && facing < 0.5) return;
      m.ang = Math.round(clamp(mate.ang + sign * turn) * 10) / 10;
    }, mate.id);
  }

  /* ───────── the arrow that sets a depth ───────── */
  function arrow(): { from: V2; to: V2; way: V2; f: FeatureOf<'extrude'> | FeatureOf<'plane'>; per: number } | null {
    if (!edit || !['extrude', 'plane'].includes(edit.f.t)) return null;
    const f = edit.f as FeatureOf<'extrude'> | FeatureOf<'plane'>;
    const st = before();
    let o: THREE.Vector3, z: THREE.Vector3;
    if (f.t === 'extrude') {
      const a = f.areas[0], s = a && st.sketches.get(a.sk);
      if (!s || f.end !== 'blind') return null;
      const cut = (f.op === 'cut' || f.op === 'int') && st.parts.length > 0;
      o = to3(s.frame, a.at);
      z = s.frame.z.clone().multiplyScalar((cut ? -1 : 1) * (f.dir === 'down' ? -1 : 1));
    } else try {
      const p = planeFrame(st, f.base);
      [o, z] = [p.o, p.z];
    } catch {
      return null;
    }
    let d: number;
    try {
      d = num(f.d, st.vars) / (f.t === 'extrude' && f.dir === 'both' ? 2 : 1);
    } catch {
      return null;
    }
    const from = view.toPx(o), one = view.toPx(o.clone().add(z)), way: V2 = [one[0] - from[0], one[1] - from[1]];
    if (Math.hypot(...way) < view.zoom * 0.12) return null; // seen end-on
    return { from, to: [from[0] + way[0] * d, from[1] + way[1] * d], way, f, per: f.t === 'extrude' && f.dir === 'both' ? 2 : 1 };
  }

  /* ───────── picking on the stage ───────── */
  function toPick(hit: Hit): Pick {
    const at = (v: THREE.Vector3) => v.toArray().map((x) => Math.round(x * 1000) / 1000) as [number, number, number];
    const inst = tab === 'asm' ? { inst: 'show' in hit ? hit.show.key : '' } : {};
    if (hit.k === 'face') return { k: 'face', ref: { part: hit.show.part, t: 'face', n: hit.face.name, at: at(hit.face.at) }, kind: hit.face.kind, ...inst };
    if (hit.k === 'edge') return { k: 'edge', ref: { part: hit.show.part, t: 'edge', n: hit.edge.name, at: at(hit.edge.at) }, kind: hit.edge.kind, ...inst };
    if (hit.k === 'area') {
      const r = before().sketches.get(hit.sk)!.areas[hit.i]!;
      return { k: 'area', area: { sk: hit.sk, ents: r.ents, at: r.at } };
    }
    if (hit.k === 'plane') return { k: 'plane', plane: hit.key in BASE_PLANES ? { k: 'base', n: hit.key as 'top' } : { k: 'plane', id: hit.key } };
    return { k: hit.k, sk: hit.sk, id: hit.id };
  }
  const wanted = (): Set<Kind> => {
    if (joining || tab === 'asm') return new Set<Kind>(['face', 'edge']);
    if (!edit) return new Set(ALL);
    const x = FIELDS[edit.f.t].find((y) => y.f === 'pick' && y.key === edit!.field);
    return new Set(x?.f === 'pick' ? x.want : []);
  };
  function click(x: number, y: number) {
    const hit = view.pick(x, y, wanted());
    const p = hit && toPick(hit);
    if (joining) {
      if (p) grip(p);
      return refresh();
    }
    if (edit) {
      if (!p) return;
      const wrong = putPick(edit.f, edit.field, p);
      if (wrong) return out.say(wrong);
      if (edit.f.t === 'sketch') return openSketch(edit.f, edit.at, edit.isNew);
      // one pick was enough: on to the next empty box
      const all = FIELDS[edit.f.t].filter((k): k is Field & { f: 'pick' } => k.f === 'pick');
      if (!all.find((k) => k.key === edit!.field)?.many) edit.field = all.find((k) => !k.optional && !hasValue(edit!.f, k.key))?.key ?? edit.field;
      return refresh();
    }
    if (p && !doc.features.length && p.k === 'plane') {
      sel = [p];
      return begin('sketch');
    }
    row = null;
    if (!p) sel = [];
    else {
      const k = keyOf(p);
      sel = sel.some((s) => keyOf(s) === k) ? sel.filter((s) => keyOf(s) !== k) : [...sel, p];
    }
    refresh(true);
    paintList();
  }
  let press: { x: number; y: number; moved: boolean; used: boolean; id: number; drag: Move | null; hit: Hit | null } | null = null;
  const where = (e: PointerEvent): V2 => {
    const r = view.stage.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const sketchAt = (e: PointerEvent) => {
    const p = view.onPlane(frameOf(), ...where(e));
    return p && to2(frameOf(), p);
  };
  view.stage.addEventListener('pointerdown', (e) => {
    if (!on || !ready() || press) return;
    const [x, y] = where(e);
    press = { x, y, moved: false, used: false, id: e.pointerId, drag: null, hit: null };
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    if (e.button !== 0) return;
    if (drawing) {
      const p = sketchAt(e);
      press.used = !!p && sketcher.down(e, p);
    } else {
      const a = arrow();
      if (a && Math.hypot(a.to[0] - x, a.to[1] - y) < 16) {
        press.used = true;
        const l2 = a.way[0] ** 2 + a.way[1] ** 2;
        press.drag = (px, py) => {
          let d = Math.round((((px - a.from[0]) * a.way[0] + (py - a.from[1]) * a.way[1]) / l2) * a.per * 2) / 2;
          if (a.f.t === 'extrude') {
            if (a.f.dir === 'both') d = Math.abs(d);
            if (d <= 0) d = 0.5;
          }
          if (a.f.d === d) return;
          a.f.d = d;
          refresh();
        };
      } else if (tab === 'asm' && !joining) {
        press.hit = view.pick(x, y, new Set<Kind>(['face']));
        press.used = !!press.hit;
      }
    }
    if (press.used) {
      view.controls.enabled = false;
      view.stage.setPointerCapture(e.pointerId);
    }
  }, true);
  let queued: PointerEvent | null = null;
  function moved(e: PointerEvent) {
    const [x, y] = where(e);
    if (press && Math.hypot(x - press.x, y - press.y) > 4 && !press.moved) {
      press.moved = true;
      if (press.hit?.k === 'face') press.drag = dragPart(press.hit.show.key, press.hit.p, press.x, press.y);
    }
    if (drawing) {
      const p = sketchAt(e);
      if (p && (!press || press.used)) sketcher.move(e, p);
      return;
    }
    if (press) {
      if (press.moved) press.drag?.(x, y);
      return;
    }
    const a = arrow();
    const near = !!a && Math.hypot(a.to[0] - x, a.to[1] - y) < 16;
    const hit = near ? null : view.pick(x, y, wanted());
    const p = hit && toPick(hit);
    view.stage.style.cursor = near ? 'grab' : p ? 'pointer' : '';
    if ((p && keyOf(p)) === (hover && keyOf(hover))) return;
    hover = p;
    remark();
    paintFoot();
  }
  view.stage.addEventListener('pointermove', (e) => {
    if (!on || !ready()) return;
    if (!queued) requestAnimationFrame(() => {
      const q = queued!;
      queued = null;
      if (on) moved(q);
    });
    queued = e;
  });
  const release = (e: PointerEvent) => {
    if (!press || press.id !== e.pointerId) return;
    if (queued) moved(e);
    const p = press;
    press = null;
    view.controls.enabled = true;
    if (e.type === 'pointercancel') {
      live = null;
      return refresh();
    }
    if (drawing) {
      const at = sketchAt(e);
      if (at && e.button === 0) sketcher.up(e, at, !p.moved);
      return;
    }
    if (live) {
      const next = live;
      live = null;
      return commit(next);
    }
    if (!p.moved && e.button === 0) click(...where(e));
  };
  view.stage.addEventListener('pointerup', release);
  view.stage.addEventListener('pointercancel', release);
  view.stage.addEventListener('pointerleave', () => {
    if (press) return;
    if (drawing) return sketcher.leave();
    if (hover) {
      hover = null;
      remark();
    }
  });

  /* ───────── highlights and labels ───────── */
  let lines: { run: THREE.Vector3[]; cls: string }[] = [];
  let dots: { p: THREE.Vector3; cls: string }[] = [];
  /** Works out what is highlighted; `paint` then only has to project it. */
  function remark() {
    lines = [];
    dots = [];
    if (drawing || !ready()) return view.setFaces([]);
    const faces: FaceMark[] = [];
    const st = before();
    const add = (p: Pick, cls: 'sel' | 'hot') => {
      if (p.k === 'face' || p.k === 'edge') {
        const s = view.pickable.find((x) => (p.inst ? x.key === p.inst : true) && !!(x.part === p.ref.part || !view.pickable.some((y) => y.part === p.ref.part)));
        const hit = s && findRef({ parts: [{ id: s.part, body: s.body }] }, { ...p.ref, part: s.part });
        if (hit?.face) faces.push({ show: s!, face: hit.face, strong: cls === 'sel' });
        if (hit?.edge) lines.push({ run: hit.edge.pts.map((q) => q.clone().applyMatrix4(s!.m)), cls });
      } else if (p.k === 'area') {
        const s = st.sketches.get(p.area.sk);
        const r = s?.areas.find((a) => keyOf({ k: 'area', area: { sk: p.area.sk, ents: a.ents, at: a.at } }) === keyOf(p));
        for (const l of r ? [r.outer, ...r.holes] : []) {
          const run = flatten(l).map((q) => to3(s!.frame, q));
          lines.push({ run: [...run, run[0]!], cls: `${cls}${l === r!.outer && r!.holes.length === 0 ? ' fill' : ''}` });
        }
      } else if (p.k === 'plane') {
        const s = planeShows().find((x) => x.key === (p.plane.k === 'base' ? p.plane.n : p.plane.k === 'plane' ? p.plane.id : ''));
        if (s) lines.push({ run: [...view.planeCorners(s), view.planeCorners(s)[0]!], cls: `${cls} fill` });
      } else {
        const s = st.sketches.get(p.sk);
        if (p.k === 'pt' && s?.sk.pts[p.id]) dots.push({ p: to3(s.frame, s.sk.pts[p.id]!), cls });
        if (p.k === 'line' && s?.sk.ents.some((e) => e.id === p.id)) lines.push({ run: view.runOf({ id: p.sk, st: s }, p.id), cls });
      }
    };
    sel.forEach((p) => add(p, 'sel'));
    if (joining) for (const p of [joining.a, joining.b]) if (p) add(p, 'sel');
    if (edit) {
      for (const x of FIELDS[edit.f.t]) if (x.f === 'pick' && !(edit.f.t === 'sketch')) picksIn(edit.f, x.key, st).forEach((p) => add(p, 'sel'));
      if (edit.f.t === 'combine') for (const id of edit.f.parts) for (const s of view.pickable) if (s.part === id) for (const e of topo(s.body).edges) lines.push({ run: e.pts, cls: 'sel' });
    }
    if (hover) add(hover, 'hot');
    // points can only be aimed at when they can be seen
    if (edit && FIELDS[edit.f.t].some((x) => x.f === 'pick' && x.key === edit!.field && x.want.includes('pt'))) for (const [, s] of st.sketches) for (const q of Object.values(s.sk.pts)) dots.push({ p: to3(s.frame, q), cls: '' });
    const lit = tab === 'asm' ? row : null;
    if (lit) for (const s of view.shows) if (s.key === lit) for (const e of topo(s.body).edges) lines.push({ run: e.pts.map((q) => q.clone().applyMatrix4(s.m)), cls: 'sel' });
    view.setFaces(faces);
  }
  function paint() {
    if (drawing) return sketcher.render();
    let s = '';
    const path = (run: THREE.Vector3[]) => run.map((p, i) => {
      const [x, y] = view.toPx(p);
      return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join('');
    for (const p of planeShows()) {
      const [x, y] = view.toPx(view.planeCorners(p)[3]!);
      const label = document.createElement('i');
      label.textContent = p.label;
      s += `<text class="cad-plane" x="${(x + 6).toFixed(1)}" y="${(y + 16).toFixed(1)}">${label.innerHTML}</text>`;
    }
    for (const l of lines) s += `<path class="mark ${l.cls}" d="${path(l.run)}"/>`;
    for (const d of dots) {
      const [x, y] = view.toPx(d.p);
      s += `<circle class="dot ${d.cls}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${d.cls ? 6 : 4}"/>`;
    }
    const a = arrow();
    if (a) s += `<path class="arrow" d="M${a.from.map((v) => v.toFixed(1)).join(' ')}L${a.to.map((v) => v.toFixed(1)).join(' ')}"/><circle class="grab" cx="${a.to[0].toFixed(1)}" cy="${a.to[1].toFixed(1)}" r="9"/>`;
    view.svg.innerHTML = s;
  }

  /* ───────── what the stage shows ───────── */
  const planesOn = () => showPlanes ?? (tab === 'parts' && (!doc.features.length || (!!edit && wanted().has('plane'))));
  let planeCache: PlaneShow[] = [];
  const planeShows = () => planeCache;
  function planesNow(st: State): PlaneShow[] {
    if (drawing || tab === 'asm') return [];
    const box = new THREE.Box3();
    st.parts.forEach((p) => box.union(boxOf(p.body)));
    const far = box.isEmpty() ? 0 : Math.max(...[...box.min.toArray(), ...box.max.toArray()].map(Math.abs));
    const size = Math.max(90, Math.ceil((far * 2.05) / 10) * 10);
    const out: PlaneShow[] = planesOn() ? (['top', 'front', 'right'] as const).map((n) => ({ key: n, frame: BASE_PLANES[n], size, label: n[0]!.toUpperCase() + n.slice(1) })) : [];
    for (const [id, frame] of st.planes) {
      const f = draft().features.find((x) => x.id === id);
      if (f?.t !== 'plane') continue;
      const used = doc.features.some((x) => (x.t === 'sketch' && x.plane.k === 'plane' && x.plane.id === id) || (x.t === 'mirror' && x.plane?.k === 'plane' && x.plane.id === id));
      if (planesOn() || edit?.f.id === id || !(f.hide ?? used)) out.push({ key: id, frame, size, label: f.name });
    }
    return out;
  }
  const one = new THREE.Matrix4();
  function shape3d() {
    if (tab === 'asm') {
      const { d, st, p } = assembled();
      view.setParts(p.insts.map((i): Show => ({ key: i.id, part: i.part, body: st.parts.find((x) => x.id === i.part)!.body, m: poseOf(i), color: partColour(d, st, i.part) })));
      view.setSketches([]);
    } else {
      const pre = before(), st = after();
      const show = (s: State, look?: Show['look']) => s.parts.map((p): Show => ({ key: p.id, part: p.id, body: p.body, m: one, color: partColour(doc, s, p.id), look }));
      const list = show(st, drawing ? 'dim' : undefined);
      const t = edit && st.tools.get(edit.f.id);
      if (t && (t.op === 'cut' || t.op === 'int') && edit!.f.t !== 'hole') t.bodies.forEach((body, i) => list.push({ key: `tool${i}`, part: '', body, m: one, color: '', look: t.op === 'cut' ? 'cut' : 'add' }));
      view.setParts(list, show(pre));
      const used = usedSketches(doc);
      const all = !!edit && ['area', 'line', 'pt'].some((k) => wanted().has(k as Kind)) && !wanted().has('face');
      const mine = new Set(edit ? usedSketches({ ...doc, features: [edit.f] }) : []);
      view.setSketches([...pre.sketches].filter(([id]) => {
        const f = doc.features.find((x) => x.id === id);
        return id !== drawing?.f.id && (all || mine.has(id) || !(f?.t === 'sketch' && f.hide !== undefined ? f.hide : used.has(id)));
      }).map(([id, s]) => ({ id, st: s })));
    }
    const planes = planesNow(edit ? after() : before());
    if (JSON.stringify(planes) !== JSON.stringify(planeCache)) {
      planeCache = planes;
      view.setPlanes(planes);
    }
  }

  /* ───────── the lists on the left ───────── */
  const section = (title: string, add?: HTMLElement) => h('div', { class: 'cad-sec' }, h('b', {}, title), add);
  function item(id: string, ic: string, name: string, opts: { err?: string; off?: boolean; note?: string; edit?: () => void; acts: HTMLElement[] }) {
    const r = h('div', { class: `cad-item${row === id ? ' on' : ''}${opts.off ? ' off' : ''}${opts.err ? ' bad' : ''}`, tabindex: '0', role: 'button', title: opts.err ?? (opts.edit ? 'Double-click to change it' : '') }, icon(ic), h('span', {}, name), opts.note ? h('small', {}, opts.note) : null, h('div', { class: 'cad-acts' }, ...opts.acts));
    r.addEventListener('click', () => {
      row = row === id ? null : id;
      sel = [];
      if (opts.err) out.say(opts.err);
      list.querySelectorAll('.cad-item').forEach((x) => x.classList.toggle('on', x === r && row === id));
      remark();
      paintFoot();
    });
    r.addEventListener('dblclick', () => {
      row = null;
      opts.edit?.();
    });
    r.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target === r) opts.edit?.();
    });
    return r;
  }
  function paintList() {
    const at = list.scrollTop;
    const st = ready() ? evaluate(doc) : null;
    const patch = (id: string, p: object) => commit({ ...doc, features: doc.features.map((f) => (f.id === id ? ({ ...f, ...p } as Feature) : f)) });
    const kids: HTMLElement[] = [];
    if (tab === 'parts') {
      const used = usedSketches(doc);
      kids.push(section('Features'));
      if (!doc.features.length) kids.push(h('p', { class: 'cad-none' }, 'What you make is listed here, in order. Double-click a line to change it later.'));
      doc.features.forEach((f) => {
        const acts = [button('✎', `Change ${f.name}`, () => reopen(f.id))];
        const canHide = f.t === 'sketch' || f.t === 'plane';
        const hidden = canHide && (f.hide ?? (f.t === 'sketch' ? used.has(f.id) : doc.features.some((x) => x.t === 'sketch' && x.plane.k === 'plane' && x.plane.id === f.id)));
        if (canHide) acts.push(button(hidden ? '◌' : '◉', hidden ? 'Show it' : 'Hide it', () => patch(f.id, { hide: !hidden })));
        acts.push(button(f.off ? '▷' : '⏸', f.off ? 'Use it again' : 'Leave it out for now', () => patch(f.id, { off: !f.off })), button('×', `Delete ${f.name}`, () => remove(f.id)));
        kids.push(item(f.id, f.t, f.name, { err: st?.errs.get(f.id), off: f.off, edit: () => reopen(f.id), acts }));
      });
      kids.push(section('Variables', button('+ Add', 'A named size you can use in any box, like width / 2', addVar)));
      doc.vars.forEach((v, i) => {
        const n = h('input', { type: 'text', 'aria-label': 'Name', spellcheck: 'false' }), x = h('input', { type: 'text', 'aria-label': `Value of ${v.n}`, spellcheck: 'false' });
        n.value = v.n;
        x.value = String(v.x);
        n.addEventListener('change', () => renameVar(i, n.value.trim()));
        x.addEventListener('change', () => {
          try {
            num(x.value, varsOf({ vars: doc.vars.slice(0, i) }));
            commit({ ...doc, vars: doc.vars.map((w, j) => (j === i ? { ...w, x: Number.isFinite(Number(x.value)) && x.value.trim() ? Number(x.value) : x.value.trim() } : w)) });
          } catch (err) {
            out.say((err as Error).message);
            x.value = String(v.x);
          }
        });
        kids.push(h('div', { class: 'cad-var' }, n, h('i', {}, '='), x, button('×', `Delete ${v.n}`, () => commit({ ...doc, vars: doc.vars.filter((_, j) => j !== i) }))));
      });
    }
    if (st?.parts.length) {
      const insts = instances(doc, st);
      const say = (p: string, v: { name?: string; color?: string }) => commit({ ...doc, parts: { ...doc.parts, [p]: { ...doc.parts[p], ...v } } });
      if (tab === 'parts') {
        kids.push(section('Parts'));
        for (const p of st.parts) {
          const c = h('input', { type: 'color', 'aria-label': 'Colour', title: 'Colour' }), n = h('input', { type: 'text', 'aria-label': 'Part name', spellcheck: 'false' });
          c.value = partColour(doc, st, p.id);
          n.value = partName(doc, st, p.id);
          c.addEventListener('change', () => say(p.id, { color: c.value }));
          n.addEventListener('change', () => say(p.id, { name: n.value.trim() || undefined }));
          kids.push(h('div', { class: 'cad-part' }, c, n, h('small', { title: 'Volume' }, `${neat(partVolume(p.body) / 1000, 1)} cm³`)));
        }
      } else {
        const errs = place(doc, st).errs;
        kids.push(section('Parts here'));
        for (const i of insts) kids.push(item(i.id, 'fastened', instName(i.id), { note: doc.asm.root === i.id ? 'fixed' : '', acts: [button('⏚', doc.asm.root === i.id ? 'Let it move again' : 'Fix it in place', () => fixPart(i.id)), ...(insts.filter((x) => x.part === i.part).length > 1 ? [button('×', 'Delete this copy', () => remove(i.id))] : [])] }));
        kids.push(section('Mates'));
        if (!doc.asm.mates.length) kids.push(h('p', { class: 'cad-none' }, 'Mates hold parts together and say how they may move. Pick one above, then click a face or edge on each part.'));
        for (const m of doc.asm.mates) kids.push(item(m.id, m.t, m.name, { err: errs.get(m.id), note: m.motor ? 'motor' : '', edit: () => reopenMate(m.id), acts: [button('✎', `Change ${m.name}`, () => reopenMate(m.id)), button('×', `Delete ${m.name}`, () => remove(m.id))] }));
      }
    }
    list.replaceChildren(...kids);
    list.classList.toggle('busy', !!(edit || drawing || joining));
    list.scrollTop = at;
  }
  function addVar() {
    let n = 1;
    while (doc.vars.some((v) => v.n === `size${n}`)) n++;
    commit({ ...doc, vars: [...doc.vars, { n: `size${n}`, x: 10 }] });
    list.querySelector<HTMLInputElement>('.cad-var:last-of-type input')?.select();
  }
  function renameVar(i: number, to: string) {
    const from = doc.vars[i]!.n;
    if (to === from) return;
    if (!/^[\p{L}_][\p{L}\d_]*$/u.test(to) || RESERVED.includes(to) || doc.vars.some((v) => v.n === to)) {
      out.say('Use a new name of letters and numbers, like “width”.');
      return paintList();
    }
    // sums that use it follow the new name
    const swap = (x: unknown): unknown => (typeof x === 'string' ? x.replace(/[\p{L}_][\p{L}\d_]*/gu, (w) => (w === from ? to : w)) : x);
    const features = doc.features.map((f) => {
      const o: Record<string, unknown> = { ...f };
      for (const k of ['d', 'd2', 'n', 'n2', 'ang', 'r', 'w', 'depth', 'bd', 'bh']) if (k in o) o[k] = swap(o[k]);
      if (f.t === 'sketch') o.sk = { ...f.sk, cons: f.sk.cons.map((c) => (c.v === undefined ? c : { ...c, v: swap(c.v) as Num })) };
      return o as unknown as Feature;
    });
    commit({ ...doc, features, vars: doc.vars.map((v, j) => ({ n: j === i ? to : v.n, x: swap(v.x) as Num })) });
  }

  /* ───────── toolbar, hints, sizes ───────── */
  const toolBtn = (ic: string, label: string, title: string, fn: () => void, pressed?: boolean) => {
    const b = h('button', { type: 'button', class: 'cad-tool', title }, icon(ic), h('span', {}, label));
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', fn);
    return b;
  };
  function paintBar() {
    if (drawing) {
      const ok = h('button', { type: 'button', class: 'btn primary small' }, '✓ Finish sketch'), no = h('button', { type: 'button', class: 'btn small' }, 'Cancel');
      ok.addEventListener('click', () => closeSketch(true));
      no.addEventListener('click', () => closeSketch(false));
      return tools.replaceChildren(sketcher.bar, h('div', { class: 'cad-group end' }, toolBtn('undo', 'Undo', 'Undo (Ctrl+Z)', undo), no, ok));
    }
    const tabs = h('div', { class: 'sb-seg quiet', role: 'group', 'aria-label': 'CAD workspace' });
    for (const [t, name, tip] of [['parts', 'Parts', 'Make the parts'], ['asm', 'Assembly', 'Put the parts together']] as const) {
      const b = h('button', { type: 'button', title: tip, 'aria-pressed': String(tab === t) }, name);
      b.addEventListener('click', () => setTab(t));
      tabs.append(b);
    }
    const u = toolBtn('undo', 'Undo', 'Undo (Ctrl+Z)', undo), r = toolBtn('redo', 'Redo', 'Redo (Ctrl+Y)', redo);
    u.disabled = !past.length || !!edit || !!joining;
    r.disabled = !future.length || !!edit || !!joining;
    const groups = tab === 'parts'
      ? TOOLS.map((g) => h('div', { class: 'cad-group' }, ...g.map(([t, tip]) => toolBtn(t, SHORT[t] ?? LABEL[t], `${LABEL[t]}. ${tip}`, () => begin(t), edit?.isNew ? edit.f.t === t : false))))
      : [
          h('div', { class: 'cad-group' }, ...(Object.keys(MATES) as MateKind[]).map((t) => toolBtn(t, MATES[t].name, `${MATES[t].name}. ${MATES[t].hint}`, () => beginMate(t), joining?.m.t === t))),
          h('div', { class: 'cad-group' }, toolBtn('copy', 'Copy part', 'Add another copy of the picked part', copyPart), toolBtn('point', 'Fix', 'Keep the picked part where it is', () => fixPart(pickedInst()))),
        ];
    tools.replaceChildren(tabs, ...groups, h('div', { class: 'cad-group end' }, u, r));
  }
  function measured(): string {
    if (!ready() || drawing) return '';
    const st = tab === 'asm' ? null : before();
    const info = (p: Pick) => {
      if (p.k === 'area') {
        const r = st?.sketches.get(p.area.sk)?.areas.find((a) => a.ents.join() === p.area.ents.join());
        return r ? { say: `Area ${neat(r.area)} mm²` } : null;
      }
      if (p.k !== 'face' && p.k !== 'edge') return null;
      const s = view.pickable.find((x) => (p.inst ? x.key === p.inst : x.part === p.ref.part));
      const hit = s && findRef({ parts: [{ id: s.part, body: s.body }] }, { ...p.ref, part: s.part });
      const g = hit?.edge ?? hit?.face;
      if (!g) return null;
      const say = hit!.edge ? (hit!.edge.r ? `${hit!.edge.closed ? 'Circle' : 'Arc'} ⌀ ${neat(hit!.edge.r * 2)} mm` : `Length ${neat(hit!.edge.length)} mm`) : hit!.face!.r ? `Round face ⌀ ${neat(hit!.face!.r * 2)} mm` : `Area ${neat(hit!.face!.area)} mm²`;
      return { say, at: (g.kind === 'circle' || g.kind === 'cylinder' ? g.frame.o : g.at).clone().applyMatrix4(s!.m), z: g.frame.z.clone().transformDirection(s!.m), flat: g.kind === 'plane', line: g.kind === 'line' };
    };
    const list = sel.map(info).filter((x) => x !== null);
    if (list.length === 1) return list[0]!.say;
    const [a, b] = list;
    if (list.length === 2 && a!.at && b!.at) {
      const d = b!.at.clone().sub(a!.at), c = Math.abs(a!.z!.dot(b!.z!));
      const both = (a!.flat && b!.flat) || (a!.line && b!.line);
      if (both && c < 0.99999) return `Angle ${neat(Math.acos(Math.min(1, c)) / DEG)}°`;
      if (a!.flat && b!.flat) return `Distance ${neat(Math.abs(d.dot(a!.z!)))} mm`;
      if (both) return `Distance ${neat(d.addScaledVector(a!.z!, -d.dot(a!.z!)).length())} mm`;
      return `Centre to centre ${neat(d.length())} mm`;
    }
    return sel.length > 1 ? `${sel.length} picked` : '';
  }
  function paintFoot() {
    const field = edit && FIELDS[edit.f.t].find((x) => x.f === 'pick' && x.key === edit!.field);
    hint.textContent = !ready() ? '' : drawing ? `${sketcher.hint}  Scroll to zoom, drag empty space to move.`
      : joining ? (joining.a && joining.b ? 'Set how it moves, then press Done.' : 'Click a face or an edge of each part. Round edges line up best.')
      : field?.f === 'pick' ? `${field.ask}.` : tab === 'asm' ? 'Drag a part to move it. Drag empty space to turn the view.'
      : doc.features.length ? 'Click faces, edges or areas, then a tool. Drag to turn, Shift+drag to move, scroll to zoom.' : 'Click a plane to start drawing.';
    size.textContent = measured();
  }
  function paintStart() {
    start.hidden = !ready() || !!doc.features.length || !!edit || !!drawing;
    if (start.hidden || start.childElementCount) return;
    const b = (text: string, title: string, fn: () => void) => {
      const x = h('button', { type: 'button', class: 'btn small', title }, text);
      x.addEventListener('click', fn);
      return x;
    };
    const on = (n: 'top' | 'front' | 'right') => () => {
      sel = [{ k: 'plane', plane: { k: 'base', n } }];
      begin('sketch');
    };
    start.append(
      h('b', {}, 'Start with a sketch'), h('span', {}, 'Draw a shape on a plane, then pull it into a solid.'),
      h('div', {}, b('Top', 'Draw on the ground', on('top')), b('Front', 'Draw standing up, facing you', on('front')), b('Right', 'Draw standing up, facing right', on('right'))),
      h('span', {}, 'Or open one and change it:'),
      h('div', {}, ...SAMPLES.map((s) => b(s.name, s.blurb, () => openSample(s.id)))),
    );
  }
  function openSample(id: string) {
    const s = SAMPLES.find((x) => x.id === id)!;
    commit(s.make());
    if (doc.asm.mates.length) setTab('asm');
    view.look(ISO, extent());
    out.say(s.blurb);
  }
  function setTab(t: 'parts' | 'asm') {
    if (edit || joining) cancel();
    tab = t;
    sel = [];
    hover = null;
    row = null;
    refresh();
  }

  /** Draws everything again. `quick` leaves out the lists, while something is being dragged. */
  function refresh(quick = false) {
    if (!on) return;
    wait.hidden = ready();
    if (!ready()) {
      start.hidden = true;
      card.hidden = true;
      wait.replaceChildren(h('b', {}, shapeEngineState() === 'failed' ? 'The solid engine could not load' : 'Getting the solid engine ready…'), h('span', {}, shapeEngineState() === 'failed' ? 'CAD needs it. Reload the page, and keep sandbox-occ.js next to this page.' : 'This takes a few seconds the first time.'));
      paintBar();
      return;
    }
    shape3d();
    remark();
    if (!quick) {
      paintBar();
      paintList();
      paintCard();
      paintStart();
    }
    // a sketch is always seen straight on
    looks.classList.toggle('flat', !!drawing);
    planesBtn.setAttribute('aria-pressed', String(planesOn()));
    paintFoot();
    view.kick();
  }

  window.addEventListener('keydown', (e) => {
    if (!on || document.querySelector('dialog[open]')) return;
    const t = e.target as HTMLElement | null;
    const typing = !!t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable);
    if (e.key === 'Escape' && (edit || joining)) return cancel();
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod && (k === 'z' || k === 'y')) {
      e.preventDefault();
      return void (k === 'y' || e.shiftKey ? redo() : undo());
    }
    if (drawing) {
      if (k === 'f' && !mod) fit();
      else if (sketcher.key(e)) e.preventDefault();
      else if (k === 'enter' && t?.tagName !== 'BUTTON') closeSketch(true);
      return;
    }
    if (mod || e.altKey || t?.tagName === 'BUTTON' && k === 'enter') return;
    if (k === 'enter' && (edit || joining)) accept();
    else if (k === 'escape') {
      sel = [];
      row = null;
      refresh();
    } else if ((k === 'delete' || k === 'backspace') && row && !edit && !joining) remove(row);
    else if (k === 'f') fit();
    else if (k === 's' && !edit) begin('sketch');
    else if (k === 'e' && !edit) begin('extrude');
  });

  let framed = false;
  const frameOnce = () => {
    if (framed || !on || !ready()) return;
    framed = true;
    view.look(ISO, extent(), true);
  };

  return {
    el, wrap,
    get doc() { return doc; },
    get busy() { return !!(edit || drawing || joining); },
    /** Shows another document, with a new history. */
    open(next: CadDoc) {
      if (drawing) {
        sketcher.close();
        view.turning(true);
      }
      [drawing, edit, joining, live, row, hover] = [null, null, null, null, null, null];
      doc = next;
      past = [];
      future = [];
      sel = [];
      tab = 'parts';
      showPlanes = null;
      refresh();
      framed = false;
      frameOnce();
    },
    /** Ends a sketch or dialog that is still open, keeping what was drawn. */
    settle() {
      if (drawing) closeSketch(true);
      if (edit || joining) cancel();
    },
    openSample,
    show() {
      on = true;
      view.show();
      refresh();
      frameOnce();
      if (!ready()) void shapeEngineSettled().then(() => {
        refresh();
        frameOnce();
      });
    },
    hide() {
      on = false;
      view.hide();
    },
  };
}
export type Studio = ReturnType<typeof createStudio>;
