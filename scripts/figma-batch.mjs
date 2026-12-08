#!/usr/bin/env node
// Run a batch of the plugin's commands (create_frame, clone_node, set_node_props, describe, ...)
// through the local relay, without restarting the MCP server.
//
// Usage: node scripts/figma-batch.mjs <steps.json> [channel] [--dry] [--report out.json] [--label "text"] [--quiet]
// steps.json: [{ "as": "bg", "cmd": "create_frame", "params": { ... } }, ...]
//   "@name" in params = id returned by the step saved `as: "name"`.  { "$file": "x.png" } = that file as base64.
//   "save": "out.png" writes an exported image, "saveJson": "out.json" writes the raw result, "raw": true sends params untouched.
// Env: KEEP_GOING=1 (skip failed steps), STEP_TIMEOUT=<ms> (default 60000), AGENT_NAME=<who> (usage log + plugin Agent bar),
//      FIGMA_BACKUP_DIR=<dir> (default <cwd>/.work/backup).
//
// What it adds (2026-12 update):
// - checks the plugin answers (ping) before step 1, with a fix hint if not
// - shows "Agent working: label step n/N" in the plugin's Agent bar, and "done, safe to edit" at the end
// - backs up targets (PNG + text dump) before delete_* and any step with allowDestroy:true
// - per step: id, name, type, box and the plugin's _changes (before -> after); errors per step with the cause
// - end: one line per created/returned node, and an optional JSON report (--report)
// - --dry: every edit step runs as dryRun (nothing changes; shows targets)
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const has = (name) => { const i = argv.indexOf(name); if (i < 0) return false; argv.splice(i, 1); return true; };
const reportPath = flag("--report");
const label = flag("--label");
const dry = has("--dry");
const quiet = has("--quiet");
const [stepsPath, channel = process.env.FIGMA_CHANNEL || "figma"] = argv;
if (!stepsPath) {
  console.error("Usage: node scripts/figma-batch.mjs <steps.json> [channel] [--dry] [--report out.json] [--label text] [--quiet]");
  process.exit(1);
}
const steps = JSON.parse(fs.readFileSync(stepsPath, "utf8"));
const ids = {};
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const DELETES = new Set(["delete_node", "delete_multiple_nodes"]);
const READ = /^(summarize_nodes|get_|scan_|list_|find_|describe|dump_|export_|lint_|read_|ping|snapshot|diff_since|backup_nodes|font_find|paint_audit|component_usage|hidden_children|agent_status|goto_node)/;

function resolve(v) {
  if (typeof v === "string" && v.startsWith("@")) {
    if (!(v.slice(1) in ids)) throw new Error(`Unknown reference ${v}`);
    return ids[v.slice(1)];
  }
  if (Array.isArray(v)) return v.map(resolve);
  if (v && typeof v === "object") {
    if (typeof v.$file === "string") return fs.readFileSync(v.$file).toString("base64");
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]));
  }
  return v;
}

function targetIds(p) {
  const out = [];
  const push = (v) => { if (typeof v === "string" && /^I?\d+[:;-]/.test(v)) out.push(v.replace(/-/g, ":")); };
  ["nodeId", "targetId", "setId", "instanceId"].forEach((k) => push(p?.[k]));
  ["nodeIds", "targetIds", "ids", "rootIds", "instanceIds"].forEach((k) => Array.isArray(p?.[k]) && p[k].forEach(push));
  if (Array.isArray(p?.items)) p.items.forEach((it) => it && push(it.nodeId));
  return [...new Set(out)];
}

function backupDir() {
  if (process.env.FIGMA_BACKUP_DIR) return process.env.FIGMA_BACKUP_DIR;
  return path.join(process.cwd(), ".work", "backup");
}

