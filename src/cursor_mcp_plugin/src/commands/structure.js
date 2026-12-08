// Prototype wiring: items [{ nodeId, reactions: [{ trigger: "ON_CLICK" | "AFTER_TIMEOUT", timeout (s), destinationId }] }]
// Each reaction navigates to its destination frame with no transition (frame-by-frame playback).
async function setReactions(params) {
  const { items } = params || {};
  if (!Array.isArray(items)) throw new Error("Missing items parameter");
  const results = [];
  for (const item of items) {
    const node = await figma.getNodeByIdAsync(item.nodeId);
    if (!node || !("setReactionsAsync" in node)) { results.push({ nodeId: item.nodeId, success: false }); continue; }
    // transition (optional): { type: "SMART_ANIMATE" | "DISSOLVE", duration (ms), bezier: [x1, y1, x2, y2] }
    // trigger: ON_CLICK (default) · ON_HOVER · AFTER_TIMEOUT (timeout s) · ON_KEY_DOWN (device KEYBOARD | XBOX_ONE | PS4 | SWITCH_PRO, keyCodes [..])
    // navigation: NAVIGATE (default) · CHANGE_TO (swap a variant inside an interactive component, e.g. Default -> Hover)
    const reactions = (item.reactions || []).map(r => ({
      trigger: r.trigger === "AFTER_TIMEOUT" ? { type: "AFTER_TIMEOUT", timeout: Number(r.timeout) || 0.04 }
        : r.trigger === "ON_KEY_DOWN" ? { type: "ON_KEY_DOWN", device: r.device || "KEYBOARD", keyCodes: r.keyCodes || [] }
        : r.trigger === "ON_HOVER" ? { type: "ON_HOVER" }
        : { type: "ON_CLICK" },
      actions: [{ type: "NODE", destinationId: r.destinationId, navigation: r.navigation || "NAVIGATE", preserveScrollPosition: false,
        transition: r.transition ? {
          type: r.transition.type || "SMART_ANIMATE",
          duration: (Number(r.transition.duration) || 300) / 1000,
          easing: r.transition.bezier
            ? { type: "CUSTOM_CUBIC_BEZIER", easingFunctionCubicBezier: { x1: r.transition.bezier[0], y1: r.transition.bezier[1], x2: r.transition.bezier[2], y2: r.transition.bezier[3] } }
            : { type: "EASE_OUT" }
        } : null }]
    }));
    await node.setReactionsAsync(reactions);
    results.push({ nodeId: item.nodeId, success: true });
  }
  return { results };
}

// ---------------------------------------------------------------- file cleanup helpers
// compact tree: [id, name, type, x, y, w, h, extra, children]; extra = text characters / "img" for image fills /
// "mask" for masks / main component id for instances / "react" when the node has prototype reactions
async function dumpTree(params) {
  const { nodeId, maxDepth = 40 } = params || {};
  const root = await figma.getNodeByIdAsync(nodeId);
  if (!root) throw new Error(`Node not found with ID: ${nodeId}`);
  const walk = async (n, d) => {
    let extra = null;
    if (n.type === "TEXT") extra = n.characters.slice(0, 60);
    else if (n.type === "INSTANCE") { const m = await n.getMainComponentAsync(); extra = "inst:" + (m ? m.id : ""); }
    else if ("isMask" in n && n.isMask) extra = "mask";
    else if ("fills" in n && Array.isArray(n.fills) && n.fills.some(f => f.type === "IMAGE")) extra = "img";
    if ("reactions" in n && n.reactions && n.reactions.length) extra = (extra ? extra + "|" : "") + "react";
    const fill = "fills" in n && Array.isArray(n.fills) && n.fills[0] && n.fills[0].type === "SOLID"
      ? [Math.round(n.fills[0].color.r * 255), Math.round(n.fills[0].color.g * 255), Math.round(n.fills[0].color.b * 255)] : null;
    const kids = d < maxDepth && "children" in n && n.type !== "INSTANCE" ? await Promise.all(n.children.map(c => walk(c, d + 1))) : [];
    return [n.id, n.name, n.type, Math.round(n.x), Math.round(n.y), Math.round(n.width), Math.round(n.height), extra, kids, fill];
  };
  return await walk(root, 0);
}

