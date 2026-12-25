# GameBoard

An infinite visual canvas for planning games. Put sprites, notes and nested boards wherever you like, and do your balance maths in Value Boxes that work like floating Excel cells. It runs entirely in the browser on GitHub Pages. With the optional local bridge, Claude Code, Antigravity CLI and Gemini CLI can see and edit the same boards live.

## Run it

Needs Node 22 or newer.

```bash
npm install
```

Canvas and AI bridge together, at http://127.0.0.1:4173 (builds itself the first time):

```bash
npm run bridge
```

For working on the web app itself, with hot reload at http://localhost:5173 (run the bridge in a second terminal if you want it):

```bash
npm run dev
```

## Connect your AI agent

Build once, then run these from this folder so `${PWD}` points at it. They work in bash, zsh and PowerShell.

```bash
npm run build
```

**Claude Code**

```bash
claude mcp add --scope user gameboard -- node "${PWD}/bridge/dist/stdio.mjs"
```

**Antigravity CLI**

```bash
agy mcp add gameboard -- node "${PWD}/bridge/dist/stdio.mjs"
```

**Gemini CLI**

```bash
gemini mcp add --scope user gameboard node "${PWD}/bridge/dist/stdio.mjs"
```

The agent works whether or not the bridge is running. When it is, edits show up in your open tab immediately.

<details>
<summary>Connecting over HTTP instead</summary>

With `npm run bridge` running:

```bash
claude mcp add --scope user --transport http gameboard http://127.0.0.1:4173/mcp
```

```bash
agy mcp add --type http gameboard http://127.0.0.1:4173/mcp
```

```bash
gemini mcp add --scope user --transport http gameboard http://127.0.0.1:4173/mcp
```

If you edit Antigravity's `~/.gemini/config/mcp_config.json` by hand, the field for HTTP servers is `serverUrl` (not `url` or `httpUrl`):

```json
{ "mcpServers": { "gameboard": { "serverUrl": "http://127.0.0.1:4173/mcp" } } }
```

</details>

`screenshot_board` needs Chrome, Edge or Playwright's Chromium. If you have none of them:

```bash
npx playwright install chromium
```

After updating (`git pull`), run `npm run build` and restart the bridge. The app refuses an older bridge, because it would drop newer kinds of cards.

Things to ask: "Mock up a 16:9 HUD with an HP bar bound to player_hp", "Look at my Upgrades board and price each tier", "What happens to seconds_to_learn if the rate bonus is 35%? Don't save it", "Add these sprites from ~/art and line them up".

## Teach Your AI to Use GameBoard

Every connected agent learns GameBoard by itself. On connecting, the MCP server sends a short set of rules, and the `get_gameboard_guide` tool gives the full guide: card types, formulas, layout and screen mockups. Clients that support them also get MCP resources (`gameboard://skill/overview`, `/formulas`, `/ui-mockups`) and a `gameboard_guide` prompt, which some show as a slash command.

You can also install the guide as a skill, so your agent knows GameBoard in every project:

```bash
npm run install-skill
```

For one agent only:

```bash
npm run install-skill -- --agy
```

```bash
npm run install-skill -- --claude
```

It copies to `~/.gemini/config/skills/gameboard/` for Antigravity (and `~/.agents/skills/gameboard/` if you have a `.agents` folder), and to `~/.claude/skills/gameboard/` for Claude Code. Run it again after `git pull`. Agents opened inside this folder find the skill without installing.

For an AI chat in the browser, press **Copy AI Guide** under Help (`?`) or in the Bridge dialog and paste it in.

To change what agents are told, edit [skills/gameboard](skills/gameboard/SKILL.md). Everything above reads from there. The bridge picks up edits right away; the button needs `npm run build`, and installed copies need the command again.

## Value Boxes

Double-click a box, or select it and start typing.

| Type | Get |
| --- | --- |
| `50`, `1.3`, `-10`, `20%` | A number (`20%` is 0.2) |
| `=base_damage * damage_mult` | Uses other boxes on this board by key |
| `=upgrades.rate_bonus + 1` | Uses a box on another board: `board_slug.key` |
| `=SUM(INPUTS)` | Everything you drew an arrow from into this box |

- While typing a formula, click any Value Box to insert it.
- Operators: `+ - * / ^ %`, brackets, `< <= > >= == !=`. As in Excel, `-2^2` is 4 and `2^3^2` is 64.
- Functions: `SUM PRODUCT AVG AVERAGE MIN MAX ROUND FLOOR CEIL ABS SQRT POW CLAMP IF`.
- Renaming a box or board, or moving a box to another board, updates every formula that uses it.
- `#REF!` means a key does not exist, `#CYCLE!` a loop, `#ERR` anything else. Hover for the reason.
- `{{final_damage}}` in a note shows the live number.
- Dotted arrows are added automatically when a formula uses a box. They do not count in `INPUTS`; arrows you draw do.

