/**
 * SANDBOX: two workspaces. Create has four ways to build: shapes (the BOARDEMY 3D designer), CAD (cad/studio.ts),
 * Blockly blocks and typed code. Simulation is a floor with real physics to place those projects on (sim/space.ts).
 * Everything 3D is reused as it is: createEditor, mountPanels, LessonRunner. The solid shapes are made by
 * OpenCascade here (occ/), where BOARDEMY uses Manifold.
 */
import { closeDialog, confirmDialog, h, showDialog, toast } from '../shapes/dialogs';
import { createEditor } from '../shapes/editor';
import { shapeEngineSettled, shapeEngineState, startShapeEngine } from '../shapes/engine';
import { makeZip } from '../shapes/exporter';
import { makeGroup, ungroup } from '../shapes/geometry';
import { LessonRunner } from '../shapes/lessons';
import { mountPanels } from '../shapes/panels';
import { kv, lastDocId, listDocs, loadDoc, newDoc, saveDoc } from '../shapes/store';
import { renderDesignThumb } from '../shapes/thumbs';
import { TUTORIALS } from '../shapes/tutorials';
import type { Shape } from '../shapes/types';
import { EXAMPLES as BLOCK_EXAMPLES, mountBlocks } from './blocks';
import { toShapes } from './cad/assembly';
import { emptyCad, readCad, type CadDoc } from './cad/model';
import { SAMPLES } from './cad/samples';
import { createStudio, type Studio } from './cad/studio';
import { commandList, mountCode, STARTER } from './codepad';
import { EXAMPLES } from './examples';
import { stepFile } from './occ/csg-occ';
import { buildProgram, programKey, ProgramError, type SavedProgram } from './program';
import { createSpace, type Space } from './sim/space';
import { SANDBOX_TUTORIALS } from './tutorials';

/** BOARDEMY's tutorials first, then the sandbox-only ones. */
const ALL_TUTORIALS = [...TUTORIALS, ...SANDBOX_TUTORIALS];

// The grey look (see template.html), light or dark. Set before the editor reads its colours.
// A saved choice wins; otherwise the page follows the computer's light/dark setting.
const KEY_THEME = 'sandbox:theme';
const root = document.documentElement;
root.classList.add('sb');
const savedTheme = kv.get<string>(KEY_THEME, '');
if (savedTheme === 'light' || savedTheme === 'dark') root.dataset.theme = savedTheme;
const isDark = () => root.dataset.theme === 'dark' || (root.dataset.theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);

// OpenCascade (the solid-maths engine, WebAssembly) starts loading straight away, in the background.
void startShapeEngine();

const lessons = new LessonRunner();
const editor = createEditor(document.getElementById('s-stage')!);
const panels = mountPanels(editor, lessons, {
  toast,
  confirm: confirmDialog,
  goHome: () => openDesign(),
  startLesson: (id) => openDesign(id),
});

/** Open a fresh design (for a tutorial / lesson when id is given), or the last saved one at start-up. */
function openDesign(lessonId?: string, resume = false) {
  const go = () => {
    const last = resume ? lastDocId() : null;
    const tut = ALL_TUTORIALS.find((t) => t.id === lessonId);
    const doc = (last && loadDoc(last)) || newDoc(tut ? tut.title : `Sandbox ${listDocs().length + 1}`);
    if (editor.doc.shapes.length > 0) editor.flush();
    try {
      editor.open(doc);
    } catch (err) {
      console.error(err);
      editor.open(newDoc('Sandbox'));
    }
    if (resume) suitMode();
    wake();
    lessons.stop();
    if (lessonId) {
      lessons.start(lessonId);
      // LessonRunner only knows BOARDEMY's lessons; a sandbox tutorial is handed to it directly
      if (!lessons.current && tut) lessons.current = tut;
    }
    panels.refreshLesson();
  };
  // a saved design may hold groups, which are rebuilt by the shape engine: wait for it first
  if (shapeEngineState() === 'loading') void shapeEngineSettled().then(go);
  else go();
}

/* ───────── top bar: brand, Shapes | Blocks, Tutorials, New ───────── */
const top = document.querySelector<HTMLElement>('#screen-shapes .s-top')!;
const body = document.querySelector<HTMLElement>('#screen-shapes .s-body')!;
document.getElementById('s-home')?.replaceWith(h('span', { class: 'sb-brand' }, 'SANDBOX'));

