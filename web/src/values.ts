import { indexNames, lookupValue, type Lookup, type NameIndex, type Workspace } from '@gameboard/shared';
import { get, setLive } from './store.ts';

const cache = new WeakMap<Workspace, NameIndex>();
export const namesOf = (ws: Workspace) => {
  let n = cache.get(ws);
  if (!n) cache.set(ws, (n = indexNames(ws)));
  return n;
};
export const findValue = (boardId: string, name: string): Lookup | null => {
  const s = get();
  return lookupValue(s.ws, s.results, boardId, name, namesOf(s.ws));
};

/** Hover card shared by Value Boxes and inline {{values}}. */
export function showValueTip(el: Element, l: Lookup | null, name: string): void {
  const r = el.getBoundingClientRect();
  const at = { x: r.left + r.width / 2, y: r.bottom + 8 };
  if (!l) return setLive({ tip: { ...at, title: '#REF!', body: `No Value Box called “${name}”.`, error: true } });
  const { card, result } = l;
  const formula = card.expr.trimStart().startsWith('=');
  if (result.error) return setLive({ tip: { ...at, title: card.expr || result.error.code, body: result.error.message, error: true } });
  setLive({ tip: { ...at, title: formula ? card.expr : `${card.label} = ${card.expr || 'empty'}`, body: formula ? `${card.label} = ${result.display}` : undefined } });
}
export const hideTip = () => setLive({ tip: null });
