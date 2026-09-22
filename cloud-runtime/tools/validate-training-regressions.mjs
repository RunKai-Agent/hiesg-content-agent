import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 阶段 C 回归契约：只读取源码/SQL 做本地静态验收，不导入数据库连接池、不执行 SQL。
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const stagingDir = path.resolve(scriptDir, "..");
const filePaths = {
  schema: path.join(stagingDir, "src", "db", "training-schema.sql"),
  migration: path.join(stagingDir, "src", "db", "migrate.mjs"),
  runtimeSchema: path.join(stagingDir, "src", "db", "runtime-schema.mjs"),
  exporter: path.join(stagingDir, "src", "db", "export-training-samples.mjs"),
  filingRoute: path.join(stagingDir, "src", "routes", "filing.mjs"),
  adminRoute: path.join(stagingDir, "src", "routes", "admin.mjs"),
};

const failures = [];
const passes = [];
const expectedTables = [
  "document_registry",
  "standard_clauses",
  "industry_patterns",
  "company_facts",
  "evidence_spans",
  "generation_runs",
  "validation_results",
  "feedback_pairs",
];

function pass(message) {
  passes.push(message);
  console.log(`[PASS] ${message}`);
}

function fail(message) {
  failures.push(message);
  console.error(`[FAIL] ${message}`);
}

function assertMatch(label, text, pattern) {
  if (typeof text === "string" && pattern.test(text)) pass(label);
  else fail(label);
}

function assertNotMatch(label, text, pattern) {
  if (typeof text === "string" && !pattern.test(text)) pass(label);
  else fail(label);
}