const tab = (text: string, title: string, on = false) => h('button', { type: 'button', title, 'aria-pressed': String(on) }, text);
const segShapes = tab('Shapes', 'Build by dragging shapes', true);
const segCad = tab('CAD', 'Build from exact sketches and features, then put the parts together');
const segBlocks = tab('Blocks', 'Build by snapping blocks together');
const segCode = tab('Code', 'Build by typing commands');
const seg = h('div', { class: 'sb-seg quiet', role: 'group', 'aria-label': 'Build with' }, segShapes, segCad, segBlocks, segCode);
const simTab = tab('Simulation', 'Place your projects on a floor with real physics');
const spaces = h('div', { class: 'sb-seg', role: 'group', 'aria-label': 'Workspace' }, tab('Create', 'Design things', true), simTab);
top.querySelector('.sb-brand')!.after(spaces);
const tutBtn = h('button', { class: 'btn', type: 'button' }, 'Tutorials');
const simBtn = h('button', { class: 'btn primary', type: 'button', title: 'Put this design in the Simulation space and see how it behaves' }, '▶ Simulate');
const newBtn = h('button', { class: 'btn', type: 'button', title: 'Start a new empty design' }, 'New design');
const themeBtn = h('button', { class: 'btn sb-theme', type: 'button' });
const exBtn = h('button', { class: 'btn', type: 'button', title: 'Open a ready-made design to simulate: a car, a rover, dominoes…' }, 'Examples');
const projBtn = h('button', { class: 'btn', type: 'button', title: 'Open a design you saved earlier' }, 'My projects');
// first row: where you are and files; second row (after the break): building tools
top.querySelector('[data-sact="lessons"]')!.before(tutBtn);
top.append(h('span', { class: 'sb-break' }));
spaces.after(seg);
// Assemble sits next to Group / Ungroup: Group makes one solid part, Assemble makes a machine of parts
const assembleBtn = h('button', { class: 'tool', type: 'button', title: 'Join the picked parts into an assembly: they move together in Simulation, and wheels still turn. Ungroup takes it apart.' }, 'Assemble');
const roundBtn = h('button', { class: 'tool', type: 'button', title: 'Round the edges of the picked shape' }, 'Round');
top.querySelector('[data-sact="ungroup"]')?.after(assembleBtn, roundBtn);
const stepBtn = h('button', { class: 'btn', type: 'button', title: 'Save an exact CAD file (STEP) for Fusion, FreeCAD, Onshape and others' }, 'STEP file');
const printBtn = top.querySelector<HTMLElement>('[data-sact="export"]')!;
printBtn.classList.remove('primary');
/* everything about files sits in one menu, so the bar stays calm */
const fileBtn = h('button', { class: 'btn', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, 'File ▾');
const fileList = h('div', { class: 'sb-menu-list', hidden: '' });
const fileMenu = h('div', { class: 'sb-menu' }, fileBtn, fileList);
printBtn.after(fileMenu, themeBtn, simBtn);
fileList.append(newBtn, projBtn, exBtn, h('hr', {}), stepBtn, printBtn);
tutBtn.before(fileMenu);
const openFile = (on: boolean) => {
  fileList.hidden = !on;
  fileBtn.setAttribute('aria-expanded', String(on));
};
fileBtn.addEventListener('click', () => {
  openFile(!!fileList.hidden);
  if (!fileList.hidden) newBtn.focus();
});
fileList.addEventListener('click', () => openFile(false));
document.addEventListener('pointerdown', (e) => !fileMenu.contains(e.target as Node) && openFile(false));
fileMenu.addEventListener('keydown', (e) => {
  if (fileList.hidden) return;
  const all = [...fileList.querySelectorAll('button')], at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === 'Escape') {
    openFile(false);
    fileBtn.focus();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]!.focus();
  else return;
  e.preventDefault();
  e.stopPropagation();
});

/* ───────── light / dark ───────── */
const simThemeBtn = h('button', { class: 'btn sb-theme', type: 'button' });
function paintThemeBtn() {
  const dark = isDark();
  for (const b of [themeBtn, simThemeBtn]) {
    b.textContent = dark ? '☀ Light' : '☾ Dark';
    b.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    b.setAttribute('aria-pressed', String(dark));
  }
}
for (const b of [themeBtn, simThemeBtn]) b.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  root.dataset.theme = next; // the editor, shape tiles and Blockly all watch this attribute
  kv.set(KEY_THEME, next);
  paintThemeBtn();
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintThemeBtn);
paintThemeBtn();

