# Architecture

```
shared/   Types and Zod schemas, formula engine, change ops, board mutations, layout. No I/O.
web/      Vite + React 19 single-page app. Works alone from static hosting.
bridge/   Local server: files, WebSocket sync, MCP over stdio and HTTP, Playwright screenshots.
skills/   The guide for AI agents. The only copy of that text.
workspace/  Your boards as files (created by the bridge).
```

`shared` is the only place rules live. The browser and the bridge import the same code, so a formula, a rename or a delete behaves identically whoever does it.

## Interaction model

Researched from Milanote's help centre and the reference screenshots: light grey canvas, white cards, frameless sprites with a caption box below, straight centre-to-centre lines clipped at the card edge, board tiles with live counts, breadcrumbs, an Unsorted tray, double-click for a note, arrow-key nudging and `Z` to fit. Milanote uses Alt-drag to duplicate; here Alt skips snapping and Ctrl+D duplicates.

The canvas is custom: one CSS-transformed `#world` element holding real DOM cards plus one SVG layer for links. No canvas library is used.

- `store.ts` holds the workspace and UI state. A second store, `useLive`, holds pointer-rate state (drag offset, guides) so dragging re-renders only what moves. A drag is committed once, on release.
- Split view keeps the active pane's board, camera and selection at the top level of the store and the second pane's in `other`; `activate()` swaps them. Components read through `PaneContext`, and `inPane(id, fn)` points `get`, `set` and all geometry at a given pane. Cards, undo and sync are shared.
- `geometry.ts` answers "where is this card right now", merging stored position, live drag and measured DOM size.
- `snap.ts` and `route.ts` are pure and unit tested.

## Data

```
manifest.json      { version, id, name, rootBoardId, assets: { id: { id, ext, name, w, h } } }
boards/<id>.json   { id, title, slug, parentBoardId, color, icon, cards: {id: Card}, connectors: {id: Connector} }
assets/<id>.<ext>  image files
```

Card types: `note`, `image`, `board`, `column`, `checklist`, `value`, `frame`, `ui`. All share `x y w h z color`, and optionally `columnId` + `order` (inside a column) or `unsorted` (in the tray), `frameId`, `groupId` and `locked`. `h` is a minimum height, except for images, frames and ui elements, where it is exact. Connector ends are `{ cardId, side? }` or a free `{ x, y }`.

**Frames.** `x y` are always board coordinates, also inside a frame, so geometry, snapping and links need no special cases. `placeCard` shifts a frame's contents with it, and `settle` decides which frame a card belongs to after a move. The DOM stays flat: `clipOf` turns the frame's edges into a `clip-path`. `paintOrder` lists the root columns and frames (drawn under links) and then everything else, with each frame's contents directly after it; `z` only orders cards that share a frame.

**UI elements** store formulas in `value`, `max` and `disabledWhen`, and `{{names}}` in `text`. `uiState` evaluates them against the computed workspace. Renames rewrite them like any other reference.

**Play mode** has no data of its own beyond `opens` on a connector and `back` on an element. `flow.ts` reads a board's connectors as clicks: `readFlow` finds the links and which nested frames are popups, `openFrame` and `advance` move between states, and `flowReport` backs the `check_flow` tool. `Player.tsx` draws the real cards inside an `inert` layer with clear buttons on top, so playing cannot edit anything.

`FORMAT` in `types.ts` goes up when a new kind of card or field would be lost by an older build. The web app and the stdio server refuse a bridge with a lower one.

Ids double as file names and are limited to `[A-Za-z0-9_-]`. `normalizeWorkspace` repairs anything loaded from outside: dangling links, duplicate keys, orphaned boards, parent loops.

## Formula engine

`formula.ts` tokenizes, parses by recursive descent into an AST, and walks it. There is no `eval` or `new Function`, and nesting depth is capped.

`compute.ts` evaluates the whole workspace:

1. Build a dependency graph from references, plus user-drawn arrows when a formula uses `INPUTS`.
2. Evaluate in topological order (Kahn). This is a loop, not recursion, so chains can be any length.
3. Whatever cannot be ordered is on or behind a cycle and gets `#CYCLE!`, with the loop named.

Errors flow downstream and keep their origin ("From Base Damage: ..."). `transact()` wraps every edit: it rewrites references after renames and moves, and keeps automatic links in step with formulas. Automatic links are left out of `INPUTS`, otherwise `=SUM(INPUTS) * mult` would add `mult` to its own sum.

## Changes and sync

Every edit, from anyone, becomes a list of ops: put or delete one card, connector, board or asset. `diffWorkspace` creates them and `applyOps` applies them. Undo is the reverse diff, so undoing your change never wipes out an AI edit made since.

**Standalone.** IndexedDB holds one record per board and images as Blobs. Tabs share ops over a BroadcastChannel.

**Bridge.** The browser sends ops over a WebSocket. The bridge applies them in arrival order, writes files atomically and broadcasts to everyone, sender included. Until a tab sees its own ops come back it replays them on top of incoming ones, so all sides settle on the server's order. Each message carries a hash of the full workspace; a mismatch after traffic settles triggers a refetch.

On connecting, hashes are compared with the last synced state. If only one side changed, it wins silently. If both did, the user picks.

Direct edits to the JSON files are noticed within a second. A file that does not parse is ignored, reported to agents, and copied to `trash/` if a later change has to overwrite it.

**stdio MCP** checks for a running bridge on every call. If there is one on the same folder it goes through it, otherwise it uses the files directly.

## MCP tools

`list_boards` `get_board` `create_board` `rename_board` `move_board` `delete_board` `add_cards` `update_cards` `move_cards` `delete_cards` `add_image` `add_connectors` `update_connector` `delete_connectors` `arrange_cards` `align_and_layout` `evaluate_formulas` `screenshot_board` `check_flow` `list_history` `revert_snapshot` `get_gameboard_guide`

Each call is one history entry. Locked cards are refused by the update, move, delete and layout tools. `screenshot_board` opens `/?capture=1&board=<id>` (plus `&frame=<id>` for one screen), waits for layout and images, and returns the PNG path with every card's pixel position. In `revert_snapshot`, `change` undoes one entry and `restore` returns to just before it.

**Agent guide.** `skills/gameboard/` feeds every channel. `bridge/src/guide.ts` reads it on each request for the server `instructions` (the "Essentials" section of SKILL.md), `get_gameboard_guide`, the `gameboard://skill/*` resources and the `gameboard_guide` prompt. The web app inlines SKILL.md at build time for its copy button, and `scripts/install-skill.mjs` copies the folder. `.claude/skills/` and `.agents/skills/` hold pointers to it. Tests compare the guide with the real tools, card types, colors, icons, functions and sizes, and run its JSON examples, so a new feature that is missing from the guide fails the build. Keep the headings "Essentials" and "Layout and spacing", which are looked up by name.

## Security

The bridge can change files, so it binds to 127.0.0.1, checks Host and Origin on HTTP and WebSocket, and sends CORS and private-network headers only to allowed origins. `/mcp` is refused to any non-local web page, because `add_image` reads local paths. Images are identified by content, not by extension. SVGs are only shown through `<img>` and served with a sandboxing CSP. Notes render to React nodes, never to HTML strings.

## Licences

Direct dependencies are MIT, Apache-2.0 or ISC (jszip is used under its MIT option). Through them come `lightningcss` (MPL-2.0, build time only, required by Vite and Tailwind), `qs` (BSD-3-Clause, via Express), `pako` (MIT and Zlib, via jszip), and three small build-time packages: `source-map-js` (BSD-3-Clause), `graceful-fs` (BlueOak-1.0.0) and `tslib` (0BSD).
