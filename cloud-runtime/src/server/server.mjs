import express from "express";
import http from "node:http";
import { readFile } from "node:fs/promises";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadModelConfig } from "../service/model-service.mjs";
import { ensureRuntimeSchema } from "../db/runtime-schema.mjs";
import POOL from "../db/pool.mjs";
import { initWSS } from "../ws/progress-ws.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const QUALITY_TEST_HTML = path.join(ROOT, "outputs", "quality-test-review.html");

const app = express();
const server = http.createServer(app);
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});

const allowedOrigins = (process.env.APP_ORIGIN || "").split(",").map(value => value.trim()).filter(Boolean);
app.use(cors(allowedOrigins.length ? {
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("不受信任的来源"));
  },
  credentials: true,
} : { origin: false }));
// 企业资料以 data URL 传输时会产生约 33% 的 Base64 膨胀；50MB 文件需要预留请求体空间。
app.use(express.json({ limit: "80mb" }));

app.use("/api/auth", (await import("../routes/auth.mjs")).default);
app.use("/api/account", (await import("../routes/account.mjs")).default);
app.use("/api/filing", (await import("../routes/filing.mjs")).default);
app.use("/admin", (await import("../routes/admin.mjs")).default);

app.use(express.static(path.join(ROOT, "outputs"), {
  setHeaders(res) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
  },
}));
app.get("/quality-test", (_, res) => {
  res.sendFile(QUALITY_TEST_HTML);
});
app.get("/account", (_, res) => {
  res.sendFile(path.join(ROOT, "outputs", "account-center.html"));
});
app.get("/healthz", (_, res) => {
  res.status(200).json({
    status: "ok",
    service: "chengjian-esg-report-service",
    version: process.env.SERVICE_VERSION || "fast-v3",
  });
});
app.get("/about", (_, res) => {
  res.sendFile(path.join(ROOT, "hiesg-autofill-tech-doc", "hiesg-autofill-tech-doc.html"));
});
app.get("/ops", (_, res) => {
  res.sendFile(path.join(ROOT, "outputs", "ops.html"));
});
app.get("/api/training-samples", async (req, res) => {
  const batchId = String(req.query.batch || "mainline-20260904").trim().slice(0, 120);
  try {
    const result = await POOL.query(`
      SELECT company_key, company_name, industry, case_name, item_id, item_title,
             item_markdown, source_path, source_sha256, review_status
      FROM training_sample_library
      WHERE batch_id = $1
      ORDER BY company_key, item_id
    `, [batchId]);
    res.json({ ok: true, batchId, count: result.rows.length, samples: result.rows });
  } catch (error) {
    console.error("[TRAINING_SAMPLES] 读取云端样稿库失败:", error.message);
    res.status(503).json({ ok: false, error: "训练样稿库暂不可用" });
  }
});
app.get("/training-samples", (_, res) => {
  res.sendFile(path.join(ROOT, "outputs", "training-samples.html"));
});
app.get("/training-sample-review", (_, res) => {
  res.sendFile(path.join(ROOT, "outputs", "training-sample-review.html"));
});
app.get("/", async (_, res) => {
  try {
    const html = await readFile(path.join(ROOT, "outputs", "esg-report-static-view.html"), "utf8");
    const versionedHtml = html
      .replace('<title>澄见 ESG · 智能填报工作台</title>', '<title>金言玉策 ESG · 智能填报工作台</title>')
      .replace('content="澄见 ESG 智能填报工作台，支持 AI 草稿、审核与安全填报。"', 'content="金言玉策 ESG 智能填报工作台，支持 AI 草稿、审核与安全填报。"')
      .replace('src="/report-template-simple.js"', 'src="/report-template-simple.js?v=20260901-02"')
      .replace('src="/report-template-professional.js"', 'src="/report-template-professional.js?v=20260901-02"')
       .replace('src="/app.js"', 'src="/app.js?v=20260919-02"')
       .replace('src="/ux-v4.js"', 'src="/ux-v4.js?v=20260920-01"')
      .replace('src="/ai-modes.js"', 'src="/ai-modes.js?v=20260920-01"')
       .replace('</head>', '<link rel="stylesheet" href="/draft-overrides.css?v=20260830-04"><link rel="stylesheet" href="/professional-content.css?v=20260902-03"><link rel="stylesheet" href="/review-workbench.css?v=20260903-08"><link rel="stylesheet" href="/report-training-index.css?v=20260903-05"><link rel="stylesheet" href="/model-runtime-diagnostic.css?v=20260913-01"><link rel="stylesheet" href="/demo-mode.css?v=20260914-01"><link rel="stylesheet" href="/formal-filing-ui.css?v=20260919-04"></head>')
       .replace('</body>', '<script src="/professional-content.js?v=20260920-01" defer></script><script src="/review-workbench.js?v=20260920-01" defer></script><script src="/report-training-index.js?v=20260920-01" defer></script><script src="/model-runtime-diagnostic.js?v=20260920-01" defer></script></body>');
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.type("html").send(versionedHtml);
  } catch (e) {
    res.status(500).send("页面加载失败");
  }
});

// 将来源校验失败转换成稳定的 JSON 响应，避免浏览器收到 Express 默认错误页后表现为空白。
app.use((error, req, res, next) => {
  if (error?.message === "不受信任的来源") {
    return res.status(403).json({ ok: false, code: "UNTRUSTED_ORIGIN", error: "当前访问来源未被允许" });
  }
  return next(error);
});

initWSS(server);

const PORT = process.env.PORT || 3000;

async function start() {
  try {
    await ensureRuntimeSchema();
    console.log("[DATABASE] 报告共享资料表已就绪");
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