/* ───────── blocks and code: one panel, two ways to write a program ───────── */
type Mode = 'shapes' | 'cad' | 'blocks' | 'code';
let mode: Mode = 'shapes';
let blocks: ReturnType<typeof mountBlocks> | null = null;
let pad: ReturnType<typeof mountCode> | null = null;
const runBtn = h('button', { class: 'btn primary', type: 'button', title: 'Turn the program into shapes (Ctrl+Enter)' }, '▶ Run');
const keepBox = h('input', { type: 'checkbox' });
const pick = h('select', { 'aria-label': 'Load an example program' }, h('option', { value: '' }, 'Example programs…'));
BLOCK_EXAMPLES.forEach((e, i) => pick.append(h('option', { value: String(i) }, e.name)));
const toCodeBtn = h('button', { class: 'btn', type: 'button', title: 'See your blocks as typed code' }, 'Show as code');
const problem = h('p', { class: 'sb-problem', role: 'alert', hidden: '' });
const blocksEl = h('div', { class: 'sb-pane' });
const cmdHost = h('div', { class: 'cmd-host' });
const cmHost = h('div', { class: 'cm-host' });
const codeEl = h('div', { class: 'sb-pane sb-code' }, cmHost, cmdHost);
const programHost = h('aside', { id: 'sb-blocks', 'aria-label': 'Program' }, h('div', { class: 'sb-bar' }, runBtn, pick, toCodeBtn, h('label', { class: 'check', title: 'Add to the shapes already there instead of replacing them' }, keepBox, 'Keep my shapes')), problem, h('div', { class: 'sb-panes' }, blocksEl, codeEl));
body.append(programHost);

function setMode(next: Mode) {
  const was = mode;
  if (was === 'cad' && next !== 'cad') leaveCad();
  mode = next;
  if ((was === 'cad') !== (next === 'cad')) wake();
  body.classList.toggle('blocks-on', next === 'blocks' || next === 'code');
  segCad.setAttribute('aria-pressed', String(next === 'cad'));
  segShapes.setAttribute('aria-pressed', String(next === 'shapes'));
  segBlocks.setAttribute('aria-pressed', String(next === 'blocks'));
  segCode.setAttribute('aria-pressed', String(next === 'code'));
  blocksEl.hidden = next !== 'blocks';
  codeEl.hidden = next !== 'code';
  toCodeBtn.hidden = next !== 'blocks';
  fail(null);
  if (next === 'blocks') {
    blocks ??= mountBlocks(blocksEl, () => fail(null));
    blocks.resize();
  }
  if (next === 'code' && !pad) {
    pad = mountCode(cmHost, () => void run());
    cmdHost.append(commandList(pad.insert));
    const saved = savedProgram();
    if (saved) pad.set(saved.code);
  }
}
segShapes.addEventListener('click', () => setMode('shapes'));
segCad.addEventListener('click', () => setMode('cad'));
segBlocks.addEventListener('click', () => setMode('blocks'));
segCode.addEventListener('click', () => setMode('code'));

const savedProgram = () => kv.get<SavedProgram | null>(programKey(editor.doc.id), null);
function fail(err: unknown, lines?: (string | null)[]) {
  problem.hidden = err === null;
  pad?.mark(null);
  if (err === null) return;
  if (!(err instanceof ProgramError)) console.error(err);
  const e = err instanceof ProgramError ? err : new ProgramError('Something went wrong while running this program.');
  problem.textContent = mode === 'code' && e.line ? `Line ${e.line}: ${e.message}` : e.message;
  if (mode === 'code') pad?.mark(e.line || null);
  else blocks?.show(lines?.[e.line - 1]);
}
/** The program in the open panel, as code. */
const source = (): { code: string; lines?: (string | null)[] } => (mode === 'blocks' ? blocks!.code() : { code: pad!.get() });

