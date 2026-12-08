# Figma plugin (TalkToFigma) — structure & how it works

## Rule #1
`code.js` and `ui.html` are **build output**. Edit `src/` and `ui/`, then run:

```bash
node src/cursor_mcp_plugin/build.mjs          # once
node src/cursor_mcp_plugin/build.mjs --watch  # while editing
```
(or `npm run plugin:build` / `plugin:watch` from the repo root).

**Auto reload:** in Figma desktop turn on *Plugins → Development → Hot reload plugin* (one time).
Then every build that rewrites `code.js` / `ui.html` restarts the running plugin by itself; on restart
the plugin auto-connects to channel `figma` again. With `--watch` running, saving a file in `src/` or `ui/`
is enough. Manual fallback: Ctrl+Alt+P (Run last plugin).

## Data flow
```
Agent (Claude/Cursor)
  ├─ MCP tool call ──stdio──> server.ts ─┐
  └─ scripts/figma-batch.mjs ────────────┤  ws://localhost:3055 (socket.ts relay, channel e.g. "figma")
                                         v
                             ui.html (plugin UI, WebSocket client)
                                 │ postMessage {type:"execute-command", id, command, params}
                                 v
                             code.js  core/90-ui-bridge.js → handleCommand(command, params)
                                 │ COMMANDS[command].handler(params)   (core/05-registry.js)
                                 v
                             Figma Plugin API (edit nodes)
                                 │ return value (plain JSON)
                                 v
               {type:"command-result", id, result} or {type:"command-error", id, error}
                 → ui.html → relay → back to the caller with the same id
```
- **What the agent gets back**: the handler's return value as JSON. Read commands return node data
  (`id`, `name`, `type`, fills as hex, children…, see `lib/node-serialize.js`); edit commands usually
  return `{ id, name, ... }` of the changed/created node. Errors come back as `error` strings.
- **How it knows what is what**: by Figma node `id` (e.g. `"12:345"`). Read with `get_node_info` /
  `dump_tree`, then send edits with the same ids. In batch files, `"as": "x"` saves a result id and
  `"@x"` uses it in later steps.
- Long commands send `command_progress` messages (`core/10-progress.js`) that keep the caller's timeout alive.

## Folder layout
| path | what |
|---|---|
| `src/core/00-state.js` | plugin state (port) |
| `src/core/05-registry.js` | `register()`, `handleCommand()`, **usage counter**, `list_commands`, `get_usage_stats`, `reset_usage_stats` |
| `src/core/10-progress.js` | `sendProgressUpdate()` |
| `src/core/90-ui-bridge.js` | `showUI`, settings, message loop (loaded last) |
| `src/lib/*` | shared helpers: node→JSON, paints/gradients/base64, font-safe `setCharacters`, ids |
| `src/commands/*.js` | command implementations + their `register(...)` calls, grouped by area |
| `src/commands/navigation.js` | `goto_node` (any page, accepts `12:345`, `12-345` or Figma link); used by the UI **Tools → Go to** |
| `src/commands/selection-context.js` | `get_selection_context`: page, section, top frame, path, box, text of the selection + ready-to-paste `text`. The UI **Tools → Selected** shows it live; **Copy for AI** / **Copy IDs** / **JSON** copy it |
| `src/commands/quick-ops.js`, `components-extra.js`, `structure.js` | extra batch commands (grouping, components in place, variants, masks, grids, recolor ...) |
| `ui/ui.template.html` + `ui.css` + `ui.js` | plugin UI, inlined into `ui.html` |
| `COMMANDS.md` | auto-generated index: every command, file, tier, usage counts |
| `stable-commands.json` | which commands are stable (MCP tools) |

Build order = `core/0*` → `lib/*` → `commands/*` (alphabetical) → `core/9*`. All files share one global
scope (plain concatenation, no imports), so a function in any file can call any other.

## Add a command
1. Pick/create a file in `src/commands/` (one area per file).
2. Write it and register it:
   ```js
   async function myThing(params) { const n = await figma.getNodeByIdAsync(params.nodeId); /*...*/ return { id: n.id }; }
   register("my_thing", async (params) => myThing(params));
   ```
3. `node build.mjs` → it appears in `COMMANDS.md`. Duplicate names fail at load.
4. To expose as an MCP tool, also add it to `../talk_to_figma_mcp/server.ts` and to `stable-commands.json`.
   Otherwise call it via `scripts/figma-batch.mjs`.

## Usage tracking (numbers, automatic)
- **Plugin side** (every call from MCP or batch): `handleCommand` counts calls / errors / total ms per
  command into `figma.clientStorage["usageStats"]`. Query with command `get_usage_stats`.
  `node scripts/usage-report.mjs [channel]` saves it to `usage-stats.json` and rebuilds `COMMANDS.md` sorted by use.
- **Agent side**: `scripts/figma-batch.mjs` adds each step to `usage-agents.json` as
  `{ agentName: { command: { calls, errors } } }`. Agents set their name: `AGENT_NAME=claude node scripts/figma-batch.mjs steps.json`.
- Use these numbers to decide which batch tools to promote to stable or delete.

## Fast reading, safety, Agent bar
Files: `src/lib/describe.js` (one-line node summary, snapshot signature),
`src/commands/read-fast.js` (describe, get_texts, find_nodes, snapshot, diff_since, backup_nodes, summarize_nodes, ping),
`src/commands/lint.js` (lint_structure, read-only), `src/core/05-registry.js` (DESTRUCTIVE block, dryRun, `_changes`,
activity feed, agent_status), `ui/ui.js` end (Agent bar + Agent tab).
- New destructive command? Add its name to `DESTRUCTIVE` in `05-registry.js` and a safe alternative to `SAFE_ALTERNATIVE`.
- New read-only command? Name it `get_/find_/describe/...` (see `READ_ONLY`) so it gets no diff and no "busy" state.

## Stability tiers
- **stable**: listed in `stable-commands.json` (MCP tools + meta). Do not change params or result shape.
- **batch**: everything else; callable with `run_command` or `figma-batch.mjs`; may change. Promote a batch command to
  stable when it proves useful (see `docs/extending.md`).
