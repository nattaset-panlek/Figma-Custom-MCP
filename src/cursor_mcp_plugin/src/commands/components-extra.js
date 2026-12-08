// a component whose children are row instances: one BOOLEAN "Show <row name>" per row (bound to its visibility),
// and every row exposed so its own variant props (State ...) can be set from an instance of the component
async function boolRows(params) {
  const { componentId, prefix = "Show " } = params || {};
  const c = await figma.getNodeByIdAsync(componentId);
  if (!c || c.type !== "COMPONENT") throw new Error("Not a component");
  const out = [];
  for (const row of c.children) {
    if (params.onlyInstances && row.type !== "INSTANCE") continue;
    const key = c.addComponentProperty(prefix + row.name, "BOOLEAN", true);
    row.componentPropertyReferences = { ...(row.componentPropertyReferences || {}), visible: key };
    if (row.type === "INSTANCE") { try { row.isExposedInstance = true; } catch (e) {} }
    out.push(key);
  }
  return { props: out };
}

// vertical auto-layout component of instances (one per componentId, named by names[i]) + optional left pointer
async function stackComponent(params) {
  const { parentId, name, x = 0, y = 0, width = 400, componentIds = [], names = [], gap = 6, padding = 12,
    fill = "#1e1e1e", stroke = "#3c3c3c", pointer = null, shadow = null, description } = params || {};
  const hex = h => ({ r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255 });
  const parent = await figma.getNodeByIdAsync(parentId);
  const c = figma.createComponent();
  parent.appendChild(c);
  c.name = name; c.x = x; c.y = y;
  c.layoutMode = "VERTICAL"; c.itemSpacing = gap;
  c.paddingLeft = c.paddingRight = c.paddingTop = c.paddingBottom = padding;
  c.primaryAxisSizingMode = "AUTO"; c.counterAxisSizingMode = "FIXED";
  c.resize(width, 100);
  c.fills = [{ type: "SOLID", color: hex(fill) }];
  c.strokes = [{ type: "SOLID", color: hex(stroke) }]; c.strokeWeight = 1; c.strokeAlign = "INSIDE";
  c.clipsContent = false;
  if (shadow) c.effects = [{ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: shadow.a ?? .7 }, offset: { x: 0, y: shadow.y ?? 18 }, radius: shadow.blur ?? 40, spread: 0, visible: true, blendMode: "NORMAL" }];
  if (description) c.description = description;
  for (const [i, id] of componentIds.entries()) {
    const comp = await figma.getNodeByIdAsync(id);
    const inst = comp.createInstance();
    c.appendChild(inst);
    inst.name = names[i] || comp.name;
    inst.layoutAlign = "STRETCH";
  }
  if (pointer) {
    const t = figma.createPolygon(); t.pointCount = 3; t.name = "Pointer";
    c.appendChild(t); t.layoutPositioning = "ABSOLUTE";
    t.resize(pointer.h || 20, pointer.w || 10); t.rotation = 90;
    t.fills = [{ type: "SOLID", color: hex(stroke) }];
    t.x = -(pointer.w || 10); t.y = (pointer.top || 40) + (pointer.h || 20);
  }
  return { id: c.id, children: c.children.map(n => ({ id: n.id, name: n.name })) };
}

