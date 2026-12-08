// Fast, compact reading for agents: describe, get_texts, find_nodes, snapshot / diff_since, backup_nodes, ping.
// All read-only (except snapshot, which only stores data in clientStorage).

// describe {nodeId?, depth=3, maxNodes=300, fields?, expandInstances=false, includeHidden=true, maxChars=60, abs=false, snapshot=false}
// -> { root, path, lines: "indented text, one node per line", count, truncated, snapshotId? }
register("describe", async (params) => {
  const p = params || {};
  const root = await resolveRoot(p.nodeId);
  const fields = Array.isArray(p.fields) && p.fields.length ? p.fields.slice() : DESCRIBE_DEFAULT_FIELDS.slice();
  if (p.abs) fields.push("abs");
  const opt = { fieldSet: _fieldSet(fields), maxChars: p.maxChars || 60 };
  const lines = [];
  const res = await walkLimited(root, {
    maxDepth: p.depth === undefined ? 3 : p.depth,
    maxNodes: p.maxNodes || 300,
    expandInstances: !!p.expandInstances,
    includeHidden: p.includeHidden !== false,
  }, async (n, d, more) => {
    if (!n) { lines.push("  ".repeat(d) + `… ${more} children (raise depth)`); return; }
    lines.push("  ".repeat(d) + (await describeLine(n, opt)));
  });
  if (res.truncated) lines.push(`… ${res.truncated}+ nodes not shown (raise maxNodes or describe a child)`);
  const out = { root: root.id, path: nodePath(root), count: res.count, truncated: res.truncated, lines: lines.join("\n") };
  if (p.snapshot) out.snapshotId = (await takeSnapshot(root, p.snapshotMax || 2000)).snapshotId;
  return out;
});

// get_texts {nodeId?, maxNodes=500, includeHidden=false} -> { count, lines } one TEXT per line (instances included)
register("get_texts", async (params) => {
  const p = params || {};
  const root = await resolveRoot(p.nodeId);
  const opt = { fieldSet: _fieldSet(["box", "fill", "text"]), maxChars: p.maxChars || 200 };
  const lines = [];
  const res = await walkLimited(root, { maxDepth: 99, maxNodes: p.maxNodes || 2000, expandInstances: true, includeHidden: !!p.includeHidden }, async (n) => {
    if (n && n.type === "TEXT") lines.push(await describeLine(n, opt));
  });
  return { root: root.id, count: lines.length, truncated: res.truncated, lines: lines.join("\n") };
});

