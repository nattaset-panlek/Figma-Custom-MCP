// Pages with their top-level children (id, name, type, x, y, w, h)
async function listPages(params) {
  const { withChildren = false, pageId } = params || {};
  const out = [];
  for (const page of figma.root.children) {
    if (pageId && page.id !== pageId) continue;
    const entry = { id: page.id, name: page.name, current: page === figma.currentPage };
    if (withChildren) {
      await page.loadAsync();
      entry.children = page.children.map(n => [n.id, n.name, n.type, Math.round(n.x), Math.round(n.y), Math.round(n.width), Math.round(n.height)]);
    }
    out.push(entry);
  }
  return { pages: out };
}

// Asset-like nodes on a page: name matches the regex; returns id, name, type, size, first solid fill, top-level ancestor
async function findAssets(params) {
  const { pageId, pattern = "^(UI_|Icon_|T_|SkillTree_)", maxResults = 5000 } = params || {};
  const page = pageId ? await figma.getNodeByIdAsync(pageId) : figma.currentPage;
  await page.loadAsync();
  const re = new RegExp(pattern);
  const out = [];
  const walk = (n, top) => {
    if (out.length >= maxResults) return;
    if (re.test(n.name)) {
      let fill = null;
      try {
        if ("fills" in n && Array.isArray(n.fills) && n.fills[0] && n.fills[0].type === "SOLID") {
          const c = n.fills[0].color; fill = [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)];
        } else if ("fills" in n && Array.isArray(n.fills) && n.fills[0]) fill = n.fills[0].type;
      } catch (e) {}
      out.push([n.id, n.name, n.type, Math.round(n.width), Math.round(n.height), fill, top ? top.id : null, top ? top.name : null, n.parent ? n.parent.id : null]);
    }
    if ("children" in n && n.type !== "INSTANCE") for (const c of n.children) walk(c, top || n);
  };
  for (const c of page.children) walk(c, null);
  return { count: out.length, assets: out };
}

// Adds (or renames) a prototype flow starting point on the current page
async function setFlowStart(params) {
  const { nodeId, name } = params || {};
  if (!nodeId) throw new Error("Missing nodeId parameter");
  // the frame's own page (the user may be looking at another page)
  let page = await figma.getNodeByIdAsync(nodeId);
  while (page && page.type !== "PAGE") page = page.parent;
  if (!page) throw new Error("Node not found or not on a page");
  if (page !== figma.currentPage && page.loadAsync) await page.loadAsync();
  const flows = page.flowStartingPoints.filter(f => f.nodeId !== nodeId);
  flows.push({ nodeId, name: name || "Flow" });
  page.flowStartingPoints = flows;
  return { nodeId, flows: flows.length };
}

async function setNodeProps(params) {
  const { items } = params || {};
  if (!Array.isArray(items)) {
    throw new Error("Missing items parameter");
  }
  const results = [];
  for (const item of items) {
    const node = await figma.getNodeByIdAsync(item.nodeId);
    if (!node) {
      results.push({ nodeId: item.nodeId, success: false, error: "Node not found" });
      continue;
    }
    try {
      await applyNodeProps(node, item.props || {});
      results.push({ nodeId: item.nodeId, success: true });
    } catch (error) {
      results.push({ nodeId: item.nodeId, success: false, error: error.message });
    }
  }
  return { results };
}

async function renameNode(params) {
  const { nodeId, name } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  if (name === undefined || name === null) {
    throw new Error("Missing name parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  const previousName = node.name;
  try {
    node.name = String(name);
  } catch (error) {
    throw new Error(`Cannot rename node: ${error.message}`);
  }

  return {
    id: node.id,
    previousName: previousName,
    name: node.name,
  };
}

async function createSection(params) {
  const {
    x = 0,
    y = 0,
    width = 100,
    height = 100,
    name = "Section",
  } = params || {};

  const section = figma.createSection();
  section.name = name;
  section.x = x;
  section.y = y;
  section.resizeWithoutConstraints(width, height);

  return {
    id: section.id,
    name: section.name,
    x: section.x,
    y: section.y,
    width: section.width,
    height: section.height,
  };
}

// ---- command registrations ----
register("rename_node", async (params, command) => {
  return await renameNode(params);
});

register("create_section", async (params, command) => {
  return await createSection(params);
});

register("set_node_props", async (params, command) => {
  return await setNodeProps(params);
});

register("set_flow_start", async (params, command) => {
  return await setFlowStart(params);
});

register("list_pages", async (params, command) => {
  return await listPages(params);
});

register("find_assets", async (params, command) => {
  return await findAssets(params);
});
