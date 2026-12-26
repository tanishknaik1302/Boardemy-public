/**
 * The Blocks panel: Google Blockly with shape blocks (add a shape, change it, patterns, group / clear) plus
 * Blockly's own loops, logic, maths, variables and "My blocks" (functions), and blocks for the Simulation
 * space. codeFrom() turns the blocks into a program; program.ts runs it. EXAMPLES are ready-made designs.
 */
import * as Blockly from 'blockly/core';
import 'blockly/blocks';
import * as En from 'blockly/msg/en';
import { h } from '../shapes/dialogs';
import { kv } from '../shapes/store';
import { KIND_LABEL, PALETTE, type ShapeKind } from '../shapes/types';
import { COLOURS, LIBRARY, ProgramError } from './program';
import { FLOORS, MATERIALS, PLANETS } from './sim/physics';

Blockly.setLocale(En as unknown as Record<string, string>);

const KEY_BLOCKS = 'sandbox:blocks';
const KINDS: ShapeKind[] = ['box', 'cylinder', 'sphere', 'roof', 'cone', 'pyramid', 'wedge', 'torus', 'tube', 'halfsphere', 'star', 'heart'];
const COLOR_NAMES = ['Red', 'Orange', 'Yellow', 'Green', 'Teal', 'Blue', 'Purple', 'Pink', 'White', 'Grey', 'Black', 'Brown'];
type ColorName = 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'purple' | 'pink' | 'white' | 'grey' | 'black' | 'brown';
const C = Object.fromEntries(COLOR_NAMES.map((n, i) => [n.toLowerCase(), PALETTE[i] ?? '#e8453c'])) as Record<ColorName, string>;

/* ───────── block definitions ───────── */
const kindField = (name = 'KIND') => ({ type: 'field_dropdown', name, options: KINDS.map((k) => [KIND_LABEL[k], k]) });
const colorField = (name = 'COLOR') => ({
  type: 'field_dropdown',
  name,
  options: [...PALETTE.map((c, i) => [COLOR_NAMES[i] ?? c, c]), ['Any colour (random)', 'random']],
});
const nums = (...names: string[]) => names.map((name) => ({ type: 'input_value', name, check: 'Number' }));
const END = { type: 'input_end_row' };
const stmt = (o: object, colour: string) => ({ inputsInline: true, previousStatement: null, nextStatement: null, colour, ...o });
const SHAPE_HUE = '#1a6ae0';
const CHANGE_HUE = '#0e8fb0';
const PATTERN_HUE = '#6f4bd8';
const SIM_HUE = '#c2541b';