async function renameMany(params) {
  const { items } = params || {};
  let ok = 0;
  for (const it of items || []) {
    const n = await figma.getNodeByIdAsync(it.nodeId);
    if (n) { n.name = it.name; ok++; }
  }
  return { renamed: ok };
}

// GROUP -> FRAME with the same bounds / place / children (no fill, no clipping), so it behaves as a container
async function groupToFrame(params) {
  const { nodeId, name } = params || {};
  const g = await figma.getNodeByIdAsync(nodeId);
  if (!g || g.type !== "GROUP") throw new Error(`Not a group: ${nodeId}`);
  const parent = g.parent, index = parent.children.indexOf(g);
  const f = figma.createFrame();
  f.name = name || g.name;
  f.fills = [];
  f.clipsContent = false;
  parent.insertChild(index, f);
  f.x = g.x; f.y = g.y;
  f.resizeWithoutConstraints(Math.max(1, g.width), Math.max(1, g.height));
  const ax = f.absoluteTransform[0][2], ay = f.absoluteTransform[1][2];
  for (const c of [...g.children]) {
    const cx = c.absoluteTransform[0][2], cy = c.absoluteTransform[1][2];
    f.appendChild(c);
    if (c.rotation === 0) { c.x = cx - ax; c.y = cy - ay; }
    else { const t = c.relativeTransform; c.relativeTransform = [[t[0][0], t[0][1], cx - ax], [t[1][0], t[1][1], cy - ay]]; }
  }
  return { id: f.id, name: f.name };
}

// Frames made from groups: their content must start at (0, 0) and the frame must hug it (a group's bounds are the
// union of its children). Repairs frames that an Auto Layout parent re-positioned without their content.
async function fitToChildren(params) {
  const { nodeIds } = params || {};
  let fixed = 0;
  for (const id of nodeIds || []) {
    const f = await figma.getNodeByIdAsync(id);
    if (!f || f.type !== "FRAME" || !f.children.length || f.layoutMode !== "NONE") continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of f.children) { x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y); x1 = Math.max(x1, c.x + c.width); y1 = Math.max(y1, c.y + c.height); }
    if (Math.abs(x0) < .5 && Math.abs(y0) < .5 && Math.abs(x1 - f.width) < .5 && Math.abs(y1 - f.height) < .5) continue;
    for (const c of f.children) { c.x -= x0; c.y -= y0; }
    f.resizeWithoutConstraints(Math.max(.01, x1 - x0), Math.max(.01, y1 - y0));
    fixed++;
  }
  return { fixed };
}

// Detach every instance of the components inside parentId (they become plain frames, same look), then delete them
async function dissolveComponents(params) {
  const { parentId, limit = 20 } = params || {};
  const holder = await figma.getNodeByIdAsync(parentId);
  if (!holder) throw new Error("Missing parent");
  let comps = holder.findAll(n => n.type === "COMPONENT"), done = 0, detached = 0;
  for (const c of comps.slice(0, limit)) {
    for (const i of await c.getInstancesAsync()) { try { i.detachInstance(); detached++; } catch (e) {} }
    c.remove(); done++;
  }
  for (const set of holder.findAll(n => n.type === "COMPONENT_SET")) if (!set.children.length) set.remove();
  return { removed: done, detached, left: holder.findAll(n => n.type === "COMPONENT").length };
}

// Turn one component into a variant set: params { componentId, setName, baseName, variants: [{ name, edits: [{ layer, ...props }], svg: { markup, x, y, w, h, after } }] }
// Each variant = a copy of the base with props applied to its named layers (props as in set_node_props).
async function makeVariants(params) {
  const { componentId, setName, baseName = "Style=Primary", variants = [] } = params || {};
  const base = await figma.getNodeByIdAsync(componentId);
  if (!base || base.type !== "COMPONENT") throw new Error("Not a component");
  const parent = base.parent;
  const made = [];
  for (const v of variants) {
    const c = base.clone();
    parent.appendChild(c);
    c.name = v.name;
    for (const e of v.edits || []) {
      const { layer, x, y, nth, ...props } = e;
      const all = c.findAll(n => n.name === layer);
      for (const [i, t] of all.entries()) {
        if (nth !== undefined && i !== nth) continue;
        await applyNodeProps(t, props);
        if (x !== undefined) t.x = x;
        if (y !== undefined) t.y = y;
      }
    }
    if (v.svg) {
      const g = figma.createNodeFromSvg(v.svg.markup);
      c.appendChild(g);
      g.name = v.svg.name || "Icon";
      g.resize(v.svg.w, v.svg.h); g.x = v.svg.x; g.y = v.svg.y;
    }
    made.push(c);
  }
  base.name = baseName;
  const set = figma.combineAsVariants([base, ...made], parent);
  set.name = setName;
  let x = 30;
  for (const c of set.children) { c.x = x; c.y = 30; x += c.width + 40; }
  set.resizeWithoutConstraints(x - 10, base.height + 60);
  set.fills = [{ type: "SOLID", color: { r: .12, g: .12, b: .14 } }];
  return { setId: set.id, variants: set.children.map(c => ({ id: c.id, name: c.name })) };
}

