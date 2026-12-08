// Command registry + usage counter.
// Every command file calls register("name", async (params, command) => ...).
// handleCommand() looks the name up, runs it, and counts calls / errors / time.

const COMMANDS = Object.create(null);

function register(name, handler, meta = {}) {
  if (COMMANDS[name]) throw new Error(`Duplicate command: ${name}`);
  COMMANDS[name] = { handler, meta };
}

// ---- usage stats (persisted in figma.clientStorage "usageStats") ----
// shape: { [command]: { n: calls, err: errors, ms: totalMs, last: epochMs } }
const usage = { stats: {}, dirty: false, timer: null, loaded: false };

(async () => {
  try {
    const saved = await figma.clientStorage.getAsync("usageStats");
    if (saved && typeof saved === "object") {
      for (const [k, v] of Object.entries(saved)) {
        const cur = usage.stats[k];
        usage.stats[k] = cur
          ? { n: v.n + cur.n, err: v.err + cur.err, ms: v.ms + cur.ms, last: Math.max(v.last, cur.last) }
          : v;
      }
    }
  } catch (e) {
    console.warn("usage load failed", e);
  }
  usage.loaded = true;
})();

function countUsage(command, ms, failed) {
  const s = usage.stats[command] || (usage.stats[command] = { n: 0, err: 0, ms: 0, last: 0 });
  s.n++;
  if (failed) s.err++;
  s.ms += Math.round(ms);
  s.last = Date.now();
  if (!usage.timer) {
    usage.timer = setTimeout(() => {
      usage.timer = null;
      if (!usage.loaded) return; // retry on next call so saved data is not overwritten
      figma.clientStorage.setAsync("usageStats", usage.stats).catch(() => {});
    }, 2000);
  }
}

// ---- safety: destructive commands, dry run, post-edit diff, activity feed ----
// Commands that delete / replace / detach nodes they are given (user's manual edits can be lost).
// They refuse to run unless params.allowDestroy === true. Callers (server, figma-batch) back up targets first.
const DESTRUCTIVE = new Set([
  "componentize", "replace_node", "replace_with_instance", "swap_instances", "group_to_frame",
  "frame_to_rect", "clear_children", "keep_children", "detach_one", "dissolve_components", "drop_variants",
  "drop_set_prop", "glyph_swap", "icon_compose", "remove_row", "svg_replace", "set_relayout",
  "combine_variants",
]);
// Plain deletes: allowed, but callers back up targets first.
const DELETES = new Set(["delete_node", "delete_multiple_nodes"]);
const SAFE_ALTERNATIVE = {
  componentize: "component_in_place (keeps the node, id and position)",
  group_to_frame: "wrap children in a new frame/group instead of converting",
  frame_to_rect: "only on nodes you created; for user nodes ask first",
  detach_one: "set_instance_props / text overrides keep the instance",
  swap_instances: "set_instance_props (variant props) keeps overrides",
};
// Read-only commands: no diff, no activity noise beyond one line.
const READ_ONLY = /^(summarize_nodes|get_|scan_|list_|find_|describe|dump_|export_|lint_|read_|ping|snapshot|diff_since|backup_nodes|font_find|font_probe|paint_audit|component_usage|hidden_children|agent_status|goto_node)/;

function targetIdsOf(params) {
  const p = params || {};
  const ids = [];
  const push = (v) => { if (typeof v === "string" && /^I?\d+[:;-]/.test(v)) ids.push(v.replace(/-/g, ":")); };
  ["nodeId", "targetId", "setId", "instanceId", "parentId"].forEach((k) => push(p[k]));
  ["nodeIds", "targetIds", "ids", "rootIds", "instanceIds"].forEach((k) => Array.isArray(p[k]) && p[k].forEach(push));
  if (Array.isArray(p.items)) p.items.forEach((it) => it && push(it.nodeId));
  return [...new Set(ids)];
}

async function sigMap(ids, max) {
  const out = {};
  let n = 0;
  for (const id of ids) {
    const root = await figma.getNodeByIdAsync(id);
    if (!root) continue;
    const stack = [root];
    while (stack.length && n < max) {
      const x = stack.pop(); out[x.id] = nodeSig(x); n++;
      if ("children" in x && x.type !== "INSTANCE") for (const c of x.children) stack.push(c);
    }
  }
  return out;
}

function diffSigs(before, after) {
  const lines = [];
  for (const [id, b] of Object.entries(before)) {
    const a = after[id];
    if (!a) { lines.push(`- ${id} ${b.type} ${JSON.stringify(b.name)} removed`); continue; }
    const ch = [];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) ch.push(`${k}: ${JSON.stringify(b[k])} -> ${JSON.stringify(a[k])}`);
    }
    if (ch.length) lines.push(`~ ${id} ${JSON.stringify(a.name)} ${ch.join("; ")}`);
  }
  for (const [id, a] of Object.entries(after)) if (!before[id]) lines.push(`+ ${id} ${a.type} ${JSON.stringify(a.name)}`);
  return lines;
}

