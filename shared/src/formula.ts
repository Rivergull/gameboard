/**
 * Excel-style formula language: tokenizer, recursive-descent parser, evaluator.
 * No eval / new Function anywhere. Precedence, loosest to tightest:
 *   comparison  <  + -  <  * /  <  ^ (left-associative, as in Excel)  <  unary + -  <  postfix %
 */
export type ErrorCode = '#REF!' | '#CYCLE!' | '#ERR';

export class FormulaError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type Node =
  | { t: 'num'; v: number }
  | { t: 'ref'; name: string }
  | { t: 'inputs' }
  | { t: 'un'; op: '-' | '+'; a: Node }
  | { t: 'pct'; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'call'; fn: string; args: Node[] };

interface Tok { t: 'num' | 'id' | 'op' | 'end'; s: string; at: number }

const ID = /[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)?/uy;
const NUM = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const OP = /<=|>=|==|!=|<>|[-+*/^%(),<>=]/y;

export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i]!)) { i++; continue; }
    let matched = false;
    for (const [t, re] of [['num', NUM], ['id', ID], ['op', OP]] as const) {
      re.lastIndex = i;
      const m = re.exec(src);
      if (m) {
        out.push({ t, s: m[0], at: i });
        i += m[0].length;
        matched = true;
        break;
      }
    }
    if (!matched) throw new FormulaError('#ERR', `Unexpected character "${String.fromCodePoint(src.codePointAt(i)!)}"`);
  }
  out.push({ t: 'end', s: '', at: src.length });
  return out;
}

/** name -> [min args, max args] */
export const FUNCTIONS: Record<string, [number, number]> = {
  SUM: [1, Infinity], PRODUCT: [1, Infinity], AVG: [1, Infinity], AVERAGE: [1, Infinity], MIN: [1, Infinity], MAX: [1, Infinity],
  ROUND: [1, 2], FLOOR: [1, 2], CEIL: [1, 2], ABS: [1, 1], SQRT: [1, 1], POW: [2, 2], CLAMP: [3, 3], IF: [2, 3],
};
const AGGREGATES = new Set(['SUM', 'PRODUCT', 'AVG', 'AVERAGE', 'MIN', 'MAX']);
const MAX_DEPTH = 120;

export function parse(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  let depth = 0;
  const peek = () => toks[p]!;
  const isOp = (...ops: string[]) => peek().t === 'op' && ops.includes(peek().s);
  const expect = (s: string) => {
    if (!isOp(s)) throw new FormulaError('#ERR', peek().t === 'end' ? `Missing "${s}"` : `Expected "${s}" but found "${peek().s}"`);
    p++;
  };
  const binary = (next: () => Node, ...ops: string[]) => () => {
    let a = next();
    while (isOp(...ops)) {
      const op = toks[p++]!.s;
      a = { t: 'bin', op: op === '=' ? '==' : op === '<>' ? '!=' : op, a, b: next() };
    }
    return a;
  };

  const primary = (): Node => {
    const tok = toks[p++]!;
    if (tok.t === 'num') return { t: 'num', v: Number(tok.s) };
    if (tok.t === 'id') {
      if (isOp('(')) {
        const fn = tok.s.toUpperCase();
        const arity = FUNCTIONS[fn];
        if (!arity) throw new FormulaError('#ERR', `Unknown function ${tok.s}()`);
        p++;
        const args: Node[] = [];
        if (!isOp(')')) do { args.push(expr()); } while (isOp(',') && ++p);
        expect(')');
        if (args.length < arity[0] || args.length > arity[1]) {
          const want = arity[0] === arity[1] ? `${arity[0]}` : arity[1] === Infinity ? `at least ${arity[0]}` : `${arity[0]} to ${arity[1]}`;
          throw new FormulaError('#ERR', `${fn} needs ${want} argument${want === '1' || want.endsWith('least 1') ? '' : 's'}, got ${args.length}`);
        }
        return { t: 'call', fn, args };
      }
      return tok.s.toUpperCase() === 'INPUTS' ? { t: 'inputs' } : { t: 'ref', name: tok.s.toLowerCase() };
    }
    if (tok.s === '(') {
      const e = expr();
      expect(')');
      return e;
    }
    throw new FormulaError('#ERR', tok.t === 'end' ? 'Formula is incomplete' : `Unexpected "${tok.s}"`);
  };
  const postfix = (): Node => {
    let a = primary();
    while (isOp('%')) { p++; a = { t: 'pct', a }; }
    return a;
  };
  const unary = (): Node => {
    if (++depth > MAX_DEPTH) throw new FormulaError('#ERR', 'Formula is nested too deeply');
    try {
      if (isOp('-', '+')) return { t: 'un', op: toks[p++]!.s as '-' | '+', a: unary() };
      return postfix();
    } finally { depth--; }
  };
  const power = binary(unary, '^');
  const term = binary(power, '*', '/');
  const sum = binary(term, '+', '-');
  const expr = binary(sum, '<', '<=', '>', '>=', '==', '!=', '=', '<>');

  if (peek().t === 'end') throw new FormulaError('#ERR', 'Formula is empty');
  const ast = expr();
  if (peek().t !== 'end') {
    const hint = toks[p - 1]!.s === '%' ? ' ("%" means percent here, not remainder)' : ', is an operator missing?';
    throw new FormulaError('#ERR', `Unexpected "${peek().s}"${hint}`);
  }
  return ast;
}