// instances (inside parentId) whose main component is one of componentIds (or inside the set setId)
// -> [{ id, frame (top-level frame under parentId), x, y (relative to that frame) }]
async function findInstances(params) {
  const { parentId, componentIds = [], setId } = params || {};
  const parent = await figma.getNodeByIdAsync(parentId);
  const out = [];
  for (const top of parent.children) {
    if (!("findAll" in top)) continue;
    const insts = top.findAll(n => n.type === "INSTANCE");
    for (const i of insts) {
      const m = await i.getMainComponentAsync();
      if (!m) continue;
      if (!(componentIds.includes(m.id) || (setId && m.parent && m.parent.id === setId))) continue;
      out.push({ id: i.id, frame: top.name, frameId: top.id, x: Math.round(i.absoluteTransform[0][2] - top.absoluteTransform[0][2]), y: Math.round(i.absoluteTransform[1][2] - top.absoluteTransform[1][2]) });
    }
  }
  return { items: out };
}

async function setInstanceProps(params) {
  const { items } = params || {};
  let ok = 0;
  for (const it of items || []) {
    const n = await figma.getNodeByIdAsync(it.nodeId);
    if (n && n.type === "INSTANCE") { try { n.setProperties(it.props); ok++; } catch (e) {} }
  }
  return { ok };
}

// frames -> components named items[i].name -> one variant set (setName) placed in parentId at x / y, laid out in a grid
async function combineVariants(params) {
  const { items = [], setName, parentId, x = 0, y = 0, cols = 13, gap = 24, description } = params || {};
  const parent = await figma.getNodeByIdAsync(parentId);
  const comps = [];
  for (const it of items) {
    const n = await figma.getNodeByIdAsync(it.nodeId);
    if (!n) continue;
    const c = n.type === "COMPONENT" ? n : figma.createComponentFromNode(n);
    c.name = it.name;
    comps.push(c);
  }
  const set = figma.combineAsVariants(comps, parent);
  set.name = setName;
  if (description) set.description = description;
  let cx = gap, cy = gap, rowh = 0, col = 0, maxw = 0;
  for (const c of set.children) {
    if (col === cols) { col = 0; cx = gap; cy += rowh + gap; rowh = 0; }
    c.x = cx; c.y = cy; cx += c.width + gap; rowh = Math.max(rowh, c.height); col++; maxw = Math.max(maxw, cx);
  }
  set.resizeWithoutConstraints(maxw, cy + rowh + gap);
  set.x = x; set.y = y;
  set.fills = [{ type: "SOLID", color: { r: .12, g: .12, b: .14 } }];
  return { setId: set.id, variants: set.children.map(c => ({ id: c.id, name: c.name })) };
}

// items [{ nodeId, componentId, texts: { layerName: value } }] -> instance.swapComponent, then set the named texts
async function swapInstances(params) {
  const { items = [] } = params || {};
  let ok = 0;
  for (const it of items) {
    const n = await figma.getNodeByIdAsync(it.nodeId);
    const c = await figma.getNodeByIdAsync(it.componentId);
    if (!n || !c || n.type !== "INSTANCE") continue;
    try {
      n.swapComponent(c);
      for (const [layer, val] of Object.entries(it.texts || {})) {
        const t = n.findOne(m => m.type === "TEXT" && m.name === layer);
        if (!t || t.characters === val) continue;
        const fonts = t.fontName === figma.mixed ? t.getStyledTextSegments(["fontName"]).map(s => s.fontName) : [t.fontName];
        for (const f of fonts) await figma.loadFontAsync(f);
        t.characters = val;
      }
      ok++;
    } catch (e) {}
  }
  return { ok };
}

