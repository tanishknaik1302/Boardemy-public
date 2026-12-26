/** The Code panel: a text editor (CodeMirror) for SANDBOX programs, with the command library beside it. */
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, snippetCompletion, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { h } from '../shapes/dialogs';
import { LIBRARY } from './program';

export const STARTER = `// Build a little car. Press Run, then Simulate.
add("box", 80, 40, 6, 0, 0, 9, "red");
add("box", 36, 32, 16, -6, 0, 15, "blue");
roundEdges(3);

for (let x of [26, -26]) {
  for (let y of [24, -24]) {
    wheel(24, 8, x, y);
  }
}
assemble();

// This part runs when you press Play in Simulation.
whenSimulates(() => {
  drive(2);
  wait(2);
  steer("left");
  wait(3);
  brake();
});
`;

const colours = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.operatorKeyword], color: 'var(--code-word)', fontWeight: '600' },
  { tag: [t.string, t.special(t.string)], color: 'var(--code-text)' },
  { tag: [t.number, t.bool], color: 'var(--code-number)' },
  { tag: t.comment, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName)], color: 'var(--accent-text)', fontWeight: '600' },
]);
const markLine = StateEffect.define<number | null>();
const badLine = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    let out = tr.docChanged ? Decoration.none : v;
    for (const e of tr.effects) if (e.is(markLine)) out = e.value && e.value <= tr.state.doc.lines ? Decoration.set([Decoration.line({ class: 'cm-bad' }).range(tr.state.doc.line(e.value).from)]) : Decoration.none;
    return out;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const words = LIBRARY.flatMap((g) => g.list.filter((c) => /^\w+$/.test(c.name)).map((c) => snippetCompletion(c.use.includes('\n') || c.use.includes('{') ? c.use.replace(/[{}$]/g, '\\$&') : c.use, { label: c.name, detail: g.title, info: c.does, type: 'function' })));
const complete = (ctx: CompletionContext) => {
  const w = ctx.matchBefore(/\w+/);
  return w || ctx.explicit ? { from: w ? w.from : ctx.pos, options: words } : null;
};

export function mountCode(host: HTMLElement, onRun: () => void) {
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: STARTER,
      extensions: [
        lineNumbers(), history(), drawSelection(), indentOnInput(), bracketMatching(), closeBrackets(), highlightActiveLine(), badLine,
        javascript(), syntaxHighlighting(colours), autocompletion({ override: [complete], icons: false }),
        keymap.of([{ key: 'Mod-Enter', run: () => (onRun(), true) }, ...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.contentAttributes.of({ 'aria-label': 'Program' }),
      ],
    }),
  });
  /** Put a command on its own line after the one the cursor is on. */
  const insert = (text: string) => {
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    const pad = /^\s*/.exec(line.text)![0];
    const body = text.split('\n').map((l) => pad + l).join('\n');
    const from = line.text.trim() ? line.to : line.from;
    const put = line.text.trim() ? `\n${body}` : body;
    view.dispatch({ changes: { from, to: line.to, insert: put }, selection: { anchor: from + put.length }, scrollIntoView: true });
    view.focus();
  };
  return {
    get: () => view.state.doc.toString(),
    set: (code: string) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code }, selection: { anchor: 0 } }),
    mark: (line: number | null) => view.dispatch({ effects: markLine.of(line), ...(line && line <= view.state.doc.lines ? { selection: { anchor: view.state.doc.line(line).from }, scrollIntoView: true } : {}) }),
    insert,
    focus: () => view.focus(),
  };
}

/** The list of commands; click one to add it to the program. */
export function commandList(insert: (text: string) => void): HTMLElement {
  return h('div', { class: 'cmds' }, ...LIBRARY.map((g, i) => {
    const d = h('details', {}, h('summary', {}, g.title), ...g.list.map((c) => {
      const b = h('button', { class: 'cmd', type: 'button', title: 'Add this to my program' }, h('code', {}, c.use.split('\n')[0]!), h('span', {}, c.does));
      b.addEventListener('click', () => insert(c.use));
      return b;
    }));
    d.open = i === 0;
    return d;
  }));
}
