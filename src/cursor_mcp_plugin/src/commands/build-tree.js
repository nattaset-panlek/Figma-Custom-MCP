// build_tree: a JSON layout tree -> editable Figma frames / text / vectors / instances.
// params: { tree, images: { key: dataURL }, parentId, x, y, components }
// tree node: { name, x, y, w, h, fills:[{type:"solid",r,g,b,a}|{type:"gradient",angle,stops}|{type:"image",key}], radius, clip,
//   stroke:{r,g,b,a,w,align}, opacity, blend, blur, rot, children:[...] }  text node: { text, font, weight, size, color:{r,g,b,a}, align, lh, ls, upper }
//   svg node: { svg: "<svg ...>" }
let _fontList = null;
async function pickFont(family, weight) {
  if (!_fontList) _fontList = await figma.listAvailableFontsAsync();
  const styles = _fontList.filter(f => f.fontName.family === family).map(f => f.fontName.style);
  const want = weight >= 800 ? ["Black", "Heavy", "ExtraBold", "Bold"] : weight >= 700 ? ["Bold", "Demi", "SemiBold"]
    : weight >= 600 ? ["Demi", "SemiBold", "Semi Bold", "Medium", "Bold"] : weight >= 500 ? ["Medium", "Book", "Regular"] : ["Book", "Regular", "Medium"];
  if (styles.length) {
    const st = want.find(w => styles.includes(w)) || styles[0];
    return { family, style: st };
  }
  return { family: "Inter", style: weight >= 600 ? "Bold" : "Regular" };
}
function cssGradientTransform(angle) {
  const r = (angle - 90) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [[c, s, 0.5 - 0.5 * c - 0.5 * s], [-s, c, 0.5 + 0.5 * s - 0.5 * c]];
}
async function buildTree(params) {
  // components: { parentId, rules: [{ cls, name, componentId?, textMap? }] } -> matching elements become instances
  const { tree, images = {}, parentId, x = 0, y = 0, components } = params || {};
  const rules = (components && components.rules) || [];
  const compHolder = components && components.parentId ? await figma.getNodeByIdAsync(components.parentId) : null;
  const registry = {};
  if (compHolder) for (const c of compHolder.children) if (c.type === "COMPONENT") registry[c.name] = c;
  let slotX = 0, slotY = 0;
  if (compHolder) for (const c of compHolder.children) slotY = Math.max(slotY, c.y + c.height + 160);
  const ruleFor = n => n.comp && n.text === undefined ? n.comp : null;
  const sigOf = n => {
    let t = 0, sv = 0, fr = 0;
    const w = m => { if (m.text !== undefined) t++; else if (m.svg) sv++; else { fr++; (m.children || []).forEach(w); } };
    w(n); return `${t}t ${sv}v ${fr}f`;
  };
  const textsOf = (n, owner) => {
    const out = [];
    const w = (m, own) => { if (m.text !== undefined) out.push({ text: m.text, owner: own || "" }); else (m.children || []).forEach(c => w(c, m.cls)); };
    w(n, owner); return out;
  };
  const setText = async (t, chars) => {
    if (t.characters === chars) return;
    const fonts = t.fontName === figma.mixed ? t.getStyledTextSegments(["fontName"]).map(s => s.fontName) : [t.fontName];
    for (const f of fonts) await figma.loadFontAsync(f);
    t.characters = chars;
  };
  const hashes = {};
  for (const [k, url] of Object.entries(images)) {
    try { hashes[k] = figma.createImage(base64ToUint8Array(url.slice(url.indexOf(",") + 1))).hash; } catch (e) {}
  }
  const paints = n => bottomNormal((n.fills || []).map(f => {
    const bm = f.blend ? { blendMode: f.blend } : {};
    if (f.type === "solid") return typeof f.r === "number" ? { type: "SOLID", color: { r: f.r, g: f.g, b: f.b }, opacity: f.a ?? 1 } : null;
    if (f.type === "gradient") return { type: "GRADIENT_LINEAR", gradientTransform: cssGradientTransform(f.angle), ...bm,
      gradientStops: f.stops.map(s => ({ position: s.position, color: { r: s.r, g: s.g, b: s.b, a: s.a } })) };
    if (f.type === "radial" || f.type === "conic") return { type: f.type === "radial" ? "GRADIENT_RADIAL" : "GRADIENT_ANGULAR",
      gradientTransform: [[1, 0, 0], [0, 1, 0]], ...bm,
      gradientStops: f.stops.map(s => ({ position: s.position, color: { r: s.r, g: s.g, b: s.b, a: s.a } })) };
    if (f.type === "image" && hashes[f.key]) return { type: "IMAGE", imageHash: hashes[f.key], scaleMode: f.fit || "FILL", ...bm };
    return null;
  }).filter(Boolean));
  // CSS background-blend-mode blends layers with each other: the bottom layer itself paints normally
  function bottomNormal(a) { if (a.length && a[0].blendMode) delete a[0].blendMode; return a; }
  let count = 0;
  const build = async (n, parent, noComp) => {
    let node;
    const rule = !noComp && ruleFor(n);
    if (rule) {
      let main;
      if (rule.componentId) main = await figma.getNodeByIdAsync(rule.componentId);
      else if (compHolder) {
        // component set "rule.set", variant "rule.variant" (e.g. "State=Active"); created from the first occurrence
        let set = registry[rule.set];
        if (!set) set = registry[rule.set] = compHolder.findOne(m => m.type === "COMPONENT_SET" && m.name === rule.set) || null;
        main = set && set.children.find(c => c.name === rule.variant);
        if (!main) {
          const proto = await build({ ...n, x: 0, y: 0 }, compHolder, true);
          main = figma.createComponentFromNode(proto);
          main.name = rule.variant;
          if (!set) {
            set = figma.combineAsVariants([main], compHolder);
            set.name = rule.set;
            set.x = slotX; set.y = slotY;
            set.fills = [{ type: "SOLID", color: { r: .12, g: .12, b: .14 } }];
            registry[rule.set] = set;
          } else {
            set.appendChild(main);
          }
          // lay variants out in a row inside the set and hug them
          let cx = 40, mh = 0;
          for (const c of set.children) { c.x = cx; c.y = 40; cx += c.width + 40; mh = Math.max(mh, c.height); }
          set.resizeWithoutConstraints(cx, mh + 80);
          if (set.x === slotX && set.y === slotY) { slotX += set.width + 160; if (slotX > 9000) { slotX = 0; slotY += 700; } }
        }
      }
      if (main) {
        node = main.createInstance();
        parent.appendChild(node);
        node.x = n.x; node.y = n.y;
        try { if (!rule.componentId) node.resize(Math.max(.01, n.w), Math.max(.01, n.h)); } catch (e) {}
        const src = textsOf(n);
        const dst = node.findAll(m => m.type === "TEXT");
        if (rule.texts) { /* named texts below */ }
        else if (rule.textMap) {
          for (const [ownerCls, layer] of Object.entries(rule.textMap)) {
            const s = src.find(t => (" " + t.owner + " ").includes(" " + ownerCls + " "));
            const d = dst.find(t => t.name === layer);
            if (s && d) await setText(d, s.text);
          }
          if (rule.componentId) { node.x = n.x + (n.w - node.width) / 2; node.y = n.y + (n.h - node.height) / 2; }
        } else {
          // same structure as the main: copy this occurrence's text, colours and images onto the instance
          const over = async (sn, dn) => {
            if (!sn || !dn) return;
            if (sn.text !== undefined) {
              if (dn.type === "TEXT") {
                await setText(dn, sn.text);
                if (sn.color && typeof sn.color.r === "number") dn.fills = [{ type: "SOLID", color: { r: sn.color.r, g: sn.color.g, b: sn.color.b }, opacity: sn.color.a ?? 1 }];
              }
              return;
            }
            if (sn.svg) return;
            if ("fills" in dn && dn.type !== "INSTANCE") { const p = paints(sn); try { if (JSON.stringify(p) !== JSON.stringify(dn.fills)) dn.fills = p; } catch (e) {} }
            if (sn.opacity !== undefined && dn.opacity !== sn.opacity) dn.opacity = sn.opacity;
            const sk = sn.children || [], dk = "children" in dn ? dn.children : [];
            for (let i = 0; i < Math.min(sk.length, dk.length); i++) await over(sk[i], dk[i]);
          };
          const sk = n.children || [], dk = node.children;
          for (let i = 0; i < Math.min(sk.length, dk.length); i++) await over(sk[i], dk[i]);
        }
        if (rule.resize) { try { node.resize(Math.max(.01, n.w), Math.max(.01, n.h)); } catch (e) {} node.x = n.x; node.y = n.y; }
        if (rule.props) {
          const keys = {};
          for (const k of Object.keys(node.componentProperties || {})) keys[k.split("#")[0]] = k;
          const set = {};
          for (const [k, v] of Object.entries(rule.props)) if (keys[k]) set[keys[k]] = v;
          try { node.setProperties(set); } catch (e) {}
        }
        for (const sw of rule.swaps || []) {
          const tgt = node.findAll(m => m.type === "INSTANCE" && m.name === sw.layer)[sw.nth || 0];
          const comp = await figma.getNodeByIdAsync(sw.componentId);
          if (tgt && comp) try { tgt.swapComponent(comp); if (Math.abs(tgt.width - comp.width) > .5 || Math.abs(tgt.height - comp.height) > .5) tgt.resize(comp.width, comp.height); } catch (e) {}
        }
        for (const [layer, val] of Object.entries(rule.texts || {})) {
          const t = node.findOne(m => m.type === "TEXT" && m.name === layer);
          if (t) await setText(t, val);
        }
        // uniform scale (a 21 px glyph main used at 24 / 38 px), then centre on the captured box ("center") or keep the left edge ("left")
        if (rule.scale && Math.abs(rule.scale - 1) > .01) try { node.rescale(rule.scale); } catch (e) {}
        if (rule.align) { node.x = rule.align === "center" ? n.x + (n.w - node.width) / 2 : n.x; node.y = n.y + (n.h - node.height) / 2; }
        node.name = n.name;
        if (n.rot) { const t = n.rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), w = node.width, h = node.height, cx = n.x + n.w / 2, cy = n.y + n.h / 2;
          node.relativeTransform = [[c, -s, cx - (c * w / 2 - s * h / 2)], [s, c, cy - (s * w / 2 + c * h / 2)]]; }
        count++;
        return node;
      }
    }
    if (n.text !== undefined) {
      node = figma.createText();
      const font = await pickFont(n.font, n.weight);
      await figma.loadFontAsync(font);
      node.fontName = font;
      node.characters = n.text;
      node.fontSize = Math.max(1, n.size);
      if (n.upper) node.textCase = "UPPER"; else if (n.lower) node.textCase = "LOWER";
      if (n.ls) node.letterSpacing = { value: n.ls, unit: "PIXELS" };
      if (n.lh) node.lineHeight = { value: n.lh, unit: "PIXELS" };
      node.textAlignHorizontal = n.align || "LEFT";
      if (n.tfills) { const tp = paints({ fills: n.tfills }); if (tp.length) node.fills = tp; }
      else if (n.color && typeof n.color.r === "number") node.fills = [{ type: "SOLID", color: { r: n.color.r, g: n.color.g, b: n.color.b }, opacity: n.color.a ?? 1 }];
      parent.appendChild(node);
      node.name = n.name;
      if (n.lines || n.align !== "LEFT") { node.textAutoResize = "HEIGHT"; node.resize(Math.max(1, n.w + 4), node.height); node.x = n.x - (n.align === "LEFT" ? 0 : 2); }
      else { node.textAutoResize = "WIDTH_AND_HEIGHT"; node.x = n.x; }
      node.y = n.y + n.h / 2 - node.height / 2;
    } else if (n.svg) {
      try { node = figma.createNodeFromSvg(n.svg); } catch (e) { node = figma.createFrame(); node.fills = []; }
      parent.appendChild(node);
      node.name = n.name;
      node.x = n.x; node.y = n.y;
      try { node.resize(Math.max(.01, n.w), Math.max(.01, n.h)); } catch (e) {}
    } else {
      node = figma.createFrame();
      parent.appendChild(node);
      node.name = n.name;
      node.x = n.x; node.y = n.y;
      node.resizeWithoutConstraints(Math.max(.01, n.w), Math.max(.01, n.h));
      node.fills = paints(n);
      node.clipsContent = !!n.clip;
      if (n.radius) node.cornerRadius = n.radius;
      if (n.stroke) {
        const sp = n.stroke.paint ? paints({ fills: [n.stroke.paint] }) : (typeof n.stroke.r === "number" ? [{ type: "SOLID", color: { r: n.stroke.r, g: n.stroke.g, b: n.stroke.b }, opacity: n.stroke.a ?? 1 }] : []);
        if (sp.length) { node.strokes = sp; node.strokeWeight = n.stroke.w; node.strokeAlign = n.stroke.align || "INSIDE"; }
      }
      for (const c of n.children || []) await build(c, node, noComp && false);
    }
    if (n.blend && "blendMode" in node) node.blendMode = n.blend;
    if (n.blur && "effects" in node) {
      try { node.effects = [{ type: "LAYER_BLUR", blurType: "NORMAL", radius: n.blur, visible: true }]; }
      catch (e) { try { node.effects = [{ type: "LAYER_BLUR", radius: n.blur, visible: true }]; } catch (e2) {} }
    }
    if (n.rot && "relativeTransform" in node) {
      const t = n.rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), w = node.width, h = node.height;
      const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
      node.relativeTransform = [[c, -s, cx - (c * w / 2 - s * h / 2)], [s, c, cy - (s * w / 2 + c * h / 2)]];
    }
    if (n.opacity !== undefined) node.opacity = n.opacity;
    count++;
    return node;
  };
  const parent = parentId ? await figma.getNodeByIdAsync(parentId) : figma.currentPage;
  const root = await build(tree, parent);
  root.x = x; root.y = y;
  return { id: root.id, name: root.name, nodes: count };
}