Blockly.common.defineBlocksWithJsonArray([
  stmt({
    type: 'sb_add',
    message0: 'add a %1 %2 hole %3 %4',
    args0: [kindField(), colorField(), { type: 'field_checkbox', name: 'HOLE', checked: false }, END],
    message1: 'size W %1 D %2 H %3 %4',
    args1: [...nums('W', 'D', 'H'), END],
    message2: 'at x %1 y %2 up %3',
    args2: nums('X', 'Y', 'UP'),
    tooltip: 'Put a shape on the workplane. Sizes and places are in millimetres. Tick "hole" to make it cut.',
  }, SHAPE_HUE),
  stmt({ type: 'sb_group', message0: 'group everything so far', tooltip: 'Join all the shapes made so far into one solid. Holes cut away what they touch.' }, SHAPE_HUE),
  stmt({ type: 'sb_wheel', message0: 'add a wheel %1 %2 across %3 wide %4', args0: [colorField(), ...nums('D', 'W'), END], message1: 'at x %1 y %2', args1: nums('X', 'Y'), tooltip: 'A wheel standing on the floor. Assemble it with a body and it can turn.' }, SHAPE_HUE),
  stmt({ type: 'sb_assemble', message0: 'assemble everything into a machine', tooltip: 'Join the parts so they move together in Simulation, with wheels that turn.' }, SHAPE_HUE),
  stmt({ type: 'sb_clear', message0: 'clear everything', tooltip: 'Throw away the shapes made so far and start again.' }, SHAPE_HUE),

  stmt({
    type: 'sb_turn',
    message0: 'turn it %1 by %2 degrees',
    args0: [{ type: 'field_dropdown', name: 'AXIS', options: [['around (spin)', 'y'], ['forwards', 'x'], ['sideways', 'z']] }, ...nums('DEG')],
    tooltip: 'Turn the shape you added last.',
  }, CHANGE_HUE),
  stmt({ type: 'sb_move', message0: 'move it by x %1 y %2 up %3', args0: nums('X', 'Y', 'UP'), tooltip: 'Slide the last shape.' }, CHANGE_HUE),
  stmt({ type: 'sb_resize', message0: 'make it W %1 D %2 H %3', args0: nums('W', 'D', 'H'), tooltip: 'Give the last shape a new size.' }, CHANGE_HUE),
  stmt({ type: 'sb_paint', message0: 'paint it %1', args0: [colorField()], tooltip: 'Give the last shape a new colour.' }, CHANGE_HUE),
  stmt({ type: 'sb_hole', message0: 'make it a hole', tooltip: 'The last shape becomes a hole. Group to cut it out.' }, CHANGE_HUE),
  stmt({ type: 'sb_round', message0: 'round its edges by %1 mm', args0: nums('R'), tooltip: 'Smooth, rounded edges on the last shape.' }, CHANGE_HUE),
  stmt({ type: 'sb_copy', message0: 'copy it and move the copy by x %1 y %2 up %3', args0: nums('X', 'Y', 'UP'), tooltip: 'Make a copy of the last shape. The copy becomes "it".' }, CHANGE_HUE),

  stmt({
    type: 'sb_ring',
    message0: 'ring of %1 %2 %3 %4',
    args0: [...nums('N'), kindField(), colorField(), END],
    message1: 'radius %1 size %2 up %3',
    args1: nums('R', 'S', 'UP'),
    tooltip: 'Shapes in a circle, all facing out.',
  }, PATTERN_HUE),
  stmt({
    type: 'sb_row',
    message0: 'row of %1 %2 %3 %4',
    args0: [...nums('N'), kindField(), colorField(), END],
    message1: 'size %1 gap %2 at y %3',
    args1: nums('S', 'G', 'Y'),
    tooltip: 'Shapes in a straight line from left to right, centred.',
  }, PATTERN_HUE),
  stmt({
    type: 'sb_grid',
    message0: 'grid %1 by %2 of %3 %4 %5',
    args0: [...nums('A', 'B'), kindField(), colorField(), END],
    message1: 'size %1 gap %2',
    args1: nums('S', 'G'),
    tooltip: 'A flat grid of shapes, centred on the workplane.',
  }, PATTERN_HUE),
  stmt({
    type: 'sb_stack',
    message0: 'stack of %1 %2 %3 %4',
    args0: [...nums('N'), kindField(), colorField(), END],
    message1: 'size %1 at x %2 y %3',
    args1: nums('S', 'X', 'Y'),
    tooltip: 'Shapes piled on top of each other.',
  }, PATTERN_HUE),

  // the simulation: these run in the Simulation space, under the "when I press Play" block
  { type: 'sb_when_sim', message0: '▶ when the simulation plays', nextStatement: null, colour: SIM_HUE, tooltip: 'The blocks under this one run in the Simulation space.' },
  stmt({ type: 'sb_material', message0: 'make it all from %1', args0: [{ type: 'field_dropdown', name: 'M', options: MATERIALS.map((m) => [m.name.toLowerCase(), m.id]) }], tooltip: 'Decides how heavy, grippy and bouncy your design is.' }, SIM_HUE),
  stmt({
    type: 'sb_push',
    message0: 'push with %1 newtons towards %2 ° %3',
    args0: [...nums('F', 'A'), END],
    message1: 'at the %1 for %2 seconds',
    args1: [{ type: 'field_dropdown', name: 'AT', options: [['middle', 'middle'], ['top', 'top'], ['bottom', 'bottom']] }, ...nums('T')],
    tooltip: '0° is to the right, 90° is to the back. Push low to slide it, push high to tip it.',
  }, SIM_HUE),
  stmt({ type: 'sb_drive', message0: 'drive the wheels at %1 turns a second', args0: nums('V'), tooltip: 'Minus drives backwards. 0 lets them roll freely.' }, SIM_HUE),
  stmt({ type: 'sb_steer', message0: 'steer %1', args0: [{ type: 'field_dropdown', name: 'WAY', options: [['left', 'left'], ['right', 'right'], ['straight', 'straight']] }], tooltip: 'Turns the front wheels.' }, SIM_HUE),
  stmt({ type: 'sb_brake', message0: 'brake', tooltip: 'Stop the wheels.' }, SIM_HUE),
  stmt({ type: 'sb_wait', message0: 'wait %1 seconds', args0: nums('T'), tooltip: 'Let the simulation run for a while before the next block.' }, SIM_HUE),
  stmt({ type: 'sb_gravity', message0: 'set gravity to %1', args0: [{ type: 'field_dropdown', name: 'G', options: PLANETS.map((p) => [p.name, p.id]) }] }, SIM_HUE),
  stmt({ type: 'sb_floor', message0: 'set the floor to %1', args0: [{ type: 'field_dropdown', name: 'F', options: FLOORS.map((p) => [p.name.toLowerCase(), p.id]) }] }, SIM_HUE),
  stmt({ type: 'sb_wind', message0: 'wind of %1 m/s towards %2 °', args0: nums('V', 'A') }, SIM_HUE),
  stmt({ type: 'sb_say', message0: 'say %1', args0: [{ type: 'field_input', name: 'TEXT', text: 'Hello!' }] }, SIM_HUE),
  { type: 'sb_sense', message0: '%1', args0: [{ type: 'field_dropdown', name: 'WHAT', options: [['speed (m/s)', 'speed'], ['tilt (degrees)', 'tilt'], ['distance moved (mm)', 'distance'], ['time (s)', 'time']] }], output: 'Number', colour: SIM_HUE, tooltip: 'What your design is doing right now.' },
]);

