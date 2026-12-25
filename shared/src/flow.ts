import type { Results } from './compute.ts';
import { framesOf, isPlaced, paintOrder } from './layout.ts';
import type { Board, Card, Connector, FrameCard, Workspace } from './types.ts';
import { uiState } from './ui.ts';

/** What happens when an element is clicked in play mode. */
export interface FlowLink {
  /** The element (or whole frame) that is clicked. */
  from: string;
  /** The screen or popup it opens. */
  to: string;
  as: 'screen' | 'popup';
  connector: string;
}
export interface Flow {
  /** Frames drawn on a screen that a link opens. They stay hidden until then. */
  popups: Set<string>;
  /** First link per element. */
  links: Map<string, FlowLink>;
  /** Links that never fire because their element already has one. */
  extra: FlowLink[];
}
/** The screen being shown and the popups open over it, lowest first. */
export interface FlowState { screen: string; popups: string[] }

const frame = (b: Board, id: string | undefined): FrameCard | undefined => { const c = id ? b.cards[id] : undefined; return c?.type === 'frame' ? c : undefined; };
/** Frames around a card, innermost first, counting the frame its column stands in. */
const around = (b: Board, c: Card): FrameCard[] => { const col = c.columnId ? b.cards[c.columnId] : undefined; return framesOf(b, col ?? c); };
/** The separate frame on the board that a frame is drawn on, or the frame itself. */
export const rootFrame = (b: Board, f: FrameCard): FrameCard => framesOf(b, f).at(-1) ?? f;
/** Which screen or popup a card appears on. Frames that nothing opens are just part of the screen they are on. */
export function layerOfCard(b: Board, popups: Set<string>, c: Card): FrameCard | undefined {
  const all = c.type === 'frame' ? [c, ...around(b, c)] : around(b, c);
  return all.find((f) => popups.has(f.id) || !f.frameId);
}
const visible = (b: Board, c: Card): boolean => { const col = c.columnId ? b.cards[c.columnId] : undefined; return isPlaced(b, col ?? c) && !c.unsorted && !(col?.type === 'column' && col.collapsed); };

/** A popup covers less than half of the screen it opens over; anything larger replaces it. */
const fitsOver = (f: FrameCard, screen: FrameCard) => f.w <= screen.w && f.h <= screen.h && f.w * f.h < (screen.w * screen.h) / 2;

export function readFlow(b: Board): Flow {
  const popups = new Set<string>(), found: { k: Connector; from: Card; to: Card }[] = [];
  for (const k of Object.values(b.connectors)) {
    if (k.auto || !('cardId' in k.from) || !('cardId' in k.to)) continue;
    // A link follows its arrow, so one with only a start arrow runs backwards.
    const flip = !!k.arrowStart && !k.arrowEnd, from = b.cards[flip ? k.to.cardId : k.from.cardId], to = b.cards[flip ? k.from.cardId : k.to.cardId];
    if (!from || !to || !visible(b, from) || !visible(b, to) || !(from.type === 'frame' || around(b, from).length)) continue;
    found.push({ k, from, to });
    if (to.type === 'frame' && to.frameId && from.id !== to.id && !around(b, from).includes(to)) popups.add(to.id);
  }
  const links = new Map<string, FlowLink>(), extra: FlowLink[] = [];
  for (const { k, from, to } of found) {
    const target = layerOfCard(b, popups, to), here = layerOfCard(b, popups, from);
    if (!target || !here || target === here) continue;
    const link: FlowLink = { from: from.id, to: target.id, connector: k.id, as: popups.has(target.id) ? 'popup' : k.opens ?? (fitsOver(target, rootFrame(b, here)) ? 'popup' : 'screen') };
    if (links.has(from.id)) extra.push(link); else links.set(from.id, link);
  }
  return { popups, links, extra };
}

/** The link a click on this card follows: its own, or that of a card it is grouped with. */
export function linkOf(b: Board, flow: Flow, c: Card): FlowLink | undefined {
  const own = flow.links.get(c.id);
  if (own || !c.groupId) return own;
  return Object.values(b.cards).filter((m) => m.groupId === c.groupId && m.frameId === c.frameId).map((m) => flow.links.get(m.id)).find(Boolean);
}

export const goesBack = (c: Card): boolean => c.type === 'ui' && !!c.back;
export const isDisabled = (ws: Workspace, results: Results, b: Board, c: Card): boolean => c.type === 'ui' && c.kind === 'button' && !!uiState(ws, results, b.id, c).disabled;

/** Everything drawn on one screen or popup, back to front, starting with the frame itself. */
export function cardsOn(b: Board, flow: Flow, id: string): Card[] {
  const { base, rest } = paintOrder(b);
  return [...base, ...rest].filter((c) => layerOfCard(b, flow.popups, c)?.id === id);
}

export function openFrame(b: Board, flow: Flow, s: FlowState, to: string, as: FlowLink['as']): FlowState {
  if (to === s.screen) return { screen: to, popups: [] };
  const at = s.popups.indexOf(to);
  if (at >= 0) return { screen: s.screen, popups: s.popups.slice(0, at + 1) };
  const f = frame(b, to);
  if (!f) return s;
  if (flow.popups.has(to)) {
    // Drawn on another screen or popup, which has to be showing first.
    const under = layerOfCard(b, flow.popups, frame(b, f.frameId)!)!;
    const on = under.id === s.screen || s.popups.includes(under.id) ? s : openFrame(b, flow, s, under.id, 'screen');
    return { screen: on.screen, popups: [...on.popups, to] };
  }
  return as === 'popup' ? { screen: s.screen, popups: [...s.popups, to] } : { screen: to, popups: [] };
}

