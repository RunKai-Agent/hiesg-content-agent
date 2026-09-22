import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 只读源码契约测试：不导入 Express、数据库连接池或模型服务，因而不需要
// 安装服务依赖、凭据或网络；它验证离线候选导出与 /generate 的接口边界。
const here = path.dirname(fileURLToPath(import.meta.url));
const stagingDir = path.resolve(here, "..");

async function read(relativePath) {
  return readFile(path.join(stagingDir, relativePath), "utf8");
}

function assertSourceContract(source, label, checks) {
  for (const [description, pattern] of checks) {
    assert.match(source, pattern, `${label}：${description}`);
  }
}

test("离线接口契约：报告生成保留行业参考与来源快照", async () => {
  const filing = await read(path.join("src", "routes", "filing.mjs"));
  assertSourceContract(filing, "/generate", [
    ["声明报告生成路由", /router\.post\("\/generate",\s*async/],
    ["接收 industry 参数", /industry\s*=\s*""/],
    ["接收 industryName 兼容参数", /industryName\s*=\s*""/],
    ["接收 referenceMode 参数并默认为 reference", /referenceMode\s*=\s*"reference"/],
    ["按当前报告主体优先的规范化行业参数调用知识检索", /const effectiveIndustry\s*=\s*cleanText\(report\.industry_name\s*\|\|\s*report\.industry_code\s*\|\|\s*industry\s*\|\|\s*industryName[\s\S]*retrieveKnowledgeContext\([\s\S]*industry:\s*effectiveIndustry/],
    ["把 retrieval snapshot 写入 generation context", /retrieved_context:\s*retrievalContextSnapshot\(knowledge\)/],
    ["把参考回退状态写入 generation context", /reference_fallback:\s*knowledge\?\.referenceFallback\s*\|\|\s*null/],
    ["保留页级 PDF 参考计数", /raw_pdf_reference_count:\s*knowledge\?\.pdfReference\?\.results\?\.length/],
    ["落库生成运行记录", /INSERT INTO generation_runs/],
    ["落库待复核草稿", /INSERT INTO draft_versions/],
    ["quick 参考模式调用 reference draft composer", /composeReferenceDraft\(\{/],
    ["quick 参考结果写入生成上下文", /quick_reference_source_codes/],
  ]);
});

test("离线接口契约：长 PDF 全文解析并按披露项检索相关页", async () => {
  const filing = await read(path.join("src", "routes", "filing.mjs"));
  const requirements = await read("requirements.txt");
  const uploadUi = await read(path.join("outputs", "ux-v6.js"));
  const modelDiagnostic = await read(path.join("outputs", "model-runtime-diagnostic.js"));
  assertSourceContract(filing, "长 PDF 资料解析", [
    ["使用 pypdf 分页读取", /from pypdf import PdfReader/],
    ["遍历 PDF 全部页面", /enumerate\(reader\.pages, 1\)/],
    ["保留页码标识", /【PDF第%d页】/],
    ["允许保存足够长的全文", /MAX_EXTRACTED_SOURCE_CHARS\s*=\s*600000/],
    ["支持独立 PDF 解析环境", /process\.env\.ESG_PDF_PYTHON\s*\|\|\s*"python3"/],
    ["大文件写入失败不会击穿服务", /error\?\.code\s*!==\s*"EPIPE"/],
    ["嵌入式解析脚本保持顶层缩进", /\nprint\(normalized\(parts\)\)`;/],
    ["按当前披露项构造资料查询", /const reportSourceQuery\s*=/],
    ["从全文选择相关页", /selectRelevantSourceText\(row\.extracted_text, relevanceQuery/],
    ["上传后生成页级证据切片", /indexUploadedEvidence[\s\S]{0,1600}sliceParsedParagraphs/],
    ["参考资料不写入企业证据切片", /REFERENCE_SOURCE_ROLES\.has\(String\(sourceRole/],
    ["扩大后台资料分析上下文", /buildSourceAnalysisSample\(extracted, 60000\)/],
    ["后台分析等待时间可配置", /ESG_SOURCE_ANALYSIS_TIMEOUT_MS/],
    ["提取完成后后台整理摘要", /startReportSourceAnalysis\(\{ report, userId: req\.userId/],
    ["返回后台整理状态", /analysisPending:\s*true/],
    ["区分参考资料来源角色", /REFERENCE_SOURCE_ROLES/],
    ["参考资料匿名化并去除参考数字", /redactReferenceMaterial/],
    ["原始 PDF 参考页进入模型前匿名化", /const pdfPages = .*redactReferenceMaterial/],
    ["快速正文不拼接原始参考详情", /Reference details remain in the generation snapshot/],
    ["文件解析没有固定 30 秒终止器", /child\.stdin\.end\(buffer\)/],
    ["缺数时不得把行业数冒充企业数", /不得把参考数字冒充企业实绩/],
  ]);
  assert.doesNotMatch(filing, /文件解析超过 30 秒/);
  assert.match(requirements, /^pypdf==/m);
  assert.doesNotMatch(uploadUi, /withTimeout\(request\("\/api\/filing\/reports\/"[\s\S]{0,500}analyze-file/);
  assert.match(uploadUi, /enterpriseFileRole/);
  assert.match(uploadUi, /sourceRole:\s*role\.value/);
  assert.match(uploadUi, /同行 \/ 标准参考/);
  assert.match(modelDiagnostic, /\/api\/filing\/model-status/);
  assert.match(modelDiagnostic, /\/api\/filing\/model-test/);
  assert.match(modelDiagnostic, /真实调用成功/);
});

test("离线接口契约：候选训练导出具备放行筛选和 JSONL 消息结构", async () => {
  const exporter = await read(path.join("src", "db", "export-training-samples.mjs"));
  assertSourceContract(exporter, "候选训练导出", [
    ["支持 --out 输出参数", /argValue\("--out"\)/],
    ["支持 --limit 参数", /argValue\("--limit"\)/],
    ["无输出参数时保持 dry-run", /const\s+dryRun\s*=\s*hasFlag\("--dry-run"\)\s*\|\|\s*!outputFile/],
    ["筛选 usable_for_training=true", /usable_for_training\s*=\s*TRUE/],
    ["筛选人工复核 approved", /review_status\s*=\s*'approved'/],
    ["筛选 generation validation passed", /gr\.validation_status\s*=\s*'passed'/],
    ["筛选 generation publish approved", /gr\.publish_status\s*=\s*'approved'/],
    ["读取 input_context", /gr\.input_context/],
    ["缺少 input_context 时跳过", /missing_input_context/],
    ["缺少检索快照时跳过", /missing_retrieval_snapshot/],
    ["输出 messages 数组", /messages:\s*\[/],
    ["输出 system/user/assistant 三类消息", /role:\s*"system"[\s\S]*role:\s*"user"[\s\S]*role:\s*"assistant"/],
    ["以人工确认 accepted_text 作为 assistant 内容", /content:\s*String\(row\.accepted_text/],
    ["写出 JSONL 与汇总文件", /fs\.writeFileSync\(resolved[\s\S]*\.summary\.json/],
  ]);
});

test("离线接口契约：独立服务清单和启动预检覆盖入口依赖", async () => {
  const manifest = JSON.parse(await read(path.join("package.json")));
  const server = await read(path.join("src", "server", "server.mjs"));
  const preflight = await read(path.join("tools", "service-preflight.mjs"));
  const fastV3Smoke = await read(path.join("tools", "fast-v3-test-smoke.mjs"));
  const modelService = await read(path.join("src", "service", "model-service.mjs"));
  const bridge = await read(path.join("src", "config", "api-settings-bridge.mjs"));
  const runtimeSchema = await read(path.join("src", "db", "runtime-schema.mjs"));
  const expectedDependencies = ["bcryptjs", "cors", "docx", "express", "jsonwebtoken", "pg", "ws"];
  for (const dependency of expectedDependencies) {
    assert.ok(manifest.dependencies?.[dependency], `服务清单应声明 ${dependency}`);
    assert.match(preflight, new RegExp(`"${dependency}"`), `启动预检应检查 ${dependency}`);
  }
  assert.ok(manifest.dependencies?.playwright, "服务清单应声明可选浏览器导出依赖 playwright");
  assert.match(preflight, /"playwright"/);
  assert.equal(manifest.type, "module");
  assert.equal(manifest.scripts?.start, "node src/server/server.mjs");
  assert.equal(manifest.scripts?.preflight, "node tools/service-preflight.mjs");
  assert.equal(manifest.scripts?.["preflight:strict"], "node tools/service-preflight.mjs --require-model-key");
  assert.match(server, /app\.get\("\/healthz"/);
  assert.match(server, /status:\s*"ok"/);
  assert.match(server, /process\.env\.SERVICE_VERSION/);
  assert.match(runtimeSchema, /CREATE TABLE IF NOT EXISTS report_contexts/);
  assert.match(runtimeSchema, /idx_report_contexts_user/);
  assert.match(manifest.scripts?.["test:offline"] || "", /api-settings-bridge\.test\.mjs/);
  assert.match(preflight, /只读启动预检/);
  assert.match(preflight, /process\.exitCode\s*=\s*1/);
  assert.match(preflight, /不会自动安装或修复环境/);
  assert.match(preflight, /strictModelEnv/);
  assert.match(preflight, /ESG_MODEL_API_URL/);
  assert.match(preflight, /ESG_MODEL_PROTOCOL/);
  assert.ok(preflight.includes("/v1/chat/completions"));
  assert.ok(preflight.includes("/v1/responses"));
  assert.match(fastV3Smoke, /127\.0\.0\.1:3001/);
  assert.match(fastV3Smoke, /\/healthz/);
  assert.match(fastV3Smoke, /2026\.08\.31-case-56/);
  assert.match(preflight, /API_MODEL_KEY_ENV/);
  assert.match(preflight, /require-model-key/);
  assert.doesNotMatch(preflight, /Authorization/);
  assert.match(modelService, /resolveApiSettingsBridge/);
  assert.match(modelService, /API_MODEL_KEY_ENV/);
  assert.match(modelService, /fileURLToPath/);
  assert.match(modelService, /apiSettingsBridge\.enabled/);
  assert.match(modelService, /env\[API_MODEL_KEY_ENV\]/);
  assert.match(modelService, /env\.ESG_MODEL_API_URL/);
  assert.match(modelService, /env\.ESG_MODEL_NAME/);
  assert.match(modelService, /ESG_MODEL_API_KEY/);
  assert.match(modelService, /env\.ESG_MODEL_PROTOCOL/);
  assert.match(modelService, /ESG_MODEL_REASONING_EFFORT/);
  assert.match(modelService, /validateStrictTextModelEnv/);
  assert.match(modelService, /taskMap\[task\]\.model\s*=\s*draftTextModel\?\.model\s*\|\|\s*strictTextModel\.model/);
  assert.match(modelService, /ESG_DRAFT_API_KEY/);
  assert.match(modelService, /deepseek-v4-flash/);
  assert.match(modelService, /taskMap\[task\]\.provider\s*=\s*"draft-fast"/);
  assert.match(modelService, /TEXT_API_BASE_URL/);
  assert.match(modelService, /TEXT_PROVIDER_PROTOCOL/);
  assert.match(modelService, /RESPONSES_API_KEY/);
  assert.match(modelService, /legacy-compatible/);
  assert.match(modelService, /不会回退到旧 Provider/);
  assert.match(modelService, /isText\s*\?\s*strictTextModel\.apiUrl/);
  assert.match(modelService, /isText\s*\?\s*textModelApiKey/);
  assert.doesNotMatch(modelService, /bridgeSettings\.(apiKey|token|secret|password)/i);
  const responseProvider = await read(path.join("src", "adapter", "providers", "responses.mjs"));
  const chatProvider = await read(path.join("src", "adapter", "providers", "chat.mjs"));
  const modelAdapter = await read(path.join("src", "adapter", "model-adapter.mjs"));
  const imageProvider = await read(path.join("src", "adapter", "providers", "dashscope-image.mjs"));
  assert.match(responseProvider, /from\s+"\.\.\/openai-compatible\.mjs"/);
  assert.match(responseProvider, /reasoningEffort\(options\.reasoningEffort\s*\|\|\s*this\.reasoningEffort\)/);
  assert.match(chatProvider, /const\s+contentText\s*=\s*value\s*=>/);
  assert.match(chatProvider, /contentText\(msg\?\.content\s*\?\?\s*msg\?\.text\s*\?\?\s*response\.choices\[0\]\.text\)/);
  assert.match(chatProvider, /body\.reasoning_effort\s*=\s*selectedReasoning/);
  assert.match(chatProvider, /body\.thinking\s*=\s*\{\s*type:\s*selectedThinking\s*\}/);
  assert.match(chatProvider, /body\.response_format\s*=\s*\{\s*type:\s*"json_object"\s*\}/);
  assert.match(chatProvider, /const\s+useCurl\s*=/);
  assert.match(chatProvider, /spawn\(process\.platform\s*===\s*"win32"\s*\?\s*"curl\.exe"/);
  assert.match(modelAdapter, /this\.reasoningEffort\s*=\s*config\.reasoningEffort/);
  assert.match(modelAdapter, /this\.model\s*=\s*config\.model/);
  assert.match(imageProvider, /from\s+"\.\.\/openai-compatible\.mjs"/);
  assert.match(preflight, /internalRuntimeFiles/);
  assert.match(bridge, /non-sensitive API metadata/i);
  assert.match(bridge, /API_MODEL_KEY_ENV\s*=\s*"ESG_MODEL_API_KEY"/);
  assert.match(bridge, /url\.search\s*=\s*""/);
  assert.match(bridge, /url\.password\s*=\s*""/);
  assert.doesNotMatch(bridge, /return\s+raw\b|settings:\s*raw\b/i);
  assert.doesNotMatch(preflight, /import\s+[^;]+\s+from\s+["'](?!node:|\.)/);
  assert.match(bridge, /ESG_MODEL_API_KEY/);

  // Browser automation is an optional operator tool and is intentionally
  // excluded from the production ZIP; the service entry graph is checked here.
  const importFiles = [
    "src/server/server.mjs",
    "src/routes/auth.mjs",
    "src/routes/admin.mjs",
    "src/routes/filing.mjs",
    "src/db/pool.mjs",
    "src/service/auth-service.mjs",
    "src/service/model-service.mjs",
    "src/ws/progress-ws.mjs",
  ];
  const source = (await Promise.all(importFiles.map(relativePath => read(path.join(relativePath))))).join("\n");
  const importedPackages = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)]
    .map(match => match[1])
    .filter(specifier => !specifier.startsWith(".") && !specifier.startsWith("node:"))
    .map(specifier => specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]);
  assert.deepEqual([...new Set(importedPackages)].sort(), [...expectedDependencies].sort(), "服务入口 import 与 manifest 依赖必须一致");
});