export interface EvalContext {
  ref(name: string): number;
  inputs(): number[];
}

/** Excel-style rounding: halves go away from zero, without binary artefacts (1.005 -> 1.01). */
export function roundTo(v: number, digits = 0): number {
  const d = Math.trunc(digits);
  const shift = (n: number, e: number) => {
    const [m, x = '0'] = String(n).split('e');
    return Number(`${m}e${Number(x) + e}`);
  };
  const r = Math.sign(v) * shift(Math.round(shift(Math.abs(v), d)), -d);
  return Number.isFinite(r) ? r + 0 : v;
}

/** Strip floating point dust so 0.1+0.2 behaves as 0.3 when flooring to a step. */
const clean = (v: number) => Number(v.toPrecision(14));

export function evaluate(n: Node, ctx: EvalContext): number {
  const ev = (x: Node): number => {
    const v = raw(x);
    if (!Number.isFinite(v)) throw new FormulaError('#ERR', 'Result is not a finite number');
    return v;
  };
  const list = (args: Node[]) => args.flatMap((a) => (a.t === 'inputs' ? ctx.inputs() : [ev(a)]));
  const raw = (x: Node): number => {
    switch (x.t) {
      case 'num': return x.v;
      case 'ref': return ctx.ref(x.name);
      case 'inputs': {
        const v = ctx.inputs();
        if (v.length === 1) return v[0]!;
        throw new FormulaError('#ERR', v.length ? 'INPUTS is a list here. Wrap it, for example SUM(INPUTS)' : 'No Value Boxes are linked into this one');
      }
      case 'un': return x.op === '-' ? -ev(x.a) : ev(x.a);
      case 'pct': return ev(x.a) / 100;
      case 'bin': {
        const a = ev(x.a), b = ev(x.b);
        switch (x.op) {
          case '+': return a + b;
          case '-': return a - b;
          case '*': return a * b;
          case '/':
            if (b === 0) throw new FormulaError('#ERR', 'Division by zero');
            return a / b;
          case '^': return a ** b;
          case '<': return +(a < b);
          case '<=': return +(a <= b);
          case '>': return +(a > b);
          case '>=': return +(a >= b);
          case '==': return +(a === b || Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b)));
          default: return +!(a === b || Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b)));
        }
      }
      case 'call': {
        if (x.fn === 'IF') return ev(x.args[0]!) !== 0 ? ev(x.args[1]!) : x.args[2] ? ev(x.args[2]) : 0;
        if (AGGREGATES.has(x.fn)) {
          const v = list(x.args);
          if (!v.length) {
            if (x.fn === 'SUM') return 0;
            throw new FormulaError('#ERR', `${x.fn}(INPUTS) has nothing to work with. Draw an arrow from a Value Box into this one`);
          }
          switch (x.fn) {
            case 'SUM': return v.reduce((a, b) => a + b, 0);
            case 'PRODUCT': return v.reduce((a, b) => a * b, 1);
            case 'MIN': return v.reduce((a, b) => Math.min(a, b));
            case 'MAX': return v.reduce((a, b) => Math.max(a, b));
            default: return v.reduce((a, b) => a + b, 0) / v.length;
          }
        }
        const a = x.args.map(ev);
        switch (x.fn) {
          case 'ROUND': return roundTo(a[0]!, a[1] ?? 0);
          case 'FLOOR':
          case 'CEIL': {
            const step = a[1] ?? 1;
            if (step <= 0) throw new FormulaError('#ERR', `${x.fn} step must be greater than 0`);
            const q = clean(a[0]! / step);
            return clean((x.fn === 'FLOOR' ? Math.floor(q) : Math.ceil(q)) * step);
          }
          case 'ABS': return Math.abs(a[0]!);
          case 'SQRT':
            if (a[0]! < 0) throw new FormulaError('#ERR', 'SQRT of a negative number');
            return Math.sqrt(a[0]!);
          case 'POW': return a[0]! ** a[1]!;
          default:
            if (a[1]! > a[2]!) throw new FormulaError('#ERR', 'CLAMP min is larger than max');
            return Math.min(Math.max(a[0]!, a[1]!), a[2]!);
        }
      }
    }
  };
  return ev(n);
}

