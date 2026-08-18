import { WebSocketServer } from "ws";

let wss = null;
const clients = new Map();

export function initWSS(server) {
  wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws, req) => {
    const url = new URL(req.url || "", "http://localhost");
    const userId = url.searchParams.get("userId");
    if (userId) {
      clients.set(userId, ws);
      ws.on("close", () => clients.delete(userId));
      ws.on("message", (data) => {
        try {
          const msg = JSON.parse(data);
          if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
        } catch { /* ignore */ }
      });
    }
  });
}

export function emit(userId, event, data) {
  const ws = clients.get(userId);
  if (!ws || ws.readyState !== 1) return false;
  ws.send(JSON.stringify({ type: event, data }));
  return true;
}

export function hasClient(userId) {
  return clients.has(userId);
}

export function getWS(userId) {
  return clients.get(userId);
}

export function getAllUsers() {
  return [...clients.keys()];
}
