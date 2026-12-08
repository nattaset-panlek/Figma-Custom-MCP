#!/usr/bin/env node
// Pull command usage counts from the Figma plugin (get_usage_stats) and save them to
// src/cursor_mcp_plugin/usage-stats.json, then rebuild COMMANDS.md sorted by usage.
// Usage: node scripts/usage-report.mjs [channel]      (plugin must be open + joined)
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { WebSocket } from "ws";

const channel = process.argv[2] || process.env.FIGMA_CHANNEL || "figma";
const PLUGIN = new URL("../src/cursor_mcp_plugin/", import.meta.url);
const ws = new WebSocket("ws://localhost:3055");
const send = (type, message) => ws.send(JSON.stringify({ id: randomUUID(), type, channel, message }));

ws.on("open", () => {
  send("join", {});
  const id = randomUUID();
  setTimeout(() => send("message", { id, command: "get_usage_stats", params: { commandId: id } }), 300);
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString()).message;
    if (!msg || msg.id !== id || (msg.result === undefined && msg.error === undefined)) return;
    if (msg.error) { console.error(msg.error); process.exit(1); }
    const byName = Object.fromEntries(msg.result.commands.map((c) => [c.name, c]));
    fs.writeFileSync(new URL("usage-stats.json", PLUGIN), JSON.stringify({ updated: new Date().toISOString(), total: msg.result.total, byName }, null, 1));
    console.log(`total calls ${msg.result.total}; top:`);
    for (const c of msg.result.commands.slice(0, 15)) console.log(`${String(c.calls).padStart(6)}  ${c.name}  (err ${c.errors}, ${c.avgMs}ms)`);
    execFileSync(process.execPath, [new URL("build.mjs", PLUGIN).pathname.replace(/^\/([A-Za-z]:)/, "$1")], { stdio: "inherit" });
    ws.close();
  });
  setTimeout(() => { console.error("timed out (is the plugin open and joined to channel " + channel + "?)"); process.exit(1); }, 15000);
});
ws.on("error", (e) => { console.error("Cannot reach relay:", e.message); process.exit(1); });
