/**
 * Which engine does the solid maths in SANDBOX: OpenCascade. Takes the place of src/shapes/engine.ts in
 * the SANDBOX build (see scripts/build-sandbox.mjs), so the shared editor and exporter use it unchanged.
 * OpenCascade loads in the background; if it cannot start, three-bvh-csg in geometry.ts does the grouping.
 *
 * Its WebAssembly is 7 MB even when compressed, so it sits in its own file, sandbox-occ.js, next to the
 * page. That file only sets globalThis.__OCC_WASM (gzip, base64), so it also loads from file://.
 */
import { setGroupBaker } from '../../shapes/geometry';
import { bakeGroupOcc, initOccEngine } from './csg-occ';

export type EngineState = 'loading' | 'ready' | 'failed';
let state: EngineState = 'loading';
let started: Promise<EngineState> | null = null;

async function wasmBytes(): Promise<Uint8Array> {
  const g = globalThis as { __OCC_WASM?: string };
  if (!g.__OCC_WASM) {
    await new Promise<void>((ok, no) => {
      const s = document.createElement('script');
      s.src = 'sandbox-occ.js';
      s.onload = () => ok();
      s.onerror = () => no(new Error('sandbox-occ.js is missing'));
      document.head.append(s);
    });
  }
  const text = atob(g.__OCC_WASM ?? '');
  g.__OCC_WASM = undefined; // let the browser free it
  const zipped = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) zipped[i] = text.charCodeAt(i);
  const stream = new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Start loading OpenCascade (once). Resolves to 'ready' or 'failed'; never rejects. */
export function startShapeEngine(): Promise<EngineState> {
  started ??= initOccEngine(wasmBytes).then(
    () => {
      setGroupBaker(bakeGroupOcc);
      return (state = 'ready');
    },
    (err) => {
      console.warn('OpenCascade could not load, so three-bvh-csg does the grouping instead.', err);
      setGroupBaker(null);
      return (state = 'failed');
    },
  );
  return started;
}
export const shapeEngineState = (): EngineState => state;
/** True when the exact-solid engine is running (named for the engine it replaces). */
export const manifoldInUse = (): boolean => state === 'ready';
export async function shapeEngineSettled(onWait?: () => void): Promise<EngineState> {
  if (state !== 'loading') return state;
  onWait?.();
  return startShapeEngine();
}
