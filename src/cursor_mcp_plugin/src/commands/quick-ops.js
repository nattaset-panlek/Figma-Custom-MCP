// ---- command registrations ----
register("group_nodes", async (params, command) => {
  { // group sibling nodes in place (keeps z-order); returns group id
  const ns = []; for (const id of params.nodeIds || []) { const n = await figma.getNodeByIdAsync(id); if (n) ns.push(n); }
  if (!ns.length) throw new Error("No nodes");
  const parent = ns[0].parent; const idx = Math.min(...ns.map(n => parent.children.indexOf(n)));
  const g = figma.group(ns, parent, idx); g.name = params.name || "Group"; return { id: g.id, count: ns.length }; }
});

register("frame_to_rect", async (params, command) => {
  { // childless FRAME -> RECTANGLE with the same look, name, parent, index
  const out = [];
  for (const id of params.nodeIds || []) {
    const n = await figma.getNodeByIdAsync(id);
    if (!n || n.type !== "FRAME" || n.children.length) { out.push({ id, skipped: true }); continue; }
    const r = figma.createRectangle(); const p = n.parent; p.insertChild(p.children.indexOf(n), r);
    r.name = n.name; r.resize(Math.max(.01, n.width), Math.max(.01, n.height)); r.x = n.x; r.y = n.y; r.rotation = n.rotation;
    r.fills = n.fills; r.strokes = n.strokes; r.strokeWeight = n.strokeWeight; r.strokeAlign = n.strokeAlign; r.effects = n.effects;
    r.opacity = n.opacity; r.blendMode = n.blendMode; r.visible = n.visible;
    try { r.topLeftRadius = n.topLeftRadius; r.topRightRadius = n.topRightRadius; r.bottomLeftRadius = n.bottomLeftRadius; r.bottomRightRadius = n.bottomRightRadius; } catch (e) {}
    n.remove(); out.push({ id, newId: r.id });
  }
  return { results: out }; }
});

register("set_paint_style", async (params, command) => {
  {
  const st = (await figma.getLocalPaintStylesAsync()).find((x) => x.id === params.styleId || x.name === params.name);
  if (!st) throw new Error("Paint style not found");
  st.paints = params.paints;
  return { id: st.id, name: st.name };
}
});

register("get_instance_overrides", async (params, command) => {
  // Check if instanceNode parameter is provided
  if (params && params.instanceNodeId) {
    // Get the instance node by ID
    const instanceNode = await figma.getNodeByIdAsync(params.instanceNodeId);
    if (!instanceNode) {
      throw new Error(`Instance node not found with ID: ${params.instanceNodeId}`);
    }
    return await getInstanceOverrides(instanceNode);
  }
  // Call without instance node if not provided
  return await getInstanceOverrides();
});

register("set_instance_overrides", async (params, command) => {
  // Check if instanceNodeIds parameter is provided
  if (params && params.targetNodeIds) {
    // Validate that targetNodeIds is an array
    if (!Array.isArray(params.targetNodeIds)) {
      throw new Error("targetNodeIds must be an array");
    }

    // Get the instance nodes by IDs
    const targetNodes = await getValidTargetInstances(params.targetNodeIds);
    if (!targetNodes.success) {
      figma.notify(targetNodes.message);
      return { success: false, message: targetNodes.message };
    }

    if (params.sourceInstanceId) {

      // get source instance data
      let sourceInstanceData = null;
      sourceInstanceData = await getSourceInstanceData(params.sourceInstanceId);

      if (!sourceInstanceData.success) {
        figma.notify(sourceInstanceData.message);
        return { success: false, message: sourceInstanceData.message };
      }
      return await setInstanceOverrides(targetNodes.targetInstances, sourceInstanceData);
    } else {
      throw new Error("Missing sourceInstanceId parameter");
    }
  }
});

register("row_layout", async (params, command) => {
  { const par = await figma.getNodeByIdAsync(params.parentId); let x = 0; for (const c of par.children) { c.x = x; x += c.width + (params.gap || 40); } return { w: x }; }
});