## Link cards

- **Several at once:** Ctrl+click (Cmd on a Mac) or Shift+click the cards, then press **Link** or `L`. Every card links into the one you clicked last, so click the formula box or hub last.
- **One at a time:** with nothing selected, press **Line** or `L`, click the first card, then the second.

## Mock up game screens

**Frames** (`F`) are screens of an exact size: 16:9 desktop, Full HD, phone, tablet or popup.

- Drop cards, sprites or screenshots on a frame and they belong to it: they move with it and are cut off at its edge. Drag them out to release them.
- With a frame selected, its toolbar renames it, changes its size and shows a 5% safe-area guide.
- A popup added while a screen is selected goes on that screen.

**UI elements** (`U`) are panels, buttons, progress bars, badges, text and dividers. Double-click one to edit it, and click a Value Box to use it in the field you are in.

| Element | Try |
| --- | --- |
| Progress bar | Current `player_hp`, Maximum `max_hp`, Text `{{player_hp}} HP` |
| Button | Text `Buy {{upgrade_cost}}`, Greyed out when `gold < upgrade_cost` |

**Arrange** (the layers button on the toolbar above a selection):

| Keys | Do |
| --- | --- |
| `]` and `[` | Bring to front, send to back, within the same screen |
| Ctrl+`]` and Ctrl+`[` | One step forward or backward |
| Ctrl+G, Ctrl+Shift+G | Group, ungroup. Click selects the group; double-click picks one card in it |
| Ctrl+Shift+L | Lock or unlock. Locked cards cannot be moved, edited or deleted, by you or an agent |

## Play a mockup

Press **Play** (`P`) to click through your screens. It starts from the selected screen, and nothing you click changes the board.

- **Link:** select a button, sprite or any card on a screen, press **On click** in its toolbar and choose what it opens. Drawing a line (`L`) to a screen does the same. Linking a whole screen makes a click anywhere on it count.
- **Popups:** a popup placed on a screen stays hidden there until a link opens it. A separate small frame opens centred over the current screen; select its link to open it as a full screen instead.
- **Closing:** set a button's **On click** to **Go back, or close the popup**. Clicking outside a popup also closes it.
- **Live numbers:** a button that is greyed out by its formula does not work in play mode either.
- **Keys:** Backspace goes back, `R` restarts, `H` shows what is clickable, Esc stops.

Ask your agent to "check the flow of my menu screens" to find dead ends, unreachable screens and buttons without a link.

## Split view

Press **Alt+S** or the two-pane button in the top bar to work on two boards at once.

- Pick each pane's board from its header. The same board can be open in both.
- Click a pane to make it active (blue line on top). The toolbar, shortcuts and zoom controls act on that pane. Undo covers the whole workspace.
- Copy in one pane and paste in the other, or drag cards across to move them.
- While typing a formula, click a Value Box in the other pane to insert it as `board_slug.key`.
- Drag the divider to resize, or double-click it for equal halves.

## Back up and restore

Online, your boards live in this browser only, so save backups.

- **Backup > Save full backup** writes one `.gcanvas.zip` with every board and image.
- **Backup > Restore backup** either replaces the workspace (undoable) or imports it as a sub-board.

With the bridge, everything is also plain files in `workspace/`, ready for git. `workspace/history/` keeps the last 30 changes, and deleted boards go to `workspace/trash/`. Both are git-ignored.

> `workspace/` is committed with the repository. If the repository is public, so are your boards. Add `workspace/` to `.gitignore` to keep them private.

## Publish on GitHub Pages

1. Push to `main` on GitHub.
2. In the repository, open **Settings > Pages** and set **Source** to **GitHub Actions**.
3. Rerun the workflow if the first run failed before step 2.

The published site starts with the demo board. It does not include your `workspace/`. To use the site with your local files, run the bridge, click **Browser Offline Mode** and choose **Connect**. Chrome and Edge ask permission to reach your local network; Safari blocks it, so open http://127.0.0.1:4173 there.

The bridge accepts connections from this computer and from the GitHub Pages site of the account that owns this repository's `origin`. For any other domain:

```bash
GAMEBOARD_ORIGINS=play.example.com npm run bridge
```

`GAMEBOARD_PORT` and `GAMEBOARD_WORKSPACE` change the port and folder.

## Develop

```bash
npm run check
```

```bash
npm run test:e2e
```

`check` runs types, unit and integration tests, and builds. `test:e2e` drives the built app in Chromium, in four parts at once; add `-- main`, `-- split`, `-- mockup` or `-- flow` to run one. See [ARCHITECTURE.md](ARCHITECTURE.md) for how it fits together.