// horizontal / vertical auto layout that hugs its content (keeps child order, gap, centred)
async function autoLayout(params) {
  const { nodeIds = [], direction = "HORIZONTAL", gap = 10, padding = 0 } = params || {};
  let ok = 0;
  for (const id of nodeIds) {
    const n = await figma.getNodeByIdAsync(id);
    if (!n || !("layoutMode" in n)) continue;
    const kids = [...n.children].sort((a, b) => direction === "HORIZONTAL" ? a.x - b.x : a.y - b.y);
    kids.forEach((k, i) => n.insertChild(i, k));
    n.layoutMode = direction;
    n.itemSpacing = gap;
    n.paddingLeft = n.paddingRight = n.paddingTop = n.paddingBottom = padding;
    n.counterAxisAlignItems = "CENTER";
    n.primaryAxisSizingMode = "AUTO";
    n.counterAxisSizingMode = "AUTO";
    ok++;
  }
  return { ok };
}

// Make a main component from a copy of sourceId (placed in parentId at x / y), then replace every target with an
// instance in the same place, copying the target's text, fills, strokes, opacity and visibility onto the instance.
async function componentize(params) {
  const { sourceId, targetIds, name, parentId, x = 0, y = 0 } = params || {};
  const src = await figma.getNodeByIdAsync(sourceId);
  const holder = await figma.getNodeByIdAsync(parentId);
  if (!src || !holder) throw new Error("Missing source or parent");
  const copy = src.clone();
  holder.appendChild(copy);
  const main = figma.createComponentFromNode(copy);
  main.name = name || src.name;
  main.x = x; main.y = y;
  const copyOver = async (from, to) => {
    if (from.type === "TEXT" && to.type === "TEXT" && from.characters !== to.characters) {
      const fonts = to.fontName === figma.mixed ? to.getStyledTextSegments(["fontName"]).map(s => s.fontName) : [to.fontName];
      for (const f of fonts) await figma.loadFontAsync(f);
      to.characters = from.characters;
    }
    for (const k of ["fills", "strokes"]) {
      if (k in from && k in to && from[k] !== figma.mixed && JSON.stringify(from[k]) !== JSON.stringify(to[k])) { try { to[k] = from[k]; } catch (e) {} }
    }
    if ("opacity" in from && from.opacity !== to.opacity) to.opacity = from.opacity;
    if (from.visible !== to.visible) to.visible = from.visible;
    if ("children" in from && "children" in to)
      for (let i = 0; i < Math.min(from.children.length, to.children.length); i++) await copyOver(from.children[i], to.children[i]);
  };
  const done = [];
  for (const id of targetIds || []) {
    const t = await figma.getNodeByIdAsync(id);
    if (!t || !t.parent) continue;
    const inst = main.createInstance();
    const parent = t.parent, index = parent.children.indexOf(t);
    parent.insertChild(index, inst);
    inst.relativeTransform = t.relativeTransform;
    if ("children" in t) for (let i = 0; i < Math.min(t.children.length, inst.children.length); i++) await copyOver(t.children[i], inst.children[i]);
    inst.name = t.name;
    t.remove();
    done.push(inst.id);
  }
  return { componentId: main.id, instances: done };
}

// ---- command registrations ----
register("dump_tree", async (params, command) => {
  return await dumpTree(params);
});

register("rename_many", async (params, command) => {
  return await renameMany(params);
});

register("fit_to_children", async (params, command) => {
  return await fitToChildren(params);
});

register("dissolve_components", async (params, command) => {
  return await dissolveComponents(params);
});

register("make_variants", async (params, command) => {
  return await makeVariants(params);
});

register("find_instances", async (params, command) => {
  return await findInstances(params);
});

register("set_instance_props", async (params, command) => {
  return await setInstanceProps(params);
});

register("combine_variants", async (params, command) => {
  return await combineVariants(params);
});

register("swap_instances", async (params, command) => {
  return await swapInstances(params);
});

register("auto_layout", async (params, command) => {
  return await autoLayout(params);
});

