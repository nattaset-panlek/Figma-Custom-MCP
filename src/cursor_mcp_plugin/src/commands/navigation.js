// Navigation: jump to a node on any page (used by the Tools tab "Go to" and by agents).

// Accepts "12:345", "12-345", "I12:3;4:5" (instance child) or a Figma URL with ?node-id=12-345
function parseNodeId(input) {
  let s = String(input || "").trim();
  const m = s.match(/node-id=([^&#\s]+)/);
  if (m) s = decodeURIComponent(m[1]);
  if (/^I?\d+-\d+(;\d+-\d+)*$/.test(s)) s = s.replace(/-/g, ":");
  if (!/^I?\d+:\d+(;\d+:\d+)*$/.test(s)) throw new Error(`Not a node ID: ${input}`);
  return s;
}

async function gotoNode(params) {
  const id = parseNodeId(params && (params.nodeId || params.value));
  const node = await figma.getNodeByIdAsync(id);
  if (!node) throw new Error(`Node ${id} not found in this file`);
  if (node.type === "DOCUMENT") throw new Error("That is the document root");

  let page = node;
  while (page && page.type !== "PAGE") page = page.parent;
  if (page && figma.currentPage !== page) await figma.setCurrentPageAsync(page);

  if (node.type !== "PAGE") {
    figma.currentPage.selection = [node];
    figma.viewport.scrollAndZoomIntoView([node]);
  }
  return { id: node.id, name: node.name, type: node.type, page: page ? page.name : null };
}

register("goto_node", async (params) => gotoNode(params));
