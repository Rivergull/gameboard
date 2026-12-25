# Value Boxes and formulas

## Expressions

| `expr` | Meaning |
| --- | --- |
| `50`, `1.3`, `-10`, `1,000` | A number |
| `20%` | 0.2 |
| `=base_damage * damage_mult` | Other boxes on this board, by key |
| `=upgrades.rate_bonus + 1` | A box on another board: `board_slug.key` |
| `=SUM(INPUTS)` | Every box connected into this one |

A leading `=` makes it a formula. Without it, only a plain number is valid.

- **Operators:** `+ - * / ^ %`, brackets, `< <= > >= == !=`. Comparisons give 1 or 0.
- **As in Excel:** `-2^2` is 4 and `2^3^2` is 64. `%` after a number means percent, never remainder.
- **Functions:** `SUM PRODUCT AVG AVERAGE MIN MAX ROUND FLOOR CEIL ABS SQRT POW CLAMP IF`. Names ignore case.
- `ROUND(x, digits)`, `FLOOR(x, step)`, `CEIL(x, step)`: the second argument is optional.
- `CLAMP(x, min, max)`. `IF(condition, then, else)`; without `else` it gives 0.
- There is no text, no ranges and no AND or OR. For AND multiply conditions: `=IF((level >= 5) * (gold > 100), 2, 1)`. For OR add them.

## Keys and slugs

- A key comes from the label: lowercase, words joined by `_`. A taken key gets `_2`. `add_cards` returns the real key, so use that one.
- Slugs work the same way for boards; `list_boards` shows them.
- Renames are safe: formulas and `{{key}}` text follow. Never delete and recreate a box to rename it.

## Two ways to connect boxes

1. **Name the key.** Use this for most formulas. It works across boards, and a dotted arrow appears by itself when both boxes are on the same board.
2. **`INPUTS` and connectors.** Use this for open lists, such as every bonus that adds to a total. The user can add another by drawing an arrow.

`INPUTS` counts only drawn connectors on the same board. Use it inside `SUM`, `PRODUCT`, `AVG`, `MIN` or `MAX`.

```json add_cards
{
  "boardId": "home",
  "cards": [
    { "type": "value", "id": "bonus_sword", "label": "Sword Bonus", "expr": "15%", "format": { "percent": true }, "x": 3000, "y": 0 },
    { "type": "value", "id": "bonus_ring", "label": "Ring Bonus", "expr": "10%", "format": { "percent": true }, "x": 3000, "y": 140 },
    { "type": "value", "id": "bonus_total", "label": "Total Bonus", "expr": "=SUM(INPUTS)", "format": { "percent": true }, "x": 3260, "y": 70 },
    { "type": "note", "text": "Gear adds {{total_bonus}} damage.", "x": 3520, "y": 70 }
  ]
}
```

```json add_connectors
{ "connectors": [{ "from": "bonus_sword", "to": "bonus_total" }, { "from": "bonus_ring", "to": "bonus_total" }] }
```

## Display

`format` changes only how a number looks: `{ "prefix": "$", "suffix": "HP", "decimals": 1, "percent": true }`. With `percent`, 0.2 shows as 20%. Store percentages as `20%`, not `20`.

`{{key}}` or `{{board_slug.key}}` in notes and ui text shows the formatted number.

## What-if simulations

`evaluate_formulas` returns every box with its value, `dependsOn` and errors. With `overrides` it recalculates without saving, and adds `savedValue` where the result differs.

```json evaluate_formulas
{ "boardId": "home", "overrides": { "sword_bonus": "40%" } }
```

Override by key, `board_slug.key` or card id. A bare key applies on every board that has it. Check `unknownOverrides` for typing mistakes. To compare options, call it once per option and show the user a small table.

## Errors

| Code | Cause | Fix |
| --- | --- | --- |
| `#REF!` | No box with that key | Check the key, and the slug if it is on another board |
| `#CYCLE!` | Boxes depend on each other in a loop | Break the loop with a separate starting value |
| `#ERR` | Syntax, division by zero, `INPUTS` with nothing linked | Read the message |

A message that starts with "From ..." names the box where the problem began. Fix that one.