register("group_to_frame", async (params, command) => {
  return await groupToFrame(params);
});

register("componentize", async (params, command) => {
  return await componentize(params);
});

register("set_reactions", async (params, command) => {
  return await setReactions(params);
});

// Read-only paint audit: every node under rootId with its fills, strokes, effects, radius, opacity.
// Returns flat rows { id, n(name), t(type), p(parent id), d(depth), w, h, v(visible), o(opacity), bm, r(radius), sw, f[], s[], e[], ii(inside instance) }
async function paintAudit(params) {
  const { nodeId, intoInstances = false } = params || {};
  const root = await figma.getNodeByIdAsync(nodeId);
  if (!root) throw new Error(`Node not found with ID: ${nodeId}`);
  const hex = (c) => "#" + [c.r, c.g, c.b].map(v => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
  const paint = (p) => {
    const o = { t: p.type[0] === "G" ? p.type.replace("GRADIENT_", "G_") : p.type };
    if (p.visible === false) o.hid = 1;
    if (p.opacity !== undefined && p.opacity !== 1) o.o = Math.round(p.opacity * 100) / 100;
    if (p.blendMode && p.blendMode !== "NORMAL" && p.blendMode !== "PASS_THROUGH") o.bm = p.blendMode;
    if (p.type === "SOLID") o.c = hex(p.color);
    if (p.gradientStops) o.st = p.gradientStops.map(s => hex(s.color) + "@" + Math.round(s.color.a * 100) + "/" + Math.round(s.position * 100));
    return o;
  };
  const rows = [];
  const walk = (n, d, ii, pid) => {
    const r = { id: n.id, n: n.name, t: n.type, p: pid, d, w: Math.round(n.width || 0), h: Math.round(n.height || 0) };
    if (n.visible === false) r.v = 0;
    if ("opacity" in n && n.opacity !== 1) r.o = Math.round(n.opacity * 100) / 100;
    if ("blendMode" in n && n.blendMode !== "PASS_THROUGH" && n.blendMode !== "NORMAL") r.bm = n.blendMode;
    if ("cornerRadius" in n) r.r = n.cornerRadius === figma.mixed ? "mixed" : n.cornerRadius;
    if ("fills" in n && Array.isArray(n.fills) && n.fills.length) r.f = n.fills.map(paint);
    else if ("fills" in n && n.fills === figma.mixed) r.f = "mixed";
    if ("strokes" in n && n.strokes.length) { r.s = n.strokes.map(paint); r.sw = n.strokeWeight === figma.mixed ? "mixed" : n.strokeWeight; }
    if ("effects" in n && n.effects.length) r.e = n.effects.map(e => ({ t: e.type, hid: e.visible === false ? 1 : undefined, c: e.color ? hex(e.color) + "@" + Math.round(e.color.a * 100) : undefined, rad: e.radius, sp: e.spread }));
    if (n.type === "TEXT") { r.tx = n.characters.slice(0, 40); r.fs = n.fontSize === figma.mixed ? "mixed" : n.fontSize; }
    if (n.type === "INSTANCE") r.inst = 1;
    if (ii) r.ii = 1;
    rows.push(r);
    if ("children" in n && (n.type !== "INSTANCE" || intoInstances)) n.children.forEach(c => walk(c, d + 1, ii || n.type === "INSTANCE", n.id));
  };
  walk(root, 0, false, null);
  return { count: rows.length, rows };
}
register("paint_audit", async (params) => await paintAudit(params));

// Copy the exact fills (or strokes) of one node onto other nodes: { fromId, toIds, prop = "fills" }
async function copyPaints(params) {
  const { fromId, toIds, prop = "fills" } = params || {};
  const src = await figma.getNodeByIdAsync(fromId);
  if (!src || !(prop in src)) throw new Error(`No ${prop} on ${fromId}`);
  const paints = JSON.parse(JSON.stringify(src[prop]));
  const done = [], fail = [];
  for (const id of toIds || []) {
    const n = await figma.getNodeByIdAsync(id);
    if (!n || !(prop in n)) { fail.push(id); continue; }
    n[prop] = paints; done.push(id);
  }
  return { done: done.length, fail };
}
register("copy_paints", async (params) => await copyPaints(params));
