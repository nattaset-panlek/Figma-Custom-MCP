// Decode base64 in the plugin sandbox, where atob is not available
function base64ToUint8Array(base64) {
  if (typeof figma.base64Decode === "function") {
    return figma.base64Decode(base64);
  }

  const base64Chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, "");
  const length = clean.length;
  const bytes = new Uint8Array(Math.floor((length * 3) / 4));

  let byteIndex = 0;
  for (let i = 0; i < length; i += 4) {
    const a = base64Chars.indexOf(clean[i]);
    const b = base64Chars.indexOf(clean[i + 1]);
    const c = base64Chars.indexOf(clean[i + 2]);
    const d = base64Chars.indexOf(clean[i + 3]);

    bytes[byteIndex++] = (a << 2) | (b >> 4);
    if (c !== -1) bytes[byteIndex++] = ((b & 15) << 4) | (c >> 2);
    if (d !== -1) bytes[byteIndex++] = ((c & 3) << 6) | d;
  }

  return bytes.slice(0, byteIndex);
}

const GRADIENT_DIRECTIONS = {
  "left-right": [[1, 0, 0], [0, 1, 0]],
  "right-left": [[-1, 0, 1], [0, -1, 1]],
  "top-bottom": [[0, 1, 0], [-1, 0, 1]],
  "bottom-top": [[0, -1, 1], [1, 0, 0]],
};

function buildPaint(spec) {
  if (spec.type === "GRADIENT_LINEAR") {
    return {
      type: "GRADIENT_LINEAR",
      gradientTransform: GRADIENT_DIRECTIONS[spec.direction || "top-bottom"],
      gradientStops: spec.stops.map((s) => ({
        position: s.position,
        color: { r: s.r, g: s.g, b: s.b, a: s.a === undefined ? 1 : s.a },
      })),
      opacity: spec.opacity === undefined ? 1 : spec.opacity,
    };
  }
  return {
    type: "SOLID",
    color: { r: spec.r, g: spec.g, b: spec.b },
    opacity: spec.a === undefined ? 1 : spec.a,
  };
}

function buildEffect(spec) {
  if (spec.type === "LAYER_BLUR" || spec.type === "BACKGROUND_BLUR") {
    return { type: spec.type, radius: spec.radius || 4, visible: true };
  }
  return {
    type: spec.type || "DROP_SHADOW",
    color: { r: spec.r || 0, g: spec.g || 0, b: spec.b || 0, a: spec.a === undefined ? 0.5 : spec.a },
    offset: { x: spec.x || 0, y: spec.y || 0 },
    radius: spec.blur || 0,
    spread: spec.spread || 0,
    visible: true,
    blendMode: "NORMAL",
  };
}

