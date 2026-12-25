import { layerOfCard, putConnector, readFlow, startScreen, type Board, type Flow } from '@gameboard/shared';
import { formulaHooks } from './canvas/interact.ts';
import { board, get, mutate, set, toast } from './store.ts';
import { hideTip } from './values.ts';

let seen: { b: Board; flow: Flow } | null = null;
/** Links between screens on a board, worked out once per version of it. */
export function flowOf(b: Board): Flow {
  if (seen?.b !== b) seen = { b, flow: readFlow(b) };
  return seen.flow;
}

/** Try the mockup out, from the selected screen, the screen the selection is on, or the first one. */
export function startPlay(): void {
  const b = board();
  if (!b) return;
  const flow = flowOf(b), picked = get().sel.map((id) => b.cards[id]).find(Boolean);
  const from = (picked && layerOfCard(b, flow.popups, picked)) ?? startScreen(b, flow);
  if (!from) return toast('Add a screen first: press F, or Frame in the toolbar.');
  formulaHooks.commit?.();
  (document.activeElement as HTMLElement | null)?.blur();
  hideTip();
  set({ play: from.id, sel: [], selConn: null, editing: null, valueEdit: null, connectMode: false, menu: null, picking: false });
}

/** What clicking a card does in play mode: open a frame, go back, or nothing. Replaces what it did before. */
export function setClick(id: string, to: string | 'back' | null): void {
  const here = get().boardId, old = flowOf(board());
  mutate(to === null ? 'Removed click action' : 'Set click action', (d) => {
    const b = d.boards[here]!, c = b.cards[id]!;
    for (const l of [old.links.get(id), ...old.extra.filter((x) => x.from === id)]) if (l) delete b.connectors[l.connector];
    if (c.type === 'ui') { if (to === 'back') c.back = true; else delete c.back; }
    if (to && to !== 'back') putConnector(d, here, { from: { cardId: id }, to: { cardId: to }, arrowEnd: true });
  });
}
/** Override whether a link replaces the screen or opens over it. */
export function setOpens(connector: string, opens: 'screen' | 'popup'): void {
  const here = get().boardId;
  mutate(opens === 'popup' ? 'Opens as popup' : 'Opens as screen', (d) => { const k = d.boards[here]!.connectors[connector]; if (k) k.opens = opens; });
}
