import express from "express";
import http from "node:http";
import { readFile } from "node:fs/promises";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadModelConfig } from "../service/model-service.mjs";
import { ensureRuntimeSchema } from "../db/runtime-schema.mjs";
import { initWSS } from "../ws/progress-ws.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
// Legacy training/review artifacts remain in the repository for internal use,
// but are not part of the public filing surface.
const INTERNAL_ONLY_ASSETS = new Set([
  "quality-test-review.html", "quality-test-review.js", "quality-test-review.css",
  "training-samples.html", "training-samples.js", "training-samples.css",
  "training-sample-review.html", "training-sample-review.js", "training-sample-review.css",
  "report-training-index.js", "report-training-index.css",
  "review-workbench.js", "review-workbench.css",
]);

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
app.use("/api/staff", (await import("../routes/staff.mjs")).default);
app.use("/api/filing", (await import("../routes/filing.mjs")).default);
app.use("/admin", (await import("../routes/admin.mjs")).default);

app.use((req, res, next) => {
  const pathname = req.path.toLowerCase();
  if (["/quality-test", "/training-samples", "/training-sample-review", "/api/training-samples"].includes(pathname)
    || pathname.startsWith("/quality-tests/") || pathname.startsWith("/mainline-20260904/")
    || INTERNAL_ONLY_ASSETS.has(pathname.slice(1))) return res.sendStatus(404);
  next();
});
app.get("/esg-report-static-view.html", (_, res) => res.redirect(302, "/"));
app.use(express.static(path.join(ROOT, "outputs"), {
  setHeaders(res) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
  },
}));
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
app.get("/", async (_, res) => {
  try {
    const html = await readFile(path.join(ROOT, "outputs", "esg-report-static-view.html"), "utf8");
    const versionedHtml = html
      .replace(/<script src="\/report-template-(?:simple|professional)\.js" defer><\/script>/g, "")
       .replace('<script src="/app.js" defer></script>', '<script src="/onboarding.js?v=20261019-03" defer></script><script src="/solar-terms.js?v=20261102-01" defer></script><script src="/app.js?v=20261103-02" defer></script>')
       .replace('src="/ux-v4.js"', 'src="/ux-v4.js?v=20261019-02"')
      .replace('src="/ai-modes.js"', 'src="/ai-modes.js?v=20261019-01"')
       .replace('</head>', '<link rel="icon" type="image/png" href="/brand-logo.png"><link rel="stylesheet" href="/role-home.css?v=20261211-01"><link rel="stylesheet" href="/draft-overrides.css?v=20260830-04"><link rel="stylesheet" href="/professional-content.css?v=20260902-03"><link rel="stylesheet" href="/formal-filing-ui.css?v=20261019-03"><link rel="stylesheet" href="/workbench-ui.css?v=20261211-01"><link rel="stylesheet" href="/choice-select.css?v=20261019-01"><script src="/choice-select.js?v=20261019-01" defer></script></head>')
       .replace('</body>', '<script src="/harness-trace.js?v=20261204-01" defer></script><script src="/workbench-ui.js?v=20261019-01" defer></script><script src="/professional-content.js?v=20261019-01" defer></script></body>');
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