const num = (n: number) => ({ shadow: { type: 'math_number', fields: { NUM: n } } });
const TOOLBOX = {
  kind: 'categoryToolbox',
  contents: [
    {
      kind: 'category', name: 'Shapes', colour: SHAPE_HUE, contents: [
        { kind: 'block', type: 'sb_add', inputs: { W: num(20), D: num(20), H: num(20), X: num(0), Y: num(0), UP: num(0) } },
        { kind: 'block', type: 'sb_wheel', inputs: { D: num(24), W: num(8), X: num(26), Y: num(24) } },
        { kind: 'block', type: 'sb_group' },
        { kind: 'block', type: 'sb_assemble' },
        { kind: 'block', type: 'sb_clear' },
      ],
    },
    {
      kind: 'category', name: 'Change it', colour: CHANGE_HUE, contents: [
        { kind: 'block', type: 'sb_turn', inputs: { DEG: num(45) } },
        { kind: 'block', type: 'sb_move', inputs: { X: num(10), Y: num(0), UP: num(0) } },
        { kind: 'block', type: 'sb_resize', inputs: { W: num(20), D: num(20), H: num(20) } },
        { kind: 'block', type: 'sb_paint' },
        { kind: 'block', type: 'sb_hole' },
        { kind: 'block', type: 'sb_round', inputs: { R: num(2) } },
        { kind: 'block', type: 'sb_copy', inputs: { X: num(25), Y: num(0), UP: num(0) } },
      ],
    },
    {
      kind: 'category', name: 'Patterns', colour: PATTERN_HUE, contents: [
        { kind: 'block', type: 'sb_ring', inputs: { N: num(8), R: num(40), S: num(12), UP: num(0) } },
        { kind: 'block', type: 'sb_row', inputs: { N: num(5), S: num(10), G: num(4), Y: num(0) } },
        { kind: 'block', type: 'sb_grid', inputs: { A: num(4), B: num(4), S: num(10), G: num(2) } },
        { kind: 'block', type: 'sb_stack', inputs: { N: num(4), S: num(12), X: num(0), Y: num(0) } },
      ],
    },
    {
      kind: 'category', name: 'Loops', colour: '120', contents: [
        { kind: 'block', type: 'controls_repeat_ext', inputs: { TIMES: num(4) } },
        { kind: 'block', type: 'controls_for', fields: { VAR: { name: 'i' } }, inputs: { FROM: num(0), TO: num(7), BY: num(1) } },
        { kind: 'block', type: 'controls_whileUntil' },
        { kind: 'block', type: 'controls_flow_statements' },
      ],
    },
    {
      kind: 'category', name: 'Logic', colour: '30', contents: [
        { kind: 'block', type: 'controls_if' },
        { kind: 'block', type: 'controls_if', extraState: { hasElse: true } },
        { kind: 'block', type: 'logic_compare', inputs: { A: num(0), B: num(0) } },
        { kind: 'block', type: 'logic_operation' },
        { kind: 'block', type: 'logic_negate' },
        { kind: 'block', type: 'logic_boolean' },
        { kind: 'block', type: 'math_number_property', inputs: { NUMBER_TO_CHECK: num(0) } },
      ],
    },
    {
      kind: 'category', name: 'Maths', colour: '230', contents: [
        { kind: 'block', type: 'math_number', fields: { NUM: 10 } },
        { kind: 'block', type: 'math_arithmetic', inputs: { A: num(1), B: num(1) } },
        { kind: 'block', type: 'math_trig', inputs: { NUM: num(45) } },
        { kind: 'block', type: 'math_single', inputs: { NUM: num(9) } },
        { kind: 'block', type: 'math_round', inputs: { NUM: num(3.1) } },
        { kind: 'block', type: 'math_modulo', inputs: { DIVIDEND: num(7), DIVISOR: num(2) } },
        { kind: 'block', type: 'math_constrain', inputs: { VALUE: num(50), LOW: num(1), HIGH: num(100) } },
        { kind: 'block', type: 'math_random_int', inputs: { FROM: num(1), TO: num(10) } },
        { kind: 'block', type: 'math_constant' },
      ],
    },
    {
      kind: 'category', name: 'Simulation', colour: SIM_HUE, contents: [
        { kind: 'block', type: 'sb_when_sim' },
        { kind: 'block', type: 'sb_push', inputs: { F: num(0.5), A: num(0), T: num(0.5) } },
        { kind: 'block', type: 'sb_drive', inputs: { V: num(2) } },
        { kind: 'block', type: 'sb_steer' },
        { kind: 'block', type: 'sb_brake' },
        { kind: 'block', type: 'sb_wait', inputs: { T: num(1) } },
        { kind: 'block', type: 'sb_sense' },
        { kind: 'block', type: 'sb_say' },
        { kind: 'block', type: 'sb_material' },
        { kind: 'block', type: 'sb_gravity' },
        { kind: 'block', type: 'sb_floor' },
        { kind: 'block', type: 'sb_wind', inputs: { V: num(5), A: num(0) } },
      ],
    },
    { kind: 'category', name: 'Variables', colour: '330', custom: 'VARIABLE' },
    { kind: 'category', name: 'My blocks', colour: '290', custom: 'PROCEDURE' },
  ],
};

