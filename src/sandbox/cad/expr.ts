/** Sizes can be typed as sums: `20`, `width / 2 + 3`, `2 cm`, `1.5 in`. Plain maths only, never run as code. */
export type Num = number | string;
export type Vars = Record<string, number>;
const UNITS: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, deg: 1 };
const FUNCS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt, abs: Math.abs, round: Math.round,
  sin: (x) => Math.sin((x * Math.PI) / 180), cos: (x) => Math.cos((x * Math.PI) / 180), tan: (x) => Math.tan((x * Math.PI) / 180),
};
export const RESERVED = [...Object.keys(UNITS), ...Object.keys(FUNCS), 'pi'];

/** Throws an Error with a friendly message when the text is not a sum. */
export function num(x: Num, vars: Vars = {}): number {
  if (typeof x === 'number') return x;
  const toks = x.match(/\d*\.?\d+(?:e[+-]?\d+)?|[\p{L}_][\p{L}\d_]*|[-+*/^()]|\S/giu) ?? [];
  let i = 0;
  const bad = (m = `“${x}” is not a size. Try 20, or 40 / 2 + 3.`) => new Error(m);
  const sum = (): number => {
    let v = product();
    while (toks[i] === '+' || toks[i] === '-') v = toks[i++] === '+' ? v + product() : v - product();
    return v;
  };
  const product = (): number => {
    let v = power();
    while (toks[i] === '*' || toks[i] === '/') v = toks[i++] === '*' ? v * power() : v / power();
    return v;
  };
  const power = (): number => {
    if (toks[i] === '-') return i++, -power();
    const v = atom();
    return toks[i] === '^' ? (i++, v ** power()) : v;
  };
  const atom = (): number => {
    const t = toks[i++];
    if (t === undefined) throw bad();
    if (t === '(') {
      const v = sum();
      if (toks[i++] !== ')') throw bad(`“${x}” is missing a closing bracket.`);
      return v;
    }
    if (/^[\d.]/.test(t)) {
      const u = toks[i];
      if (u && Object.hasOwn(UNITS, u) && !Object.hasOwn(vars, u)) return i++, Number(t) * UNITS[u]!;
      return Number(t);
    }
    if (Object.hasOwn(vars, t)) return vars[t]!;
    if (t === 'pi') return Math.PI;
    if (Object.hasOwn(FUNCS, t) && toks[i] === '(') return FUNCS[t]!(atom());
    if (/^[\p{L}_]/u.test(t)) throw bad(`There is no variable called “${t}”.`);
    throw bad();
  };
  const v = sum();
  if (i < toks.length || !Number.isFinite(v)) throw bad();
  return v;
}
