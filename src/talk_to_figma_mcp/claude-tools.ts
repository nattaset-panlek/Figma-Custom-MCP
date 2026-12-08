// Tools added for working with Claude on real design files (lessons from long real-project sessions):
// fast compact reading, edit-safety (backup, dry run, diffs), structure guide + lint, status.
// Registered from server.ts: registerClaudeTools(server, ctx).
import { z } from "zod";
import fs from "fs";
import path from "path";

export interface ClaudeToolsCtx {
  send: (command: string, params?: any, timeoutMs?: number) => Promise<any>;
  status: () => { relay: boolean; channel: string | null; defaultChannel: string; url: string };
  ensureChannel: () => Promise<void>;
}

// Commands that delete/replace their targets in the plugin (see plugin core/05-registry.js DESTRUCTIVE).
export const DELETES = new Set(["delete_node", "delete_multiple_nodes"]);

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => text(`Error: ${e instanceof Error ? e.message : String(e)}`);

function repoRoot(): string {
  return path.resolve(path.dirname(process.argv[1] || "."), "..");
}

function loadGuide(): string {
  try { return fs.readFileSync(path.join(repoRoot(), "FIGMA-STRUCTURE.md"), "utf8"); }
  catch { return "FIGMA-STRUCTURE.md not found in the repo root. Rules: frames only for screens, auto-layout and clipping; sections as named Groups; shapes as Rectangles; shared parts as components (component_in_place); edit in place, never delete/replace user nodes."; }
}

export function backupDir(): string {
  if (process.env.FIGMA_BACKUP_DIR) return process.env.FIGMA_BACKUP_DIR;
  const repo = repoRoot();
  return path.join(repo, ".work", "backup"); // dist/server.js -> repo root
}

export function targetIds(params: any): string[] {
  const p = params || {};
  const ids: string[] = [];
  const push = (v: any) => { if (typeof v === "string" && /^I?\d+[:;-]/.test(v)) ids.push(v.replace(/-/g, ":")); };
  ["nodeId", "targetId", "setId", "instanceId"].forEach((k) => push(p[k]));
  ["nodeIds", "targetIds", "ids", "rootIds", "instanceIds"].forEach((k) => Array.isArray(p[k]) && p[k].forEach(push));
  if (Array.isArray(p.items)) p.items.forEach((it: any) => it && push(it.nodeId));
  return [...new Set(ids)];
}

// Ask the plugin for a text dump + PNG of each target and write them to <backupDir>/<date>-<cmd>/.
export async function backupNodes(send: ClaudeToolsCtx["send"], ids: string[], label: string): Promise<string> {
  if (!ids.length) return "no targets to back up";
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const dir = path.join(backupDir(), `${stamp}-${label}`);
  fs.mkdirSync(dir, { recursive: true });
  const res = await send("backup_nodes", { nodeIds: ids, png: true, scale: 0.5 }, 120000);
  const written: string[] = [];
  for (const it of res.items || []) {
    if (it.missing) { written.push(`${it.id} (missing)`); continue; }
    const base = path.join(dir, String(it.id).replace(/[:;]/g, "-"));
    const meta = { ...it }; delete meta.png;
    fs.writeFileSync(base + ".json", JSON.stringify(meta, null, 1));
    fs.writeFileSync(base + ".txt", `${it.path} / ${it.name}\nparent ${it.parent} index ${it.index}\n\n${it.lines}\n`);
    if (it.png) fs.writeFileSync(base + ".png", Buffer.from(it.png, "base64"));
    written.push(it.id);
  }
  return `backup ${dir} (${written.join(", ")})`;
}

function compact(result: any): string {
  if (result == null) return "ok";
  if (typeof result === "string") return result;
  // put multi-line "lines"/"issues" fields last and unescaped: easier and cheaper to read
  const { lines, issues, ...rest } = result as any;
  let out = Object.keys(rest).length ? JSON.stringify(rest) : "";
  if (typeof issues === "string" && issues) out += "\n" + issues;
  if (typeof lines === "string" && lines) out += "\n" + lines;
  return out.trim();
}