async function run() {
  if (mode !== 'blocks' && mode !== 'code') return;
  fail(null);
  if (shapeEngineState() === 'loading') {
    runBtn.disabled = true;
    await shapeEngineSettled();
    runBtn.disabled = false;
  }
  let src: ReturnType<typeof source> | null = null;
  try {
    src = source();
    const made = buildProgram(src.code);
    if (!made.shapes.length) throw new ProgramError('This program does not add any shapes yet. Try an "add" command.');
    const next = structuredClone(editor.doc);
    next.shapes = keepBox.checked ? [...next.shapes, ...made.shapes] : made.shapes;
    kv.set(programKey(next.id), { code: src.code, from: mode, material: made.material } satisfies SavedProgram);
    editor.commit(next);
    editor.select([]);
    editor.views.fit();
    toast(made.said.length ? made.said.join(' ') : `Made ${made.shapes.length} shape${made.shapes.length === 1 ? '' : 's'}.${made.simulates ? ' Press Simulate to see it move.' : ''}`);
  } catch (err) {
    fail(err, src?.lines);
  }
}
/** Going to Simulation: take the newest "when it simulates" part along, if this design was made here. */
function syncProgram() {
  const saved = savedProgram();
  if ((mode !== 'blocks' && mode !== 'code') || !saved || saved.from !== mode) return;
  try {
    const { code } = source();
    if (code !== saved.code) kv.set(programKey(editor.doc.id), { ...saved, code, material: buildProgram(code).material });
  } catch {
    /* half-written: keep the last one that ran */
  }
}
runBtn.addEventListener('click', () => void run());
pick.addEventListener('change', () => {
  const ex = BLOCK_EXAMPLES[Number(pick.value)];
  pick.value = '';
  if (!ex) return;
  const was = mode;
  if (!blocks) {
    setMode('blocks');
  }
  blocks!.load(ex.make());
  if (was === 'code') {
    const { code } = blocks!.code();
    setMode('code');
    pad!.set(code);
  }
  void run();
});
toCodeBtn.addEventListener('click', () => {
  try {
    const { code } = blocks!.code();
    setMode('code');
    pad!.set(code || STARTER);
    pad!.focus();
  } catch (err) {
    fail(err);
  }
});
editor.on('change', () => {
  // another design was opened: show its own program
  if (editor.doc.id === shownDoc) return;
  shownDoc = editor.doc.id;
  const saved = savedProgram();
  if (pad && saved) pad.set(saved.code);
  studio?.open(cadData().doc);
});
let shownDoc = '';

