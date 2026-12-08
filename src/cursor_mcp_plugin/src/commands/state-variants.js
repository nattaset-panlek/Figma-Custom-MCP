// state_variants: add a variant property (e.g. State = Default | Hover) to an existing component set, in place.
// - existing variants keep their ids and content; only ", <prop>=<base>" is appended to their names,
//   so every instance stays linked and shows <prop>=<base>.
// - each existing variant is cloned once as <prop>=<state>, placed below the original grid (same x, y + shift).
// - ring (optional): a "Hover ring" rectangle added to each new clone only, absolutely positioned behind the content,
//   padL/padT/padR/padB outside the variant box, stroke/radius copied from ring.sourceId, constraints STRETCH so it follows
//   the variant's size. The variant box itself (and auto layout) is unchanged, so swapping states does not shift layouts.
// params: { setId, prop = "State", base = "Default", state = "Hover", gap = 40, ring: { sourceId, padL, padT, padR, padB, name }, dryRun }
async function stateVariants(params) {
  const { setId, prop = "State", base = "Default", state = "Hover", gap = 40, ring, dryRun = false } = params || {};
  const set = await figma.getNodeByIdAsync(setId);
  if (!set || set.type !== "COMPONENT_SET") throw new Error("Not a component set: " + setId);
  const originals = set.children.filter(c => c.type === "COMPONENT");
  const has = (n, p) => n.split(",").some(s => s.split("=")[0].trim() === p);
  if (originals.some(c => has(c.name, prop))) throw new Error(`Set already has property ${prop}`);
  let src = null;
  if (ring && ring.sourceId) {
    src = await figma.getNodeByIdAsync(ring.sourceId);
    if (!src) throw new Error("ring.sourceId not found");
  }
  const minY = Math.min(...originals.map(c => c.y));
  const maxY = Math.max(...originals.map(c => c.y + c.height));
  const shift = maxY - minY + gap;
  if (dryRun) return { dryRun: true, variants: originals.length, shift, newHeight: set.height + shift };
  const made = [], renamed = [];
  for (const c of originals) {
    const before = c.name;
    c.name = `${before}, ${prop}=${base}`;
    renamed.push({ id: c.id, before, after: c.name });
  }
  set.resizeWithoutConstraints(set.width, set.height + shift);
  for (const c of originals) {
    const k = c.clone();
    set.appendChild(k);
    k.name = c.name.replace(`${prop}=${base}`, `${prop}=${state}`);
    k.x = c.x; k.y = c.y + shift;
    if (src) {
      const { padL = 0, padT = 0, padR = 0, padB = 0, name = "Hover ring" } = ring;
      const r = figma.createRectangle();
      r.name = name;
      k.insertChild(0, r);
      if (k.layoutMode && k.layoutMode !== "NONE") r.layoutPositioning = "ABSOLUTE";
      r.resize(k.width + padL + padR, k.height + padT + padB);
      r.x = -padL; r.y = -padT;
      r.fills = [];
      r.strokes = JSON.parse(JSON.stringify(src.strokes || []));
      if (typeof src.strokeWeight === "number") r.strokeWeight = src.strokeWeight;
      if (src.strokeAlign) r.strokeAlign = src.strokeAlign;
      if (typeof src.cornerRadius === "number") r.cornerRadius = src.cornerRadius;
      r.constraints = { horizontal: "STRETCH", vertical: "STRETCH" };
      k.clipsContent = false;
    }
    made.push({ id: k.id, name: k.name });
  }
  return { renamed: renamed.length, created: made.length, shift, setSize: [Math.round(set.width), Math.round(set.height)], sampleRenamed: renamed.slice(0, 2), sampleCreated: made.slice(0, 2), createdIds: made.map(m => m.id) };
}

register("state_variants", async (params, command) => {
  return await stateVariants(params);
});
