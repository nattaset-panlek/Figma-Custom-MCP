#!/usr/bin/env node
// Node port of src/socket.ts (which needs Bun). Same channel/relay protocol.
// Listens on loopback only (127.0.0.1 and ::1) so nothing outside this machine can connect.
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";

const PORT = Number(process.env.PORT || 3055);
const HOSTS = ["127.0.0.1", "::1"];

// Store clients by channel
const channels = new Map();

const send = (ws, obj) => ws.send(JSON.stringify(obj));

function forEachPeer(channelName, ws, fn) {
  const clients = channels.get(channelName);
  if (!clients) return 0;
  let n = 0;
  clients.forEach((client) => {
    if (client !== ws && client.readyState === WebSocket.OPEN) {
      n++;
      fn(client);
    }
  });
  return n;
}

function handleMessage(ws, raw) {
  let data;
  try {
    data = JSON.parse(raw.toString());
  } catch (err) {
    console.error("Error handling message:", err);
    return;
  }

  if (data.message?.command) {
    console.log(`→ ${data.message.command} (id ${data.id}) on "${data.channel}"`);
  } else if (data.message?.result !== undefined) {
    console.log(`← result (id ${data.id})`);
  }

  if (data.type === "join") {
    const channelName = data.channel;
    if (!channelName || typeof channelName !== "string") {
      return send(ws, { type: "error", message: "Channel name is required" });
    }
    if (!channels.has(channelName)) channels.set(channelName, new Set());
    const channelClients = channels.get(channelName);
    channelClients.add(ws);
    console.log(`✓ Client joined channel "${channelName}" (${channelClients.size} total clients)`);

    send(ws, { type: "system", message: `Joined channel: ${channelName}`, channel: channelName });
    send(ws, {
      type: "system",
      message: { id: data.id, result: "Connected to channel: " + channelName },
      channel: channelName,
    });
    forEachPeer(channelName, ws, (client) =>
      send(client, { type: "system", message: "A new user has joined the channel", channel: channelName })
    );
    return;
  }

  if (data.type === "message") {
    const channelName = data.channel;
    if (!channelName || typeof channelName !== "string") {
      return send(ws, { type: "error", message: "Channel name is required" });
    }
    if (!channels.get(channelName)?.has(ws)) {
      // message carries the request id so the caller fails at once (and can re-join) instead of timing out
      return send(ws, { type: "error", message: { id: data.message?.id, error: `You must join the channel first ("${channelName}")` } });
    }
    // Broadcast to all OTHER clients in the channel (not the sender)
    const n = forEachPeer(channelName, ws, (client) =>
      send(client, { type: "broadcast", message: data.message, sender: "peer", channel: channelName })
    );
    if (n === 0) console.log(`⚠️  No other clients in channel "${channelName}" to receive message!`);
    // Nobody to answer (Figma plugin closed): tell the sender now, with the request id
    if (n === 0 && data.message?.command && data.message?.id) {
      send(ws, { type: "error", channel: channelName, message: { id: data.message.id, error: `No Figma plugin in channel "${channelName}". Open Figma > Plugins > Development > TalkToFigma (it auto-joins "flowux").` } });
    }
  }

  // Forward progress_update messages to the MCP server so it can reset its timeout
  if (data.type === "progress_update") {
    const channelName = data.channel;
    if (!channelName || !channels.get(channelName)?.has(ws)) return;
    forEachPeer(channelName, ws, (client) => send(client, data));
  }
}

function handleClose(ws) {
  console.log("Client disconnected");
  channels.forEach((clients, channelName) => {
    if (clients.delete(ws)) {
      forEachPeer(channelName, ws, (client) =>
        send(client, { type: "system", message: "A user has left the channel", channel: channelName })
      );
      if (clients.size === 0) channels.delete(channelName);
    }
  });
}

const wss = new WebSocketServer({ noServer: true });
wss.on("connection", (ws) => {
  console.log("New client connected");
  send(ws, { type: "system", message: "Please join a channel to start chatting" });
  ws.on("message", (raw) => handleMessage(ws, raw));
  ws.on("close", () => handleClose(ws));
  ws.on("error", (err) => console.error("Socket error:", err.message));
});

const cors = { "Access-Control-Allow-Origin": "*" };
function onRequest(req, res) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      ...cors,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    });
    return res.end();
  }
  res.writeHead(200, cors);
  res.end("WebSocket server running");
}

let listening = 0;
for (const host of HOSTS) {
  const server = http.createServer(onRequest);
  server.on("upgrade", (req, socket, head) =>
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req))
  );
  server.on("error", (err) => console.error(`Cannot listen on [${host}]:${PORT} - ${err.message}`));
  server.listen(PORT, host, () => {
    listening++;
    console.log(`WebSocket relay listening on ws://${host.includes(":") ? `[${host}]` : host}:${PORT}`);
  });
}
setTimeout(() => {
  if (listening === 0) process.exit(1);
}, 1000);