// Activity feed for the plugin UI (Agent tab): what runs now, step x/y, done.
const activity = { seq: 0, running: 0 };
function postActivity(ev) {
  try { figma.ui.postMessage(Object.assign({ type: "activity", t: Date.now() }, ev)); } catch (e) {}
}

async function handleCommand(command, params) {
  const entry = COMMANDS[command];
  if (!entry) throw new Error(`Unknown command: ${command}. Use list_commands.`);
  const p = params || {};
  const isRead = READ_ONLY.test(command);
  if (DESTRUCTIVE.has(command) && p.allowDestroy !== true && !p.dryRun) {
    throw new Error(`BLOCKED: ${command} deletes or replaces the nodes it is given (manual edits can be lost). ` +
      `Safer: ${SAFE_ALTERNATIVE[command] || "an in-place edit"}. To run anyway: back up the targets and pass allowDestroy:true.`);
  }
  const targets = isRead ? [] : targetIdsOf(p);
  if (p.dryRun && !isRead) {
    const lines = [];
    const opt = { fieldSet: _fieldSet(DESCRIBE_DEFAULT_FIELDS), maxChars: 60 };
    for (const id of targets.slice(0, 50)) {
      const n = await figma.getNodeByIdAsync(id);
      lines.push(n ? await describeLine(n, opt) : `${id} NOT FOUND`);
    }
    const props = Array.isArray(p.items) ? p.items.slice(0, 50).map((it) => it && it.props ? `${it.nodeId}: set ${Object.keys(it.props).join(",")}` : "").filter(Boolean) : [];
    return { dryRun: true, command, destructive: DESTRUCTIVE.has(command) || DELETES.has(command), targets: lines.join("\n"), props: props.join("\n"), note: "Nothing was changed." };
  }
  const seq = ++activity.seq;
  activity.running++;
  postActivity({ phase: "start", seq, command, read: isRead, targets: targets.length });
  const t0 = Date.now();
  const before = targets.length && targets.length <= 50 && p.diff !== false ? await sigMap(targets, 400) : null;
  try {
    const result = await entry.handler(p, command);
    countUsage(command, Date.now() - t0, false);
    if (before && result && typeof result === "object" && !Array.isArray(result)) {
      const after = await sigMap(targets, 400);
      // newly created direct children of targets show as "+"
      const changes = diffSigs(before, after);
      if (changes.length) result._changes = changes.length > 80 ? changes.slice(0, 80).concat([`… ${changes.length - 80} more`]) : changes;
      else result._changes = ["(no visible change on target nodes)"];
    }
    activity.running--;
    postActivity({ phase: "end", seq, command, ms: Date.now() - t0, read: isRead, changes: result && result._changes ? result._changes.length : undefined });
    return result;
  } catch (e) {
    countUsage(command, Date.now() - t0, true);
    activity.running--;
    postActivity({ phase: "error", seq, command, ms: Date.now() - t0, error: String(e && e.message || e).slice(0, 200) });
    throw e;
  }
}

// agent_status {state:"start"|"step"|"end"|"note", agent?, label?, step?, total?}
// Lets a batch / agent tell the user what it is doing. "end" shows "done, safe to edit".
register("agent_status", async (params) => {
  const p = params || {};
  postActivity({ phase: "agent", state: p.state || "note", agent: p.agent || "agent", label: p.label || "", step: p.step, total: p.total });
  if (p.state === "end") figma.notify(`${p.agent || "Agent"} done${p.label ? ": " + p.label : ""}. Safe to edit.`, { timeout: 4000 });
  if (p.state === "start") figma.notify(`${p.agent || "Agent"} working${p.label ? ": " + p.label : ""}. Please wait before editing.`, { timeout: 3000 });
  return { ok: true };
});

// ---- meta commands ----
register("list_commands", async () => ({ commands: Object.keys(COMMANDS).sort() }));

register("get_usage_stats", async (params) => {
  const rows = Object.entries(usage.stats).map(([name, s]) => ({
    name, calls: s.n, errors: s.err, avgMs: s.n ? Math.round(s.ms / s.n) : 0, last: s.last,
  }));
  rows.sort((a, b) => b.calls - a.calls);
  return { total: rows.reduce((a, r) => a + r.calls, 0), commands: rows.slice(0, (params && params.limit) || rows.length) };
});

register("reset_usage_stats", async () => {
  usage.stats = {};
  await figma.clientStorage.setAsync("usageStats", {});
  return { ok: true };
});