/* ───────── CAD: its own document, kept beside the design and turned into shapes for everything else ───────── */
interface SavedCad { doc: CadDoc; /** where its shapes were put, to notice when one was moved */ base: Record<string, Pick<Shape, 'pos' | 'rot'>>; synced: boolean }
let studio: Studio | null = null;
const cadKey = (id: string) => `sandbox:cad:${id}`;
function cadData(): SavedCad {
  const raw = kv.get<Partial<SavedCad> | null>(cadKey(editor.doc.id), null);
  const doc = readCad(raw?.doc);
  return doc ? { doc, base: raw?.base ?? {}, synced: raw?.synced === true } : { doc: emptyCad(), base: {}, synced: true };
}
const hasCad = () => kv.get<Partial<SavedCad> | null>(cadKey(editor.doc.id), null)?.doc?.features?.length;
const fromCad = (s: Shape) => s.id.startsWith('cad-');
const toastEl = document.getElementById('s-toast')!;
const stageWrap = toastEl.parentElement!;
/** Shows the stage of the way of building that is open. */
function wake() {
  const cad = mode === 'cad';
  body.classList.toggle('cad-on', cad);
  top.classList.toggle('cad-on', cad);
  if (!cad) {
    studio?.hide();
    stageWrap.append(toastEl);
    return editor.show();
  }
  editor.hide();
  if (!studio) {
    studio = createStudio({
      say: toast,
      changed: (doc) => {
        if (!kv.set(cadKey(editor.doc.id), { doc, base: cadData().base, synced: false } satisfies SavedCad)) toast('Your browser storage is full, so this change is not saved. Delete an old design.');
        // listed under Projects from the first change on
        if (!listDocs().some((d) => d.id === editor.doc.id)) saveDoc(editor.doc);
      },
    });
    body.append(studio.el);
    studio.open(cadData().doc);
  }
  studio.wrap.append(toastEl);
  studio.show();
}
/** Brings the shapes of this design up to date with its CAD parts. Parts moved in Shapes stay where they were put. */
function syncCad() {
  const saved = cadData();
  if (saved.synced || shapeEngineState() !== 'ready') return;
  try {
    const made = toShapes(saved.doc);
    const base: SavedCad['base'] = {};
    for (const s of made) {
      base[s.id] = structuredClone({ pos: s.pos, rot: s.rot });
      const was = editor.doc.shapes.find((x) => x.id === s.id), old = saved.base[s.id];
      if (!was || !old) continue;
      s.pos = { x: s.pos.x + was.pos.x - old.pos.x, y: s.pos.y + was.pos.y - old.pos.y, z: s.pos.z + was.pos.z - old.pos.z };
      if (JSON.stringify(was.rot) !== JSON.stringify(old.rot)) s.rot = was.rot;
    }
    const next = structuredClone(editor.doc);
    next.shapes = [...next.shapes.filter((s) => !fromCad(s)), ...made];
    editor.commit(next);
    editor.select([]);
    kv.set(cadKey(editor.doc.id), { doc: saved.doc, base, synced: true } satisfies SavedCad);
    // the Shapes stage is hidden now, so the picture for Projects is drawn separately
    saveDoc(editor.doc, renderDesignThumb(`cad-${editor.doc.id}-${Date.now()}`, editor.doc.shapes, 160, 120));
  } catch (err) {
    console.error(err);
    toast('The CAD parts could not be turned into shapes.');
  }
}
function leaveCad() {
  studio?.settle();
  syncCad();
}
/** A design made in CAD opens in CAD; one without CAD parts opens as shapes. */
function suitMode() {
  const cad = !!hasCad() && editor.doc.shapes.every(fromCad);
  if (cad !== (mode === 'cad') && (cad || mode === 'cad')) setMode(cad ? 'cad' : 'shapes');
}
// CAD parts keep their exact size and shape here: they are changed in CAD
const ungroupShapes = editor.actions.ungroup;
editor.actions.ungroup = () => {
  if (editor.selected().some((s) => s.children?.length === 1 && s.children[0]!.cad)) return toast('This part was made in CAD. Press CAD to change it.');
  ungroupShapes();
};
const keepSizes = () => setTimeout(() => {
  const span = (s: Shape, k: 'x' | 'y' | 'z') => s.base!.max[k] - s.base!.min[k];
  const bent = editor.doc.shapes.filter((s) => s.base && (s.joints || (s.children?.length === 1 && s.children[0]!.cad)) && (['x', 'y', 'z'] as const).some((k) => Math.abs(s.size[k] - span(s, k)) > 0.05));
  if (!bent.length) return;
  const next = structuredClone(editor.doc);
  for (const s of next.shapes) if (bent.some((b) => b.id === s.id)) s.size = { x: span(s, 'x'), y: span(s, 'y'), z: span(s, 'z') };
  editor.commit(next, false);
  toast('CAD parts keep their size here. Press CAD to change it.');
});
stageWrap.addEventListener('pointerup', keepSizes);
stageWrap.addEventListener('change', keepSizes);
// files, printing and Simulation all use the shapes: bring them up to date before those buttons act
top.addEventListener('click', (e) => {
  const b = (e.target as Element).closest('button');
  if (mode === 'cad' && b && !seg.contains(b) && b !== themeBtn) leaveCad();
}, true);

setMode('shapes');

newBtn.addEventListener('click', async () => {
  if ((editor.doc.shapes.length > 0 || hasCad()) && !(await confirmDialog('Start a new empty design? This one stays saved.', 'New design'))) return;
  openDesign();
});

/* ───────── saved projects ───────── */
projBtn.addEventListener('click', async () => {
  if (editor.doc.shapes.length > 0) editor.flush();
  const docs = listDocs();
  let chosen = '';
  const list = h('div', { class: 'sb-examples' }, ...docs.map((d) => {
    const b = h('button', { class: 'sb-example', type: 'button' }, d.thumb ? h('img', { src: d.thumb, alt: '', width: '240', height: '150' }) : h('i', {}), h('b', {}, d.name), h('span', {}, new Date(d.updated).toLocaleDateString()));
    b.addEventListener('click', () => {
      chosen = d.id;
      closeDialog('pick');
    });
    return b;
  }));
  await showDialog({ title: 'My projects', body: docs.length ? list : 'Designs you make are saved here on their own.', actions: [{ label: 'Close', value: 'cancel' }] });
  if (!chosen) return;
  await shapeEngineSettled();
  const doc = loadDoc(chosen);
  if (!doc) return toast('That project could not be opened.');
  lessons.stop();
  panels.refreshLesson();
  editor.open(doc);
  suitMode();
  wake();
  editor.views.fit();
});