/* ───────── example designs ───────── */
type J = Record<string, unknown>;
type In = number | J;
const inp = (v: In) => (typeof v === 'number' ? num(v) : { ...num(0), block: v });
const V = (name: string): J => ({ type: 'variables_get', fields: { VAR: { id: `v_${name}` } } });
const op = (OP: string, A: In, B: In): J => ({ type: 'math_arithmetic', fields: { OP }, inputs: { A: inp(A), B: inp(B) } });
const trig = (OP: string, x: In): J => ({ type: 'math_trig', fields: { OP }, inputs: { NUM: inp(x) } });
const rnd = (a: number, b: number): J => ({ type: 'math_random_int', inputs: { FROM: num(a), TO: num(b) } });
const ins = (o: Record<string, In>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, inp(v)]));
const add = (KIND: string, COLOR: string, [W, D, H]: [In, In, In], [X, Y, UP]: [In, In, In] = [0, 0, 0], HOLE = false): J => ({
  type: 'sb_add', fields: { KIND, COLOR, HOLE }, inputs: ins({ W, D, H, X, Y, UP }),
});
const turn = (AXIS: string, DEG: In): J => ({ type: 'sb_turn', fields: { AXIS }, inputs: ins({ DEG }) });
const ring = (N: number, KIND: string, COLOR: string, R: number, S: number, UP: number): J => ({ type: 'sb_ring', fields: { KIND, COLOR }, inputs: ins({ N, R, S, UP }) });
const forI = (name: string, from: In, to: In, ...body: J[]): J => ({
  type: 'controls_for', fields: { VAR: { id: `v_${name}` } }, inputs: { FROM: inp(from), TO: inp(to), BY: num(1), DO: { block: chain(...body) } },
});
const group: J = { type: 'sb_group' };
function chain(...blocks: J[]): J {
  const copy = blocks.map((b) => ({ ...b }));
  for (let i = 0; i < copy.length - 1; i++) copy[i]!.next = { block: copy[i + 1] };
  return copy[0]!;
}
const program = (vars: string[], ...tops: J[]) => ({
  variables: vars.map((name) => ({ name, id: `v_${name}` })),
  blocks: { languageVersion: 0, blocks: tops.map((t, i) => ({ ...t, x: 20, y: 20 + i * 260 })) },
});