register("replace_text", async (params, command) => {
  { const root = await figma.getNodeByIdAsync(params.rootId); let n = 0;
  for (const t of root.findAll(m => m.type === "TEXT" && m.characters === params.from)) { await figma.loadFontAsync(t.fontName); t.characters = params.to; n++; } return { n }; }
});

register("keep_children", async (params, command) => {
  { const out = []; for (const id of params.ids) { const p = await figma.getNodeByIdAsync(id); for (const c of [...p.children]) if (!(params.keep || []).includes(c.name)) c.remove(); out.push(p.children.length); } return { out }; }
});

register("rename_generic", async (params, command) => {
  { // Vector/Rectangle N -> "<parent> path|shape"; CSS-bake names (before, after, span, b, small, i, em) -> role names
  const MAP = { before: "bg", after: "overlay", span: "label", b: "value", small: "note", i: "fill", em: "thumb", "after ring": "focus-ring" };
  let n = 0; for (const id of params.rootIds) { const root = await figma.getNodeByIdAsync(id); if (!root) continue;
    const inInst = m => { for (let p = m.parent; p && p.id !== root.id; p = p.parent) if (p.type === "INSTANCE") return true; return false; };
    for (const m of root.findAll(x => true)) { if (inInst(m)) continue;
      if (/^(Vector|Rectangle|Ellipse|Line|Polygon)( \d+)?$/.test(m.name)) { m.name = (m.parent ? m.parent.name : "icon") + (m.type === "VECTOR" ? " path" : " shape"); n++; }
      else if (MAP[m.name] && m.type !== "INSTANCE") { m.name = MAP[m.name]; n++; } } }
  return { renamed: n }; }
});

register("font_find", async (params, command) => {
  { const l = await figma.listAvailableFontsAsync(); return { fonts: l.filter(f => f.fontName.family.toLowerCase().includes(params.q.toLowerCase())).map(f => f.fontName) }; }
});

register("clear_children", async (params, command) => {
  { const n = await figma.getNodeByIdAsync(params.nodeId); const k = n.children.length; for (const c of [...n.children]) c.remove(); return { removed: k }; }
});

register("set_of", async (params, command) => {
  { const n = await figma.getNodeByIdAsync(params.nodeId); const p = n.parent; return { parent: p && p.name, type: p && p.type, kids: p && p.children ? p.children.map(c => [c.id, c.name]) : [] }; }
});

register("center_labels", async (params, command) => {
  { let n = 0; for (const id of params.ids || []) { const b = await figma.getNodeByIdAsync(id); for (const t of b.findAll(m => m.type === "TEXT")) {
    await figma.loadFontAsync(t.fontName); t.textAutoResize = "WIDTH_AND_HEIGHT"; const lab = t.parent; lab.resizeWithoutConstraints(t.width, t.height); t.x = 0; t.y = 0;
    const g = b.findOne(m => m.name === "glyph" || m.type === "INSTANCE"); const gw = g ? g.width + 16 : 0; const w = gw + t.width;
    if (g) { g.x = (b.width - w) / 2; g.y = (b.height - g.height) / 2; } lab.x = (b.width - w) / 2 + gw; lab.y = (b.height - lab.height) / 2; n++; } } return { n }; }
});

register("align_cols", async (params, command) => {
  { // cols: { name: [left, right, "center"|"right"|"left"] } applied to every match under rootId
  const root = await figma.getNodeByIdAsync(params.rootId); let n = 0;
  for (const [nm, [l, r, how]] of Object.entries(params.cols || {})) for (const m of root.findAll(x => x.name === nm)) {
    m.x = how === "center" ? Math.round(l + (r - l - m.width) / 2) : how === "right" ? Math.round(r - m.width) : l; n++; }
  return { n }; }
});

register("detach_one", async (params, command) => {
  { // detach just this instance (its main component and other instances untouched) -> frame id + child ids by name
  const n = await figma.getNodeByIdAsync(params.nodeId); if (!n || n.type !== "INSTANCE") throw new Error("not an instance: " + params.nodeId);
  const f = n.detachInstance(); return { id: f.id, children: f.children.map(c => ({ id: c.id, name: c.name, y: c.y, h: c.height })) }; }
});

