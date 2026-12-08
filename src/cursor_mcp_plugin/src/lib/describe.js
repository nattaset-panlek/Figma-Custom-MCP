// Compact, token-cheap node description shared by describe / get_texts / find_nodes / snapshot / lint.
// One node -> one short line. See docs in ../../README.md ("Fast reading").

function _hex(c, a) {
  const h = (v) => Math.round(v * 255).toString(16).padStart(2, "0");
  let s = "#" + h(c.r) + h(c.g) + h(c.b);
  const al = a === undefined ? (c.a === undefined ? 1 : c.a) : a;
  if (al < 0.999) s += h(al);
  return s;
}

function _r(v) { return Math.round(v * 10) / 10; }

// Short text for a paint list: "#ff0000", "grad(#a>#b)", "img", "#fff+img"
function paintSummary(paints) {
  if (!Array.isArray(paints)) return paints === figma.mixed ? "mixed" : "";
  const out = [];
  for (const p of paints) {
    if (p.visible === false) continue;
    if (p.type === "SOLID") out.push(_hex(p.color, p.opacity === undefined ? 1 : p.opacity));
    else if (p.type && p.type.startsWith("GRADIENT")) {
      const st = (p.gradientStops || []).map((s) => _hex(s.color, s.color.a));
      out.push(p.type.replace("GRADIENT_", "").toLowerCase() + "(" + st.join(">") + ")");
    } else if (p.type === "IMAGE") out.push("img:" + (p.scaleMode || "").toLowerCase());
    else if (p.type) out.push(p.type.toLowerCase());
  }
  return out.join("+");
}

function effectSummary(n) {
  if (!("effects" in n) || !Array.isArray(n.effects)) return "";
  return n.effects.filter((e) => e.visible !== false).map((e) => {
    const t = e.type.replace("_SHADOW", "").replace("LAYER_", "").toLowerCase();
    if (e.type.endsWith("SHADOW")) return `${t}(${_r(e.offset.x)},${_r(e.offset.y)} r${_r(e.radius)} ${_hex(e.color, e.color.a)})`;
    return `${t}(${_r(e.radius)})`;
  }).join(",");
}

function _lh(lh) {
  if (!lh || lh === figma.mixed) return lh === figma.mixed ? "mixed" : "";
  if (lh.unit === "AUTO") return "auto";
  return lh.unit === "PERCENT" ? _r(lh.value) + "%" : String(_r(lh.value));
}

function textSummary(n, maxChars) {
  const chars = n.characters.replace(/\n/g, "\\n");
  const t = chars.length > maxChars ? chars.slice(0, maxChars) + "…" : chars;
  const fn = n.fontName === figma.mixed ? "mixed" : `${n.fontName.family} ${n.fontName.style}`;
  const fs = n.fontSize === figma.mixed ? "mixed" : _r(n.fontSize);
  const ls = n.letterSpacing && n.letterSpacing !== figma.mixed && n.letterSpacing.value ? ` ls${_r(n.letterSpacing.value)}${n.letterSpacing.unit === "PERCENT" ? "%" : ""}` : "";
  const al = (n.textAlignHorizontal || "L")[0] + (n.textAlignVertical || "T")[0];
  const ar = " " + ({ WIDTH_AND_HEIGHT: "autoW", HEIGHT: "autoH", TRUNCATE: "trunc" }[n.textAutoResize] || "fixed");
  return `"${t}" ${fn} ${fs}/${_lh(n.lineHeight)}${ls} ${al}${ar}`;
}

function layoutSummary(n) {
  const parts = [];
  if ("layoutMode" in n && n.layoutMode && n.layoutMode !== "NONE") {
    const pad = [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft];
    const padS = pad.every((v) => v === pad[0]) ? String(pad[0]) : pad.join(",");
    parts.push(`AL:${n.layoutMode[0]} gap${n.itemSpacing} pad${padS} ${(n.primaryAxisAlignItems || "")[0]}${(n.counterAxisAlignItems || "")[0]}${n.layoutWrap === "WRAP" ? " wrap" : ""}`);
  }
  if (n.parent && "layoutMode" in n.parent && n.parent.layoutMode && n.parent.layoutMode !== "NONE") {
    if (n.layoutPositioning === "ABSOLUTE") parts.push("abs");
    else if ("layoutSizingHorizontal" in n) parts.push(`sz:${(n.layoutSizingHorizontal || "")[0]}${(n.layoutSizingVertical || "")[0]}`);
  }
  if ("clipsContent" in n && n.clipsContent && n.type !== "COMPONENT_SET") parts.push("clip");
  return parts.join(" ");
}

// fields: subset of ["box","layout","fill","stroke","radius","fx","text","inst","cons","abs"] (default: all but cons/abs)
const DESCRIBE_DEFAULT_FIELDS = ["box", "layout", "fill", "stroke", "radius", "fx", "text", "inst"];