function tableBlock(sql, tableName) {
  const startPattern = new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${tableName}\\s*\\(`, "i");
  const match = startPattern.exec(sql || "");
  if (!match) return "";
  const remaining = sql.slice(match.index + match[0].length);
  const next = remaining.search(/\n\s*(?:CREATE\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX|ALTER\s+TABLE)\b/i);
  return remaining.slice(0, next < 0 ? remaining.length : next);
}

function functionBody(source, functionSignature, nextSignature) {
  const normalized = String(source || "").replace(/\r\n?/gu, "\n");
  const start = normalized.indexOf(functionSignature);
  if (start < 0) return "";
  const end = nextSignature ? normalized.indexOf(nextSignature, start + functionSignature.length) : -1;
  return normalized.slice(start, end < 0 ? normalized.length : end);
}

async function readSources() {
  const entries = await Promise.all(Object.entries(filePaths).map(async ([key, file]) => {
    try {
      return [key, await fs.readFile(file, "utf8")];
    } catch (error) {
      fail(`${key} 无法读取：${file}（${error.code || error.message}）`);
      return [key, null];
    }
  }));
  return Object.fromEntries(entries);
}

function validateEvidenceSourceLink(schema) {
  if (typeof schema !== "string") return;
  const evidence = tableBlock(schema, "evidence_spans");
  assertMatch(
    "evidence_spans 表保留标准资料 record_id 外键",
    evidence,
    /\brecord_id\s+VARCHAR\(200\)(?:\s+NOT\s+NULL)?\s+REFERENCES\s+document_registry\s*\(record_id\)/i,
  );
  assertMatch(
    "evidence_spans 存在 report_source_id 外键",
    schema,
    /\breport_source_id\s+UUID\s+REFERENCES\s+report_sources\s*\(\s*id\s*\)\s+ON\s+DELETE\s+CASCADE/i,
  );
  assertMatch(
    "evidence_spans 为 report_source_id 建立回链索引",
    schema,
    /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_evidence_spans_source\s+ON\s+evidence_spans\s*\(\s*report_source_id\s*,\s*[a-z_]+\s*\)/i,
  );
  assertNotMatch(
    "report_source_id 回链没有指向错误的 report_sources 字段",
    schema,
    /report_source_id\s+UUID\s+REFERENCES\s+report_sources\s*\(\s*(?!id\b)[a-z_][a-z0-9_]*\s*\)/i,
  );
}

function validateReviewGate(schema, filingRoute, adminRoute) {
  if (typeof schema === "string") {
    const feedback = tableBlock(schema, "feedback_pairs");
    assertMatch(
      "feedback_pairs 默认禁止进入训练集",
      feedback,
      /\busable_for_training\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+FALSE/i,
    );
    assertMatch(
      "feedback_pairs 默认处于待复核状态",
      feedback,
      /\breview_status\s+VARCHAR\(24\)\s+NOT\s+NULL\s+DEFAULT\s+'pending'/i,
    );
    assertMatch(
      "feedback_pairs 限制复核状态取值",
      feedback,
      /CHECK\s*\(\s*review_status\s+IN\s*\(\s*'pending'\s*,\s*'approved'\s*,\s*'rejected'\s*\)\s*\)/i,
    );
    assertMatch("feedback_pairs 保存复核说明", feedback, /\breview_note\s+TEXT\s+NOT\s+NULL/i);
    assertMatch("feedback_pairs 保存质量评分", feedback, /\bquality_score\s+INT/i);
    assertMatch("feedback_pairs 保存复核人和时间", feedback, /\breviewed_by\s+INT[\s\S]*\breviewed_at\s+TIMESTAMPTZ/i);
    assertMatch(
      "feedback_pairs 质量评分限制为 1 至 5",
      feedback,
      /CHECK\s*\(\s*quality_score\s+IS\s+NULL\s+OR\s*\(\s*quality_score\s+BETWEEN\s+1\s+AND\s+5\s*\)\s*\)/i,
    );
    assertMatch(
      "feedback_pairs 建立复核状态索引",
      schema,
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_feedback_pairs_review\s+ON\s+feedback_pairs\s*\(\s*review_status\s*,\s*reviewed_at\s+DESC\s*\)/i,
    );
  }

  if (typeof filingRoute === "string") {
    assertMatch(
      "采用候选稿时 feedback_pairs 强制写入 FALSE",
      filingRoute,
      /INSERT\s+INTO\s+feedback_pairs[\s\S]*?usable_for_training\s*,\s*created_by\)\s*VALUES\s*\([^)]*\bFALSE\s*,\s*\$8\)/i,
    );
    assertMatch(
      "拒绝候选稿时 feedback_pairs 强制写入 FALSE",
      filingRoute,
      /INSERT\s+INTO\s+feedback_pairs[\s\S]*?preference_label\s*,\s*edit_reason\s*,\s*usable_for_training\s*,\s*created_by\)\s*VALUES\s*\([^)]*'rejected'[^)]*\bFALSE\s*,\s*\$6\)/i,
    );
    assertMatch(
      "校验失败的候选稿不能无理由采用",
      filingRoute,
      /(?:validationFailed|validationBlocked)\s*&&\s*!overrideReason/i,
    );
  }

  if (typeof adminRoute === "string") {
    assertMatch(
      "管理员复核接口受 adminMiddleware 保护",
      adminRoute,
      /router\.post\("\/training\/feedback\/:feedbackId\/review",\s*adminMiddleware/i,
    );
    assertMatch(
      "管理员复核接口只接受 approved 或 rejected",
      adminRoute,
      /!\["approved",\s*"rejected"\]\.includes\(reviewStatus\)/i,
    );
    assertMatch(
      "批准训练样本必须具备人工终稿",
      adminRoute,
      /reviewStatus\s*===\s*"approved"[\s\S]*?accepted_text\?\.trim\(\)/i,
    );
    assertMatch(
      "批准训练样本必须填写复核说明和 1 至 5 分",
      adminRoute,
      /if\s*\(!reviewNote\)[\s\S]*?qualityScore\s*<\s*1\s*\|\|\s*qualityScore\s*>\s*5/i,
    );
    assertMatch(
      "只有 approved 才能将 usable_for_training 置为 TRUE",
      adminRoute,
      /usable_for_training\s*=\s*\(\$1\s*=\s*'approved'\)/i,
    );
  }
}

function validateExporter(exporter) {
  if (typeof exporter !== "string") return;
  const query = functionBody(exporter, "const result = await POOL.query(", "  const samples = [];");
  assertMatch(
    "训练样本导出只筛选 usable_for_training=TRUE",
    query,
    /WHERE\s+fp\.usable_for_training\s*=\s*TRUE/i,
  );
  assertMatch(
    "训练样本导出只筛选 review_status=approved",
    query,
    /AND\s+fp\.review_status\s*=\s*'approved'/i,
  );
  assertMatch(
    "训练样本导出只筛选 validation_status=passed",
    query,
    /AND\s+gr\.validation_status\s*=\s*'passed'/i,
  );
  assertMatch(
    "训练样本导出只筛选 publish_status=approved",
    query,
    /AND\s+gr\.publish_status\s*=\s*'approved'/i,
  );
  assertMatch(
    "训练样本导出要求检索内容快照",
    exporter,
    /retrieved_context/i,
  );
  assertMatch(
    "缺少检索内容快照的样本会被跳过",
    exporter,
    /missing_retrieval_snapshot/i,
  );
  assertMatch(
    "训练样本导出过滤空 accepted_text",
    query,
    /AND\s+length\(trim\(fp\.accepted_text\)\)\s*>\s*0/i,
  );
  assertMatch(
    "训练样本导出关联 generation_runs.input_context",
    query,
    /gr\.input_context/i,
  );
  assertMatch("训练样本导出支持 --out", exporter, /argValue\("--out"\)/i);
  assertMatch("训练样本导出支持 --limit", exporter, /argValue\("--limit"\)/i);
  assertMatch("训练样本导出支持 --dry-run", exporter, /hasFlag\("--dry-run"\)/i);
  assertMatch("训练样本导出输出 messages 训练格式", exporter, /messages:\s*\[[\s\S]*role:\s*"system"[\s\S]*role:\s*"user"[\s\S]*role:\s*"assistant"/i);
  assertMatch("训练样本导出使用人工终稿作为 assistant 内容", exporter, /content:\s*String\(row\.accepted_text/i);
}

function validateIdempotentSql(schema) {
  if (typeof schema !== "string") return;
  const statements = schema
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^(CREATE\s+(?:TABLE|(?:UNIQUE\s+)?INDEX)|ALTER\s+TABLE)\b/i.test(line));
  if (statements.length < expectedTables.length) {
    fail(`训练表结构可识别的 DDL 数量异常：${statements.length}`);
    return;
  }
  let unguarded = 0;
  for (const statement of statements) {
    const createsObject = /^CREATE\s+(?:TABLE|(?:UNIQUE\s+)?INDEX)\b/i.test(statement);
    const addsColumn = /^ALTER\s+TABLE\b/i.test(statement);
    // DROP NOT NULL 本身是幂等的（重复执行不会改变结果），用于兼容旧 evidence_spans 表。
    const idempotentRelaxation = /^ALTER\s+TABLE\b[\s\S]*\bALTER\s+COLUMN\b[\s\S]*\bDROP\s+NOT\s+NULL\b/i.test(statement);
    const guarded = idempotentRelaxation || (createsObject
      ? /\bIF\s+NOT\s+EXISTS\b/i.test(statement)
      : /\bADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\b/i.test(statement));
    if (!guarded) {
      unguarded += 1;
      fail(`发现未使用幂等保护的 DDL：${statement}`);
    }
    if (addsColumn && !idempotentRelaxation && !/\bADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\b/i.test(statement)) {
      fail(`ALTER TABLE 未使用 ADD COLUMN IF NOT EXISTS：${statement}`);
    }
  }
  if (!unguarded) pass(`training-schema.sql 的 ${statements.length} 条 CREATE/ALTER DDL 均具备幂等保护`);
  assertNotMatch("训练表结构不包含危险删除/清空语句", schema, /^\s*(?:DROP|TRUNCATE|DELETE)\s+/im);
}

function validateMigrationIdempotency(migration, runtimeSchema) {
  if (typeof migration === "string") {
    const body = functionBody(migration, "async function migrateTrainingSchema() {", "\n}\n\nasync function run()");
    assertMatch("正式迁移加载 training-schema.sql", body, /fs\.readFile\(TRAINING_SCHEMA_FILE\s*,\s*["']utf8["']\)/i);
    assertMatch("正式迁移执行训练表结构", body, /await\s+POOL\.query\(sql\)/i);
    assertMatch("正式迁移调用训练表迁移函数", migration, /await\s+migrateTrainingSchema\s*\(\s*\)/i);
    const migrationBodyForDdlCheck = body.replace(/ALTER\s+TABLE\s+evidence_spans\s+ALTER\s+COLUMN\s+record_id\s+DROP\s+NOT\s+NULL/gi, "");
    assertNotMatch("训练表迁移没有未保护的 ALTER TABLE", migrationBodyForDdlCheck, /ALTER\s+TABLE(?![\s\S]{0,120}?ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS)/i);
    assertNotMatch("训练表迁移没有未保护的 CREATE INDEX", body, /CREATE\s+(?:UNIQUE\s+)?INDEX(?![\s\S]{0,80}?IF\s+NOT\s+EXISTS)/i);
    assertMatch("通用增量迁移通过 information_schema 预检字段", migration, /SELECT\s+1\s+FROM\s+information_schema\.columns/i);
    assertMatch("通用增量迁移仅在字段缺失时 ALTER", migration, /if\s*\(!result\.rows\[0\]\)\s*await\s+POOL\.query\(`ALTER\s+TABLE/i);
  }
  if (typeof runtimeSchema === "string") {
    assertMatch("运行时建表读取 training-schema.sql", runtimeSchema, /fs\.readFile\(TRAINING_SCHEMA_FILE\s*,\s*["']utf8["']\)/i);
    assertMatch("运行时建表执行训练表结构", runtimeSchema, /await\s+POOL\.query\(trainingSchema\)/i);
    const runtimeSchemaForDdlCheck = runtimeSchema
      .replace(/DO\s+\$\$[\s\S]*?\$\$\s*;/gi, "")
      .replace(/ALTER\s+TABLE\s+evidence_spans\s+ALTER\s+COLUMN\s+record_id\s+DROP\s+NOT\s+NULL/gi, "");
    assertNotMatch("运行时训练增量没有未保护的 ALTER TABLE", runtimeSchemaForDdlCheck, /ALTER\s+TABLE(?![\s\S]{0,120}?ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS)/i);
    assertNotMatch("运行时训练增量没有未保护的 CREATE INDEX", runtimeSchema, /CREATE\s+(?:UNIQUE\s+)?INDEX(?![\s\S]{0,80}?IF\s+NOT\s+EXISTS)/i);
  }
}

const sources = await readSources();
validateEvidenceSourceLink(sources.schema);
validateReviewGate(sources.schema, sources.filingRoute, sources.adminRoute);
validateExporter(sources.exporter);
validateIdempotentSql(sources.schema);
validateMigrationIdempotency(sources.migration, sources.runtimeSchema);

console.log("");
if (failures.length) {
  console.error(`[SUMMARY] 阶段 C 训练闭环回归检查失败：${failures.length} 项；通过 ${passes.length} 项`);
  process.exitCode = 1;
} else {
  console.log(`[SUMMARY] 阶段 C 训练闭环回归检查通过：${passes.length} 项`);
  process.exitCode = 0;
}