export function walk(n: Node, visit: (n: Node) => void): void {
  visit(n);
  if (n.t === 'un' || n.t === 'pct') walk(n.a, visit);
  else if (n.t === 'bin') { walk(n.a, visit); walk(n.b, visit); }
  else if (n.t === 'call') n.args.forEach((a) => walk(a, visit));
}

export const isFormula = (expr: string) => expr.trimStart().startsWith('=');

/** Raw cell input: "50", "-10", "1,000", "1.5e3", "20%". */
export function parseRaw(input: string): number {
  const s = input.trim();
  const m = /^([+-]?)((?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d*)?(?:[eE][+-]?\d+)?)\s*(%?)$/.exec(s);
  if (!m || !/\d/.test(m[2]!)) {
    if (/^[+-]?\d+,\d+%?$/.test(s)) throw new FormulaError('#ERR', 'Use a dot for decimals, for example 1.5');
    throw new FormulaError('#ERR', `"${s}" is not a number. Start with = to write a formula`);
  }
  const v = Number(m[1] + m[2]!.replace(/,/g, ''));
  if (!Number.isFinite(v)) throw new FormulaError('#ERR', 'Number is out of range');
  return m[3] ? v / 100 : v;
}

type Parsed = { ast: Node; refs: string[]; usesInputs: boolean } | { error: FormulaError };
const cache = new Map<string, Parsed>();

export function parseCached(expr: string): Parsed {
  let hit = cache.get(expr);
  if (!hit) {
    try {
      const ast = isFormula(expr) ? parse(expr.trimStart().slice(1)) : ({ t: 'num', v: parseRaw(expr) } as Node);
      const refs = new Set<string>();
      let usesInputs = false;
      walk(ast, (n) => { if (n.t === 'ref') refs.add(n.name); else if (n.t === 'inputs') usesInputs = true; });
      hit = { ast, refs: [...refs], usesInputs };
    } catch (e) {
      hit = { error: e instanceof FormulaError ? e : new FormulaError('#ERR', String(e)) };
    }
    if (cache.size > 5000) cache.clear();
    cache.set(expr, hit);
  }
  return hit;
}

/** Rename references inside a formula, leaving everything else byte-for-byte as typed. */
export function rewriteExprRefs(expr: string, rename: (name: string) => string): string {
  if (!isFormula(expr)) return expr;
  const lead = expr.indexOf('=') + 1;
  const body = expr.slice(lead);
  let toks: Tok[];
  try { toks = tokenize(body); } catch { return expr; }
  let out = '', last = 0;
  toks.forEach((t, i) => {
    if (t.t !== 'id' || toks[i + 1]?.s === '(' || t.s.toUpperCase() === 'INPUTS') return;
    const next = rename(t.s.toLowerCase());
    if (next !== t.s.toLowerCase()) { out += body.slice(last, t.at) + next; last = t.at + t.s.length; }
  });
  return expr.slice(0, lead) + out + body.slice(last);
}

export const PLACEHOLDER = /\{\{\s*([\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)?)\s*\}\}/gu;
export const rewriteTextRefs = (text: string, rename: (name: string) => string) =>
  text.replace(PLACEHOLDER, (whole, name: string) => {
    const next = rename(name.toLowerCase());
    return next === name.toLowerCase() ? whole : `{{${next}}}`;
  });
