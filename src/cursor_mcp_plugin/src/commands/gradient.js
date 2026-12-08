// replace gradient paints on nodes with one solid color; other paints (image textures, blend modes) are kept in place
async function gradientToSolid(params) {
  const { nodeIds = [], color } = params || {};
  if (!color) throw new Error("color (hex, e.g. #ffcc00) is required");
  const h = color.replace("#", ""), c = { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255 };
  const out = [];
  for (const id of nodeIds) {
    const n = await figma.getNodeByIdAsync(id);
    if (!n || !("fills" in n) || !Array.isArray(n.fills)) { out.push({ id, error: "no fills" }); continue; }
    let k = 0;
    n.fills = n.fills.map(p => p.type.startsWith("GRADIENT_") ? (k++, { type: "SOLID", color: c, opacity: p.opacity === undefined ? 1 : p.opacity, visible: p.visible !== false, blendMode: p.blendMode || "NORMAL" }) : p);
    out.push({ id, replaced: k, fills: n.fills.map(p => p.type + ":" + (p.blendMode || "")) });
  }
  return out;
}

// ---- command registrations ----
register("gradient_to_solid", async (params, command) => {
  return await gradientToSolid(params);
});