/* ───────── tutorials ───────── */
tutBtn.addEventListener('click', async () => {
  let chosen = '';
  const list = h('div', { class: 'lesson-pick' });
  for (const t of ALL_TUTORIALS) {
    const b = h('button', { class: 'pick', type: 'button' }, h('b', {}, `${t.title} · ${t.level}`), h('span', {}, t.blurb));
    b.addEventListener('click', () => {
      chosen = t.id;
      closeDialog('pick');
    });
    list.append(b);
  }
  await showDialog({ title: 'Pick a tutorial', body: list, actions: [{ label: 'Close', value: 'cancel' }] });
  if (!chosen) return;
  setMode('shapes');
  openDesign(chosen);
});

/* ───────── the Simulation space ───────── */
let space: Space | null = null;
async function goSimulate(withDesign: boolean) {
  syncProgram();
  if (editor.doc.shapes.length > 0) editor.flush();
  const real = editor.doc.shapes.some((s) => !s.hole);
  editor.hide();
  studio?.hide();
  space ??= createSpace(document.body, {
    onCreate: (id) => {
      space!.hide();
      const doc = id && id !== editor.doc.id ? loadDoc(id) : null;
      if (doc) {
        lessons.stop();
        panels.refreshLesson();
        editor.open(doc);
        suitMode();
      }
      wake();
      if (doc) editor.views.fit();
      simTab.focus();
    },
    extras: [simThemeBtn],
  });
  try {
    await space.show(real && withDesign ? editor.doc.id : undefined);
  } catch (err) {
    console.error(err);
    space.hide();
    wake();
    toast('The physics engine could not start in this browser.');
  }
}
simBtn.addEventListener('click', () => void goSimulate(true));
simTab.addEventListener('click', () => void goSimulate(false));

