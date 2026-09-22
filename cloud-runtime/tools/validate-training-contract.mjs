import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 本脚本只做本地静态契约检查：不导入数据库连接池、不执行 SQL、不修改任何文件。
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const stagingDir = path.resolve(scriptDir, "..");
const files = {
  trainingSchema: path.join(stagingDir, "src", "db", "training-schema.sql"),
  migration: path.join(stagingDir, "src", "db", "migrate.mjs"),
  runtimeSchema: path.join(stagingDir, "src", "db", "runtime-schema.mjs"),
  exporter: path.join(stagingDir, "src", "db", "export-training-samples.mjs"),
  adminRoute: path.join(stagingDir, "src", "routes", "admin.mjs"),
};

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

const failures = [];
const notices = [];

function pass(message) {
  console.log(`[PASS] ${message}`);
}

function fail(message) {
  failures.push(message);
  console.error(`[FAIL] ${message}`);
}

function note(message) {
  notices.push(message);
  console.log(`[INFO] ${message}`);
}

function requireText(name, text) {
  if (text == null) {
    fail(`${name} 未读取，无法继续检查`);
    return false;
  }
  return true;
}

function assertMatch(label, text, pattern) {
  if (text != null && pattern.test(text)) pass(label);
  else fail(label);
}

async function readSources() {
  const entries = await Promise.all(Object.entries(files).map(async ([key, file]) => {
    try {
      return [key, await fs.readFile(file, "utf8")];
    } catch (error) {
      fail(`${key} 文件不可读：${file}（${error.code || error.message}）`);
      return [key, null];
    }
  }));
  return Object.fromEntries(entries);
}

