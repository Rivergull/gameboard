import { evaluate, FormulaError, parseCached, type ErrorCode } from './formula.ts';
import type { ValueCard, ValueFormat, Workspace } from './types.ts';

export interface ValueResult {
  cardId: string;
  boardId: string;
  value: number | null;
  error?: { code: ErrorCode; message: string };
  empty?: boolean;
  /** Formatted for people, e.g. "12 LP/s" or "#REF!". */
  display: string;
  /** Value Box ids this one reads (formula references plus INPUTS when used). */
  upstream: string[];
  /** Value Box ids linked in by a user-drawn arrow, whether or not the formula uses them. */
  inputs: string[];
}
export type Results = Map<string, ValueResult>;

export function formatNumber(v: number, decimals?: number): string {
  if (decimals !== undefined) return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  if (v !== 0 && (Math.abs(v) < 0.0001 || Math.abs(v) >= 1e15)) return String(Number(v.toPrecision(4)));
  return v.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

export function formatValue(v: number, f?: ValueFormat): string {
  const body = f?.percent ? `${formatNumber(v * 100, f.decimals)}%` : formatNumber(v, f?.decimals);
  const suffix = f?.suffix ?? '';
  // Units read better with a gap ("65 DMG"); one-character marks do not ("1.3x").
  return `${f?.prefix ?? ''}${body}${/^\p{L}{2}/u.test(suffix) ? ' ' : ''}${suffix}`;
}

export interface NameIndex {
  /** Resolve a (possibly board-qualified) name as seen from a board. */
  resolve(boardId: string, name: string): ValueCard | undefined;
  boardOf: Map<string, string>;
}

export function indexNames(ws: Workspace): NameIndex {
  const byBoard = new Map<string, Map<string, ValueCard>>();
  const bySlug = new Map<string, Map<string, ValueCard>>();
  const boardOf = new Map<string, string>();
  for (const b of Object.values(ws.boards)) {
    const m = new Map<string, ValueCard>();
    for (const c of Object.values(b.cards)) {
      if (c.type !== 'value') continue;
      if (!m.has(c.key)) m.set(c.key, c);
      boardOf.set(c.id, b.id);
    }
    byBoard.set(b.id, m);
    if (!bySlug.has(b.slug)) bySlug.set(b.slug, m);
  }
  return {
    boardOf,
    resolve(boardId, name) {
      const dot = name.indexOf('.');
      return dot < 0 ? byBoard.get(boardId)?.get(name) : bySlug.get(name.slice(0, dot))?.get(name.slice(dot + 1));
    },
  };
}

/** Value Boxes arrow-linked into each box on the same board, in link order. Auto links are excluded by design. */
export function linkedInputs(ws: Workspace): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const b of Object.values(ws.boards)) {
    for (const k of Object.values(b.connectors)) {
      if (k.auto || !('cardId' in k.from) || !('cardId' in k.to) || k.from.cardId === k.to.cardId) continue;
      if (b.cards[k.from.cardId]?.type !== 'value' || b.cards[k.to.cardId]?.type !== 'value') continue;
      const list = out.get(k.to.cardId) ?? [];
      if (!list.includes(k.from.cardId)) list.push(k.from.cardId);
      out.set(k.to.cardId, list);
    }
  }
  return out;
}

export type Overrides = Record<string, number | string>;

/**
 * Evaluate every Value Box in dependency order (Kahn's algorithm, no recursion across cells, so chain
 * length is unlimited). Whatever cannot be ordered sits on, or downstream of, a cycle.
 * Overrides are keyed by card id, "board_slug.key", or bare key (applies to every board with that key).
 */