// find_nodes {nodeId? (default current page), name?: regex, type?: "TEXT"|["FRAME",..], text?: substring, hidden?: bool, limit=50}
register("find_nodes", async (params) => {
  const p = params || {};
  const root = p.nodeId ? await resolveRoot(p.nodeId) : figma.currentPage;
  const nameRe = p.name ? new RegExp(p.name, p.flags || "i") : null;
  const types = p.type ? new Set([].concat(p.type)) : null;
  const textQ = p.text ? String(p.text).toLowerCase() : null;
  const limit = p.limit || 50;
  const opt = { fieldSet: _fieldSet(["box", "text", "inst"]), maxChars: 40 };
  const hits = [];
  let scanned = 0;
  const test = (n) => {
    if (types && !types.has(n.type)) return false;
    if (nameRe && !nameRe.test(n.name)) return false;
    if (textQ && !(n.type === "TEXT" && n.characters.toLowerCase().includes(textQ))) return false;
    if (p.hidden === true && n.visible !== false) return false;
    return true;
  };
  const stack = [root];
  while (stack.length && hits.length < limit) {
    const n = stack.pop();
    scanned++;
    if (n !== root && test(n)) hits.push((await describeLine(n, opt)) + "  @ " + nodePath(n, true));
    if ("children" in n && (p.inInstances || n.type !== "INSTANCE")) for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
    if (scanned % 2000 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  return { root: root.id, count: hits.length, more: stack.length > 0 && hits.length >= limit, scanned, lines: hits.join("\n") };
});

// ---- snapshot / diff_since (detect the user's manual edits between turns) ----
async function takeSnapshot(root, max) {
  const sigs = {};
  let n = 0;
  const stack = [root];
  while (stack.length && n < max) {
    const x = stack.pop();
    sigs[x.id] = nodeSig(x); n++;
    if ("children" in x && x.type !== "INSTANCE") for (const c of x.children) stack.push(c);
    else if (x.type === "INSTANCE") for (const t of x.findAll((m) => m.type === "TEXT")) { sigs[t.id] = nodeSig(t); n++; }
  }
  const snapshotId = "s" + Date.now().toString(36);
  const index = (await figma.clientStorage.getAsync("snapIndex")) || [];
  index.push(snapshotId);
  while (index.length > 12) { const old = index.shift(); await figma.clientStorage.deleteAsync("snap:" + old); }
  await figma.clientStorage.setAsync("snap:" + snapshotId, { rootId: root.id, at: Date.now(), sigs, partial: stack.length > 0 });
  await figma.clientStorage.setAsync("snapIndex", index);
  return { snapshotId, nodes: n, partial: stack.length > 0 };
}

register("snapshot", async (params) => {
  const root = await resolveRoot((params || {}).nodeId);
  return Object.assign({ root: root.id }, await takeSnapshot(root, (params || {}).max || 3000));
});

// diff_since {snapshotId, refresh=false} -> { changed:[{id,name,fields:{k:[before,after]}}], added, removed, summary }
register("diff_since", async (params) => {
  const p = params || {};
  const snap = await figma.clientStorage.getAsync("snap:" + p.snapshotId);
  if (!snap) throw new Error(`Snapshot ${p.snapshotId} not found (kept: last 12). Take a new one with snapshot/describe {snapshot:true}.`);
  const root = await figma.getNodeByIdAsync(snap.rootId);
  if (!root) return { rootRemoved: true, summary: "root node was deleted" };
  const now = {};
  const stack = [root];
  while (stack.length) {
    const x = stack.pop(); now[x.id] = nodeSig(x);
    if ("children" in x && x.type !== "INSTANCE") for (const c of x.children) stack.push(c);
    else if (x.type === "INSTANCE") for (const t of x.findAll((m) => m.type === "TEXT")) now[t.id] = nodeSig(t);
  }
  const changed = [], added = [], removed = [];
  for (const [id, b] of Object.entries(snap.sigs)) {
    const a = now[id];
    if (!a) { removed.push(`${id} ${b.type} ${JSON.stringify(b.name)}`); continue; }
    const fields = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) fields[k] = [b[k], a[k]];
    if (Object.keys(fields).length) changed.push({ id, name: a.name, fields });
  }
  if (!snap.partial) for (const [id, a] of Object.entries(now)) if (!snap.sigs[id]) added.push(`${id} ${a.type} ${JSON.stringify(a.name)}`);
  const out = {
    root: root.id, since: new Date(snap.at).toISOString(),
    summary: `${changed.length} changed, ${added.length} added, ${removed.length} removed`,
    changed: changed.slice(0, p.limit || 200), added: added.slice(0, 200), removed: removed.slice(0, 200),
  };
  if (p.refresh) out.newSnapshotId = (await takeSnapshot(root, 3000)).snapshotId;
  return out;
});

// backup_nodes {nodeIds, png=true, scale=0.5, depth=40} -> { items:[{id,name,path,lines,png?}] } (caller writes files)
register("backup_nodes", async (params) => {
  const p = params || {};
  const items = [];
  for (const id of p.nodeIds || []) {
    const n = await figma.getNodeByIdAsync(id);
    if (!n) { items.push({ id, missing: true }); continue; }
    const lines = [];
    const opt = { fieldSet: _fieldSet(DESCRIBE_DEFAULT_FIELDS.concat(["cons"])), maxChars: 500 };
    await walkLimited(n, { maxDepth: p.depth || 40, maxNodes: 5000, expandInstances: false }, async (x, d, more) => {
      lines.push("  ".repeat(d) + (x ? await describeLine(x, opt) : `… ${more} children`));
    });
    const it = { id: n.id, name: n.name, type: n.type, parent: n.parent ? n.parent.id : null, index: n.parent ? n.parent.children.indexOf(n) : -1, path: nodePath(n), lines: lines.join("\n") };
    if (p.png !== false && "exportAsync" in n && n.visible !== false && n.width > 0 && n.height > 0) {
      try { it.png = figma.base64Encode(await n.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: p.scale || 0.5 } })); }
      catch (e) { it.pngError = e.message; }
    }
    items.push(it);
  }
  return { items };
});

// ping -> who/where, used by figma_status and figma-batch to check the plugin is really there
register("ping", async () => ({
  ok: true, file: figma.root.name, page: { id: figma.currentPage.id, name: figma.currentPage.name },
  selection: figma.currentPage.selection.slice(0, 5).map((n) => `${n.id} ${n.type} ${JSON.stringify(n.name)}`),
  commands: Object.keys(COMMANDS).length,
}));

// summarize_nodes {nodeIds} -> one describe line per node (used by figma-batch for its end report)
register("summarize_nodes", async (params) => {
  const opt = { fieldSet: _fieldSet(["box", "fill", "text", "inst"]), maxChars: 40 };
  const lines = [];
  for (const id of (params && params.nodeIds) || []) {
    const n = await figma.getNodeByIdAsync(id);
    lines.push(n ? (await describeLine(n, opt)) + "  @ " + nodePath(n, true) : `${id} NOT FOUND`);
  }
  return { lines: lines.join("\n") };
});