// Agent-side usage log: counts each step per agent (AGENT_NAME env, default "unknown")
// into src/cursor_mcp_plugin/usage-agents.json as numbers. See src/cursor_mcp_plugin/README.md.
const USAGE_FILE = path.join(REPO, "src/cursor_mcp_plugin/usage-agents.json");
const agentName = process.env.AGENT_NAME || "unknown";
function logUsage(cmd, ok) {
  try {
    let u = {};
    try { u = JSON.parse(fs.readFileSync(USAGE_FILE, "utf8")); } catch {}
    const a = (u[agentName] ??= {});
    const c = (a[cmd] ??= { calls: 0, errors: 0 });
    c.calls++; if (!ok) c.errors++;
    fs.writeFileSync(USAGE_FILE, JSON.stringify(u, null, 1));
  } catch {}
}

const ws = new WebSocket("ws://localhost:3055");
const pending = new Map();

function send(command, params, timeout = +(process.env.STEP_TIMEOUT || 60000)) {
  const id = randomUUID();
  const isJoin = command === "join";
  ws.send(JSON.stringify({ id, type: isJoin ? "join" : "message", channel, message: { id, command, params: { ...params, commandId: id } } }));
  return new Promise((res, rej) => {
    const timer = setTimeout(() => { pending.delete(id); rej(new Error(`${command} timed out after ${timeout / 1000}s`)); }, timeout);
    pending.set(id, { res, rej, timer });
  });
}

ws.on("message", (raw) => {
  const data = JSON.parse(raw.toString());
  const msg = data.message;
  if (!msg || typeof msg !== "object" || !msg.id || !pending.has(msg.id)) return;
  if (msg.result === undefined && msg.error === undefined) return; // our own echo / progress
  const p = pending.get(msg.id);
  pending.delete(msg.id);
  clearTimeout(p.timer);
  msg.error ? p.rej(new Error(msg.error)) : p.res(msg.result);
});

