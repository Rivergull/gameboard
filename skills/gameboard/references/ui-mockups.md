# Screens, UI elements and play mode

## Frames

A `frame` is a screen of an exact pixel size.

| Preset | Size | Preset | Size |
| --- | --- | --- | --- |
| `desktop` | 1280×720 | `phone_landscape` | 844×390 |
| `fullhd` | 1920×1080 | `tablet` | 1024×768 |
| `phone` | 390×844 | `popup` | 480×320 |

Or give `w` and `h`. `safeArea: true` shows a guide 5% in from each edge. Keep important elements inside it.

- With `frameId`, `x` and `y` are measured from the frame's top-left corner, and both are required.
- Cards in a frame move with it and are cut off at its edge. Any card works, also images from `add_image`.
- A card dropped on the board with its centre over a frame joins that frame.
- Put separate screens in a row, 80 px or more apart.

## UI elements

Type `ui` with a `kind`. `w` and `h` are exact, so text that does not fit is cut off. Allow about 0.6 × `fontSize` per character plus 16 px.

| kind | Default size | Fields |
| --- | --- | --- |
| `panel` | 360×220 | `text` is a title at the top |
| `button` | 160×44 | `text`, `disabledWhen`, `back` |
| `bar` | 240×22 | `value`, `max`, `text` on the bar |
| `badge` | 64×26 | `text` |
| `text` | 200×30 | `text`, wraps at `w` |
| `divider` | 240×2 | |

All kinds take `color` (the card colors plus `black`), `fontSize`, `radius` and `align`. On text, `color` is the letter color. Default sizes suit a 1280 px screen; scale them up by 1.5 on `fullhd`.

**Bind to Value Boxes** so the mockup shows real numbers:

- `value`, `max` and `disabledWhen` take a number or formula: `player_hp`, `gold < upgrade_cost`. The leading `=` is optional here.
- `text` takes `{{player_hp}} / {{max_hp}}`.
- A bar without `max` is full at 1, so `value: "75%"` works.
- `INPUTS` does not work on ui elements.

`get_board` shows the result as `shows`, `fill` and `disabled`.

## Layers, groups and locks

- Later cards in a batch draw in front. Frames can be listed anywhere before or after their contents.
- Order: background image or panel, panels, bars and images, text and buttons.
- `arrange_cards` restacks within one frame, or on the open board: `front`, `forward`, `backward`, `back`.
- Lock backgrounds (`locked: true`) so the user can work on top without dragging them. A locked card cannot be changed until `arrange_cards` with `unlock`, so lock last or get it right first.
- Give an icon, label and button the same `groupId` to make one shop item.

## Example: HUD with a shop popup

```json add_cards
{
  "boardId": "home",
  "cards": [
    { "type": "value", "label": "Player HP", "expr": "72", "x": 4000, "y": 0 },
    { "type": "value", "label": "Max HP", "expr": "120", "x": 4000, "y": 140 },
    { "type": "value", "label": "Gold", "expr": "350", "x": 4000, "y": 280 },
    { "type": "value", "label": "Upgrade Cost", "expr": "500", "x": 4000, "y": 420 },
    { "type": "frame", "id": "hud", "title": "HUD", "preset": "desktop", "color": "teal", "x": 4260, "y": 0 },
    { "type": "ui", "kind": "panel", "frameId": "hud", "x": 64, "y": 40, "w": 330, "h": 60, "color": "black", "locked": true },
    { "type": "ui", "kind": "bar", "frameId": "hud", "x": 80, "y": 55, "w": 298, "h": 30, "color": "red", "value": "player_hp", "max": "max_hp", "text": "{{player_hp}} / {{max_hp}}" },
    { "type": "ui", "kind": "button", "id": "open_shop", "frameId": "hud", "x": 1050, "y": 620, "text": "Shop" },
    { "type": "frame", "id": "shop", "title": "Shop", "preset": "popup", "frameId": "hud", "x": 400, "y": 200 },
    { "type": "ui", "kind": "text", "frameId": "shop", "x": 24, "y": 24, "w": 432, "h": 32, "text": "You have {{gold}} gold" },
    { "type": "ui", "kind": "button", "frameId": "shop", "x": 24, "y": 252, "w": 210, "color": "green", "text": "Buy {{upgrade_cost}}", "disabledWhen": "gold < upgrade_cost" },
    { "type": "ui", "kind": "button", "frameId": "shop", "x": 246, "y": 252, "w": 210, "color": "slate", "text": "Close", "back": true }
  ]
}
```

```json add_connectors
{ "connectors": [{ "from": "open_shop", "to": "shop" }] }
```

```json check_flow
{ "boardId": "home", "startFrameId": "hud" }
```

```json screenshot_board
{ "boardId": "home", "frameId": "hud" }
```

## Play mode

The user presses `P` to click through the screens.

- A connector from any card on a screen to a frame makes that card clickable. One link per card; extra ones are ignored.
- A connector from a frame makes a click anywhere on that screen count.
- A popup frame placed on a screen stays hidden in play mode until a link opens it. Screenshots still show it.
- A separate frame replaces the screen, or opens over it when it covers less than half. Force either with `opens: "screen"` or `"popup"` on the connector.
- `back: true` on a button closes the popup or returns to the previous screen. Use it for Close and Back.
- A button greyed out by `disabledWhen` cannot be clicked. Links have no conditions of their own, and clicks never change values.

`check_flow` lists `unreachable` screens, `deadEnds`, screens with `noWayBack` to the start, `ignoredConnectors` and, for each screen, `buttonsWithoutLink`. Fix these, or tell the user which are intended. In the example above the Buy button is listed, because it opens nothing.

## Checklist before you finish

1. `screenshot_board` with `frameId`: no cut-off text, no accidental overlap, inside the safe area.
2. Every number on screen comes from a Value Box.
3. `check_flow` shows nothing unexpected.
