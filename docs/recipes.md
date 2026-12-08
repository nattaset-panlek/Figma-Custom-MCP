# Recipes: working patterns

Patterns that held up over long agent sessions on real design files. They work for any UI: web, mobile, desktop, game.

## 0. Ground rules
- The designer's work comes first. Do only what was asked; no restyling, renames or "fixes" on the side.
- Use the exact node the designer linked or selected, not a sibling copy or something you built earlier.
- Edit in place and keep node ids. Never delete, replace, detach or rebuild the designer's nodes without asking.
- Read small, look last: text reads (`describe`, `get_texts`) first, an exported image only at the end of a stage.

## 1. Check the link
```
figma_status
```
Reports relay, channel, plugin, file, page, selection. If the plugin is closed or on another channel, it says how to fix it.
The batch runner pings the plugin before step 1 for the same reason.

## 2. Read compactly
| Task | Use |
|---|---|
| Structure of a frame | `describe {nodeId, depth: 2}`; go deeper by describing a child id |
| All copy and type | `get_texts {nodeId}` |
| Find layers | `find_nodes {nodeId?, name: "regex", type, text, hidden}` |
| Full JSON (rarely) | `get_node_info` / `dump_tree` with a small depth, saved to a file, not printed |
| What is selected | `get_selection`, or plugin command `get_selection_context` |

## 3. Batch steps files (many edits, one connection)
For more than two or three edits, write one steps file and run it, instead of many single MCP calls.

```bash
node scripts/figma-batch.mjs .work/steps.json [channel] [--dry] [--report .work/report.json] [--label "what"] [--quiet]
```

```json
[
  { "as": "card", "cmd": "create_frame", "params": { "x": 0, "y": 0, "width": 360, "height": 200, "name": "card" } },
  { "cmd": "set_node_props", "params": { "items": [ { "nodeId": "@card", "props": { "cornerRadius": 16 } } ] } },
  { "cmd": "describe", "params": { "nodeId": "@card", "depth": 2 }, "saveJson": ".work/card.json" },
  { "cmd": "export_node_as_image", "params": { "nodeId": "@card", "format": "PNG", "scale": 0.5 }, "save": ".work/card.png" }
]
```
- `"as": "name"` stores the id the step returned; `"@name"` uses it later.
- `{ "$file": "img.png" }` in params = that file as base64. `"raw": true` sends params untouched (for text starting with `@`).
- `save` writes an exported image; `saveJson` writes the raw result to a file (read it with a script, don't print it).
- `--dry` runs every edit step as `dryRun` (shows targets, changes nothing). `--report` writes steps, ms, `_changes` and backups.
- `KEEP_GOING=1` skips failed steps; `STEP_TIMEOUT=120000` for slow steps; `AGENT_NAME=you` labels the plugin's Agent bar.
- Keep steps files and outputs in `.work/` (git-ignored).
- From MCP, single commands outside the tool list go through `run_command {command, params}`.

## 4. Dump and diff around every edit
Designers edit by hand between agent turns. Don't overwrite that.
1. Start of a turn on a node you touched before: `diff_since {snapshotId}`. Keep every change it lists.
2. Before editing: `describe` (or `snapshot`) the target.
3. Edit. Each edit result carries `_changes` (`~ id "name" x: 10 -> 16`, `+ added`, `- removed`).
4. After: compare `_changes` with what was asked. Anything extra: revert it at once and say so.
5. End of the turn: `snapshot {nodeId}` and note the id for next time.

## 5. Preview before you touch
Add `"dryRun": true` to any edit command's params. It returns the targets and the props it would set, and changes nothing.

## 6. Backup before delete
- `delete_node`, `delete_multiple_nodes`, `run_command` with a delete or `allowDestroy`, and batch steps with `allowDestroy`
  back up their targets first: `.work/backup/<time>-<command>/<id>.png | .txt | .json`.
- Manual backup: plugin command `backup_nodes {nodeIds, png: true, scale: 0.5}`.
- The way back is the backup plus Figma's version history (*File > Show version history*). Say so if something went wrong.

## 7. Destructive commands are blocked
Commands that delete, replace or detach their targets (`componentize`, `replace_node`, `replace_with_instance`, `swap_instances`,
`group_to_frame`, `frame_to_rect`, `detach_one`, `clear_children`, `keep_children`, `dissolve_components`, ...) refuse to run
unless `allowDestroy: true`. The error names a safe alternative. Use them only on nodes you created in this session, or after the
designer agrees, with a backup.

## 8. Componentize in place
- Make a component: `component_in_place {nodeId, name}`. The node itself becomes the component; content, parent, position and id stay.
- Not `componentize`: it clones the targets and then removes them, which loses manual edits on the originals.
- Add a state to a component set: `state_variants {setId, prop: "State", base: "Default", state: "Hover"}`. Existing variants are renamed in place, so instances stay linked.
- Change an instance's variant: `set_instance_props` (or `set_node_props` with `swapComponentId`), not swap/detach.

## 9. Structure lint
```
lint_structure {nodeId, rules?: ["frame-as-shape", "default-name", ...]}
structure_guide {topic?}
```
Read-only. Flags: childless frames that should be rectangles, frames that should be groups, single-child or empty groups,
default names ("Frame 12"), nested screens, loose layers on the page, hidden layers, deep nesting, detached copies, image fills on
frames with children, chip text off its axis, middle dots. Fix with `frame_to_rect` (your own nodes), `group_nodes`, `rename_many`.
The rules live in `FIGMA-STRUCTURE.md`; edit that file for your team.

## 10. Layer hygiene defaults
- Shapes as Rectangles; parts of a screen as named Groups; Frames only for screens, auto-layout, clipping or component roots.
- Anything used twice becomes a component; variations become variant props.
- Every container has a meaningful name.

## 11. Tokens from config, not baked in
Keep colours, fonts, radii and spacing in a JSON file and generate steps from it, so the same script builds any brand.
See `examples/tokens.example.json` and `examples/build-card.example.mjs`:
```bash
node examples/build-card.example.mjs my-tokens.json my-copy.json > .work/card.steps.json
node scripts/figma-batch.mjs .work/card.steps.json --label "card"
```
`build_tree` turns a JSON layout tree (frames, text, SVG, image fills, gradients) into editable layers in one step, which makes it a
good target for generators that read your own design system.

## 12. Show the designer what is happening
`agent_status {state: "start", label, total}` ... `{state: "step", step}` ... `{state: "end"}`. The plugin shows
"working, step n/N, wait before editing" and then "Idle, safe to edit". The batch runner does this per step by itself.

## 13. Images last, small
- Export with `scale` 0.3-0.5 and `JPG` unless you need sharp edges or transparency.
- Export the smallest node that shows the problem, not the whole page. A full 1920x1080 SVG export can time out; export sub-nodes.

## 14. Known Figma limits worth remembering
- Layers inside an instance cannot be resized or moved; per-instance "fill to p%" looks need a hard-stop gradient on a full-width layer.
- `set_node_props` with `fills` does not recolour TEXT reliably; use `set_fill_color`.
- Text that wraps inside auto-layout needs `layoutSizingHorizontal: "FILL"` (`set_layout_sizing` refuses TEXT; `set_node_props` takes it).
- After a batch run, if the MCP server lost its channel, call `join_channel`.