export const EXAMPLES: { name: string; make: () => object }[] = [
  {
    name: 'Ring of 8 cubes',
    make: () => program(['i'], chain(
      forI('i', 0, 7,
        add('box', C.blue, [12, 12, 12], [op('MULTIPLY', 40, trig('COS', op('MULTIPLY', V('i'), 45))), op('MULTIPLY', 40, trig('SIN', op('MULTIPLY', V('i'), 45))), 0]),
        turn('y', op('MULTIPLY', V('i'), 45))),
      group)),
  },
  {
    name: 'Castle',
    make: () => program([], chain(
      add('box', C.grey, [60, 60, 24]),
      add('box', C.grey, [14, 12, 16], [0, -30, 0], true),
      group,
      add('cylinder', C.grey, [16, 16, 40], [-30, -30, 0]),
      add('cylinder', C.grey, [16, 16, 40], [30, -30, 0]),
      add('cylinder', C.grey, [16, 16, 40], [-30, 30, 0]),
      add('cylinder', C.grey, [16, 16, 40], [30, 30, 0]),
      add('cone', C.red, [19, 19, 14], [-30, -30, 40]),
      add('cone', C.red, [19, 19, 14], [30, -30, 40]),
      add('cone', C.red, [19, 19, 14], [-30, 30, 40]),
      add('cone', C.red, [19, 19, 14], [30, 30, 40]))),
  },
  {
    name: 'Snowman',
    make: () => program([], chain(
      add('sphere', C.white, [40, 40, 40]),
      add('sphere', C.white, [30, 30, 30], [0, 0, 34]),
      add('sphere', C.white, [22, 22, 22], [0, 0, 58]),
      add('sphere', C.black, [4, 4, 4], [-4, -9, 70]),
      add('sphere', C.black, [4, 4, 4], [4, -9, 70]),
      add('cone', C.orange, [4, 4, 10], [0, -16, 62]),
      turn('x', 90),
      add('cylinder', C.black, [22, 22, 3], [0, 0, 77]),
      add('cylinder', C.black, [14, 14, 14], [0, 0, 79]),
      add('sphere', C.red, [5, 5, 5], [0, -15, 44]),
      { type: 'sb_copy', inputs: ins({ X: 0, Y: 0, UP: -10 }) })),
  },
  {
    name: 'Spiral staircase',
    make: () => program(['i'], chain(
      add('cylinder', C.grey, [8, 8, 86]),
      forI('i', 0, 15,
        add('box', C.brown, [24, 9, 4], [op('MULTIPLY', 14, trig('COS', op('MULTIPLY', V('i'), 24))), op('MULTIPLY', 14, trig('SIN', op('MULTIPLY', V('i'), 24))), op('MULTIPLY', V('i'), 5)]),
        turn('y', op('MULTIPLY', V('i'), 24))))),
  },
  {
    name: 'Flower pot',
    make: () => program([], chain(
      add('cylinder', C.orange, [28, 28, 18]),
      add('cylinder', C.green, [4, 4, 32], [0, 0, 18]),
      ring(8, 'sphere', C.pink, 11, 12, 46),
      add('sphere', C.yellow, [12, 12, 12], [0, 0, 46]))),
  },
  {
    name: 'Pyramid steps',
    make: () => program(['i'], forI('i', 0, 5,
      add('box', C.yellow, [op('MINUS', 64, op('MULTIPLY', V('i'), 10)), op('MINUS', 64, op('MULTIPLY', V('i'), 10)), 6], [0, 0, op('MULTIPLY', V('i'), 6)]),
      { type: 'sb_paint', fields: { COLOR: 'random' } })),
  },
  {
    name: 'Random city',
    make: () => program([], chain(
      { type: 'sb_grid', fields: { KIND: 'box', COLOR: C.grey }, inputs: ins({ A: 1, B: 1, S: 120, G: 0 }) },
      { type: 'sb_resize', inputs: ins({ W: 120, D: 120, H: 2 }) },
      { type: 'controls_repeat_ext', inputs: { TIMES: num(16), DO: { block: chain(add('box', 'random', [rnd(8, 16), rnd(8, 16), rnd(10, 50)], [rnd(-50, 50), rnd(-50, 50), 2])) } } })),
  },
  {
    name: 'Checkerboard',
    make: () => program(['i', 'j'], forI('i', 0, 5, forI('j', 0, 5, {
      type: 'controls_if',
      extraState: { hasElse: true },
      inputs: {
        IF0: { block: { type: 'math_number_property', fields: { PROPERTY: 'EVEN' }, inputs: { NUMBER_TO_CHECK: inp(op('ADD', V('i'), V('j'))) } } },
        DO0: { block: add('box', C.white, [10, 10, 4], [op('MULTIPLY', op('MINUS', V('i'), 2.5), 10), op('MULTIPLY', op('MINUS', V('j'), 2.5), 10), 0]) },
        ELSE: { block: add('box', C.black, [10, 10, 4], [op('MULTIPLY', op('MINUS', V('i'), 2.5), 10), op('MULTIPLY', op('MINUS', V('j'), 2.5), 10), 0]) },
      },
    }))),
  },
  {
    name: 'Car that drives itself',
    make: () => program([],
      chain(
        add('box', C.red, [80, 40, 6], [0, 0, 9]),
        add('box', C.blue, [36, 32, 16], [-6, 0, 15]),
        { type: 'sb_round', inputs: ins({ R: 3 }) },
        ...[[26, 24], [-26, 24], [26, -24], [-26, -24]].map(([X, Y]): J => ({ type: 'sb_wheel', fields: { COLOR: C.black }, inputs: ins({ D: 24, W: 8, X: X!, Y: Y! }) })),
        { type: 'sb_assemble' }),
      chain(
        { type: 'sb_when_sim' },
        { type: 'sb_drive', inputs: ins({ V: 2 }) },
        { type: 'sb_wait', inputs: ins({ T: 2 }) },
        { type: 'sb_steer', fields: { WAY: 'left' } },
        { type: 'sb_wait', inputs: ins({ T: 3 }) },
        { type: 'sb_steer', fields: { WAY: 'straight' } },
        { type: 'sb_brake' },
        { type: 'sb_say', fields: { TEXT: 'Parked!' } })),
  },
  {
    name: 'Slide or tip?',
    make: () => program([],
      chain(add('box', C.orange, [20, 20, 70]), { type: 'sb_material', fields: { M: 'wood' } }),
      chain(
        { type: 'sb_when_sim' },
        { type: 'sb_wait', inputs: ins({ T: 1 }) },
        { type: 'sb_push', fields: { AT: 'top' }, inputs: ins({ F: 0.08, A: 0, T: 1 }) },
        { type: 'sb_wait', inputs: ins({ T: 2 }) },
        {
          type: 'controls_if',
          extraState: { hasElse: true },
          inputs: {
            IF0: { block: { type: 'logic_compare', fields: { OP: 'GT' }, inputs: { A: inp({ type: 'sb_sense', fields: { WHAT: 'tilt' } }), B: inp(45) } } },
            DO0: { block: { type: 'sb_say', fields: { TEXT: 'It tipped over. Try a slippery floor!' } } },
            ELSE: { block: { type: 'sb_say', fields: { TEXT: 'It stayed up.' } } },
          },
        })),
  },
  {
    // A push-pull stick: a V notch at the top end (puller) and a slot at the bottom end (pusher).
    name: 'Push-pull tool',
    // Pusher end: a 10 mm block flush under the 72 mm body, with a stepped groove running front to back.
    // Each step fits one USB plug (plug size + a little room): USB-A 12.4 x 4.7 at the opening,
    // USB-C 8.6 x 2.6 above it, micro-USB 7.2 x 2 deepest in.
    // Puller end: a flat-bottomed V (15.5 mm wide at the top, 4.7 mm at the bottom, 26 mm deep),
    // cut by a box plus two upside-down roofs, one each side.
    make: () => program([], chain(
      add('box', C.blue, [20, 10, 10]),
      add('box', C.blue, [20, 10, 72], [0, 0, 10]),
      add('box', C.blue, [12.4, 12, 5.7], [0, 0, -1], true),
      add('box', C.blue, [8.6, 12, 7.3], [0, 0, 0], true),
      add('box', C.blue, [7.2, 12, 9.3], [0, 0, 0], true),
      add('box', C.blue, [4.7, 12, 28], [0, 0, 56], true),
      add('roof', C.blue, [11.63, 12, 28], [-2.35, 0, 56], true),
      turn('z', 180),
      add('roof', C.blue, [11.63, 12, 28], [2.35, 0, 56], true),
      turn('z', 180),
      group)),
  },
  {
    name: 'Forest (my own block)',
    make: () => program(['x', 'y'],
      {
        type: 'procedures_defnoreturn',
        fields: { NAME: 'tree' },
        extraState: { params: [{ name: 'x', id: 'v_x' }, { name: 'y', id: 'v_y' }] },
        inputs: { STACK: { block: chain(add('cylinder', C.brown, [5, 5, 12], [V('x'), V('y'), 0]), add('cone', C.green, [18, 18, 26], [V('x'), V('y'), 12])) } },
      },
      {
        type: 'controls_repeat_ext',
        inputs: { TIMES: num(9), DO: { block: { type: 'procedures_callnoreturn', extraState: { name: 'tree', params: ['x', 'y'] }, inputs: { ARG0: inp(rnd(-50, 50)), ARG1: inp(rnd(-50, 50)) } } } },
      }),
  },
];