export function registerClaudeTools(server: any, ctx: ClaudeToolsCtx) {
  const { send } = ctx;
  const run = async (cmd: string, params: any, timeout = 60000) => {
    try { return text(compact(await send(cmd, params, timeout))); } catch (e) { return fail(e); }
  };

  server.tool(
    "figma_status",
    "Check the Figma link before work: relay up? channel joined? plugin open and answering? Gives file, page, selection and a fix hint when something is missing. Call this first in a session.",
    {},
    async () => {
      const s = ctx.status();
      const lines = [`relay ${s.url}: ${s.relay ? "connected" : "NOT connected"}`, `channel: ${s.channel || "none"} (default ${s.defaultChannel})`];
      if (!s.relay) {
        lines.push("Fix: start the relay: `npm run socket:node` in cursor-talk-to-figma-mcp (port 3055).");
        return text(lines.join("\n"));
      }
      try {
        await ctx.ensureChannel();
        const p = await send("ping", {}, 5000);
        lines.push(`plugin: OK, file "${p.file}", page ${p.page.name} (${p.page.id}), ${p.commands} commands`);
        lines.push(`selection: ${p.selection.length ? p.selection.join(" | ") : "none"}`);
      } catch (e) {
        lines.push(`plugin: NOT answering (${e instanceof Error ? e.message : e})`);
        lines.push(`Fix: in Figma run Plugins > Development > TalkToFigma; it auto-joins channel "${s.defaultChannel}". Then call figma_status again.`);
      }
      return text(lines.join("\n"));
    }
  );

  server.tool(
    "describe",
    "FAST compact read of a frame: one line per node `id TYPE \"name\" x,y wxh | layout | fill | stroke | radius | fx | text+font | instance`. Use this instead of get_node_info/read_my_design and before looking at any image. depth 2-3 is usually enough; describe a child id to go deeper. snapshot:true also stores a snapshot for diff_since.",
    {
      nodeId: z.string().optional().describe("Node id (12:345 or 12-345). Empty = current selection."),
      depth: z.number().optional().describe("Levels below the node (default 3)"),
      maxNodes: z.number().optional().describe("Cap on lines (default 300)"),
      fields: z.array(z.enum(["box", "layout", "fill", "stroke", "radius", "fx", "text", "inst", "cons", "abs"])).optional().describe("Only these fields (default all except cons/abs)"),
      expandInstances: z.boolean().optional().describe("Also list layers inside instances (default false)"),
      includeHidden: z.boolean().optional().describe("Include hidden layers (default true, marked HIDDEN)"),
      abs: z.boolean().optional().describe("Absolute canvas coordinates instead of parent-relative"),
      snapshot: z.boolean().optional().describe("Store a snapshot; returns snapshotId for diff_since"),
    },
    async (p: any) => run("describe", p)
  );

  server.tool(
    "get_texts",
    "All TEXT layers under a node (instances included), one per line: id, name, box, colour, \"text\", font family style size/lineHeight, align. Cheap way to check copy and type styles.",
    { nodeId: z.string().optional(), includeHidden: z.boolean().optional(), maxChars: z.number().optional() },
    async (p: any) => run("get_texts", p)
  );

  server.tool(
    "find_nodes",
    "Search layers by name regex, type, text content or hidden state under a node (default: current page). Returns compact lines with the layer path.",
    {
      nodeId: z.string().optional(),
      name: z.string().optional().describe("Regex on layer name (case-insensitive)"),
      type: z.union([z.string(), z.array(z.string())]).optional().describe("FRAME, GROUP, TEXT, INSTANCE, COMPONENT, RECTANGLE ..."),
      text: z.string().optional().describe("Substring of TEXT content"),
      hidden: z.boolean().optional().describe("true = only hidden layers"),
      inInstances: z.boolean().optional(),
      limit: z.number().optional(),
    },
    async (p: any) => run("find_nodes", p, 120000)
  );

  server.tool(
    "snapshot",
    "Store a snapshot of a node's subtree (in the plugin). Later call diff_since to see exactly what the user changed by hand in between. Take one at the end of every turn that edits a frame.",
    { nodeId: z.string().optional() },
    async (p: any) => run("snapshot", p)
  );

  server.tool(
    "diff_since",
    "What changed under the snapshot's root since the snapshot (user's manual edits): changed fields before->after, added and removed layers. Call at the start of a turn before editing a frame you touched earlier; never overwrite those changes.",
    { snapshotId: z.string(), refresh: z.boolean().optional().describe("Also take a new snapshot") },
    async (p: any) => run("diff_since", p)
  );

  server.tool(
    "lint_structure",
    "READ-ONLY layer-hygiene check (changes nothing): childless frames that should be Rectangles, frames that should be Groups, default names, middle dots, nested screens, loose layers, hidden layers, chip text off-centre, detached copies. Returns counts, hints and one issue per line.",
    {
      nodeId: z.string().optional(),
      rules: z.array(z.string()).optional().describe("Run only these rule ids"),
      limit: z.number().optional(),
    },
    async (p: any) => run("lint_structure", p, 120000)
  );

  server.tool(
    "structure_guide",
    "How to structure Figma content: when to use Frame vs Group vs Section vs Component vs auto-layout, effects, image fills, masks, naming; the safe-edit protocol. Read once before building or restructuring.",
    { topic: z.string().optional().describe("Optional keyword to return only matching sections") },
    async ({ topic }: any) => {
      const STRUCTURE_GUIDE = loadGuide();
      if (!topic) return text(STRUCTURE_GUIDE);
      const q = String(topic).toLowerCase();
      const all = STRUCTURE_GUIDE.split(/\n(?=## )/);
      const byHead = all.filter((s) => s.split("\n")[0].toLowerCase().includes(q));
      const parts = byHead.length ? byHead : all.filter((s) => s.toLowerCase().includes(q));
      return text(parts.length ? parts.join("\n") : STRUCTURE_GUIDE);
    }
  );

  server.tool(
    "agent_status",
    "Show the user what you are doing in the plugin's Agent bar: state start (label, total steps) / step (step n) / end. While a task is open the bar says 'wait before editing'; 'end' says 'safe to edit'. Use start/end around multi-step edits.",
    {
      state: z.enum(["start", "step", "end", "note"]),
      label: z.string().optional(),
      step: z.number().optional(),
      total: z.number().optional(),
    },
    async (p: any) => run("agent_status", { agent: process.env.AGENT_NAME || "Agent", ...p })
  );

  server.tool(
    "run_command",
    "Run ANY plugin command by name (130+: dump_tree, set_node_props, group_nodes, component_in_place, rename_many, ...; list with command 'list_commands'). Safety: destructive commands are BLOCKED unless allowDestroy:true, and then their targets are backed up first (PNG + text dump in .work/backup). dryRun:true shows targets without changing anything. Edit results include _changes (before -> after).",
    {
      command: z.string(),
      params: z.record(z.any()).optional(),
      timeoutMs: z.number().optional(),
    },
    async ({ command, params, timeoutMs }: any) => {
      const p = params || {};
      try {
        let note = "";
        if ((p.allowDestroy === true || DELETES.has(command)) && !p.dryRun) note = (await backupNodes(send, targetIds(p), command)) + "\n";
        const r = await send(command, p, timeoutMs || 60000);
        return text(note + compact(r));
      } catch (e) { return fail(e); }
    }
  );
}