register("shift_named", async (params, command) => {
  { const root = await figma.getNodeByIdAsync(params.rootId); let n = 0;
  for (const [nm, dx] of Object.entries(params.dx || {})) for (const m of root.findAll(x => x.name === nm)) { m.x += dx; n++; } return { moved: n }; }
});

register("drop_variants", async (params, command) => {
  { const set = await figma.getNodeByIdAsync(params.setId); let det = 0; const gone = [];
  for (const v of [...set.children]) { if (!(params.names || []).some(nm => v.name.includes(nm))) continue;
    for (const i of await v.getInstancesAsync()) { try { i.detachInstance(); det++; } catch (e) {} }
    gone.push(v.name); v.remove(); }
  let x = 40; for (const v of set.children) { v.x = x; v.y = 40; x += v.width + 40; } set.resizeWithoutConstraints(x, 255);
  return { detached: det, removed: gone }; }
});

register("drop_set_prop", async (params, command) => {
  { const set = await figma.getNodeByIdAsync(params.setId); const key = Object.keys(set.componentPropertyDefinitions).find(k => k.split("#")[0] === params.name);
  if (key) set.deleteComponentProperty(key); let n = 0; for (const v of set.children) for (const l of v.findAll(m => m.name === params.layer)) { if (l.removed) continue; l.remove(); n++; } return { key: key || null, layers: n }; }
});

register("try_resize", async (params, command) => {
  { const n = await figma.getNodeByIdAsync(params.nodeId); const info = { before: [n.width, n.height], constraints: n.constraints, parentLayout: n.parent && n.parent.layoutMode, sizing: n.layoutSizingHorizontal };
  try { n.resize(params.w, params.h); } catch (e) { info.err = e.message; } info.after = [n.width, n.height]; return info; }
});

register("bind_visible", async (params, command) => {
  {  // { setId, layer, prop } -> in every variant, layers named `layer` show / hide with the BOOLEAN property `prop`
  const set = await figma.getNodeByIdAsync(params.setId);
  const key = Object.keys(set.componentPropertyDefinitions).find(k => k.split("#")[0] === params.prop);
  if (!key) throw new Error("No property " + params.prop);
  let n = 0;
  for (const v of set.children) for (const l of v.findAll(m => m.name === params.layer)) { l.componentPropertyReferences = { ...(l.componentPropertyReferences || {}), visible: key }; n++; }
  return { bound: n, key };
}
});

register("create_page", async (params, command) => {
  {   // { name } -> the page with that name (created when missing), made current
  let pg = figma.root.children.find(p => p.name === params.name);
  if (!pg) { pg = figma.createPage(); pg.name = params.name; }
  await figma.setCurrentPageAsync(pg);
  return { id: pg.id, name: pg.name };
}
});

register("component_in_place", async (params, command) => {
  { // convert the given node itself into a component (keeps content, parent, position)
  const n = await figma.getNodeByIdAsync(params.nodeId); if (!n) throw new Error("Node not found");
  const c = figma.createComponentFromNode(n); if (params.name) c.name = params.name; return { id: c.id, name: c.name }; }
});

register("replace_with_instance", async (params, command) => {
  { // targets -> instances of componentId at the same parent/index/position; optional text overrides by layer name
  const comp = await figma.getNodeByIdAsync(params.componentId); const out = [];
  for (const tid of params.targetIds || []) { const t = await figma.getNodeByIdAsync(tid); if (!t || !t.parent) continue;
    const p = t.parent, idx = p.children.indexOf(t); const inst = comp.createInstance(); p.insertChild(idx, inst); inst.x = t.x; inst.y = t.y; inst.name = t.name;
    for (const [layer, val] of Object.entries((params.texts || {})[tid] || {})) { const tx = inst.findOne(m => m.type === "TEXT" && m.name === layer); if (tx) { await figma.loadFontAsync(tx.fontName); tx.characters = val; } }
    t.remove(); out.push(inst.id); }
  return { instances: out }; }
});

