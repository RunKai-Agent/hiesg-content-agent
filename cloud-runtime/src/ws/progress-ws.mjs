import { WebSocketServer } from "ws";
import { verifyToken } from "../service/auth-service.mjs";

const clients = new Map();

export function initWSS(server) {
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws, req) => {
    const url = new URL(req.url || "", "http://localhost");
    const decoded = verifyToken(url.searchParams.get("token") || "");
    if (!decoded?.userId) return ws.close(1008, "认证失败");
    const userId = String(decoded.userId);
    if (!clients.has(userId)) clients.set(userId, new Set());
    clients.get(userId).add(ws);
    ws.on("close", () => {
      const group = clients.get(userId);
      group?.delete(ws);
      if (!group?.size) clients.delete(userId);
    });
    ws.on("message", (data) => { try { if (JSON.parse(data).type === "ping") ws.send(JSON.stringify({ type: "pong" })); } catch { /* ignore */ } });
    ws.send(JSON.stringify({ type: "connected", data: { userId: Number(userId) } }));
  });
}

export function emit(userId, event, data) {
  const group = clients.get(String(userId));
  if (!group?.size) return false;
  const message = JSON.stringify({ type: event, data });
  for (const ws of group) if (ws.readyState === 1) ws.send(message);
  return true;
}

export function hasClient(userId) { return Boolean(clients.get(String(userId))?.size); }
