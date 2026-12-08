# AGENTS.md

Guidance for AI agents working **on this repo** and **with this MCP** on design files.

## Repo layout
- `src/talk_to_figma_mcp/server.ts`: MCP server (stdio). Upstream tools + prompts. `claude-tools.ts`: compact read, safety, status tools.
- `src/socket.ts` (Bun) / `scripts/socket-node.mjs` (Node): WebSocket relay on port 3055, channel-based.
- `src/cursor_mcp_plugin/`: Figma plugin. `code.js` and `ui.html` are **built** from `src/` and `ui/` by `build.mjs`; never edit them by hand.
- `scripts/figma-batch.mjs`: runs a JSON steps file through the relay. `scripts/usage-report.mjs`: plugin usage counts.
- `FIGMA-STRUCTURE.md`: structure rules served by `structure_guide`. `docs/`: recipes and extending guide. `examples/`: samples only.

## Build
```bash
npm install
npm run build          # server -> dist/
npm run plugin:build   # plugin -> code.js, ui.html, COMMANDS.md
npm run socket:node    # relay
```
No test suite. Check plugin syntax with `node --check src/cursor_mcp_plugin/code.js`.

## Conventions
- Logs go to stderr; stdout is MCP protocol only.
- Tool params are Zod-validated. Colours are RGBA 0-1 in the Figma API; many plugin commands also accept hex.
- Keep tools product-neutral: no hard-coded node ids, file keys, colours, fonts or copy. Take them from params or config.
- Stable commands (`stable-commands.json`) keep their params and result shape.

## Working on a design file
Follow `docs/recipes.md`: `figma_status` first, `describe` before editing, `diff_since` for the designer's hand edits,
`dryRun` to preview, edit in place, no destructive commands on the designer's nodes, backups before deletes, `lint_structure` after.