// list-row variants (State=Default|Focused|Disabled): one fill per state, no stroke, texts in one font with whole-pixel sizes.
// spec: { fill: {Default, Focused, Disabled}, text, textOff, family, style, ls (%), roles: { "<parent frame name>": { size, color?, colorOff?, style? } } }
async function rowRestyle(params) {
  const { setIds = [], spec } = params || {};
  const hex = h => ({ r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255 });
  const solid = h => [{ type: "SOLID", color: hex(h) }];
  const toHex = c => "#" + [c.r, c.g, c.b].map(v => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
  let n = 0;
  for (const id of setIds) {
    const set = await figma.getNodeByIdAsync(id); if (!set) continue;
    for (const v of set.children) {
      const st = (v.name.match(/State=(\w+)/) || [])[1] || "Default", off = st === "Disabled";
      v.fills = solid(spec.fill[st] || spec.fill.Default); v.strokes = []; v.cornerRadius = spec.radius ?? 2;
      for (const t of v.findAll(m => m.type === "TEXT")) {
        const role = spec.roles[t.parent && t.parent.name] || spec.roles[t.name] || spec.roles["*"]; if (!role) continue;
        const font = { family: spec.family, style: role.style || spec.style };
        await figma.loadFontAsync(font); t.fontName = font;
        t.fontSize = role.size; t.lineHeight = { unit: "PIXELS", value: role.size };
        t.letterSpacing = { unit: "PERCENT", value: role.ls ?? spec.ls ?? 0 };
        const cur = t.fills && t.fills[0] && t.fills[0].color ? toHex(t.fills[0].color) : "";
        const keep = (spec.keep || []).includes(cur) && !off;   // warn red etc. stays
        if (!keep) t.fills = solid(off ? (role.colorOff || spec.textOff) : (role.color || spec.text));
        n++;
      }
    }
  }
  return { texts: n };
}

// component with Show <row> booleans: remove the row (child named `row`) and its boolean property
async function removeRow(params) {
  const { componentId, row, prefix = "Show " } = params || {};
  const c = await figma.getNodeByIdAsync(componentId);
  if (!c || c.type !== "COMPONENT") throw new Error("Not a component");
  const key = Object.keys(c.componentPropertyDefinitions).find(k => k.split("#")[0] === prefix + row);
  const ch = c.children.find(n => n.name === row);
  if (ch) ch.remove();
  if (key) c.deleteComponentProperty(key);
  return { removed: !!ch, property: key || null };
}

// component set: delete variants whose name contains `drop`, then lay the rest out again in a grid (cols, gap)
async function setRelayout(params) {
  const { setId, drop = [], cols = 3, gap = 24 } = params || {};
  const set = await figma.getNodeByIdAsync(setId);
  if (!set || set.type !== "COMPONENT_SET") throw new Error("Not a component set");
  const gone = [];
  for (const v of [...set.children]) if (drop.some(d => v.name.includes(d))) { gone.push(v.name); v.remove(); }
  let cx = gap, cy = gap, rowh = 0, col = 0, maxw = 0;
  for (const c of set.children) {
    if (col === cols) { col = 0; cx = gap; cy += rowh + gap; rowh = 0; }
    c.x = cx; c.y = cy; cx += c.width + gap; rowh = Math.max(rowh, c.height); col++; maxw = Math.max(maxw, cx);
  }
  set.resizeWithoutConstraints(maxw, cy + rowh + gap);
  return { removed: gone, left: set.children.length };
}

// items [{ componentId, sourceId }] -> the component's children replaced by a copy of the source frame's artwork,
// cropped to what is visible and scaled to fit (centred) inside the component's own size
async function glyphSwap(params) {
  const { items = [] } = params || {};
  const out = [];
  for (const it of items) {
    const comp = await figma.getNodeByIdAsync(it.componentId), src = await figma.getNodeByIdAsync(it.sourceId);
    if (!comp || !src) { out.push({ ...it, error: "not found" }); continue; }
    const cw = comp.width, ch = comp.height;
    const art = src.clone(); figma.currentPage.appendChild(art);
    // visible bounds of the artwork (render bounds include strokes)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const ax = art.absoluteTransform[0][2], ay = art.absoluteTransform[1][2];
    for (const k of art.children) {
      const b = k.absoluteRenderBounds || k.absoluteBoundingBox; if (!b) continue;
      x0 = Math.min(x0, b.x - ax); y0 = Math.min(y0, b.y - ay); x1 = Math.max(x1, b.x + b.width - ax); y1 = Math.max(y1, b.y + b.height - ay);
    }
    for (const k of art.children) { k.x -= x0; k.y -= y0; }
    art.resizeWithoutConstraints(x1 - x0, y1 - y0);
    const sc = Math.min(cw / art.width, ch / art.height);
    art.rescale(sc);
    for (const k of [...comp.children]) k.remove();
    comp.appendChild(art);
    art.name = "icon"; art.fills = []; art.clipsContent = false;
    art.x = (cw - art.width) / 2; art.y = (ch - art.height) / 2;
    art.constraints = { horizontal: "SCALE", vertical: "SCALE" };
    comp.resizeWithoutConstraints(cw, ch);
    out.push({ componentId: comp.id, scale: sc, w: art.width, h: art.height });
  }
  return { items: out };
}

// items [{ nodeId, name, svg, texts: [{ text, box: [x0,y0,x1,y1], fill, stroke, sw }] }] -> frame from the SVG plus text
// outlined in Inter Bold fitted to each box, put in place of nodeId (same parent, index, position)
async function iconCompose(params) {
  const { items = [], family = "Inter", style = "Bold" } = params || {};
  const font = { family, style }; await figma.loadFontAsync(font);
  const hex = h => ({ r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255 });
  const out = [];
  for (const it of items) {
    const t = await figma.getNodeByIdAsync(it.nodeId);
    if (!t || !t.parent) { out.push({ nodeId: it.nodeId, error: "not found" }); continue; }
    const f = figma.createNodeFromSvg(it.svg);
    f.name = it.name || t.name; f.fills = []; f.clipsContent = false;
    for (const tx of it.texts || []) {
      const tf = tx.style ? { family, style: tx.style } : font; await figma.loadFontAsync(tf);
      const n = figma.createText(); n.fontName = tf; n.fontSize = 100; n.characters = tx.text;
      f.appendChild(n);
      const v = figma.flatten([n], f); v.name = tx.text;
      const [x0, y0, x1, y1] = tx.box;
      v.resize(x1 - x0, y1 - y0); v.x = x0; v.y = y0;
      v.fills = [{ type: "SOLID", color: hex(tx.fill) }];
      if (tx.stroke) { v.strokes = [{ type: "SOLID", color: hex(tx.stroke) }]; v.strokeWeight = tx.sw || 4; v.strokeAlign = "OUTSIDE"; v.strokeJoin = "ROUND"; }
    }
    const parent = t.parent;
    parent.insertChild(parent.children.indexOf(t), f);
    f.x = t.x; f.y = t.y;
    t.remove();
    out.push({ nodeId: it.nodeId, id: f.id });
  }
  return { items: out };
}

// render texts in given fonts off-canvas, return PNG (base64) of each, then remove them
async function fontProbe(params) {
  const { items = [], size = 200 } = params || {};
  const out = [];
  for (const it of items) {
    const font = { family: it.family, style: it.style || "Bold" };
    try { await figma.loadFontAsync(font); } catch (e) { out.push({ ...it, error: "font" }); continue; }
    const t = figma.createText(); t.fontName = font; t.fontSize = it.size || size; t.characters = it.text;
    t.fills = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }]; t.x = -50000; t.y = -50000;
    const v = figma.flatten([t]);
    const bytes = await v.exportAsync({ format: "PNG" });
    out.push({ ...it, data: figma.base64Encode(bytes) });
    v.remove();
  }
  return { items: out };
}