const short = (s, n = 160) => (s.length > n ? s.slice(0, n) + "…" : s);
function stepLine(r) {
  if (!r || typeof r !== "object") return "ok";
  const id = r.id || r.nodeId || r.setId;
  const bits = [];
  if (id) bits.push(id);
  if (r.name) bits.push(JSON.stringify(r.name));
  if (r.type) bits.push(r.type);
  if (r.x !== undefined && r.width !== undefined) bits.push(`${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  if (Array.isArray(r.results)) {
    const bad = r.results.filter((x) => x && x.success === false);
    bits.push(`${r.results.length - bad.length}/${r.results.length} ok`);
    for (const b of bad.slice(0, 5)) bits.push(`FAIL ${b.nodeId || ""} ${b.error || ""}`);
  }
  if (r.dryRun) bits.push("DRY RUN (nothing changed)");
  if (r.count !== undefined && r.lines !== undefined) bits.push(`${r.count} lines`);
  return bits.length ? bits.join(" ") : "ok";
}

async function backup(ids, cmd) {
  if (!ids.length) return null;
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const dir = path.join(backupDir(), `${stamp}-${cmd}`);
  fs.mkdirSync(dir, { recursive: true });
  const res = await send("backup_nodes", { nodeIds: ids, png: true, scale: 0.5 }, 120000);
  for (const it of res.items || []) {
    if (it.missing) continue;
    const base = path.join(dir, String(it.id).replace(/[:;]/g, "-"));
    const { png, ...meta } = it;
    fs.writeFileSync(base + ".json", JSON.stringify(meta, null, 1));
    fs.writeFileSync(base + ".txt", `${it.path} / ${it.name}\nparent ${it.parent} index ${it.index}\n\n${it.lines}\n`);
    if (png) fs.writeFileSync(base + ".png", Buffer.from(png, "base64"));
  }
  return dir;
}

ws.on("open", async () => {
  const report = { file: stepsPath, channel, dry, startedAt: new Date().toISOString(), steps: [], ids, backups: [] };
  const taskLabel = label || path.basename(stepsPath);
  let statusOn = false;
  const status = (p) => (statusOn ? send("agent_status", { agent: agentName === "unknown" ? "Agent" : agentName, ...p }, 5000).catch(() => {}) : null);
  try {
    await send("join", { channel }, 5000);
    try {
      const ping = await send("ping", {}, 5000);
      if (!quiet) console.log(`plugin OK: "${ping.file}" page ${ping.page.name}`);
      statusOn = true;
    } catch (e) {
      if (/Unknown command: ping/.test(e.message)) console.log("plugin is an old build (no ping): reload the plugin in Figma");
      else throw new Error(`Figma plugin not answering on channel "${channel}": ${e.message}. Open Figma > Plugins > Development > TalkToFigma.`);
    }
    await status({ state: "start", label: taskLabel, total: steps.length });
    const keepGoing = process.env.KEEP_GOING === "1";
    let failed = 0;
    const touched = new Set();
    for (const [i, step] of steps.entries()) {
      const t0 = Date.now();
      const entry = { i: i + 1, cmd: step.cmd, as: step.as };
      report.steps.push(entry);
      try {
        let params = step.raw ? step.params || {} : resolve(step.params || {});
        if (dry && !READ.test(step.cmd)) params = { ...params, dryRun: true };
        if (statusOn && steps.length > 1) status({ state: "step", step: i + 1, total: steps.length, label: `${taskLabel}: ${step.cmd}` });
        if ((DELETES.has(step.cmd) || params.allowDestroy === true) && !params.dryRun) {
          const dir = await backup(targetIds(params), step.cmd);
          if (dir) { report.backups.push(dir); entry.backup = dir; console.log(`    backup -> ${dir}`); }
        }
        const result = await send(step.cmd, params);
        const id = result && (result.id || result.nodeId || result.setId);
        logUsage(step.cmd, true);
        if (step.as) ids[step.as] = id;
        if (id) touched.add(id);
        if (step.save && result?.imageData) fs.writeFileSync(step.save, Buffer.from(result.imageData, "base64"));
        if (step.saveJson) fs.writeFileSync(step.saveJson, JSON.stringify(result));
        entry.ok = true; entry.ms = Date.now() - t0; entry.id = id;
        if (result && result._changes) entry.changes = result._changes;
        console.log(`${String(i + 1).padStart(3)} ${step.cmd}${step.as ? ` [${step.as}]` : ""} -> ${short(stepLine(result))}`);
        if (!quiet && result && Array.isArray(result._changes)) {
          for (const c of result._changes.slice(0, 4)) console.log(`      ${short(c, 180)}`);
          if (result._changes.length > 4) console.log(`      … ${result._changes.length - 4} more changes${reportPath ? " (see report)" : ""}`);
        }
      } catch (err) {
        logUsage(step.cmd, false);
        entry.ok = false; entry.error = err.message; entry.ms = Date.now() - t0;
        console.log(`${String(i + 1).padStart(3)} ${step.cmd}${step.as ? ` [${step.as}]` : ""} FAILED: ${err.message}`);
        if (!keepGoing) throw new Error(`step ${i + 1} (${step.cmd}) failed; ${steps.length - i - 1} step(s) not run. Use KEEP_GOING=1 to skip failures.`);
        failed++;
      }
    }
    if (failed) console.log(`FAILED ${failed} step(s)`);
    if (touched.size && !quiet) {
      try {
        const s = await send("summarize_nodes", { nodeIds: [...touched].slice(0, 60) }, 20000);
        report.nodes = s.lines;
        console.log("NODES\n" + s.lines.split("\n").map((l) => "  " + short(l, 200)).join("\n"));
      } catch {}
    }
    console.log("IDS " + JSON.stringify(ids));
    await status({ state: "end", label: `${taskLabel}${failed ? ` (${failed} failed)` : ""}` });
  } catch (err) {
    console.error("FAILED:", err.message);
    report.error = err.message;
    await status({ state: "end", label: `${taskLabel} stopped: ${short(err.message, 60)}` });
    process.exitCode = 1;
  } finally {
    report.finishedAt = new Date().toISOString();
    if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 1));
    ws.close();
  }
});
ws.on("error", (err) => {
  console.error(`Cannot reach relay ws://localhost:3055 (${err.message}). Start it: npm run socket:node`);
  process.exit(1);
});
