# Extending

Three layers, each easy to extend:

| Layer | File(s) | Add here when |
|---|---|---|
| Plugin command | `src/cursor_mcp_plugin/src/commands/*.js` | you need new Figma API work (always start here) |
| MCP tool | `src/talk_to_figma_mcp/server.ts` or `claude-tools.ts` | the command is stable and agents should see it in the tool list |
| Batch / scripts | `scripts/`, your own `.work/*.json` or generators | you combine existing commands into a workflow |

Most new work needs only a plugin command: it is reachable from MCP right away through `run_command`, and from the batch runner.

## Add a plugin command
1. Pick a file in `src/cursor_mcp_plugin/src/commands/` (one area per file) or create one.
2. Write the function and register it:
   ```js
   // set_opacity_many: { items: [{ nodeId, opacity }], dryRun? } -> { results }
   async function setOpacityMany(params) {
     const out = [];
     for (const it of params.items || []) {
       const n = await figma.getNodeByIdAsync(it.nodeId);
       if (!n || !("opacity" in n)) { out.push({ id: it.nodeId, error: "no opacity" }); continue; }
       n.opacity = it.opacity;
       out.push({ id: n.id, name: n.name, opacity: n.opacity });
     }
     return { results: out };
   }
   register("set_opacity_many", async (params) => setOpacityMany(params));
   ```
   - Return plain JSON. Return ids and names of what you touched.
   - Don't hard-code node ids, colours, fonts or sizes: take them from `params`, with neutral defaults.
   - Load fonts before editing text (`await figma.loadFontAsync(t.fontName)`, or the helper in `src/lib/set-characters.js`).
   - Long loops: call `sendProgressUpdate(...)` (`src/core/10-progress.js`) so the caller's timeout keeps resetting.
3. Build: `npm run plugin:build` (or `plugin:watch`). This regenerates `code.js`, `ui.html` and `COMMANDS.md`.
   Never edit `code.js` / `ui.html` by hand. All files are concatenated into one scope (no imports), so helpers in `src/lib/` are global.
4. Figma reloads the plugin (Hot reload on) or run it again. Test:
   ```
   run_command {command: "set_opacity_many", params: {items: [{nodeId: "1:2", opacity: 0.5}], dryRun: true}}
   ```

### What you get for free (from `src/core/05-registry.js`)
- **dryRun**: when params have `dryRun: true`, the registry lists the targets (`nodeId`, `nodeIds`, `items[].nodeId`, ...) and the props
  that would be set, and does not run your handler (read-only commands run normally).
- **_changes**: for edit commands, a before/after diff of the targets is attached to the result.
- **Activity feed**: the plugin's Agent tab logs the call, time, nodes touched and errors.
- **Usage counts**: calls / errors / ms per command (`get_usage_stats`, `scripts/usage-report.mjs`).

### Safety flags
- Command deletes, replaces or detaches the nodes it is given? Add its name to `DESTRUCTIVE` in `05-registry.js` and a hint to
  `SAFE_ALTERNATIVE`. It will then need `allowDestroy: true`, and callers back up targets first.
- Read-only command? Start its name with `get_`, `find_`, `scan_`, `list_`, `describe`, `dump_`, `export_`, `lint_` or `read_`
  (see `READ_ONLY`), so it gets no diff and no "busy" state. The batch runner has the same pattern in `scripts/figma-batch.mjs`.

## Expose it as an MCP tool
Do this once a command is stable and worth listing for agents.
1. In `src/talk_to_figma_mcp/claude-tools.ts` (inside `registerClaudeTools`) or `server.ts`:
   ```ts
   server.tool(
     "set_opacity_many",
     "Set opacity on many nodes at once. Supports dryRun.",
     { items: z.array(z.object({ nodeId: z.string(), opacity: z.number().min(0).max(1) })), dryRun: z.boolean().optional() },
     async (p: any) => run("set_opacity_many", p)
   );
   ```
   (`run` sends the command to the plugin and formats the result; see the existing tools in `claude-tools.ts`.)
2. Add the name to `src/cursor_mcp_plugin/stable-commands.json`. Stable = don't change its params or result shape later.
3. `npm run build`, then restart your MCP client so it loads the new tool list.

## Add a lint rule
`src/cursor_mcp_plugin/src/commands/lint.js`: add a check in the walk that calls `add("rule-id", node, "detail")`, and add the id with a
one-line hint to `LINT_RULES` (served by the `lint_rules` command). Document it in `FIGMA-STRUCTURE.md` so `structure_guide` explains it.

## Change the structure rules
`FIGMA-STRUCTURE.md` is served as-is by `structure_guide`. Rewrite it for your team (screen sizes, naming scheme, component rules).

## Write a generator
Keep product data out of the tools. A generator is a small script that reads your tokens and content and writes a steps file:
see `examples/build-card.example.mjs`. Put your generators and data in your own project (or an `examples/`-style folder), not in
`src/`.

## Relay protocol (for other clients)
JSON over WebSocket on `ws://localhost:3055`:
1. `{ "id": "<uuid>", "type": "join", "channel": "figma" }`
2. `{ "id": "<uuid>", "type": "message", "channel": "figma", "message": { "id": "<uuid>", "command": "describe", "params": { "nodeId": "1:2", "commandId": "<uuid>" } } }`
3. The plugin answers in the same channel with a message carrying the same id and a `result` or `error`; long commands send progress messages first.
   If no plugin is in the channel, the Node relay answers with an error at once.
`scripts/figma-batch.mjs` is a complete small client to copy from.