register("text_highlight", async (params, command) => {
  { // color substrings: rules [{find, color:{r,g,b}}] in every TEXT under rootIds (instances too); returns hits
  let hits = 0;
  for (const rid of params.rootIds || []) { const root = await figma.getNodeByIdAsync(rid); if (!root) continue;
    const texts = root.type === "TEXT" ? [root] : root.findAll(m => m.type === "TEXT");
    for (const t of texts) { const chars = t.characters; let loaded = false;
      for (const r of params.rules || []) { let i = chars.indexOf(r.find); while (i >= 0) {
        if (!loaded) { const fonts = t.fontName === figma.mixed ? t.getStyledTextSegments(["fontName"]).map(x => x.fontName) : [t.fontName]; for (const f of fonts) await figma.loadFontAsync(f); loaded = true; }
        t.setRangeFills(i, i + r.find.length, [{ type: "SOLID", color: { r: r.color.r, g: r.color.g, b: r.color.b } }]); hits++;
        i = r.all ? chars.indexOf(r.find, i + r.find.length) : -1; } } } }
  return { hits }; }
});

register("recolor", async (params, command) => {
  { // solid fills/strokes and gradient stops near any "from" color -> "to", in rootIds and all descendants (instances too)
  const near = (c, f, tol) => Math.abs(c.r - f.r) <= tol && Math.abs(c.g - f.g) <= tol && Math.abs(c.b - f.b) <= tol;
  const tol = params.tol ?? 0.12; let n = 0;
  const fix = paints => { let ch = false; const out = paints.map(p => { const q = JSON.parse(JSON.stringify(p));
    if (q.type === "SOLID" && params.from.some(f => near(q.color, f, tol))) { q.color = { r: params.to.r, g: params.to.g, b: params.to.b }; ch = true; }
    if (q.gradientStops) q.gradientStops.forEach(st => { if (params.from.some(f => near(st.color, f, tol))) { st.color = { r: params.to.r, g: params.to.g, b: params.to.b, a: st.color.a }; ch = true; } });
    return q; }); return ch ? out : null; };
  for (const rid of params.rootIds || []) { const root = await figma.getNodeByIdAsync(rid); if (!root) continue;
    const all = [root, ...("findAll" in root ? root.findAll(() => true) : [])];
    for (const m of all) { for (const k of ["fills", "strokes"]) { if (!(k in m) || m[k] === figma.mixed || !Array.isArray(m[k])) continue;
        const r = fix(m[k]); if (r) { try { m[k] = r; n++; } catch (e) {} } } } }
  return { changed: n }; }
});

register("hidden_children", async (params, command) => {
  { // list invisible descendants (depth limit) under rootIds; never inside instances
  const out = []; const depth = params.depth ?? 1;
  const walk = (n, d) => { if (!("children" in n) || n.type === "INSTANCE") return; for (const c of n.children) { if (c.visible === false) out.push({ id: c.id, name: c.name, parent: n.name }); else if (d < depth) walk(c, d + 1); } };
  for (const rid of params.rootIds || []) { const r = await figma.getNodeByIdAsync(rid); if (r) walk(r, 1); }
  return { items: out }; }
});

register("clone_scaled", async (params, command) => {
  { // clone sourceId into parentId at index, rescale, centre on cx,cy (parent coords); returns id
  const src = await figma.getNodeByIdAsync(params.sourceId), parent = await figma.getNodeByIdAsync(params.parentId);
  if (!src || !parent) throw new Error("Not found");
  if (params.dryRun) return { dryRun: true, source: src.name, parent: parent.name };
  const c = src.clone();
  if (params.index !== undefined) parent.insertChild(params.index, c); else parent.appendChild(c);
  if (params.scale && params.scale !== 1) c.rescale(params.scale);
  c.x = params.cx - c.width / 2; c.y = params.cy - c.height / 2;
  if (params.name) c.name = params.name;
  return { id: c.id, x: c.x, y: c.y, w: c.width, h: c.height };
}
});