// SVG markup (e.g. a prototype "Bake") -> Figma layers, placed at x / y inside an optional parent, renamed
async function importSvg(params) {
  const { svg, x = 0, y = 0, name, parentId } = params || {};
  if (!svg) throw new Error("Missing svg parameter");
  const node = figma.createNodeFromSvg(svg);
  if (name) node.name = name;
  if (parentId) {
    const parent = await figma.getNodeByIdAsync(parentId);
    if (!parent || !("appendChild" in parent)) throw new Error(`Parent node not found with ID: ${parentId}`);
    parent.appendChild(node);
  }
  node.x = x;
  node.y = y;
  return { id: node.id, name: node.name, width: node.width, height: node.height };
}

// Regular polygon (e.g. pointCount 3 for a triangle), optionally inside a parent
async function createPolygon(params) {
  const { x = 0, y = 0, width = 100, height = 100, pointCount = 3, name = "Polygon", parentId } = params || {};
  const node = figma.createPolygon();
  node.pointCount = pointCount;
  node.resize(width, height);
  node.name = name;
  if (parentId) {
    const parent = await figma.getNodeByIdAsync(parentId);
    if (!parent || !("appendChild" in parent)) throw new Error(`Parent node not found with ID: ${parentId}`);
    parent.appendChild(node);
  }
  node.x = x;
  node.y = y;
  return { id: node.id, name: node.name };
}

// ---- command registrations ----
register("build_tree", async (params, command) => {
  return await buildTree(params);
});

register("import_svg", async (params, command) => {
  return await importSvg(params);
});

register("create_polygon", async (params, command) => {
  return await createPolygon(params);
});