function validateSchema(schema) {
  if (!requireText("training-schema.sql", schema)) return;

  const tableNames = [...schema.matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-z_][a-z0-9_]*)\s*\(/gi)]
    .map(match => match[1].toLowerCase());
  const tableSet = new Set(tableNames);
  const missing = expectedTables.filter(table => !tableSet.has(table));

  if (missing.length) {
    fail(`训练审计层缺少目标表：${missing.join(", ")}`);
  } else {
    pass(`training-schema.sql 已声明 ${expectedTables.length} 张目标表：${expectedTables.join(", ")}`);
  }

  if (tableNames.length < expectedTables.length) {
    fail(`training-schema.sql 识别到 ${tableNames.length} 张表，少于要求的 ${expectedTables.length} 张`);
  } else if (tableNames.length > expectedTables.length) {
    note(`training-schema.sql 另含 ${tableNames.length - expectedTables.length} 张非目标表；本契约允许未来扩展`);
  }

  assertMatch(
    "generation_runs 包含 input_context JSONB 字段",
    schema,
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+generation_runs\s*\([\s\S]*?\binput_context\s+JSONB\s+NOT\s+NULL\s+DEFAULT\s+'\{\}'::jsonb/i,
  );
  assertMatch(
    "validation_results 包含 generation_run_id 外键字段",
    schema,
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+validation_results\s*\([\s\S]*?\bgeneration_run_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+generation_runs\s*\(id\)/i,
  );
  assertMatch(
    "evidence_spans 可回链 report_sources",
    schema,
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+evidence_spans\s*\([\s\S]*?\breport_source_id\s+UUID\s+REFERENCES\s+report_sources/i,
  );
  assertMatch(
    "feedback_pairs 表存在并包含 generation_run_id 字段",
    schema,
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+feedback_pairs\s*\([\s\S]*?\bgeneration_run_id\s+UUID\s+REFERENCES\s+generation_runs\s*\(id\)/i,
  );
  assertMatch(
    "feedback_pairs 包含 usable_for_training 字段",
    schema,
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+feedback_pairs\s*\([\s\S]*?\busable_for_training\s+BOOLEAN\s+NOT\s+NULL/i,
  );
  assertMatch(
    "feedback_pairs 包含人工复核状态字段",
    schema,
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+feedback_pairs\s*\([\s\S]*?\breview_status\s+VARCHAR\(24\)\s+NOT\s+NULL/i,
  );
  assertMatch(
    "feedback_pairs 包含质量评分字段",
    schema,
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+feedback_pairs\s*\([\s\S]*?\bquality_score\s+INT/i,
  );
}

function validateMigration(migration, runtimeSchema) {
  if (!requireText("migrate.mjs", migration)) return;

  assertMatch(
    "迁移脚本声明 training-schema.sql 路径",
    migration,
    /TRAINING_SCHEMA_FILE\s*=\s*path\.join\([^\n]*["']training-schema\.sql["']\)/i,
  );
  assertMatch(
    "迁移脚本读取训练表结构",
    migration,
    /fs\.readFile\(TRAINING_SCHEMA_FILE\s*,\s*["']utf8["']\)/i,
  );
  assertMatch(
    "迁移脚本执行训练表迁移",
    migration,
    /await\s+migrateTrainingSchema\s*\(\s*\)/i,
  );
  assertMatch(
    "迁移脚本补齐 draft_versions.generation_run_id",
    migration,
    /ALTER\s+TABLE\s+draft_versions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+generation_run_id\s+UUID\s+REFERENCES\s+generation_runs\s*\(id\)/i,
  );
  const evidenceMigrationInTrainingSchema = /TRAINING_SCHEMA_FILE\s*=\s*path\.join\([^\n]*["']training-schema\.sql["']\)/i.test(migration)
    && /fs\.readFile\(TRAINING_SCHEMA_FILE\s*,\s*["']utf8["']\)/i.test(migration)
    && /await\s+migrateTrainingSchema\s*\(\s*\)/i.test(migration);
  const evidenceMigrationInline = /ALTER\s+TABLE\s+evidence_spans\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+report_source_id\s+UUID\s+REFERENCES\s+report_sources/i.test(migration);
  if (evidenceMigrationInTrainingSchema || evidenceMigrationInline) {
    pass("迁移链路覆盖 evidence_spans.report_source_id（统一训练表脚本或兼容增量迁移）");
  } else {
    fail("迁移链路未覆盖 evidence_spans.report_source_id");
  }

  if (runtimeSchema != null) {
    assertMatch(
      "运行时建表脚本也引用 training-schema.sql",
      runtimeSchema,
      /TRAINING_SCHEMA_FILE\s*=\s*path\.join\([^\n]*["']training-schema\.sql["']\)/i,
    );
    assertMatch(
      "运行时建表脚本读取训练表结构",
      runtimeSchema,
      /fs\.readFile\(TRAINING_SCHEMA_FILE\s*,\s*["']utf8["']\)/i,
    );
  }
}

function validateExporter(exporter) {
  if (!requireText("export-training-samples.mjs", exporter)) return;

  assertMatch("样本导出脚本支持 --out 参数", exporter, /argValue\("--out"\)/i);
  assertMatch("样本导出脚本支持 --limit 参数", exporter, /argValue\("--limit"\)/i);
  assertMatch("样本导出脚本支持 --dry-run 参数", exporter, /hasFlag\("--dry-run"\)/i);
  assertMatch("样本导出脚本默认无 --out 时仅统计", exporter, /const\s+dryRun\s*=\s*hasFlag\("--dry-run"\)\s*\|\|\s*!outputFile/i);
  assertMatch("样本导出脚本筛选 usable_for_training=true", exporter, /usable_for_training\s*=\s*TRUE/i);
  assertMatch("样本导出脚本筛选已通过人工复核", exporter, /review_status\s*=\s*'approved'/i);
  assertMatch("样本导出脚本筛选非空 accepted_text", exporter, /length\(trim\(fp\.accepted_text\)\)\s*>\s*0/i);
  assertMatch("样本导出脚本读取 generation_runs.input_context", exporter, /gr\.input_context/i);
  assertMatch("样本导出脚本输出 messages 数组", exporter, /messages:\s*\[/i);
  assertMatch("样本导出脚本输出 system/user/assistant 角色", exporter, /role:\s*"system"[\s\S]*role:\s*"user"[\s\S]*role:\s*"assistant"/i);
  assertMatch("样本导出脚本输出 accepted_text 作为 assistant 内容", exporter, /content:\s*String\(row\.accepted_text/i);
  assertMatch("样本导出脚本对缺少 input_context 的记录做跳过处理", exporter, /missing_input_context/i);
}

function validateAdminRoute(adminRoute) {
  if (!requireText("admin.mjs", adminRoute)) return;
  assertMatch("管理员复核接口要求质量说明", adminRoute, /请填写质量复核说明/);
  assertMatch("管理员复核接口阻断无输入上下文样本", adminRoute, /缺少生成输入上下文/);
  assertMatch("管理员复核接口写入 usable_for_training", adminRoute, /usable_for_training\s*=\s*\(\$1\s*=\s*'approved'\)/i);
}

const sources = await readSources();
validateSchema(sources.trainingSchema);
validateMigration(sources.migration, sources.runtimeSchema);
validateExporter(sources.exporter);
validateAdminRoute(sources.adminRoute);

console.log("");
if (failures.length) {
  console.error(`[SUMMARY] 训练闭环静态契约检查失败：${failures.length} 项`);
  process.exitCode = 1;
} else {
  console.log(`[SUMMARY] 训练闭环静态契约检查通过：${expectedTables.length} 张表、迁移引用和样本导出契约均符合要求`);
  if (notices.length) console.log(`[SUMMARY] 提示：${notices.length} 项`);
  process.exitCode = 0;
}