/* ───────── blocks → code (program.ts runs it) ───────── */
const NAME_OF = new Map(PALETTE.map((c, i) => [c.toLowerCase(), COLOURS[i] ?? c]));
const colour = (v: string) => JSON.stringify(NAME_OF.get(v.toLowerCase()) ?? v);
const RESERVED = new Set([...LIBRARY.flatMap((g) => g.list.flatMap((c) => c.name.split(/\W+/))), 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'random', 'limit', 'count', 'isPrime', 'say', 'time', 'let', 'const', 'var', 'new', 'class', 'return', 'while', 'do', 'break', 'continue', 'else', 'true', 'false', 'null', 'this', 'in', 'of', 'switch', 'case', 'default', 'delete', 'typeof', 'void', 'with', 'yield', 'await', 'enum', 'import', 'export', 'try', 'catch', 'throw', 'undefined', 'Math']);

/** Turn the blocks into a program. `lines` says which block made each line, to point at mistakes. */
export function codeFrom(ws: Blockly.Workspace): { code: string; lines: (string | null)[] } {
  const out: { text: string; id: string | null }[] = [];
  const names = new Map<string, string>();
  const used = new Set<string>();
  /** A block name as a code name: "my tree" → my_tree. */
  const safe = (key: string, raw: string) => {
    const hit = names.get(key);
    if (hit) return hit;
    let n = raw.trim().replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/^(?=\p{N})/u, '_') || 'thing';
    while (RESERVED.has(n) || used.has(n)) n += '_';
    used.add(n);
    names.set(key, n);
    return n;
  };
  const varName = (id: string) => safe(`v:${id}`, ws.getVariableMap().getVariableById(id)?.getName() ?? 'x');
  const fnName = (name: string) => safe(`f:${name.toLowerCase()}`, name);
  const on = (b: Blockly.Block | null) => (b && b.isEnabled() ? b : null);

  /** A value block as code. `tight`: put brackets round anything with an operator in it. */
  function val(b0: Blockly.Block | null, tight = false): string {
    const b = on(b0);
    if (!b) return '0';
    const f = (n: string) => String(b.getFieldValue(n));
    const v = (n: string, t = false) => val(b.getInputTargetBlock(n), t);
    const wrap = (x: string) => (tight ? `(${x})` : x);
    switch (b.type) {
      case 'math_number': return String(Number(f('NUM')) || 0);
      case 'variables_get': return varName(f('VAR'));
      case 'math_arithmetic': return wrap(`${v('A', true)} ${{ ADD: '+', MINUS: '-', MULTIPLY: '*', DIVIDE: '/', POWER: '**' }[f('OP')]} ${v('B', true)}`);
      case 'math_trig': return `${f('OP').toLowerCase()}(${v('NUM')})`;
      case 'math_single': {
        const x = v('NUM');
        if (f('OP') === 'NEG') return wrap(`-1 * ${v('NUM', true)}`);
        if (f('OP') === 'POW10') return wrap(`10 ** ${v('NUM', true)}`);
        return `Math.${({ ROOT: 'sqrt', ABS: 'abs', LN: 'log', LOG10: 'log10', EXP: 'exp' } as Record<string, string>)[f('OP')]}(${x})`;
      }
      case 'math_round': return `Math.${({ ROUND: 'round', ROUNDUP: 'ceil', ROUNDDOWN: 'floor' } as Record<string, string>)[f('OP')]}(${v('NUM')})`;
      case 'math_modulo': return wrap(`${v('DIVIDEND', true)} % ${v('DIVISOR', true)}`);
      case 'math_constrain': return `limit(${v('VALUE')}, ${v('LOW')}, ${v('HIGH')})`;
      case 'math_random_int': return `random(${v('FROM')}, ${v('TO')})`;
      case 'math_constant': return ({ PI: 'Math.PI', E: 'Math.E', GOLDEN_RATIO: '1.618034', SQRT2: '1.414214', SQRT1_2: '0.707107' } as Record<string, string>)[f('CONSTANT')] ?? '0';
      case 'math_number_property': {
        const x = v('NUMBER_TO_CHECK', true);
        const p = f('PROPERTY');
        if (p === 'PRIME') return `isPrime(${v('NUMBER_TO_CHECK')})`;
        return wrap(({ EVEN: `${x} % 2 == 0`, ODD: `${x} % 2 != 0`, WHOLE: `${x} % 1 == 0`, POSITIVE: `${x} > 0`, NEGATIVE: `${x} < 0`, DIVISIBLE_BY: `${x} % ${v('DIVISOR', true)} == 0` } as Record<string, string>)[p] ?? 'false');
      }
      case 'logic_boolean': return f('BOOL') === 'TRUE' ? 'true' : 'false';
      case 'logic_negate': return `!${v('BOOL', true)}`;
      case 'logic_operation': return wrap(`${v('A', true)} ${f('OP') === 'AND' ? '&&' : '||'} ${v('B', true)}`);
      case 'logic_compare': return wrap(`${v('A', true)} ${{ EQ: '==', NEQ: '!=', LT: '<', LTE: '<=', GT: '>', GTE: '>=' }[f('OP')]} ${v('B', true)}`);
      case 'procedures_callreturn': return call(b);
      case 'sb_sense': return `${f('WHAT')}()`;
    }
    throw new ProgramError(`The "${b.type}" block can't be used for a value here.`);
  }
  const params = (def: Blockly.Block) => ((def as unknown as { getVarModels?: () => { getId(): string }[] }).getVarModels?.() ?? []).map((m) => varName(m.getId()));
  function call(b: Blockly.Block): string {
    const args: string[] = [];
    for (let i = 0; b.getInput(`ARG${i}`); i++) args.push(val(b.getInputTargetBlock(`ARG${i}`)));
    return `${fnName(String(b.getFieldValue('NAME')))}(${args.join(', ')})`;
  }

  function stack(first: Blockly.Block | null, pad: string) {
    for (let b = first; b; b = b.getNextBlock()) if (b.isEnabled()) statement(b, pad);
  }
  function statement(b: Blockly.Block, pad: string) {
    const f = (n: string) => String(b.getFieldValue(n));
    const v = (n: string, t = false) => val(b.getInputTargetBlock(n), t);
    const say = (text: string) => out.push({ text: pad + text, id: b.id });
    const inside = (n: string) => stack(b.getInputTargetBlock(n), `${pad}  `);
    const list = (...n: string[]) => n.map((x) => v(x)).join(', ');
    const kind = () => JSON.stringify(f('KIND'));
    switch (b.type) {
      case 'sb_add':
        say(`add(${kind()}, ${list('W', 'D', 'H', 'X', 'Y', 'UP')}, ${colour(f('COLOR'))});`);
        if (f('HOLE') === 'TRUE') say('hole();');
        return;
      case 'sb_wheel': return void say(`wheel(${list('D', 'W', 'X', 'Y')}, ${colour(f('COLOR'))});`);
      case 'sb_group': return void say('group();');
      case 'sb_assemble': return void say('assemble();');
      case 'sb_clear': return void say('clear();');
      case 'sb_turn': return void say(`turn("${f('AXIS')}", ${v('DEG')});`);
      case 'sb_move': return void say(`move(${list('X', 'Y', 'UP')});`);
      case 'sb_resize': return void say(`resize(${list('W', 'D', 'H')});`);
      case 'sb_paint': return void say(`paint(${colour(f('COLOR'))});`);
      case 'sb_hole': return void say('hole();');
      case 'sb_round': return void say(`roundEdges(${v('R')});`);
      case 'sb_copy': return void say(`copy(${list('X', 'Y', 'UP')});`);
      case 'sb_ring': return void say(`ring(${v('N')}, ${kind()}, ${list('R', 'S', 'UP')}, ${colour(f('COLOR'))});`);
      case 'sb_row': return void say(`row(${v('N')}, ${kind()}, ${list('S', 'G', 'Y')}, ${colour(f('COLOR'))});`);
      case 'sb_grid': return void say(`grid(${list('A', 'B')}, ${kind()}, ${list('S', 'G')}, ${colour(f('COLOR'))});`);
      case 'sb_stack': return void say(`stack(${v('N')}, ${kind()}, ${list('S', 'X', 'Y')}, ${colour(f('COLOR'))});`);
      case 'sb_material': return void say(`material("${f('M')}");`);
      case 'sb_push': return void say(`push(${v('F')}, ${v('A')}, "${f('AT')}", ${v('T')});`);
      case 'sb_drive': return void say(`drive(${v('V')});`);
      case 'sb_steer': return void say(`steer("${f('WAY')}");`);
      case 'sb_brake': return void say('brake();');
      case 'sb_wait': return void say(`wait(${v('T')});`);
      case 'sb_gravity': return void say(`gravity("${f('G')}");`);
      case 'sb_floor': return void say(`floor("${f('F')}");`);
      case 'sb_wind': return void say(`wind(${list('V', 'A')});`);
      case 'sb_say': return void say(`say(${JSON.stringify(f('TEXT'))});`);
      case 'controls_repeat':
      case 'controls_repeat_ext':
        out.push({ text: `${pad}for (let n = 0; n < Math.floor(${b.type === 'controls_repeat' ? Number(f('TIMES')) : v('TIMES')}); n++) {`.replace(/Math\.floor\((\d+)\)/, '$1'), id: b.id });
        inside('DO');
        return void say('}');
      case 'controls_for': {
        const by = v('BY');
        say(`for (${varName(f('VAR'))} of count(${v('FROM')}, ${v('TO')}${by === '1' ? '' : `, ${by}`})) {`);
        inside('DO');
        return void say('}');
      }
      case 'controls_whileUntil':
        say(`while (${f('MODE') === 'UNTIL' ? `!${v('BOOL', true)}` : v('BOOL')}) {`);
        inside('DO');
        return void say('}');
      case 'controls_flow_statements': return void say(f('FLOW') === 'CONTINUE' ? 'continue;' : 'break;');
      case 'controls_if':
        for (let k = 0; b.getInput(`IF${k}`); k++) {
          say(`${k ? '} else ' : ''}if (${b.getInputTargetBlock(`IF${k}`) ? v(`IF${k}`) : 'false'}) {`);
          inside(`DO${k}`);
        }
        if (b.getInput('ELSE')) {
          say('} else {');
          inside('ELSE');
        }
        return void say('}');
      case 'variables_set': return void say(`${varName(f('VAR'))} = ${v('VALUE')};`);
      case 'math_change': return void say(`${varName(f('VAR'))} = ${varName(f('VAR'))} + ${v('DELTA', true)};`);
      case 'procedures_callnoreturn': return void say(`${call(b)};`);
      case 'procedures_ifreturn': return void say(`if (${v('CONDITION')}) return${b.getInput('VALUE') ? ` ${v('VALUE')}` : ''};`);
    }
    throw new ProgramError(`The "${b.type}" block can't run here yet.`);
  }

  const tops = ws.getTopBlocks(true).filter((b) => b.isEnabled() && !b.outputConnection);
  const defs = tops.filter((b) => b.type.startsWith('procedures_def'));
  const hats = tops.filter((b) => b.type === 'sb_when_sim');
  const vars = Blockly.Variables.allUsedVarModels(ws).map((m) => `${varName(m.getId())} = 0`);
  if (vars.length) out.push({ text: `let ${vars.join(', ')};`, id: null });
  for (const d of defs) {
    out.push({ text: `function ${fnName(String(d.getFieldValue('NAME')))}(${params(d).join(', ')}) {`, id: d.id });
    stack(d.getInputTargetBlock('STACK'), '  ');
    if (d.getInput('RETURN')) out.push({ text: `  return ${val(d.getInputTargetBlock('RETURN'))};`, id: d.id });
    out.push({ text: '}', id: d.id });
  }
  for (const t of tops) if (!defs.includes(t) && !hats.includes(t)) stack(t, '');
  for (const t of hats) {
    out.push({ text: 'whenSimulates(() => {', id: t.id });
    stack(t.getNextBlock(), '  ');
    out.push({ text: '});', id: t.id });
  }
  return { code: out.map((l) => l.text).join('\n'), lines: out.map((l) => l.id) };
}