/* ───────── rounded edges ───────── */
roundBtn.addEventListener('click', async () => {
  const s = editor.selected()[0];
  if (editor.selected().length !== 1 || !s) return toast('Pick one shape first, then press Round.');
  if (s.hole || s.assembly) return toast(s.hole ? 'Holes stay sharp. Pick a solid shape.' : 'Round the parts first, then Assemble them.');
  await shapeEngineSettled();
  const inner = s.kind === 'group' && s.children?.length === 1 && s.children[0]!.round ? s.children[0]! : null;
  const size = Math.min(s.size.x, s.size.y, s.size.z);
  const input = h('input', { type: 'number', min: '0', step: '0.5', max: String(Math.floor(size * 0.45 * 10) / 10), 'aria-label': 'Radius in mm' });
  input.value = String(inner?.round ?? Math.min(2, Math.round(size * 2) / 10));
  const ok = await showDialog({ title: 'Round the edges', body: h('label', { class: 'sb-round' }, 'Radius in mm (0 is sharp)', input), actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Round', value: 'ok', primary: true }] });
  const mm = Math.max(0, Math.min(size * 0.45, input.valueAsNumber || 0));
  if (ok !== 'ok') return;
  try {
    const before = inner ? ungroup(s)[0]! : structuredClone(s);
    delete before.round;
    const next = structuredClone(editor.doc);
    const made: Shape | null = mm > 0 ? makeGroup([{ ...before, round: mm }]) : before;
    if (!made) return;
    next.shapes = next.shapes.map((x) => (x.id === s.id ? made : x));
    editor.commit(next);
    editor.select([made.id]);
  } catch (err) {
    console.error(err);
    toast(err instanceof Error ? err.message : 'These edges could not be rounded.');
  }
});

/* ───────── STEP: exact CAD files ───────── */
stepBtn.addEventListener('click', async () => {
  if (!editor.doc.shapes.some((s) => !s.hole)) return toast('Add some shapes first.');
  await shapeEngineSettled();
  const name = editor.doc.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'design';
  try {
    const data = stepFile(editor.doc.shapes);
    if (!data) return toast('The holes cut everything away, so there is nothing to save.');
    const file = { name: `${name}.step`, data };
    const claude = (window as unknown as { claude?: { use?(n: string): Promise<{ save(o: { filename: string; data: Blob }): Promise<unknown> } | null> } }).claude;
    if (claude) {
      const dl = await claude.use?.('downloads');
      if (!dl) return toast('This page can’t save files here. Open SANDBOX on your computer to save a STEP file.');
      await dl.save({ filename: `${name}-step.zip`, data: new Blob([makeZip([file]) as BlobPart], { type: 'application/zip' }) });
      return;
    }
    const url = URL.createObjectURL(new Blob([file.data as BlobPart], { type: 'model/step' }));
    const a = h('a', { href: url, download: file.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast(`Saved ${file.name}. It opens in Fusion, FreeCAD, Onshape and other CAD programs.`);
  } catch (err) {
    if (/declin|dismiss/i.test((err as { code?: string }).code ?? '')) return;
    console.error(err);
    toast('The STEP file could not be made.');
  }
});

/* ───────── assemble: parts that move together as one machine ───────── */
assembleBtn.addEventListener('click', async () => {
  const picked = editor.selected();
  const one = picked.length === 1 ? picked[0]! : null;
  if (one?.kind === 'group') {
    // a group you already made: turn it into an assembly (or back)
    editor.update(one.id, { assembly: !one.assembly });
    return toast(one.assembly ? 'That is a plain group again: one solid part.' : 'Assembled! In Simulation its parts move together and its wheels turn.');
  }
  if (picked.length < 2) return toast('Pick two or more parts (drag a box round them), then press Assemble.');
  const before = new Set(editor.doc.shapes.map((s) => s.id));
  editor.actions.group();
  // grouping may wait for the shape engine: look for the new group for up to 5 s
  for (let i = 0; i < 50; i++) {
    const g = editor.doc.shapes.find((s) => s.kind === 'group' && !before.has(s.id));
    if (g) {
      editor.update(g.id, { assembly: true });
      editor.select([g.id]);
      return toast(`Assembled ${picked.length} parts. In Simulation they move together and wheels still turn. Ungroup takes them apart.`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
});

/* ───────── examples ───────── */
const cadPics: Record<string, string> = {};
exBtn.addEventListener('click', async () => {
  let chosen: (typeof EXAMPLES)[number] | null = null;
  let cad = '';
  await shapeEngineSettled();
  const list = h('div', { class: 'sb-examples' });
  for (const s of SAMPLES) {
    const pic = h('img', { alt: '', width: '240', height: '150' });
    const b = h('button', { class: 'sb-example', type: 'button' }, pic, h('b', {}, `${s.name} · CAD`), h('span', {}, s.blurb));
    // drawn after the list is on screen: building them takes a moment
    setTimeout(() => {
      cadPics[s.id] ??= renderDesignThumb(`sb-cad-${s.id}`, toShapes(s.make()), 240, 150) ?? '';
      pic.src = cadPics[s.id]!;
    }, 60);
    b.addEventListener('click', () => {
      cad = s.id;
      closeDialog('pick');
    });
    list.append(b);
  }
  for (const ex of EXAMPLES) {
    const pic = renderDesignThumb(`sb-ex-${ex.id}`, ex.shapes(), 240, 150);
    const b = h(
      'button',
      { class: 'sb-example', type: 'button' },
      pic ? h('img', { src: pic, alt: '', width: '240', height: '150' }) : h('span', {}),
      h('b', {}, ex.title),
      h('span', {}, ex.blurb),
    );
    b.addEventListener('click', () => {
      chosen = ex;
      closeDialog('pick');
    });
    list.append(b);
  }
  await showDialog({ title: 'Open an example', body: list, actions: [{ label: 'Close', value: 'cancel' }] });
  const ex = chosen as (typeof EXAMPLES)[number] | null;
  const sample = SAMPLES.find((s) => s.id === cad);
  if (sample) {
    if (editor.doc.shapes.length > 0) editor.flush();
    lessons.stop();
    panels.refreshLesson();
    editor.open(newDoc(sample.name));
    setMode('cad');
    return studio!.openSample(sample.id);
  }
  if (!ex) return;
  if (editor.doc.shapes.length > 0) editor.flush();
  const doc = newDoc(ex.title);
  doc.shapes = ex.shapes();
  setMode('shapes');
  lessons.stop();
  panels.refreshLesson();
  editor.open(doc);
  editor.show();
  editor.views.fit();
  toast(ex.tryThis);
});

/* ───────── save on leave ───────── */
const save = () => {
  if (editor.doc.shapes.length > 0 || hasCad()) editor.flush();
};
window.addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && save());

openDesign(undefined, true);
