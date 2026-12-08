      // WebSocket connection state
      const state = {
        connected: false,
        socket: null,
        serverPort: 3055,
        pendingRequests: new Map(),
        channel: null,
        commandTracking: new Map(),
      };

      // Analytics removed in this fork: nothing leaves the machine. Kept as a no-op so call sites stay simple.
      const analytics = { track() {}, setClientId() {} };
      analytics.track("plugin_open");

      // UI Elements
      const portInput = document.getElementById("port");
      const connectButton = document.getElementById("btn-connect");
      const connectionStatus = document.getElementById("connection-status");

      // Tabs
      const tabs = document.querySelectorAll(".tab");
      const tabContents = document.querySelectorAll(".tab-content");

      // Add UI elements for progress tracking
      const progressContainer = document.getElementById("progress-container");
      const progressBar = document.getElementById("progress-bar");
      const progressMessage = document.getElementById("progress-message");
      const progressStatus = document.getElementById("progress-status");
      const progressPercentage = document.getElementById("progress-percentage");

      // Initialize UI
      function updateConnectionStatus(isConnected, message) {
        state.connected = isConnected;

        let statusMessage =
          message ||
          (isConnected
            ? "Connected to MCP relay"
            : "Not connected to MCP relay");

        // Add instructions for localhost when disconnected
        if (!isConnected) {
          statusMessage += `<br><br>Run this in your terminal, then connect<br><code>bunx cursor-talk-to-figma-socket</code>`;
        }

        connectionStatus.innerHTML = statusMessage;
        connectionStatus.className = `status ${
          isConnected ? "connected" : "disconnected"
        }`;

        // Update connect button text and style based on connection state
        connectButton.textContent = isConnected ? "Disconnect" : "Connect";
        connectButton.className = isConnected ? "secondary" : "primary";
        portInput.disabled = isConnected;

        // Show/hide MCP config section
        const mcpConfig = document.getElementById("mcp-config");
        mcpConfig.className = `section ${isConnected ? "" : "hidden"}`;

        // Update MCP config text when showing
        if (isConnected) {
          updateMcpConfig();
        }
      }

      // Connect to WebSocket server
      async function connectToServer(port) {
        try {
          if (state.connected && state.socket) {
            updateConnectionStatus(true, "Already connected to server");
            return;
          }

          state.serverPort = port;
          const wsUrl = `ws://localhost:${port}`;

          state.socket = new WebSocket(wsUrl);

          state.socket.onopen = () => {
            // Fixed channel (local build) so Claude can join without copying an ID
            const channelName = FIXED_CHANNEL;
            console.log("Joining channel:", channelName);
            state.channel = channelName;

            // Join the channel using the same format as App.tsx
            state.socket.send(
              JSON.stringify({
                type: "join",
                channel: channelName.trim(),
              })
            );
          };

          state.socket.onmessage = (event) => {
            try {
              const data = JSON.parse(event.data);
              console.log("Received message:", data);

              if (data.type === "system") {
                // Successfully joined channel
                if (data.message && data.message.result) {
                  state.connected = true;
                  const channelName = data.channel;
                  updateConnectionStatus(
                    true,
                    `Connected to server in channel: <strong>${channelName}</strong>`
                  );
                  analytics.track("channel_join", {
                    port: state.serverPort,
                    channel: channelName,
                  });

                  // Notify the plugin code
                  parent.postMessage(
                    {
                      pluginMessage: {
                        type: "notify",
                        message: `Connected to Cursor MCP server on port ${port} in channel: ${channelName}`,
                      },
                    },
                    "*"
                  );
                }
              } else if (data.type === "error") {
                console.error("Error:", data.message);
                updateConnectionStatus(false, `Error: ${data.message}`);
                state.socket.close();
              }

              handleSocketMessage(data);
            } catch (error) {
              console.error("Error parsing message:", error);
            }
          };

          state.socket.onclose = () => {
            state.connected = false;
            state.socket = null;
            updateConnectionStatus(false, "Disconnected from server - retrying...");
            scheduleAutoConnect();
          };

          state.socket.onerror = (error) => {
            console.error("WebSocket error:", error);
            updateConnectionStatus(false, "Connection error");
            state.connected = false;
            state.socket = null;
          };
        } catch (error) {
          console.error("Connection error:", error);
          updateConnectionStatus(
            false,
            `Connection error: ${error.message || "Unknown error"}`
          );
        }
      }

      // Disconnect from websocket server
      function disconnectFromServer() {
        if (state.socket) {
          state.socket.close();
          state.socket = null;
          state.connected = false;
          updateConnectionStatus(false, "Disconnected from server");
        }
      }

      // Handle messages from the WebSocket
      async function handleSocketMessage(payload) {
        const data = payload.message;
        console.log("handleSocketMessage", data);

        // If it's a response to a previous request
        if (data.id && state.pendingRequests.has(data.id)) {
          const { resolve, reject } = state.pendingRequests.get(data.id);
          state.pendingRequests.delete(data.id);

          if (data.error) {
            reject(new Error(data.error));
          } else {
            resolve(data.result);
          }
          return;
        }

        // If it's a new command
        if (data.command) {
          try {
            state.activeRequestId = data.id;
            state.commandTracking.set(data.id, {
              command: data.command,
              startedAt: Date.now(),
            });

            // Send the command to the plugin code
            parent.postMessage(
              {
                pluginMessage: {
                  type: "execute-command",
                  id: data.id,
                  command: data.command,
                  params: data.params,
                },
              },
              "*"
            );
          } catch (error) {
            // Send error back to WebSocket
            sendErrorResponse(
              data.id,
              error.message || "Error executing command"
            );
          }
        }
      }

      function trackCommandResult(id, success, errorMessage) {
        const meta = state.commandTracking.get(id);
        if (!meta) return;
        state.commandTracking.delete(id);
        const params = {
          command_name: String(meta.command || "unknown"),
          success: success ? 1 : 0,
          duration_ms: Date.now() - meta.startedAt,
        };
        if (!success && errorMessage) {
          params.error_message = String(errorMessage).slice(0, 100);
        }
        analytics.track("command_executed", params);
      }

      // Send a command to the WebSocket server
      async function sendCommand(command, params) {
        return new Promise((resolve, reject) => {
          if (!state.connected || !state.socket) {
            reject(new Error("Not connected to server"));
            return;
          }

          const id = generateId();
          state.pendingRequests.set(id, { resolve, reject });

          state.socket.send(
            JSON.stringify({
              id,
              type: "message",
              channel: state.channel,
              message: {
                id,
                command,
                params,
              },
            })
          );

          // Set timeout to reject the promise after 30 seconds
          setTimeout(() => {
            if (state.pendingRequests.has(id)) {
              state.pendingRequests.delete(id);
              reject(new Error("Request timed out"));
            }
          }, 30000);
        });
      }

      // Send success response back to WebSocket
      function sendSuccessResponse(id, result) {
        if (!state.connected || !state.socket) {
          console.error("Cannot send response: socket not connected");
          return;
        }

        state.socket.send(
          JSON.stringify({
            id,
            type: "message",
            channel: state.channel,
            message: {
              id,
              result,
            },
          })
        );
      }

      // Send error response back to WebSocket
      function sendErrorResponse(id, errorMessage) {
        if (!state.connected || !state.socket) {
          console.error("Cannot send error response: socket not connected");
          return;
        }

        state.socket.send(
          JSON.stringify({
            id,
            type: "message",
            channel: state.channel,
            message: {
              id,
              error: errorMessage,
              result: {},
            },
          })
        );
      }

      // Helper to generate unique IDs
      function generateId() {
        return (
          Date.now().toString(36) + Math.random().toString(36).substr(2, 5)
        );
      }

      // Add this function after the generateId() function
      function generateChannelName() {
        const characters = "abcdefghijklmnopqrstuvwxyz0123456789";
        let result = "";
        for (let i = 0; i < 8; i++) {
          result += characters.charAt(
            Math.floor(Math.random() * characters.length)
          );
        }
        return result;
      }

      // Tab switching
      tabs.forEach((tab) => {
        tab.addEventListener("click", () => {
          tabs.forEach((t) => t.classList.remove("active"));
          tabContents.forEach((c) => c.classList.remove("active"));

          tab.classList.add("active");
          const contentId = "content-" + tab.id.split("-")[1];
          document.getElementById(contentId).classList.add("active");
        });
      });

      // Replace the separate connect/disconnect button listeners with a single toggle
      connectButton.addEventListener("click", () => {
        if (state.connected) {
          updateConnectionStatus(false, "Disconnecting...");
          connectionStatus.className = "status info";
          autoConnect = false;
          disconnectFromServer();
        } else {
          const port = parseInt(portInput.value, 10) || 3055;
          updateConnectionStatus(false, "Connecting...");
          connectionStatus.className = "status info";
          autoConnect = true;
          connectToServer(port);
        }
      });

      // Local build: connect automatically on open and keep retrying while disconnected
      const FIXED_CHANNEL = "figma";
      let autoConnect = true;
      let autoConnectTimer = null;
      function scheduleAutoConnect() {
        if (!autoConnect || autoConnectTimer) return;
        autoConnectTimer = setTimeout(() => {
          autoConnectTimer = null;
          if (autoConnect && !state.connected && !state.socket) {
            connectToServer(parseInt(portInput.value, 10) || 3055);
          }
        }, 3000);
      }
      connectToServer(parseInt(portInput.value, 10) || 3055);

      // Function to update progress UI
      function updateProgressUI(progressData) {
        // Show progress container if hidden
        progressContainer.classList.remove("hidden");

        // Update progress bar
        const progress = progressData.progress || 0;
        progressBar.style.width = `${progress}%`;
        progressPercentage.textContent = `${progress}%`;

        // Update message
        progressMessage.textContent =
          progressData.message || "Operation in progress";

        // Update status text based on operation state
        if (progressData.status === "started") {
          progressStatus.textContent = "Started";
          progressStatus.className = "";
        } else if (progressData.status === "in_progress") {
          progressStatus.textContent = "In Progress";
          progressStatus.className = "";
        } else if (progressData.status === "completed") {
          progressStatus.textContent = "Completed";
          progressStatus.className = "operation-complete";

          // Hide progress container after 5 seconds
          setTimeout(() => {
            progressContainer.classList.add("hidden");
          }, 5000);
        } else if (progressData.status === "error") {
          progressStatus.textContent = "Error";
          progressStatus.className = "operation-error";
        }
      }

      // Send operation progress update to server
      function sendProgressUpdateToServer(progressData) {
        if (!state.connected || !state.socket) {
          console.error("Cannot send progress update: socket not connected");
          return;
        }

        console.log("Sending progress update to server:", progressData);

        const requestId = state.activeRequestId || progressData.commandId;
        state.socket.send(
          JSON.stringify({
            id: requestId,
            type: "progress_update",
            channel: state.channel,
            message: {
              id: requestId,
              type: "progress_update",
              data: progressData,
            },
          })
        );
      }

      // Reset progress UI
      function resetProgressUI() {
        progressContainer.classList.add("hidden");
        progressBar.style.width = "0%";
        progressMessage.textContent = "No operation in progress";
        progressStatus.textContent = "Not started";
        progressStatus.className = "";
        progressPercentage.textContent = "0%";
      }

      // ---- Tools: Go to node ----
      const gotoInput = document.getElementById("goto-input");
      const gotoStatus = document.getElementById("goto-status");
      function showGotoStatus(ok, text) {
        gotoStatus.textContent = text;
        gotoStatus.className = "status " + (ok ? "connected" : "disconnected");
      }
      function goToNode() {
        const value = gotoInput.value.trim();
        if (!value) return showGotoStatus(false, "Enter a node ID");
        showGotoStatus(true, "Going...");
        parent.postMessage({ pluginMessage: { type: "goto-node", value } }, "*");
      }
      document.getElementById("btn-goto").addEventListener("click", goToNode);
      gotoInput.addEventListener("keydown", (e) => { if (e.key === "Enter") goToNode(); });
      document.getElementById("btn-goto-paste").addEventListener("click", async () => {
        try { gotoInput.value = (await navigator.clipboard.readText()).trim(); goToNode(); }
        catch (e) { gotoInput.focus(); showGotoStatus(false, "Clipboard blocked: press Ctrl+V in the box"); }
      });

      // ---- Tools: Selected (live) ----
      let selCtx = null;
      const selText = document.getElementById("sel-text");
      const selStatus = document.getElementById("sel-status");
      function copyText(text) {
        // Figma iframe often blocks navigator.clipboard; textarea + execCommand works there
        const ta = document.createElement("textarea");
        ta.value = text; document.body.appendChild(ta); ta.select();
        let ok = false; try { ok = document.execCommand("copy"); } catch (e) {}
        ta.remove();
        if (!ok && navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
        selStatus.textContent = "Copied"; selStatus.className = "status connected";
        setTimeout(() => selStatus.classList.add("hidden"), 1200);
      }
      document.getElementById("btn-copy-sel").addEventListener("click", () => selCtx && copyText(selCtx.text));
      document.getElementById("btn-copy-ids").addEventListener("click", () => selCtx && copyText(selCtx.nodes.map((n) => n.id).join(", ")));
      document.getElementById("btn-copy-json").addEventListener("click", () => selCtx && copyText(JSON.stringify(selCtx.nodes)));
      parent.postMessage({ pluginMessage: { type: "get-selection-context" } }, "*");

      // Listen for messages from the plugin code
      window.onmessage = (event) => {
        const message = event.data.pluginMessage;
        if (!message) return;

        console.log("Received message from plugin:", message);

        switch (message.type) {
          case "selection-context":
            selCtx = message.data;
            selText.textContent = selCtx.text;
            break;
          case "goto-result":
            showGotoStatus(message.ok, message.text);
            break;
          case "connection-status":
            updateConnectionStatus(message.connected, message.message);
            break;
          case "auto-connect":
            connectButton.click();
            break;
          case "auto-disconnect":
            connectButton.click();
            break;
          case "command-result":
            // Forward the result from plugin code back to WebSocket
            sendSuccessResponse(message.id, message.result);
            trackCommandResult(message.id, true);
            break;
          case "command-error":
            // Forward the error from plugin code back to WebSocket
            sendErrorResponse(message.id, message.error);
            trackCommandResult(message.id, false, message.error);
            break;
          case "command_progress":
            // Update UI with progress information
            updateProgressUI(message);
            // Forward progress update to server
            sendProgressUpdateToServer(message);
            break;
          case "activity":
            if (window.__onActivity) window.__onActivity(message);
            break;
          case "analytics-client-id":
            analytics.setClientId(message.clientId);
            break;
        }
      };

      // Add this to the script section, after all the other event listeners
      document.getElementById("btn-copy").addEventListener("click", () => {
        const textarea = document.getElementById("mcp-json");
        textarea.select();
        document.execCommand("copy");
        const button = document.getElementById("btn-copy");
        button.textContent = "Copied!";
        setTimeout(() => {
          button.textContent = "Copy to Clipboard";
        }, 2000);
      });

      // Add this function to the script section
      function updateMcpConfig() {
        const mcpConfig = {
          mcpServers: {
            TalkToFigma: {
              command: "bunx",
              args: ["cursor-talk-to-figma-mcp@latest"],
            },
          },
        };

        document.getElementById("mcp-json").value = JSON.stringify(
          mcpConfig,
          null,
          2
        );
      }

      // ---- Agent activity: top bar + Agent tab (fed by "activity" messages from code.js) ----
      (function () {
        const bar = document.getElementById("agent-bar");
        const taskEl = document.getElementById("agent-task");
        const logEl = document.getElementById("agent-log");
        const countEl = document.getElementById("agent-count");
        const lastEl = document.getElementById("agent-last");
        const st = { running: new Map(), task: null, lastAt: 0, count: 0, lastError: null };
        const fmt = (t) => new Date(t).toLocaleTimeString();
        function addLog(text, cls) {
          const li = document.createElement("li");
          li.textContent = text;
          if (cls) li.className = cls;
          logEl.prepend(li);
          while (logEl.children.length > 60) logEl.lastChild.remove();
          return li;
        }
        function render() {
          const now = Date.now();
          const quietFor = Math.round((now - st.lastAt) / 1000);
          let cls = "idle", text;
          if (st.task && now - st.lastAt > 120000) { addLog(fmt(now) + " task " + (st.task.label || "") + " timed out (no activity 2 min)", "err"); st.task = null; }
          if (st.task) {
            cls = "busy";
            const pct = st.task.total ? ` (${Math.round((100 * (st.task.step || 0)) / st.task.total)}%)` : "";
            const step = st.task.total ? ` step ${st.task.step || 0}/${st.task.total}` : "";
            text = `${st.task.agent} working${st.task.label ? ": " + st.task.label : ""}${step}${pct} - wait before editing`;
          } else if (st.running.size || (st.lastAt && now - st.lastAt < 4000)) {
            cls = "busy";
            const cur = [...st.running.values()].pop();
            text = cur ? `Running ${cur} - wait before editing` : `Agent active (${quietFor}s ago) - wait before editing`;
          } else if (st.lastError && now - st.lastError.t < 15000) {
            cls = "error"; text = `Last command failed: ${st.lastError.command}`;
          } else {
            text = st.lastAt ? `Idle ${quietFor}s - safe to edit` : "Idle - safe to edit";
          }
          bar.className = "agent-bar " + cls;
          bar.textContent = text;
          taskEl.textContent = st.task ? text : "No agent task";
          countEl.textContent = `${st.count} commands`;
          lastEl.textContent = st.lastAt ? "last " + fmt(st.lastAt) : "-";
        }
        window.__onActivity = function (m) {
          st.lastAt = m.t || Date.now();
          if (m.phase === "start") {
            st.count++;
            st.running.set(m.seq, m.command);
            const li = addLog(`${fmt(st.lastAt)} ${m.command}${m.targets ? " (" + m.targets + " nodes)" : ""} ...`, m.read ? "read run" : "run");
            li.dataset.seq = m.seq;
          } else if (m.phase === "end" || m.phase === "error") {
            st.running.delete(m.seq);
            const li = logEl.querySelector(`li[data-seq="${m.seq}"]`);
            const tail = m.phase === "error" ? ` FAILED ${m.ms}ms: ${m.error}` : ` ok ${m.ms}ms${m.changes ? ", " + m.changes + " changes" : ""}`;
            if (li) { li.textContent = li.textContent.replace(/ \.\.\.$/, "") + tail; li.className = m.phase === "error" ? "err" : (m.read ? "read" : ""); }
            if (m.phase === "error") st.lastError = { t: Date.now(), command: m.command };
          } else if (m.phase === "agent") {
            if (m.state === "start") { st.task = { agent: m.agent, label: m.label, step: 0, total: m.total }; addLog(`${fmt(st.lastAt)} >> ${m.agent} start: ${m.label || ""}${m.total ? " (" + m.total + " steps)" : ""}`); }
            else if (m.state === "step") { st.task = Object.assign(st.task || { agent: m.agent }, { step: m.step, total: m.total || (st.task && st.task.total), label: m.label || (st.task && st.task.label) }); }
            else if (m.state === "end") { addLog(`${fmt(st.lastAt)} << ${m.agent} done${m.label ? ": " + m.label : ""} - safe to edit`); st.task = null; }
            else addLog(`${fmt(st.lastAt)} ${m.agent}: ${m.label}`);
          }
          render();
        };
        document.getElementById("btn-agent-clear").addEventListener("click", () => { logEl.innerHTML = ""; st.count = 0; render(); });
        setInterval(render, 1000);
        render();
      })();
