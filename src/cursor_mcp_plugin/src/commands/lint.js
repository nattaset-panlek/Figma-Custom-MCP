// lint_structure: READ-ONLY check of layer hygiene (never changes anything).
// Rules follow the guide in FIGMA-STRUCTURE.md:
//  frames only for screens / auto-layout / clipping; shapes = Rectangle; sections = named Group;
//  shared parts = components; no middle dot; chip text centred on the box axis.
// lint_structure {nodeId?, maxNodes=3000, rules?: [ids to run], screenSize?: [1920,1080]}
//  -> { counts:{rule:n}, issues: "one per line: rule id TYPE name - hint" }

const LINT_RULES = {
  "frame-as-shape": "Childless FRAME used as a shape: make it a Rectangle (frame_to_rect).",
  "frame-as-group": "FRAME with no auto-layout, fill, stroke, effect or clipping: a named Group is enough (wrap children with group_nodes, do not convert in place).",
  "group-single": "Group with one child: the group adds nothing (or name the child instead).",
  "group-empty": "Empty container.",
  "default-name": "Default layer name: give it a meaningful name.",
  "middle-dot": "Middle dot in name/text: use space, \" | \" or \" - \".",
  "nested-screen": "Screen-sized FRAME inside another frame: screens sit at page/section level.",
  "loose-on-page": "Loose layer on the page: put it in a screen frame or a Section.",
  "hidden": "Hidden layer: delete if leftover, or name why it is kept.",
  "chip-text-offset": "Short single-line text in a small box is off the box's vertical centre (centre on cap height).",
  "deep-nesting": "13+ levels deep (reported once per branch): flatten wrappers.",
  "detached-copy": "Same name as a component but not an instance: maybe a detached copy, use an instance.",
  "image-in-frame-shape": "Image fill on a childless FRAME: use a Rectangle with the image fill.",
};

const DEFAULT_NAME_RE = /^(Frame|Group|Rectangle|Ellipse|Vector|Text|Line|Polygon|Star|Component|Instance|Union|Subtract|Intersect|Exclude|Boolean|Image|Section) ?\d*$/;

function _hasVisiblePaint(n, key) {
  return key in n && Array.isArray(n[key]) && n[key].some((p) => p.visible !== false && (p.opacity === undefined || p.opacity > 0));
}

register("lint_structure", async (params) => {
  const p = params || {};
  const root = await resolveRoot(p.nodeId);
  const only = p.rules ? new Set(p.rules) : null;
  const [SW, SH] = p.screenSize || [1920, 1080];
  const issues = [];
  const counts = {};
  const add = (rule, n, extra) => {
    if (only && !only.has(rule)) return;
    counts[rule] = (counts[rule] || 0) + 1;
    if (issues.length < (p.limit || 300)) issues.push(`${rule} ${n.id} ${n.type} ${JSON.stringify(n.name)}${extra ? " - " + extra : ""}`);
  };
  let compNames = null;
  if (!only || only.has("detached-copy")) {
    compNames = new Set();
    const page = root.type === "PAGE" ? root : (() => { let x = root; while (x && x.type !== "PAGE") x = x.parent; return x; })();
    if (page) for (const c of page.findAllWithCriteria({ types: ["COMPONENT"] })) if (!/^\w+=/.test(c.name)) compNames.add(c.name);
  }
  let scanned = 0;
  const visit = async (n, depth, insideInstance) => {
    if (scanned++ >= (p.maxNodes || 3000)) return;
    const kids = "children" in n ? n.children : null;
    if (!insideInstance) {
      if (DEFAULT_NAME_RE.test(n.name) && n.type !== "PAGE") add("default-name", n);
      if (n.name.includes("·")) add("middle-dot", n, "in name");
      if (n.visible === false) add("hidden", n);
      if (depth === 13) add("deep-nesting", n, "13+ levels below the checked node");
      if (n.type === "FRAME") {
        const parentIsLayout = n.parent && n.parent.type === "PAGE" || n.parent && n.parent.type === "SECTION";
        if (kids && kids.length === 0 && !parentIsLayout) {
          if ("fills" in n && Array.isArray(n.fills) && n.fills.some((f) => f.type === "IMAGE")) add("image-in-frame-shape", n);
          else add("frame-as-shape", n);
        } else if (!parentIsLayout && n.layoutMode === "NONE" && !n.clipsContent && !_hasVisiblePaint(n, "fills") && !_hasVisiblePaint(n, "strokes") && !(n.effects || []).some((e) => e.visible !== false)) {
          add("frame-as-group", n);
        }
        if (!parentIsLayout && Math.abs(n.width - SW) < 1 && Math.abs(n.height - SH) < 1 && n.parent && n.parent.type === "FRAME" && kids && kids.length >= 2 && n.findOne((m) => m.type === "TEXT" && m.visible !== false)) add("nested-screen", n);
      }
      if (n.type === "GROUP" && kids && kids.length === 1) add("group-single", n);
      if ((n.type === "FRAME" || n.type === "SECTION") && kids && kids.length === 0 && (n.type === "SECTION" || n.parent.type === "PAGE")) add("group-empty", n);
      if (n.parent && n.parent.type === "PAGE" && !["FRAME", "SECTION", "COMPONENT", "COMPONENT_SET", "INSTANCE"].includes(n.type)) add("loose-on-page", n);
      if (compNames && (n.type === "FRAME" || n.type === "GROUP") && compNames.has(n.name)) add("detached-copy", n);
    }
    if (n.type === "TEXT") {
      if (n.characters.includes("·")) add("middle-dot", n, "in text");
      const par = n.parent;
      const isChipBox = par && "children" in par && par.children.filter((c) => c.type === "TEXT").length === 1 &&
        (_hasVisiblePaint(par, "fills") || _hasVisiblePaint(par, "strokes") || par.children.some((c) => c !== n && ["RECTANGLE", "VECTOR", "ELLIPSE"].includes(c.type) && c.width >= par.width * 0.8 && c.height >= par.height * 0.8));
      if (!insideInstance && isChipBox && "height" in par && par.height <= 56 && par.width <= 400 && !n.characters.includes("\n") && n.characters.length <= 24 && n.fontSize !== figma.mixed) {
        // cap-height centre ~ box top + (lineHeight - fontSize*0.7)/2 + fontSize*0.35 ; compare with parent centre
        const lh = n.lineHeight && n.lineHeight.unit === "PIXELS" ? n.lineHeight.value : n.height;
        const capMid = n.y + (lh - n.fontSize * 0.7) / 2 + n.fontSize * 0.35;
        const off = capMid - par.height / 2;
        if (par.type !== "GROUP" && Math.abs(off) > 1.5) add("chip-text-offset", n, `cap centre ${off > 0 ? "+" : ""}${Math.round(off * 10) / 10}px vs box (est.)`);
      }
    }
    if (kids && n.type !== "INSTANCE") for (const c of kids) await visit(c, depth + 1, insideInstance);
    else if (kids && n.type === "INSTANCE" && (!only || only.has("middle-dot"))) for (const t of n.findAll((m) => m.type === "TEXT")) if (t.characters.includes("·")) add("middle-dot", t, "in instance text");
  };
  await visit(root, 0, false);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    root: root.id, scanned, total, counts,
    hints: Object.fromEntries(Object.keys(counts).map((k) => [k, LINT_RULES[k]])),
    issues: issues.join("\n"),
  };
});

register("lint_rules", async () => ({ rules: LINT_RULES }));