/* ───────── the panel ───────── */
const lightTheme = Blockly.Theme.defineTheme('sandbox-light', {
  name: 'sandbox-light',
  base: Blockly.Themes.Classic,
  componentStyles: {
    workspaceBackgroundColour: '#f1f1f2',
    toolboxBackgroundColour: '#e6e7e9',
    toolboxForegroundColour: '#1f2124',
    flyoutBackgroundColour: '#dcdee1',
    flyoutForegroundColour: '#1f2124',
    flyoutOpacity: 1,
    scrollbarColour: '#b4b7bc',
    scrollbarOpacity: 0.9,
    insertionMarkerColour: '#1a6ae0',
    insertionMarkerOpacity: 0.35,
    cursorColour: '#1a6ae0',
  },
  fontStyle: { family: "'IBM Plex Sans', 'Segoe UI', sans-serif", weight: '600', size: 12 },
});
const darkTheme = Blockly.Theme.defineTheme('sandbox-dark', {
  name: 'sandbox-dark',
  base: Blockly.Themes.Classic,
  componentStyles: {
    workspaceBackgroundColour: '#1f2123',
    toolboxBackgroundColour: '#27292c',
    toolboxForegroundColour: '#eeeff0',
    flyoutBackgroundColour: '#34373b',
    flyoutForegroundColour: '#eeeff0',
    flyoutOpacity: 1,
    scrollbarColour: '#54585e',
    scrollbarOpacity: 0.9,
    insertionMarkerColour: '#93c0ff',
    insertionMarkerOpacity: 0.4,
    cursorColour: '#93c0ff',
  },
  fontStyle: { family: "'IBM Plex Sans', 'Segoe UI', sans-serif", weight: '600', size: 12 },
});
/** Same rule as the page CSS: data-theme on <html> wins, otherwise the computer's setting. */
const pageIsDark = () => {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' || (t !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
};

