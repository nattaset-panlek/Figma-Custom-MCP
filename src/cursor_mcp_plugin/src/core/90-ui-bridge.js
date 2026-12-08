// Show UI
figma.showUI(__html__, { width: 350, height: 600 });

// Initialize anonymous analytics client_id (persisted via clientStorage)
(async () => {
  try {
    let clientId = await figma.clientStorage.getAsync("analyticsClientId");
    if (!clientId) {
      clientId =
        Date.now().toString(36) +
        "-" +
        Math.random().toString(36).slice(2, 10) +
        Math.random().toString(36).slice(2, 10);
      await figma.clientStorage.setAsync("analyticsClientId", clientId);
    }
    figma.ui.postMessage({ type: "analytics-client-id", clientId });
  } catch (e) {
    console.error("analytics init failed:", e);
  }
})();

// Plugin commands from UI
figma.ui.onmessage = async (msg) => {
  switch (msg.type) {
    case "update-settings":
      updateSettings(msg);
      break;
    case "notify":
      figma.notify(msg.message);
      break;
    case "get-selection-context":
      pushSelectionContext();
      break;
    case "goto-node":
      // Tools tab "Go to": same code path as the goto_node command (counted in usage stats)
      try {
        const r = await handleCommand("goto_node", { nodeId: msg.value });
        figma.ui.postMessage({ type: "goto-result", ok: true, text: `${r.name} (${r.id})${r.page ? " on " + r.page : ""}` });
      } catch (error) {
        figma.ui.postMessage({ type: "goto-result", ok: false, text: error.message || String(error) });
      }
      break;
    case "close-plugin":
      figma.closePlugin();
      break;
    case "execute-command":
      // Execute commands received from UI (which gets them from WebSocket)
      try {
        const result = await handleCommand(msg.command, msg.params);
        figma.ui.postMessage({
          type: "command-result",
          id: msg.id,
          result,
        });
      } catch (error) {
        figma.ui.postMessage({
          type: "command-error",
          id: msg.id,
          error: error.message || "Error executing command",
        });
      }
      break;
  }
};

// Live selection context for the Tools tab (debounced)
let _selTimer = null;
function pushSelectionContext() {
  clearTimeout(_selTimer);
  _selTimer = setTimeout(() => {
    try { figma.ui.postMessage({ type: "selection-context", data: selectionContext({ limit: 20 }) }); } catch (e) {}
  }, 120);
}
figma.on("selectionchange", pushSelectionContext);
figma.on("currentpagechange", pushSelectionContext);
pushSelectionContext();

// Listen for plugin commands from menu
figma.on("run", ({ command }) => {
  figma.ui.postMessage({ type: "auto-connect" });
});

// Update plugin settings
function updateSettings(settings) {
  if (settings.serverPort) {
    state.serverPort = settings.serverPort;
  }

  figma.clientStorage.setAsync("settings", {
    serverPort: state.serverPort,
  });
}