// every top-level child of a section: instances of it (or its variants) outside the section, and inside other components of it
async function componentUsage(params) {
  const { parentId } = params || {};
  const sec = await figma.getNodeByIdAsync(parentId);
  const inSec = n => { for (let p = n.parent; p; p = p.parent) if (p.id === sec.id) return true; return false; };
  const out = [];
  for (const ch of sec.children) {
    const comps = ch.type === "COMPONENT_SET" ? ch.children : ch.type === "COMPONENT" ? [ch] : [];
    let outside = 0, inside = 0; const by = {};
    const unusedVariants = [];
    for (const c of comps) {
      const inst = await c.getInstancesAsync();
      let used = 0;
      for (const i of inst) {
        if (inSec(i)) { inside++; let p = i.parent; while (p && p.type !== "COMPONENT_SET" && p.parent && p.parent.id !== sec.id) p = p.parent; if (p) by[p.name] = (by[p.name] || 0) + 1; }
        else { outside++; used++; }
      }
      if (!used) unusedVariants.push(c.name);
    }
    out.push({ id: ch.id, name: ch.name, type: ch.type, x: ch.x, y: ch.y, w: ch.width, h: ch.height, variants: comps.length, outside, inside, by, unusedVariants: unusedVariants.length });
  }
  return { items: out };
}