export function mountBlocks(host: HTMLElement, onEdit: () => void) {
  const wsHost = h('div', { id: 'sb-ws' });
  host.append(wsHost);

  const ws = Blockly.inject(wsHost, {
    toolbox: TOOLBOX,
    theme: pageIsDark() ? darkTheme : lightTheme,
    renderer: 'zelos',
    trashcan: false,
    sounds: false,
    zoom: { controls: false, wheel: true, startScale: 0.62, minScale: 0.3, maxScale: 1.6 },
    move: { scrollbars: true, drag: true, wheel: false },
    grid: { spacing: 28, length: 2, colour: '#8d919855', snap: false },
  });
  const applyTheme = () => {
    const want = pageIsDark() ? darkTheme : lightTheme;
    if (ws.getTheme() !== want) ws.setTheme(want);
  };
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  const load = (state: object) => {
    ws.clear();
    Blockly.serialization.workspaces.load(state, ws);
    ws.cleanUp(); // stack the top blocks so none overlap
  };
  try {
    const saved = kv.get<object | null>(KEY_BLOCKS, null);
    load(saved ?? EXAMPLES[0]!.make());
  } catch {
    load(EXAMPLES[0]!.make());
  }
  let saveTimer = 0;
  ws.addChangeListener((e) => {
    if (e.isUiEvent) return;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      kv.set(KEY_BLOCKS, Blockly.serialization.workspaces.save(ws));
      onEdit();
    }, 300);
  });
  /** Point at the block that made a line of code. */
  const show = (id: string | null | undefined) => {
    const b = id ? ws.getBlockById(id) : null;
    if (!b) return;
    Blockly.common.setSelected(b);
    ws.centerOnBlock(b.id);
  };
  const resize = () => Blockly.svgResize(ws);
  new ResizeObserver(resize).observe(wsHost);
  return { resize, workspace: ws, code: () => codeFrom(ws), load, show };
}
