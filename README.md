# Figma Custom MCP

An MCP server + Figma plugin that lets AI agents (Claude Code, Cursor, any MCP client) read and edit Figma files.
It is a fork of [cursor-talk-to-figma-mcp](https://github.com/grab/cursor-talk-to-figma-mcp) (MIT, by Sonny Lazuardi and contributors),
grown over months of daily design work into a general tool for building **any** kind of UI:

- **Compact reads**: `describe` gives one line per node (often 50-100x smaller than `get_node_info`), plus `get_texts`, `find_nodes`.
- **Safe edits**: destructive commands are blocked unless asked for, targets are backed up before deletes, `dryRun` on every edit, and every edit returns `_changes` (before -> after).
- **Hand-edit aware**: `snapshot` / `diff_since` show what the designer changed by hand between agent turns.
- **Structure lint**: `lint_structure` flags layer-hygiene problems; `structure_guide` serves the rules from `FIGMA-STRUCTURE.md` (edit it to match your team).
- **130+ plugin commands**, all reachable from MCP via `run_command`, and a **batch runner** (`scripts/figma-batch.mjs`) that runs many steps over one connection.
- **Agent bar** in the plugin: the designer sees "Agent working, step 5/12, wait" or "Idle, safe to edit".

Nothing in the tools is tied to one product: colours, fonts and sizes come from your arguments or your own config (see `examples/`).

## How it fits together
```
Agent (Claude Code / Cursor) <-stdio-> MCP server (dist/server.js)
                                          |  ws://localhost:3055, channel "figma"
scripts/figma-batch.mjs ------------------+
                                          v
                                 WebSocket relay (scripts/socket-node.mjs or src/socket.ts)
                                          v
                                 Figma plugin (src/cursor_mcp_plugin) -> Figma Plugin API
```

## Install
Needs Node 18+ (Bun optional) and the Figma desktop app.

```bash
git clone https://github.com/nattaset-panlek/Figma-Custom-MCP.git
cd Figma-Custom-MCP
npm install
npm run build           # MCP server -> dist/
npm run plugin:build    # plugin src/ -> code.js, ui.html, COMMANDS.md
```
`./scripts/setup.sh` does the same and writes `.mcp.json` (Claude Code) and `.cursor/mcp.json` (Cursor) pointing at your `dist/server.js`.

## Run
1. **Relay** (keep it running):
   ```bash
   npm run socket:node      # Node relay on port 3055 (or: bun socket)
   ```
2. **Plugin**: in Figma desktop, *Plugins > Development > Import plugin from manifest...* and pick
   `src/cursor_mcp_plugin/manifest.json`. Run it. It connects to `localhost:3055` and joins channel `figma` by itself.
   Optional: turn on *Plugins > Development > Hot reload plugin* so plugin rebuilds reload automatically.
3. **Agent**: add the MCP server.
   - Claude Code: `claude mcp add FigmaCustomMCP -- node /absolute/path/to/Figma-Custom-MCP/dist/server.js`
   - Cursor / others (`mcp.json`):
     ```json
     { "mcpServers": { "FigmaCustomMCP": { "command": "node", "args": ["/absolute/path/to/Figma-Custom-MCP/dist/server.js"] } } }
     ```
   The server joins channel `figma` on connect. Change it with `--channel=name` or `FIGMA_CHANNEL`.
4. Ask the agent to call `figma_status`. It reports relay, channel, plugin, file, page and selection, with a fix hint if something is off.

Windows + WSL: if the agent runs in WSL and Figma on Windows, start the relay on Windows, or set `hostname: "0.0.0.0"` in `src/socket.ts`.

## Environment
| variable / flag | default | what |
|---|---|---|
| `--channel=` / `FIGMA_CHANNEL` | `figma` | relay channel (MCP server, batch runner, usage report) |
| `--server=` | `localhost` | relay host for the MCP server |
| `FIGMA_BACKUP_DIR` | `<repo>/.work/backup` (server), `<cwd>/.work/backup` (batch) | where backups go before deletes |
| `AGENT_NAME` | `unknown` | name shown in the plugin's Agent bar, and in the batch usage log |
| `KEEP_GOING=1`, `STEP_TIMEOUT=ms` | off, 60000 | batch runner options |

## MCP tools
### Read
- `figma_status`: is the link working? relay, channel, plugin, file, page, selection, fix hints.
- `describe`: compact one-line-per-node read of a subtree (depth, maxNodes, fields).
- `get_texts`: every text layer under a node with font, size, colour, box.
- `find_nodes`: search layers by name regex, type, text or hidden state, with layer paths.
- `snapshot` / `diff_since`: store a node's state, later list what changed by hand.
- `lint_structure`: read-only layer-hygiene check (see `FIGMA-STRUCTURE.md`).
- `structure_guide`: serves `FIGMA-STRUCTURE.md` (Frame vs Group vs Section vs Component, naming, safe-edit protocol).
- `get_document_info`, `get_selection`, `read_my_design`, `get_node_info`, `get_nodes_info`: upstream full reads.
- `get_styles`, `get_local_components`, `get_annotations`, `get_reactions`, `get_instance_overrides`.
- `scan_text_nodes`, `scan_nodes_by_types`: chunked scans for big trees.
- `export_node_as_image`: PNG / JPG / SVG / PDF export.

### Create and edit
- `create_frame`, `create_rectangle`, `create_text`, `create_section`, `create_component_instance`, `clone_node`.
- `set_fill_color`, `set_stroke_color`, `set_corner_radius`, `set_image_fill`.
- `move_node`, `resize_node`, `set_parent`, `rename_node`.
- `set_text_content`, `set_multiple_text_contents`.
- `set_layout_mode`, `set_padding`, `set_axis_align`, `set_layout_sizing`, `set_item_spacing` (auto-layout).
- `set_annotation`, `set_multiple_annotations`, `set_instance_overrides`.
- `set_default_connector`, `create_connections` (FigJam connectors).
- `set_focus`, `set_selections`.
- `delete_node`, `delete_multiple_nodes` (targets backed up first).

### Meta
- `run_command`: run any of the plugin's 130+ commands by name (`list_commands` lists them). See `src/cursor_mcp_plugin/COMMANDS.md`.
- `agent_status`: tell the designer what you are doing (start / step / end) in the plugin's Agent bar.
- `join_channel`: join another relay channel.

Prompts: `design_strategy`, `read_design_strategy`, `text_replacement_strategy`, `annotation_conversion_strategy`,
`swap_overrides_instances`, `reaction_to_connector_strategy`.

### Useful plugin commands (via `run_command` or batch steps)
`set_node_props` (any node props in bulk: x, y, width, height, fills, layoutSizing*, textTruncation, leadingTrim, swapComponentId ...),
`build_tree` (JSON layout tree -> editable layers), `import_svg`, `group_nodes`, `component_in_place`, `make_variants`,
`state_variants`, `set_instance_props`, `rename_many`, `recolor`, `text_highlight`, `set_gradient_fill`, `set_reactions`,
`paint_audit`, `copy_paints`, `dump_tree`, `create_page`, `list_pages`, `goto_node`, `backup_nodes`.

## Docs
- [docs/recipes.md](docs/recipes.md): working patterns (batch steps files, safe-edit protocol, dump/diff, backups, lint, componentize in place, tokens from config).
- [docs/extending.md](docs/extending.md): add a plugin command, expose it as an MCP tool, add a lint rule.
- [FIGMA-STRUCTURE.md](FIGMA-STRUCTURE.md): structure rules served by `structure_guide`.
- [src/cursor_mcp_plugin/README.md](src/cursor_mcp_plugin/README.md): plugin internals, build, usage stats.
- [examples/](examples/): neutral sample tokens and a steps-file generator. Examples only.

## Credits and licence
Based on [grab/cursor-talk-to-figma-mcp](https://github.com/grab/cursor-talk-to-figma-mcp) by Sonny Lazuardi and contributors
(including bulk text replacement and instance-override propagation by [@dusskapark](https://github.com/dusskapark)).
MIT licence, see [LICENSE](LICENSE). The upstream copyright notice is kept.