const same = (a: FlowState, b: FlowState) => a.screen === b.screen && a.popups.join() === b.popups.join();
/** Visited states, newest last. Closing a popup unwinds to how things were, so Back never reopens it. */
export function advance(past: FlowState[], next: FlowState): FlowState[] {
  const now = past.at(-1)!;
  if (same(now, next)) return past;
  const closing = next.screen === now.screen && next.popups.length < now.popups.length && next.popups.every((p, i) => p === now.popups[i]);
  if (!closing) return [...past, next];
  let i = past.length - 1;
  while (i >= 0 && past[i]!.screen === now.screen && !same(past[i]!, next)) i--;
  return i >= 0 && same(past[i]!, next) ? past.slice(0, i + 1) : [...past.slice(0, -1), next];
}

export const screensOf = (b: Board): FrameCard[] => paintOrder(b).base.filter((c): c is FrameCard => c.type === 'frame').sort((a, c) => a.y - c.y || a.x - c.x);
/** Where play starts when no screen is chosen: a screen that leads somewhere and that nothing leads to, else the leftmost. */
export function startScreen(b: Board, flow = readFlow(b)): FrameCard | undefined {
  const all = screensOf(b).sort((a, c) => a.x - c.x || a.y - c.y), links = [...flow.links.values()];
  const into = new Set(links.map((l) => l.to)), out = new Set(links.map((l) => { const c = b.cards[l.from]!, f = layerOfCard(b, flow.popups, c); return f && rootFrame(b, f).id; }));
  return all.find((f) => out.has(f.id) && !into.has(f.id)) ?? all.find((f) => out.has(f.id)) ?? all[0];
}

export interface FlowReport {
  start: string | null;
  screens: { id: string; title: string; kind: 'screen' | 'popup'; opens: { cardId: string; to: string; as: FlowLink['as']; connectorId: string; disabledNow?: true }[]; back?: string[]; buttonsWithoutLink?: string[] }[];
  /** Nothing leads here from the start. */
  unreachable: string[];
  /** No link and no Back button leads out. */
  deadEnds: string[];
  /** Links lead out, but never to the start again. */
  noWayBack: string[];
  /** Connectors that never fire because their element already has an earlier link. */
  ignoredConnectors: string[];
}
export function flowReport(ws: Workspace, results: Results, b: Board, startId?: string): FlowReport {
  const flow = readFlow(b), start = startId ?? startScreen(b, flow)?.id ?? null;
  const separate = new Set([...flow.links.values()].filter((l) => l.as === 'popup').map((l) => l.to)), nested = [...flow.popups].map((id) => frame(b, id)!);
  const next = new Map<string, Set<string>>(), backs: string[] = [];
  const screens: FlowReport['screens'] = [...screensOf(b), ...nested].map((f) => {
    const on = cardsOn(b, flow, f.id), kids = on.flatMap((c) => (c.type === 'column' && !c.collapsed ? Object.values(b.cards).filter((k) => k.columnId === c.id && !k.unsorted) : []));
    const all = [...on, ...kids], links = all.flatMap((c) => flow.links.get(c.id) ?? []), back = all.filter(goesBack).filter((c) => !flow.links.has(c.id)).map((c) => c.id);
    const loose = all.filter((c) => c.type === 'ui' && c.kind === 'button' && !goesBack(c) && !linkOf(b, flow, c)).map((c) => c.id);
    next.set(f.id, new Set(links.map((l) => l.to)));
    if (back.length) backs.push(f.id);
    return {
      id: f.id, title: f.title, kind: flow.popups.has(f.id) || separate.has(f.id) ? 'popup' : 'screen',
      opens: links.map((l) => ({ cardId: l.from, to: l.to, as: l.as, connectorId: l.connector, ...(isDisabled(ws, results, b, b.cards[l.from]!) ? { disabledNow: true as const } : {}) })),
      ...(back.length ? { back } : {}), ...(loose.length ? { buttonsWithoutLink: loose } : {}),
    };
  });
  const ids = screens.map((s) => s.id);
  // Back returns to whatever opened a frame.
  for (const id of backs) for (const [from, to] of [...next]) if (to.has(id)) next.get(id)!.add(from);
  // Opening a popup from elsewhere also shows the screen it is drawn on.
  const shows = (id: string) => { const f = frame(b, id)!; return flow.popups.has(id) ? [id, layerOfCard(b, flow.popups, frame(b, f.frameId)!)!.id] : [id]; };
  const reach = (from: string) => { const seen = new Set(shows(from)); for (const id of seen) for (const t of next.get(id) ?? []) shows(t).forEach((x) => seen.add(x)); return seen; };
  const live = start && next.has(start) ? reach(start) : new Set<string>();
  const deadEnds = ids.filter((id) => !next.get(id)!.size && !backs.includes(id) && ids.length > 1);
  return {
    start, screens, unreachable: ids.filter((id) => !live.has(id)), deadEnds,
    noWayBack: start ? ids.filter((id) => live.has(id) && id !== start && !deadEnds.includes(id) && !walk(next, id).has(start)) : [],
    ignoredConnectors: flow.extra.map((l) => l.connector),
  };
}
const walk = (next: Map<string, Set<string>>, from: string) => { const seen = new Set([from]); for (const id of seen) for (const t of next.get(id) ?? []) seen.add(t); return seen; };
