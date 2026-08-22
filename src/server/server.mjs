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

const allowedOrigins = (process.env.APP_ORIGIN || "").split(",").map(value => value.trim()).filter(Boolean);
app.use(cors(allowedOrigins.length ? {
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("不受信任的来源"));
  },
  credentials: true,
} : { origin: false }));
app.use(express.json({ limit: "10mb" }));

app.use("/api/auth", (await import("../routes/auth.mjs")).default);
app.use("/api/filing", (await import("../routes/filing.mjs")).default);
app.use("/admin", (await import("../routes/admin.mjs")).default);

app.use(express.static(path.join(ROOT, "outputs")));
app.get("/about", (_, res) => {
  res.sendFile(path.join(ROOT, "hiesg-autofill-tech-doc", "hiesg-autofill-tech-doc.html"));
});
app.get("/ops", (_, res) => {
  res.sendFile(path.join(ROOT, "outputs", "ops.html"));
});
app.get("/", (_, res) => {
  res.sendFile(path.join(ROOT, "outputs", "esg-report-static-view.html"));
});

initWSS(server);

const PORT = process.env.PORT || 3000;

async function start() {
  try {
    await loadModelConfig();
    console.log("[MODEL] 模型配置已加载");
  } catch (e) {
    console.error("[MODEL] 模型配置加载失败:", e.message);
    process.exitCode = 1;
    return;
  }
  server.listen(PORT, () => console.log(`[SERVER] ESG 报告填报服务已启动: http://localhost:${PORT}`));
}
start();

export { server, app };