// items [{ nodeId, svg, name }] -> vector frame from the SVG at the node's place / size, the node removed
async function svgReplace(params) {
  const { items = [] } = params || {};
  const out = [];
  for (const it of items) {
    const t = await figma.getNodeByIdAsync(it.nodeId);
    if (!t || !t.parent) { out.push({ nodeId: it.nodeId, error: "not found" }); continue; }
    const v = figma.createNodeFromSvg(it.svg), parent = t.parent;
    parent.insertChild(parent.children.indexOf(t), v);
    v.name = it.name || t.name;
    v.resize(t.width, t.height);
    v.x = t.x; v.y = t.y;
    v.fills = [];
    t.remove();
    out.push({ nodeId: it.nodeId, id: v.id });
  }
  return { replaced: out };
}

// original bytes (base64) of each node's first IMAGE fill
async function imageFillBytes(params) {
  const { nodeIds = [] } = params || {};
  const out = [];
  for (const id of nodeIds) {
    const n = await figma.getNodeByIdAsync(id);
    const f = n && Array.isArray(n.fills) && n.fills.find(x => x.type === "IMAGE" && x.imageHash);
    if (!f) { out.push({ id, error: "no image fill" }); continue; }
    const bytes = await figma.getImageByHash(f.imageHash).getBytesAsync();
    out.push({ id, name: n.name, scaleMode: f.scaleMode, data: figma.base64Encode(bytes) });
  }
  return { images: out };
}

// put an instance of componentId where nodeId is (same parent, index and position), then remove nodeId
async function replaceNode(params) {
  const { nodeId, componentId, name } = params || {};
  const t = await figma.getNodeByIdAsync(nodeId), comp = await figma.getNodeByIdAsync(componentId);
  if (!t || !t.parent || !comp) throw new Error("Node or component not found");
  const inst = comp.createInstance(), parent = t.parent;
  parent.insertChild(parent.children.indexOf(t), inst);
  inst.x = t.x; inst.y = t.y; inst.name = name || comp.name;
  t.remove();
  return { id: inst.id };
}

// component set: one BOOLEAN property (name) driving the visibility of the layer called `layer` in every variant
async function variantBool(params) {
  const { setId, name, layer, value = false } = params || {};
  const set = await figma.getNodeByIdAsync(setId);
  if (!set || set.type !== "COMPONENT_SET") throw new Error("Not a component set");
  const key = set.addComponentProperty(name, "BOOLEAN", value);
  let n = 0;
  for (const v of set.children) for (const l of v.findAll(m => m.name === layer)) { l.componentPropertyReferences = { ...(l.componentPropertyReferences || {}), visible: key }; n++; }
  return { key, linked: n };
}

// instance of such a component: { nodeId, show: { "<row name>": bool }, rows: { "<row name>": { State: "Focused" } }, texts: { "<row name>": { Note: "..." } } }
async function instanceSetup(params) {
  const { items = [] } = params || {};
  let ok = 0;
  for (const it of items) {
    const n = await figma.getNodeByIdAsync(it.nodeId);
    if (!n || n.type !== "INSTANCE") continue;
    const keys = {};
    for (const k of Object.keys(n.componentProperties || {})) keys[k.split("#")[0]] = k;
    const set = {};
    for (const [row, on] of Object.entries(it.show || {})) if (keys["Show " + row]) set[keys["Show " + row]] = on;
    try { n.setProperties(set); } catch (e) {}
    for (const [row, props] of Object.entries(it.rows || {})) {
      const r = n.children.find(c => c.name === row && c.type === "INSTANCE");
      if (!r) continue;
      // short names: "Note" -> "Note#12:3" for boolean / text properties
      const rk = {}; for (const k of Object.keys(r.componentProperties || {})) rk[k.split("#")[0]] = k;
      const full = {}; for (const [k, v] of Object.entries(props)) full[rk[k] || k] = v;
      try { r.setProperties(full); } catch (e) {}
    }
    for (const [row, texts] of Object.entries(it.texts || {})) {
      const r = n.children.find(c => c.name === row);
      if (!r) continue;
      for (const [layer, val] of Object.entries(texts)) {
        const t = r.findOne(m => m.type === "TEXT" && m.name === layer); if (!t) continue;
        const fonts = t.fontName === figma.mixed ? t.getStyledTextSegments(["fontName"]).map(x => x.fontName) : [t.fontName];
        for (const f of fonts) await figma.loadFontAsync(f);
        t.characters = val;
      }
    }
    ok++;
  }
  return { ok };
}