register("grid_info", async (params, command) => {
  { const n = await figma.getNodeByIdAsync(params.nodeId);
  const k = ["layoutMode","gridRowCount","gridColumnCount","gridRowGap","gridColumnGap","gridRowSizes","gridColumnSizes","primaryAxisSizingMode","counterAxisSizingMode","width","height"];
  const o = {}; for (const x of k) { try { o[x] = n[x]; } catch (e) {} } return o; }
});

register("set_grid", async (params, command) => {
  { // set grid auto-layout row/col count (+ optional track sizes); dryRun supported
  const n = await figma.getNodeByIdAsync(params.nodeId);
  if (!n || n.layoutMode !== "GRID") throw new Error("Not a grid frame");
  if (params.dryRun) return { dryRun: true, rows: n.gridRowCount, cols: n.gridColumnCount };
  if (params.cols) n.gridColumnCount = params.cols;
  if (params.rows) n.gridRowCount = params.rows;
  if (params.x !== undefined) n.x = params.x; if (params.y !== undefined) n.y = params.y; if (params.width) n.resize(params.width, n.height);
  if (params.rowSizes) n.gridRowSizes = params.rowSizes;
  if (params.colSizes) n.gridColumnSizes = params.colSizes;
  if (params.height) n.resize(n.width, params.height);
  return { rows: n.gridRowCount, cols: n.gridColumnCount, w: n.width, h: n.height };
}
});

register("component_copy", async (params, command) => {
  { // copy a component (even a variant) into a NEW standalone component on parentId at x,y; drop named layers; set props
  const src = await figma.getNodeByIdAsync(params.sourceId), parent = await figma.getNodeByIdAsync(params.parentId);
  if (!src || src.type !== "COMPONENT") throw new Error("Source is not a component");
  if (params.dryRun) return { dryRun: true, source: src.name };
  const comp = figma.createComponent(); parent.appendChild(comp);
  comp.resize(src.width, src.height); comp.x = params.x; comp.y = params.y; comp.name = params.name || src.name;
  comp.fills = []; comp.clipsContent = src.clipsContent;
  for (const ch of src.children) comp.appendChild(ch.clone());
  for (const nm of params.drop || []) for (const n of comp.findAll((x) => x.name === nm)) n.remove();
  for (const e of params.edits || []) for (const n of comp.findAll((x) => x.name === e.name)) {
    if (e.fill) n.fills = [{ type: "SOLID", color: e.fill }];
    if (e.stroke) n.strokes = [{ type: "SOLID", color: e.stroke }];
  }
  return { id: comp.id, name: comp.name };
}
});

register("swap_main_keep", async (params, command) => {
  { // instance.swapComponent for instances under rootId named instName; reports text before/after
  const root = await figma.getNodeByIdAsync(params.rootId), comp = await figma.getNodeByIdAsync(params.componentId);
  const insts = root.findAll((n) => n.type === "INSTANCE" && n.name === params.instName);
  const txt = (i) => i.findAll((n) => n.type === "TEXT").map((t) => t.characters).join("|");
  if (params.dryRun) return { dryRun: true, count: insts.length, texts: insts.map(txt) };
  const out = [];
  for (const i of insts) { const b = txt(i); i.swapComponent(comp); out.push({ id: i.id, before: b, after: txt(i) }); }
  return { count: out.length, changed: out.filter((o) => o.before !== o.after), out };
}
});

register("add_instance", async (params, command) => {
  { // createInstance of componentId into parentId at x,y (size w,h optional); absolute in auto-layout parents
  const comp = await figma.getNodeByIdAsync(params.componentId), parent = await figma.getNodeByIdAsync(params.parentId);
  if (!comp || comp.type !== "COMPONENT" || !parent) throw new Error("Not found");
  if (params.dryRun) return { dryRun: true };
  const i = comp.createInstance(); parent.appendChild(i);
  if ("layoutMode" in parent && parent.layoutMode !== "NONE") i.layoutPositioning = "ABSOLUTE";
  if (params.w) i.resize(params.w, params.h || params.w);
  i.x = params.x; i.y = params.y; if (params.name) i.name = params.name;
  return { id: i.id };
}
});