async function applyNodeProps(node, p) {
  if (p.visible !== undefined) node.visible = p.visible;
  // INSTANCE: point it at another variant / component in place (same node id, overrides kept where they match)
  if (p.swapComponentId !== undefined && node.type === "INSTANCE") {
    const comp = await figma.getNodeByIdAsync(p.swapComponentId);
    if (!comp || comp.type !== "COMPONENT") throw new Error("swapComponentId is not a COMPONENT: " + p.swapComponentId);
    const w = node.width, h = node.height;
    node.swapComponent(comp);
    if (Math.abs(node.width - w) > 0.5 || Math.abs(node.height - h) > 0.5) node.resize(w, h);
  }
  // child of an auto-layout frame taken out of the flow (before x / y so they stick): AUTO | ABSOLUTE
  if (p.layoutPositioning !== undefined && "layoutPositioning" in node) node.layoutPositioning = p.layoutPositioning;
  if (p.x !== undefined) node.x = p.x;
  if (p.y !== undefined) node.y = p.y;
  if (p.rotation !== undefined && "rotation" in node) node.rotation = p.rotation;
  if (p.rescale !== undefined && "rescale" in node) node.rescale(p.rescale);
  // auto-layout frames / instances that hug: switch an axis to FIXED first so a width / height sticks
  if (p.primaryAxisSizingMode && "primaryAxisSizingMode" in node) node.primaryAxisSizingMode = p.primaryAxisSizingMode;
  if (p.counterAxisSizingMode && "counterAxisSizingMode" in node) node.counterAxisSizingMode = p.counterAxisSizingMode;
  if (p.width !== undefined || p.height !== undefined) {
    // width or height alone keeps the other side (before: both were required, one alone was silently ignored)
    const w = p.width !== undefined ? p.width : node.width, h = p.height !== undefined ? p.height : node.height;
    if ("resizeWithoutConstraints" in node) node.resizeWithoutConstraints(w, h);
    else if ("resize" in node) node.resize(w, h);
  }
  if (p.opacity !== undefined && "opacity" in node) node.opacity = p.opacity;
  if (p.clipsContent !== undefined && "clipsContent" in node) node.clipsContent = p.clipsContent;
  if (p.cornerRadius !== undefined && "cornerRadius" in node) node.cornerRadius = p.cornerRadius;
  if (p.fills !== undefined && "fills" in node) node.fills = p.fills.map(buildPaint);
  if (p.strokes !== undefined && "strokes" in node) node.strokes = p.strokes.map(buildPaint);
  if (p.strokeWeight !== undefined && "strokeWeight" in node) node.strokeWeight = p.strokeWeight;
  if (p.strokeAlign !== undefined && "strokeAlign" in node) node.strokeAlign = p.strokeAlign;
  if (p.effects !== undefined && "effects" in node) node.effects = p.effects.map(buildEffect);
  if (p.constraints !== undefined && "constraints" in node) node.constraints = p.constraints;   // { horizontal, vertical }: MIN | CENTER | MAX | STRETCH | SCALE
  if (node.type === "TEXT") {
    const needsFont =
      p.characters !== undefined || p.fontSize !== undefined || p.letterSpacing !== undefined ||
      p.textAlignHorizontal !== undefined || p.textCase !== undefined || p.lineHeight !== undefined ||
      p.textAutoResize !== undefined || p.textTruncation !== undefined || p.maxLines !== undefined ||
      p.leadingTrim !== undefined;
    if (needsFont) {
      const fonts = node.fontName === figma.mixed
        ? node.getStyledTextSegments(["fontName"]).map((s) => s.fontName)
        : [node.fontName];
      for (const f of fonts) await figma.loadFontAsync(f);
    }
    if (p.characters !== undefined) node.characters = String(p.characters);
    if (p.fontSize !== undefined) node.fontSize = p.fontSize;
    if (p.letterSpacing !== undefined) node.letterSpacing = { value: p.letterSpacing, unit: "PIXELS" };
    if (p.lineHeight !== undefined) node.lineHeight = { value: p.lineHeight, unit: "PIXELS" };
    if (p.textAlignHorizontal !== undefined) node.textAlignHorizontal = p.textAlignHorizontal;
    if (p.textCase !== undefined) node.textCase = p.textCase;
    if (p.textAutoResize !== undefined) node.textAutoResize = p.textAutoResize;
    // one-line titles with "…": textTruncation "ENDING" + maxLines 1; leadingTrim "CAP_HEIGHT" centres text on its cap axis
    if (p.textTruncation !== undefined) node.textTruncation = p.textTruncation;
    if (p.maxLines !== undefined) node.maxLines = p.maxLines;
    if (p.leadingTrim !== undefined) node.leadingTrim = p.leadingTrim;
  }
  // auto-layout child sizing for any node type (TEXT included): FIXED | HUG | FILL, plus min / max width
  if (p.layoutSizingHorizontal !== undefined && "layoutSizingHorizontal" in node) node.layoutSizingHorizontal = p.layoutSizingHorizontal;
  if (p.layoutSizingVertical !== undefined && "layoutSizingVertical" in node) node.layoutSizingVertical = p.layoutSizingVertical;
  if (p.minWidth !== undefined && "minWidth" in node) node.minWidth = p.minWidth;
  if (p.maxWidth !== undefined && "maxWidth" in node) node.maxWidth = p.maxWidth;
}