// focus rings (CSS .focus-ring::after): border on the card's own box (inset 0) or pushed out by its width (.focus-ring--out),
// corner radius following the card (+ width when outside, so the ring stays concentric); apply=false only reports
async function ringFit(params) {
  const { nodeIds = [], apply = true } = params || {};
  const out = [];
  for (const id of nodeIds) {
    const n = await figma.getNodeByIdAsync(id); if (!n || !n.parent) continue;
    const p = n.parent, w = typeof n.strokeWeight === "number" ? n.strokeWeight : 3;
    const pr = typeof p.cornerRadius === "number" ? p.cornerRadius : (p.topLeftRadius || 0);
    const isOut = n.width > p.width + w * .5 || n.x < -w * .5;
    const t = isOut ? { x: -w, y: -w, w: p.width + 2 * w, h: p.height + 2 * w, r: pr > 0 ? pr + w : 0 } : { x: 0, y: 0, w: p.width, h: p.height, r: pr };
    const before = { x: Math.round(n.x * 10) / 10, y: Math.round(n.y * 10) / 10, w: Math.round(n.width * 10) / 10, h: Math.round(n.height * 10) / 10, r: n.cornerRadius };
    if (apply) {
      try { n.resize(Math.max(1, t.w), Math.max(1, t.h)); n.x = t.x; n.y = t.y; n.cornerRadius = t.r; } catch (e) { out.push({ id, error: e.message }); continue; }
    }
    out.push({ id, card: p.name, cardBox: [Math.round(p.width), Math.round(p.height), pr], out: isOut, w, before, after: t });
  }
  return { items: out };
}

// image fills of each node (and its descendants when deep) -> TILE at a fixed scale, so textures keep their density when the node grows
async function imageTile(params) {
  const { nodeIds = [], scale = 0.22, deep = false } = params || {};
  let n = 0;
  for (const id of nodeIds) {
    const root = await figma.getNodeByIdAsync(id); if (!root) continue;
    const list = deep && "findAll" in root ? [root, ...root.findAll(m => "fills" in m)] : [root];
    for (const node of list) {
      if (!Array.isArray(node.fills) || !node.fills.some(f => f.type === "IMAGE")) continue;
      node.fills = node.fills.map(f => f.type === "IMAGE" ? { ...f, scaleMode: "TILE", scalingFactor: scale } : f);
      n++;
    }
  }
  return { updated: n };
}

// ---- command registrations ----
register("bool_rows", async (params, command) => {
  return await boolRows(params);
});

register("variant_bool", async (params, command) => {
  return await variantBool(params);
});

register("stack_component", async (params, command) => {
  return await stackComponent(params);
});

register("replace_node", async (params, command) => {
  return await replaceNode(params);
});

register("image_fill_bytes", async (params, command) => {
  return await imageFillBytes(params);
});

register("svg_replace", async (params, command) => {
  return await svgReplace(params);
});

register("component_usage", async (params, command) => {
  return await componentUsage(params);
});

register("font_probe", async (params, command) => {
  return await fontProbe(params);
});

register("icon_compose", async (params, command) => {
  return await iconCompose(params);
});

register("glyph_swap", async (params, command) => {
  return await glyphSwap(params);
});

register("remove_row", async (params, command) => {
  return await removeRow(params);
});

register("row_restyle", async (params, command) => {
  return await rowRestyle(params);
});

register("set_relayout", async (params, command) => {
  return await setRelayout(params);
});

register("instance_setup", async (params, command) => {
  return await instanceSetup(params);
});

register("ring_fit", async (params, command) => {
  return await ringFit(params);
});

register("image_tile", async (params, command) => {
  return await imageTile(params);
});
