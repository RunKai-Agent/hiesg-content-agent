import express from "express";
import http from "node:http";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadModelConfig } from "../service/model-service.mjs";
import { initWSS } from "../ws/progress-ws.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");

const app = express();
const server = http.createServer(app);

app.use(cors({
  origin: true,
  credentials: true,
}));
app.use(express.json({ limit: "10mb" }));

app.use("/api/auth", (await import("../routes/auth.mjs")).default);
app.use("/api/filing", (await import("../routes/filing.mjs")).default);
app.use("/api/autofill", (await import("../routes/autofill.mjs")).default);
app.use("/admin", (await import("../routes/admin.mjs")).default);

app.use(express.static(path.join(ROOT, "outputs")));
app.get("/", (_, res) => {
  res.sendFile(path.join(ROOT, "outputs", "esg-report-static-view.html"));
});

initWSS(server);

const PORT = process.env.PORT || 3000;

loadModelConfig().then(() => {
  console.log("[MODEL] 模型配置已加载");
}).catch(e => {
  console.error("[MODEL] 模型配置加载失败:", e.message);
});

server.listen(PORT, () => {
  console.log(`[SERVER] ESG 报告填报服务已启动: http://localhost:${PORT}`);
  console.log(`[WS] WebSocket 端点: ws://localhost:${PORT}/ws`);
});

export { server, app };
