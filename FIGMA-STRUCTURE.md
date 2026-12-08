# Figma structure guide (for agents)

Read by the `structure_guide` MCP tool. `lint_structure` checks most of these rules (read-only).
These are defaults that keep a file easy to edit by hand. Change this file to match your team's own rules:
the tool serves whatever is here.

## Pick the node type
| Need | Use | Not |
|---|---|---|
| A screen (e.g. 1440x900, 390x844) | **Frame** at page or Section level | Frame inside a frame |
| A group of screens / a topic area on the canvas | **Section** (named) | Big frame as a "board" |
| A part of a screen (header, list, card area) | **Group**, named (`group_nodes`) | Frame with no layout/fill/clip |
| Rows/columns that should reflow, padding, gap, hug/fill | **Frame + auto-layout** | Manual x/y stacks you have to redo |
| Content that must be cropped to a box | **Frame with clipsContent** or a **mask** | Big hidden overflow |
| A plain box, bar, divider, background plate | **Rectangle** (`create_rectangle`) | Childless Frame |
| Anything used 2+ times (chip, row, button, card) | **Component** + instances | Copies that drift apart |
| Variations of one part (state, size, theme) | **Component set** with variant props; on/off parts as **boolean** props | Separate components per state |
| A photo / art | **Rectangle with an IMAGE fill** (FILL/CROP) | Image fill on a Frame that has children |
| Icons / vector art | Vector or imported SVG inside a named Group or component | Text glyphs faked with shapes |

Frame is only right when it does a frame job: screen, auto-layout, clipping, or a component's root.

## Effects, fills, masks
- Shadows/glows: `DROP_SHADOW` / `INNER_SHADOW` on the shape that owns the look (card plate, button), not on a Group of many layers.
- Blur: `LAYER_BLUR` for soft glows; `BACKGROUND_BLUR` only on semi-transparent plates.
- Gradients: one fill with stops, not stacked rectangles. A hard-stop gradient gives per-instance "filled to p%" looks (layers inside instances cannot be resized).
- Masks: mask layer at the bottom of a Group (`isMask`), named "mask". Prefer clipsContent on a Frame when the crop is a plain rectangle.
- Opacity: on the node, not baked into many fills, so it is easy to change.
- Blend modes only when needed.

## Text
- Labels, tags, chips, badges: centre the text on the box by **cap height**, not line height (`leadingTrim: CAP_HEIGHT` via `set_node_props`, or line height = font size). `lint_structure` rule `chip-text-offset` flags offsets.
- Text that wraps inside auto-layout: `layoutSizingHorizontal: FILL` (`set_node_props`).
- Fonts must be available to the plugin. Edit text through this plugin's commands (they load the fonts used in the node).
- `middle-dot` rule (optional): flags "·" in names and text. Leave it out of `rules` if your style uses it.

## Naming
- Every container and component has a meaningful name (no "Frame 123", "Group 5").
- Component names: `Area/Part` (e.g. `List/Row`), variant props `Type=Row, State=Focus`.
- Section names = the topic; Group names = the part ("header", "stats", "avatar").

## Safe-edit protocol (the user's work comes first)
1. `figma_status` first. Then `describe` (depth 2-3) instead of full dumps; `get_texts` for copy; images only at the end.
2. The user edits by hand between turns. At the start of a turn on a frame you touched before: `diff_since(snapshotId)` and keep their changes. At the end of an editing turn: `snapshot` and note the id.
3. Use the exact node the user linked. Edit in place, keep node ids.
4. Never delete or replace the user's nodes. Commands that do are BLOCKED unless `allowDestroy:true`; through `run_command` / `delete_*` / figma-batch the targets are backed up first (PNG + text dump in `.work/backup/`).
   - Make a component: `component_in_place` (not `componentize`).
   - Frame -> Group: wrap the children in a new named Group; don't convert in place.
   - Variants: change props with `set_instance_props`; don't swap/detach.
5. `dryRun:true` on any edit command shows the targets without changing anything.
6. Edit results carry `_changes` (before -> after). Anything changed that was not asked for: revert at once and say so.
7. Multi-step edits: `agent_status` start / step / end, so the user sees "wait" and then "safe to edit" in the plugin.
8. Something went wrong: say so plainly, with the backup path and Figma version history as the way back.
