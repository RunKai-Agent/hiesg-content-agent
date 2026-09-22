import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { API_MODEL_KEY_ENV, resolveApiSettingsBridge } from "../src/config/api-settings-bridge.mjs";

// 只读启动预检：不安装依赖、不连接数据库、不调用模型 API、不启动 HTTP 服务。
// 真实启动前先执行 `npm run preflight`（或等价的 node 命令）。
const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const serviceRoot = path.resolve(toolsDir, "..");
const manifestPath = path.join(serviceRoot, "package.json");
const entryPath = path.join(serviceRoot, "src", "server", "server.mjs");
const internalRuntimeFiles = [
  path.join(serviceRoot, "src", "adapter", "openai-compatible.mjs"),
];
const requiredDependencies = [
  "bcryptjs",
  "cors",
  "docx",
  "express",
  "jsonwebtoken",
  "pg",
  "playwright",
  "ws",
];
const requireModelKey = process.argv.includes("--require-model-key");
const strictModelEnv = ["ESG_MODEL_API_URL", "ESG_MODEL_API_KEY", "ESG_MODEL_NAME", "ESG_MODEL_PROTOCOL"];

const failures = [];
const addFailure = message => failures.push(message);

let manifest;
try {
  manifest = JSON.parse(await readFile(manifestPath, "utf8"));
} catch (error) {
  addFailure(`服务清单不可读：${manifestPath}（${error.code || error.message}）`);
}

if (manifest) {
  if (manifest.type !== "module") addFailure("package.json 必须声明 type=module");
  if (manifest.engines?.node && !String(manifest.engines.node).includes("20")) {
    addFailure("package.json 的 Node 版本要求应与服务运行时保持在 Node 20 及以上");
  }
  const declared = new Set(Object.keys(manifest.dependencies || {}));
  const missingDeclarations = requiredDependencies.filter(name => !declared.has(name));
  if (missingDeclarations.length) addFailure(`依赖未声明：${missingDeclarations.join("、")}`);
  if (manifest.scripts?.start !== "node src/server/server.mjs") {
    addFailure("start 脚本必须指向 src/server/server.mjs");
  }
}

try {
  await access(entryPath);
} catch (error) {
  addFailure(`服务入口不可读：${entryPath}（${error.code || error.message}）`);
}

for (const filePath of internalRuntimeFiles) {
  try {
    await access(filePath);
  } catch (error) {
    addFailure(`服务内部运行文件不可读：${filePath}（${error.code || error.message}）`);
  }
}

for (const name of requiredDependencies) {
  try {
    await access(path.join(serviceRoot, "node_modules", name));
  } catch {
    addFailure(`依赖缺失：${name}；请先按 remote-site-staging 的 package.json/锁文件安装服务依赖。`);
  }
}

let apiBridge;
try {
  apiBridge = await resolveApiSettingsBridge();
  if (apiBridge.settings) {
    console.log(`[INFO] API 配置桥接：provider=${apiBridge.settings.provider || "未设置"} baseUrl=${apiBridge.settings.baseUrl || "未设置"} model=${apiBridge.settings.model || "未设置"}`);
  } else {
    console.warn("[WARN] 未找到 api-settings.json；API 配置桥接保持关闭。文本服务仍只接受 ESG_* 严格模型配置，不会回退到旧 Provider。");
  }
  if (apiBridge.reason === "api_key_missing") {
    const message = `未注入 ${API_MODEL_KEY_ENV}；桥接保持关闭。需要桥接时请由 secret manager 注入该变量，预检不会读取或打印其值。`;
    if (requireModelKey) addFailure(message);
    else console.warn(`[WARN] ${message}`);
  } else if (apiBridge.reason === "settings_incomplete") {
    addFailure("api-settings.json 缺少可用的 baseUrl/model；桥接未启用。请只补齐非敏感配置字段。");
  }
} catch (error) {
  addFailure(error.message);
}

if (requireModelKey) {
  const missingModelEnv = strictModelEnv.filter(name => !String(process.env[name] || "").trim());
  if (missingModelEnv.length) {
    addFailure(`strict 模型配置缺失：${missingModelEnv.join("、")}；请通过 Secret Manager/运行时环境注入，预检不会读取或打印密钥值。`);
  }
  const protocol = String(process.env.ESG_MODEL_PROTOCOL || "").trim().toLowerCase();
  const endpoint = String(process.env.ESG_MODEL_API_URL || "").trim().replace(/\/$/, "");
  if (protocol === "chat" && endpoint && !/\/v1\/chat\/completions$/i.test(endpoint)) {
    addFailure("strict 模型协议不一致：ESG_MODEL_PROTOCOL=chat 时，ESG_MODEL_API_URL 必须指向 /v1/chat/completions。");
  }
  if (protocol === "responses" && endpoint && !/\/v1\/responses$/i.test(endpoint)) {
    addFailure("strict 模型协议不一致：ESG_MODEL_PROTOCOL=responses 时，ESG_MODEL_API_URL 必须指向 /v1/responses。");
  }
}

if (failures.length) {
  console.error(`[FAIL] 服务启动预检未通过（${failures.length} 项）`);
  for (const failure of failures) console.error(`- ${failure}`);
  console.error("[INFO] 本预检只读检查清单、入口和本服务目录依赖；不会自动安装或修复环境。");
  process.exitCode = 1;
} else {
  console.log("[PASS] 服务清单、Node 运行时要求、入口和依赖目录均已就绪");
  console.log("[INFO] 下一步可执行 npm run migrate，再执行 npm start；数据库和模型配置仍需由部署环境提供。");
}
