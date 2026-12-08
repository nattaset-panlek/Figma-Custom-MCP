#!/bin/bash
# Install, build, and write MCP configs that point at this checkout's dist/server.js.
set -e
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

if command -v bun >/dev/null 2>&1; then bun install && bun run build; else npm install && npm run build; fi
node src/cursor_mcp_plugin/build.mjs

MCP_CONFIG="{
  \"mcpServers\": {
    \"FigmaCustomMCP\": {
      \"command\": \"node\",
      \"args\": [\"$ROOT/dist/server.js\"]
    }
  }
}"

mkdir -p .cursor
echo "$MCP_CONFIG" > .cursor/mcp.json
echo "Cursor MCP config written to .cursor/mcp.json"
echo "$MCP_CONFIG" > .mcp.json
echo "Claude Code MCP config written to .mcp.json"
