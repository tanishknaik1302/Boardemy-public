# SANDBOX

A 3D workspace in two parts: **Create**, where you design things, and **Simulation**, where you put them on a floor with real physics and see what happens.

## Build and run

```bash
npm run build:sandbox
```

This writes two files, to both `dist/` and `public/`. They must stay side by side:

- `sandbox.html` (`sandbox.artifact.html` in `dist/`): the app
- `sandbox-occ.js`: OpenCascade, the solid-shape engine (9.7 MB, compressed). Without it the app still works, with a simpler fallback and no rounded edges or STEP files

Open it at <http://localhost:3100/sandbox.html> (`npm run dev`) or straight from disk.

## Create

- **Shapes**: BOARDEMY's 3D editor, plus **Round** (rounded edges), **Assemble** (a machine whose wheels turn) and **STEP file** (exact CAD export).
- **CAD**: build parts from sketches and features, then assemble them (see below).
- **Blocks**: Blockly blocks for shapes, patterns, loops, logic and functions, and orange blocks that run in Simulation. **Show as code** turns them into typed code.
- **Code**: the same commands typed, such as `add("box", 20, 20, 20)`, `wheel(24, 8, 26, 24)` and `whenSimulates(() => { drive(2); })`. The list under the editor explains each one. Programs run in a small interpreter, never `eval`.

## CAD

It works the way Onshape does. Every step stays in a list: double-click one to change it, and everything after it is rebuilt.

- **Sketch** on a plane or a flat face: line, rectangle, circle, arc, polygon, slot, point, trim. Dimensions and rules (level, parallel, equal, tangent and so on) hold the drawing in shape while you drag it.
- **Features**: extrude, revolve, sweep, loft, hole, fillet, chamfer, shell, linear and circular pattern, mirror, combine, plane. Each adds, cuts, keeps the overlap or makes a new part.
- **Variables**: type `wall * 2` in any size box. Change `wall` once and the part follows.
- **Assembly**: copy parts and join them with fastened, revolute, slider, cylindrical or ball mates. Drag a part to see it move. Mates can have limits and a motor, and they work the same in Simulation.

Limits: features cannot be dragged into another order. When mates form a closed loop, as in the piston, the loop is closed without looking at limits.

## Simulation

There are two areas, **Open space** and **Racetrack**. Each has its own things and conditions, and starts empty. **Bring back last time** returns what was there.

- **Place** saved projects, examples, props or a ready-made experiment. Drag to move them.
- **Environments**: lab, mountain, moon, water, ice, desert, mars, space. Each one sets the conditions. The ground is drawn from the conditions themselves, so choosing Moon gravity by hand gives Moon ground too. Craters and dunes are only a picture: the floor stays flat.
- **Size**: the walls are the edge of the space, and nothing is shown past them. Set the width, depth and wall height, or the length and shape of the track. Nothing gets out, however high it flies.
- **Conditions**: floor (friction, bounce, slope), gravity, air, water and wind, each folded away until you open it.
- **Each thing**: material (sets weight, grip and bounce), position, fixed or free.
- **Push** with a force in newtons at a chosen height. The app says beforehand whether it will stay, slide or tip.
- **Drive** anything with wheels: W A S D, B brakes. Drag things about while it plays.

What the physics leaves out: parts are rigid (nothing bends or breaks), one friction number covers still and sliding, water floats and drags things but has no waves or currents, and material values are typical ones.

## Files

```
src/sandbox/main.ts        page shell, Create workspace, Round and STEP
src/sandbox/blocks.ts      Blockly blocks, example programs, blocks → code
src/sandbox/program.ts     the commands, their interpreter and the command list
src/sandbox/codepad.ts     the code editor
src/sandbox/cad/model.ts   what a CAD design is made of; expr.ts reads sizes and variables
src/sandbox/cad/sketch.ts  the sketch solver
src/sandbox/cad/kernel.ts  features → OpenCascade solids
src/sandbox/cad/assembly.ts  mates, and CAD parts → shapes for the rest of the app
src/sandbox/cad/studio.ts  the CAD screen (view.ts, sketcher.ts, fields.ts and icons.ts are its pieces)
src/sandbox/cad/samples.ts bracket, cart and piston
src/sandbox/sim/physics.ts the physics, with no page code
src/sandbox/sim/space.ts   the Simulation screen
src/sandbox/sim/places.ts  the two areas and the environments
src/sandbox/sim/terrain.ts what the ground looks like in each kind of place
src/sandbox/sim/track.ts   tracks and barriers
src/sandbox/sim/scenes.ts  props and experiments
src/sandbox/occ/           OpenCascade: solids, rounding, STEP, loading
src/sandbox/tutorials.ts   the sandbox-only tutorials
src/sandbox/template.html  the page's CSS (greys, light and dark)
scripts/build-sandbox.mjs  the build; swaps BOARDEMY's Manifold engine for OpenCascade here
```

## Libraries

three.js (3D drawing), OpenCascade through replicad-opencascadejs (solid shapes; LGPL-2.1, kept in its own file), Rapier (physics), Blockly, CodeMirror (code editor), acorn (reads the typed code), three-bvh-csg (fallback).
