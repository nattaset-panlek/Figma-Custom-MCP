// Selection context: where the selected nodes are (page, section, top frame, path, box)
// so an agent can act on them right away. Used live by the Tools tab and as command get_selection_context.

function nodeRef(n) {
  return { id: n.id, name: n.name, type: n.type };
}

function describeNode(n) {
  const path = [];
  let section = null, frame = null, component = null;
  for (let p = n.parent; p && p.type !== "PAGE" && p.type !== "DOCUMENT"; p = p.parent) {
    path.unshift(nodeRef(p));
    if (!section && p.type === "SECTION") section = nodeRef(p);
    if ((p.type === "COMPONENT" || p.type === "COMPONENT_SET") && !component) component = nodeRef(p);
    if (p.parent && (p.parent.type === "PAGE" || p.parent.type === "SECTION") && !frame) frame = nodeRef(p);
  }
  const box = n.absoluteBoundingBox || ("x" in n ? { x: n.x, y: n.y, width: n.width, height: n.height } : null);
  const out = { ...nodeRef(n), path, section, topFrame: frame, insideComponent: component };
  if (box) out.box = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) };
  if (n.type === "TEXT") out.text = n.characters.slice(0, 80);
  if ("children" in n) out.childCount = n.children.length;
  if (n.visible === false) out.hidden = true;
  return out;
}

function selectionContext(params) {
  const limit = (params && params.limit) || 20;
  const sel = figma.currentPage.selection;
  const page = { id: figma.currentPage.id, name: figma.currentPage.name };
  const fileKey = figma.fileKey || null;
  const nodes = sel.slice(0, limit).map((n) => {
    const d = describeNode(n);
    if (fileKey) d.link = `https://www.figma.com/design/${fileKey}/?node-id=${n.id.replace(/:/g, "-")}`;
    return d;
  });
  return { page, count: sel.length, nodes, text: selectionContextText(page, sel.length, nodes) };
}

// Compact text block to paste into an agent chat
function selectionContextText(page, count, nodes) {
  if (!count) return `[Figma] page "${page.name}" (${page.id}) — nothing selected`;
  const lines = [`[Figma selection] page "${page.name}" (${page.id}) — ${count} node(s)`];
  for (const n of nodes) {
    const where = [n.section && `section "${n.section.name}" ${n.section.id}`, n.topFrame && n.topFrame.id !== n.id && `frame "${n.topFrame.name}" ${n.topFrame.id}`]
      .filter(Boolean).join(", ");
    const box = n.box ? ` | x${n.box.x} y${n.box.y} ${n.box.w}x${n.box.h}` : "";
    lines.push(`- ${n.type} "${n.name}" id=${n.id}${box}${n.hidden ? " | hidden" : ""}`);
    if (where) lines.push(`  in: ${where}`);
    if (n.path.length) lines.push(`  path: ${n.path.map((p) => p.name).join(" / ")} / ${n.name}`);
    if (n.text !== undefined) lines.push(`  text: "${n.text}"`);
  }
  if (count > nodes.length) lines.push(`(+${count - nodes.length} more)`);
  return lines.join("\n");
}

register("get_selection_context", async (params) => selectionContext(params));