register("grid_fit", async (params, command) => {
  { // rescale every grid child by k (children FIXED after), set rows/cols, show/hide, move ids to end, set grid box
  const g = await figma.getNodeByIdAsync(params.gridId);
  if (!g || g.layoutMode !== "GRID") throw new Error("Not a grid");
  if (params.dryRun) return { dryRun: true, kids: g.children.length };
  for (const c of g.children.slice()) {
    try { c.layoutSizingHorizontal = "FIXED"; c.layoutSizingVertical = "FIXED"; } catch (e) {}
    c.rescale(params.k);
  }
  for (const id of params.toEnd || []) { const n = await figma.getNodeByIdAsync(id); if (n) g.appendChild(n); }
  for (const id of params.show || []) { const n = await figma.getNodeByIdAsync(id); if (n) n.visible = true; }
  for (const id of params.hide || []) { const n = await figma.getNodeByIdAsync(id); if (n) n.visible = false; }
  g.gridColumnCount = params.cols; g.gridRowCount = params.rows;
  g.resize(params.width, params.height);
  if (params.x !== undefined) g.x = params.x; if (params.y !== undefined) g.y = params.y;
  return { w: g.width, h: g.height, rows: g.gridRowCount, cols: g.gridColumnCount };
}
});

register("rescale_nodes", async (params, command) => {
  { // node.rescale(s) for each id (keeps instance link); returns new sizes
  const out = [];
  for (const id of params.nodeIds) { const n = await figma.getNodeByIdAsync(id); if (!n) continue; if (!params.dryRun) n.rescale(params.s); out.push({ id, w: n.width, h: n.height }); }
  return { results: out };
}
});

// Wrap a node in a named Group with a transparent spacer rectangle (w x h); node sits at (dx, dy) inside.
register("wrap_spacer_group", async (params) => {
  const { nodeId, w, h, dx, dy, name, spacerName = "slot area" } = params || {};
  const n = await figma.getNodeByIdAsync(nodeId);
  if (!n) throw new Error("node not found");
  const p = n.parent;
  const idx = p.children.indexOf(n);
  const before = { x: n.x, y: n.y, w: n.width, h: n.height };
  const r = figma.createRectangle();
  r.name = spacerName; r.resize(w, h); r.fills = []; r.strokes = [];
  p.insertChild(idx, r);
  const g = figma.group([r, n], p, idx);
  g.name = name;
  n.x = r.x + dx; n.y = r.y + dy;
  return { groupId: g.id, spacerId: r.id, before, group: { x: g.x, y: g.y, w: g.width, h: g.height }, node: { x: n.x - r.x, y: n.y - r.y } };
});

// Rescale nodes by s and place each so its local anchor (ax, ay, pre-scale) lands at (tx, ty) in the parent.
register("scale_place", async (params) => {
  const { items = [], s } = params || {};
  const out = [];
  for (const it of items) {
    const n = await figma.getNodeByIdAsync(it.id);
    if (!n) { out.push({ id: it.id, err: "not found" }); continue; }
    const before = { x: n.x, y: n.y, w: n.width, h: n.height };
    n.rescale(s);
    n.x = it.tx - it.ax * s; n.y = it.ty - it.ay * s;
    out.push({ id: it.id, before, after: { x: n.x, y: n.y, w: n.width, h: n.height } });
  }
  return { items: out };
});

// Set a vertical linear gradient fill (top -> bottom). items: [{nodeId, stops:[{position, color:{r,g,b,a}}]}]
register("set_gradient_fill", async (params) => {
  const out = [];
  for (const it of (params && params.items) || []) {
    const n = await figma.getNodeByIdAsync(it.nodeId);
    if (!n) { out.push({ nodeId: it.nodeId, err: "not found" }); continue; }
    const before = JSON.parse(JSON.stringify(n.fills));
    n.fills = [{ type: "GRADIENT_LINEAR", gradientTransform: [[0, 1, 0], [-1, 0, 1]], gradientStops: it.stops }];
    out.push({ nodeId: it.nodeId, before });
  }
  return { items: out };
});
