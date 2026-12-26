/** Small line icons for the CAD toolbar, on a 20 × 20 grid. Fixed text, no user input. */
const P: Record<string, string> = {
  select: '<path d="M5 3l10 7-4.5 1L13 16l-2 1-2.3-5L5 14.5z"/>',
  line: '<path d="M4 16L16 4"/><circle cx="4" cy="16" r="1.5"/><circle cx="16" cy="4" r="1.5"/>',
  rect: '<path d="M3.5 5.5h13v9h-13z"/>',
  crect: '<path d="M3.5 5.5h13v9h-13z"/><path d="M8.5 10h3M10 8.5v3"/>',
  circle: '<circle cx="10" cy="10" r="6.5"/><path d="M9 10h2M10 9v2"/>',
  arc: '<path d="M3.5 14a7 7 0 0 1 13 0"/><circle cx="3.5" cy="14" r="1.3"/><circle cx="16.5" cy="14" r="1.3"/>',
  poly: '<path d="M10 3l6 3.5v7L10 17l-6-3.5v-7z"/>',
  slot: '<path d="M7 6h6a4 4 0 0 1 0 8H7a4 4 0 0 1 0-8z"/>',
  point: '<path d="M10 5v10M5 10h10"/>',
  trim: '<circle cx="5.5" cy="14.5" r="2"/><circle cx="5.5" cy="5.5" r="2"/><path d="M7 6.7L16 14M7 13.3L16 6"/>',
  dim: '<path d="M3.5 5v10M16.5 5v10M4 10h12M6.5 7.5L4 10l2.5 2.5M13.5 7.5L16 10l-2.5 2.5"/>',
  aux: '<path d="M4 16L16 4" stroke-dasharray="3 2.5"/>',
  sketch: '<path d="M4 16l1-4 8.5-8.5 3 3L8 15z"/><path d="M11.5 5.5l3 3"/>',
  extrude: '<path d="M4 13.5l6 2.5 6-2.5-6-2.5z"/><path d="M10 11V3M7.5 5.5L10 3l2.5 2.5"/>',
  revolve: '<path d="M10 3v14" stroke-dasharray="2.5 2"/><path d="M14 6.5c2.5 1 3 2.5 3 3.5 0 2.5-3.5 4-7 4s-7-1.5-7-4c0-1.5 1.5-2.8 4-3.5"/><path d="M14 9.5v-3h3"/>',
  sweep: '<path d="M4 16c0-7 5-3 6-7s2-5 6-5"/><circle cx="4" cy="15" r="2"/>',
  loft: '<path d="M4 15.5h12L12.5 5h-5z"/>',
  hole: '<ellipse cx="10" cy="7" rx="6.5" ry="3"/><path d="M7 7.5v8M13 7.5v8"/>',
  fillet: '<path d="M4 16V11a7 7 0 0 1 7-7h5"/>',
  chamfer: '<path d="M4 16V10l6-6h6"/>',
  shell: '<path d="M4 4v12h12V4M7 4v9h6V4"/>',
  linear: '<path d="M3 7h4v6H3zM8.5 7h4v6h-4zM14 7h4v6h-4z"/>',
  circular: '<circle cx="10" cy="4.5" r="2"/><circle cx="15" cy="13" r="2"/><circle cx="5" cy="13" r="2"/><path d="M10 10h.01"/>',
  mirror: '<path d="M10 3v14" stroke-dasharray="2.5 2"/><path d="M7.5 6v8L3 14zM12.5 6v8l4.5 0z"/>',
  combine: '<circle cx="8" cy="10" r="4.5"/><circle cx="12.5" cy="10" r="4.5"/>',
  plane: '<path d="M3 13l4-7h10l-4 7z"/>',
  fastened: '<path d="M4 6h8v8H4z"/><path d="M8 10h8v5H8"/>',
  revolute: '<circle cx="10" cy="10" r="2.5"/><path d="M15.5 7a6.5 6.5 0 1 0 1 3.5M16.5 4v3.5H13"/>',
  slider: '<path d="M3 13h14M6 6.5h8V11H6zM3.5 8.7H5M15 8.7h1.5"/>',
  cylindrical: '<ellipse cx="10" cy="5" rx="4" ry="2"/><path d="M6 5v10c0 1 1.8 2 4 2s4-1 4-2V5"/>',
  ball: '<circle cx="10" cy="8" r="4.5"/><path d="M4 12c1 4 11 4 12 0"/>',
  copy: '<path d="M4 4h8v8H4zM8 14.5V16h8V8h-1.5"/>',
  undo: '<path d="M7 4L3.5 7.5 7 11M4 7.5h8a4 4 0 0 1 0 8H8"/>',
  redo: '<path d="M13 4l3.5 3.5L13 11M16 7.5H8a4 4 0 0 0 0 8h4"/>',
};
export function icon(name: string): Element {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="ic" viewBox="0 0 20 20" aria-hidden="true">${P[name] ?? ''}</svg>`;
  return t.content.firstElementChild!;
}