async function describeLine(n, opt) {
  const f = opt.fieldSet;
  const bits = [n.id, n.type, JSON.stringify(n.name)];
  if (f.has("box") && "x" in n) {
    if (f.has("abs") && n.absoluteBoundingBox) { const b = n.absoluteBoundingBox; bits.push(`${_r(b.x)},${_r(b.y)} ${_r(b.width)}x${_r(b.height)}`); }
    else bits.push(`${_r(n.x)},${_r(n.y)} ${_r(n.width)}x${_r(n.height)}`);
    if (n.rotation) bits.push(`rot${_r(n.rotation)}`);
  }
  if (n.visible === false) bits.push("HIDDEN");
  if ("opacity" in n && n.opacity < 0.999) bits.push(`op${_r(n.opacity)}`);
  if ("blendMode" in n && n.blendMode && !["NORMAL", "PASS_THROUGH"].includes(n.blendMode)) bits.push(n.blendMode.toLowerCase());
  if ("isMask" in n && n.isMask) bits.push("MASK");
  if (f.has("layout")) { const l = layoutSummary(n); if (l) bits.push(l); }
  if (f.has("fill") && "fills" in n && n.type !== "TEXT") { const p = paintSummary(n.fills); if (p) bits.push("fill " + p); }
  if (f.has("fill") && n.type === "TEXT") { const p = paintSummary(n.fills); if (p) bits.push("color " + p); }
  if (f.has("stroke") && "strokes" in n && n.strokes && n.strokes.length) {
    const p = paintSummary(n.strokes);
    if (p) bits.push(`stroke ${p} w${n.strokeWeight === figma.mixed ? "mixed" : _r(n.strokeWeight)} ${(n.strokeAlign || "").toLowerCase()}`);
  }
  if (f.has("radius") && "cornerRadius" in n) {
    if (n.cornerRadius === figma.mixed) bits.push(`r${n.topLeftRadius},${n.topRightRadius},${n.bottomRightRadius},${n.bottomLeftRadius}`);
    else if (n.cornerRadius) bits.push(`r${_r(n.cornerRadius)}`);
  }
  if (f.has("fx")) { const e = effectSummary(n); if (e) bits.push("fx " + e); }
  if (f.has("cons") && "constraints" in n && n.constraints) bits.push(`cons ${n.constraints.horizontal[0]}${n.constraints.vertical[0]}`);
  if (f.has("text") && n.type === "TEXT") bits.push(textSummary(n, opt.maxChars));
  if (f.has("inst") && n.type === "INSTANCE") {
    let m = null;
    try { m = await n.getMainComponentAsync(); } catch (e) {}
    let name = m ? m.name : "?";
    if (m && m.parent && m.parent.type === "COMPONENT_SET") name = m.parent.name + "/" + m.name;
    bits.push(`inst:${JSON.stringify(name)}(${m ? m.id : "missing"})`);
    try {
      const props = n.componentProperties || {};
      const ps = Object.entries(props).filter(([, v]) => v.type !== "VARIANT").map(([k, v]) => `${k.split("#")[0]}=${typeof v.value === "string" && v.value.length > 20 ? v.value.slice(0, 20) : v.value}`);
      if (ps.length) bits.push("props{" + ps.join(",") + "}");
    } catch (e) {}
  }
  if (n.type === "COMPONENT" || n.type === "COMPONENT_SET") bits.push("MAIN");
  return bits.join(" ");
}

function _fieldSet(fields) {
  return new Set(Array.isArray(fields) && fields.length ? fields : DESCRIBE_DEFAULT_FIELDS);
}

// Walk a subtree with depth / node caps. visit(node, depth) may return false to skip children.
async function walkLimited(root, { maxDepth = 3, maxNodes = 300, expandInstances = false, includeHidden = true }, visit) {
  let count = 0, truncated = 0;
  const rec = async (n, d) => {
    if (count >= maxNodes) { truncated++; return; }
    if (!includeHidden && n.visible === false && d > 0) return;
    count++;
    const goOn = await visit(n, d);
    if (goOn === false || !("children" in n)) return;
    if (n.type === "INSTANCE" && !expandInstances) return;
    if (d >= maxDepth) { if (n.children.length) await visit(null, d + 1, n.children.length); return; }
    for (const c of n.children) await rec(c, d + 1);
  };
  await rec(root, 0);
  return { count, truncated };
}

function nodePath(n, stopAtPage) {
  const parts = [];
  let p = n.parent;
  while (p && p.type !== "DOCUMENT") {
    if (stopAtPage && p.type === "PAGE") break;
    parts.unshift(p.name);
    p = p.parent;
  }
  return parts.join(" / ");
}

async function resolveRoot(nodeId) {
  if (!nodeId) {
    const sel = figma.currentPage.selection;
    if (sel.length === 1) return sel[0];
    if (sel.length > 1) throw new Error("Several nodes selected: pass nodeId");
    throw new Error("Pass nodeId (or select one node in Figma)");
  }
  const id = String(nodeId).replace(/-/g, ":");
  const n = await figma.getNodeByIdAsync(id);
  if (!n) throw new Error(`Node not found: ${nodeId} (wrong page? deleted?)`);
  if (n.type === "PAGE" && n !== figma.currentPage) await n.loadAsync();
  return n;
}

// Signature of one node for snapshot / diff (fields compared one by one).
function nodeSig(n) {
  const s = { name: n.name, type: n.type, parent: n.parent ? n.parent.id : "" };
  if ("x" in n) { s.x = _r(n.x); s.y = _r(n.y); s.w = _r(n.width); s.h = _r(n.height); }
  if (n.visible === false) s.hidden = true;
  if ("opacity" in n && n.opacity < 0.999) s.opacity = _r(n.opacity);
  if ("fills" in n) { const p = paintSummary(n.fills); if (p) s.fill = p; }
  if ("strokes" in n && n.strokes && n.strokes.length) s.stroke = paintSummary(n.strokes) + " w" + (n.strokeWeight === figma.mixed ? "m" : n.strokeWeight);
  if ("cornerRadius" in n && n.cornerRadius) s.radius = n.cornerRadius === figma.mixed ? "mixed" : n.cornerRadius;
  const fx = effectSummary(n); if (fx) s.fx = fx;
  if (n.type === "TEXT") { s.text = n.characters; s.font = textSummary(n, 0).replace(/^"[^"]*" /, ""); }
  if ("layoutMode" in n && n.layoutMode !== "NONE") s.layout = layoutSummary(n);
  if ("children" in n) s.kids = n.children.length;
  return s;
}