export function computeWorkspace(ws: Workspace, overrides: Overrides = {}): Results {
  const names = indexNames(ws);
  const inputs = linkedInputs(ws);
  const cells = new Map<string, { card: ValueCard; boardId: string; expr: string; deps: string[] }>();
  const dependents = new Map<string, string[]>();
  const waiting = new Map<string, number>();

  for (const b of Object.values(ws.boards)) for (const card of Object.values(b.cards)) {
    if (card.type !== 'value') continue;
    const o = overrides[card.id] ?? overrides[`${b.slug}.${card.key}`] ?? overrides[card.key];
    cells.set(card.id, { card, boardId: b.id, expr: o === undefined ? card.expr : String(o), deps: [] });
  }
  for (const [id, cell] of cells) {
    const p = parseCached(cell.expr);
    const deps = new Set<string>();
    if ('ast' in p) {
      for (const r of p.refs) { const c = names.resolve(cell.boardId, r); if (c) deps.add(c.id); }
      if (p.usesInputs) for (const i of inputs.get(id) ?? []) deps.add(i);
    }
    cell.deps = [...deps];
    waiting.set(id, deps.size);
    for (const d of deps) { const l = dependents.get(d); if (l) l.push(id); else dependents.set(d, [id]); }
  }

  const results: Results = new Map();
  const label = (id: string) => cells.get(id)!.card.label || cells.get(id)!.card.key;
  const finish = (id: string, r: Pick<ValueResult, 'value' | 'error' | 'empty'>) => {
    const { card, boardId, deps } = cells.get(id)!;
    results.set(id, {
      cardId: id, boardId, ...r, upstream: deps, inputs: inputs.get(id) ?? [],
      display: r.error ? r.error.code : r.empty ? '' : formatValue(r.value!, card.format),
    });
  };
  const read = (id: string) => {
    const r = results.get(id)!;
    if (r.error) {
      const msg = r.error.message.startsWith('From ') ? r.error.message : `From ${label(id)}: ${r.error.message}`;
      throw new FormulaError(r.error.code, msg);
    }
    return r.value!;
  };

  const queue = [...cells.keys()].filter((id) => waiting.get(id) === 0);
  for (let q = 0; q < queue.length; q++) {
    const id = queue[q]!;
    const { expr, boardId } = cells.get(id)!;
    if (!expr.trim()) finish(id, { value: 0, empty: true });
    else {
      try {
        const p = parseCached(expr);
        if ('error' in p) throw p.error;
        finish(id, {
          value: evaluate(p.ast, {
            ref(name) {
              const c = names.resolve(boardId, name);
              if (!c) throw new FormulaError('#REF!', `No Value Box with the key "${name}"${name.includes('.') ? '' : ' on this board'}`);
              return read(c.id);
            },
            inputs: () => (inputs.get(id) ?? []).map(read),
          }),
        });
      } catch (e) {
        const err = e instanceof FormulaError ? e : new FormulaError('#ERR', String(e));
        finish(id, { value: null, error: { code: err.code, message: err.message } });
      }
    }
    for (const d of dependents.get(id) ?? []) {
      const left = waiting.get(d)! - 1;
      waiting.set(d, left);
      if (left === 0) queue.push(d);
    }
  }

  for (const id of cells.keys()) {
    if (results.has(id)) continue;
    // Walk unresolved inputs until a box repeats: that stretch is the loop, which we name in the message.
    const path: string[] = [];
    let cur = id;
    while (!path.includes(cur)) { path.push(cur); cur = cells.get(cur)!.deps.find((d) => waiting.get(d)! > 0)!; }
    const loop = path.slice(path.indexOf(cur)).reverse();
    const shown = loop.length > 6 ? [...loop.slice(0, 5).map(label), '…'] : loop.map(label);
    finish(id, { value: null, error: { code: '#CYCLE!', message: `Circular reference: ${[...shown, shown[0]].join(' → ')}` } });
  }
  return results;
}

/** All boxes reachable upstream / downstream of one box. */
export function lineage(results: Results, id: string): { up: Set<string>; down: Set<string> } {
  const down = new Map<string, string[]>();
  for (const r of results.values()) for (const u of r.upstream) down.set(u, [...(down.get(u) ?? []), r.cardId]);
  const reach = (next: (x: string) => string[]) => {
    const seen = new Set<string>();
    const stack = [...next(id)];
    while (stack.length) { const x = stack.pop()!; if (x !== id && !seen.has(x)) { seen.add(x); stack.push(...next(x)); } }
    return seen;
  };
  return { up: reach((x) => results.get(x)?.upstream ?? []), down: reach((x) => down.get(x) ?? []) };
}

export interface Lookup { card: ValueCard; result: ValueResult }
export function lookupValue(ws: Workspace, results: Results, boardId: string, name: string, names = indexNames(ws)): Lookup | null {
  const card = names.resolve(boardId, name.toLowerCase());
  const result = card && results.get(card.id);
  return card && result ? { card, result } : null;
}
