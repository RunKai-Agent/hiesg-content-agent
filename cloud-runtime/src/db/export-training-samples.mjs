import fs from "node:fs";
import path from "node:path";
import POOL from "./pool.mjs";
import { DISCLOSURE_ITEM_COUNT } from "../service/enterprise-report-variants.mjs";

const args = process.argv.slice(2);
const argValue = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const hasFlag = name => args.includes(name);
const outputFile = argValue("--out");
const limit = Math.max(1, Math.min(Number(argValue("--limit") || 10000), 50000));
const dryRun = hasFlag("--dry-run") || !outputFile;
const companyKey = String(argValue("--company-key") || "").trim();
const reportFamilyId = String(argValue("--report-family-id") || "").trim();
const reportId = String(argValue("--report-id") || "").trim();
const userIdValue = String(argValue("--user-id") || "").trim();
const userId = Number(userIdValue);

const SYSTEM_PROMPT = "你是澄见 ESG 的受控填报助手。严格依据给定企业证据和适用规则撰写候选披露，不得编造数字、制度、认证、处罚、事故、目标或结论；缺少关键事实时明确标记待补充。";

const normalizeContext = value => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (!keys.length || !value.item_id) return null;
  return value;
};

if (!companyKey || !reportFamilyId || !reportId || !userId || !Number.isInteger(userId) || userId < 1) {
  console.error("[TRAINING] 拒绝无范围导出：必须同时提供 --user-id、--company-key、--report-family-id 和 --report-id。");
  process.exitCode = 2;
} else {
try {
  const result = await POOL.query(
    `SELECT fp.id, fp.generation_run_id, fp.report_id, fp.company_key, fp.report_family_id,
            fp.style_code, fp.item_id, fp.accepted_text, fp.edit_reason, fp.source_notes,
            fp.created_at, fp.reviewed_at, gr.input_context, gr.prompt_version, gr.model_snapshot
      FROM feedback_pairs fp
      JOIN generation_runs gr
        ON gr.id = fp.generation_run_id
       AND gr.report_id = fp.report_id
       AND gr.item_id = fp.item_id
       AND gr.created_by = $3
      JOIN report_variant_profiles rvp
        ON rvp.report_id = fp.report_id
       AND rvp.user_id = $3
       AND rvp.report_family_id = fp.report_family_id
       AND rvp.company_key = fp.company_key
      JOIN reports r
        ON r.id = fp.report_id
       AND r.user_id = $3
       AND r.status <> 'archived'
      JOIN report_scope_confirmations rsc
        ON rsc.user_id = $3
       AND rsc.report_family_id = fp.report_family_id
       AND rsc.company_key = fp.company_key
       AND rsc.decision_status = 'confirmed'
       AND rsc.decided_by IS NOT NULL
       AND rsc.decided_at IS NOT NULL
       AND length(trim(rsc.decision_reason)) > 0
      WHERE fp.company_key = $1
        AND fp.report_family_id = $2
        AND fp.created_by = $3
        AND fp.report_id::text = $4
        AND fp.id = (
          SELECT latest.id
            FROM feedback_pairs latest
           WHERE latest.report_id = fp.report_id
             AND latest.report_family_id = fp.report_family_id
             AND latest.company_key = fp.company_key
             AND latest.item_id = fp.item_id
           ORDER BY latest.created_at DESC, latest.id DESC
           LIMIT 1
        )
        AND fp.decision = 'approved'
        AND fp.usable_for_training = TRUE
        AND fp.review_status = 'approved'
        AND gr.validation_status = 'passed'
        AND gr.publish_status = 'approved'
        AND length(trim(fp.accepted_text)) > 0
        AND (SELECT COUNT(DISTINCT fd.item_id) FROM filing_data fd WHERE fd.report_id = fp.report_id) = $5
        AND NOT EXISTS (
          SELECT 1
            FROM filing_data fd
           WHERE fd.report_id = fp.report_id
             AND COALESCE(fd.review_status, 'draft') NOT IN ('approved', 'confirmed', 'published', 'reviewed', 'quality_approved', 'not_applicable')
        )
        AND NOT EXISTS (
          SELECT 1
            FROM filing_data fd
           WHERE fd.report_id = fp.report_id
             AND (
               NOT EXISTS (
                 SELECT 1
                   FROM report_standard_applicability sa
                  WHERE sa.user_id = $3
                    AND sa.report_family_id = fp.report_family_id
                    AND sa.company_key = fp.company_key
                    AND sa.item_id = fd.item_id
               )
               OR EXISTS (
                 SELECT 1
                   FROM report_standard_applicability sa
                  WHERE sa.user_id = $3
                    AND sa.report_family_id = fp.report_family_id
                    AND sa.company_key = fp.company_key
                    AND sa.item_id = fd.item_id
                    AND (
                      sa.decision_status <> 'confirmed'
                      OR sa.decided_by IS NULL
                      OR sa.decided_at IS NULL
                      OR length(trim(sa.decision_reason)) = 0
                    )
               )
               OR EXISTS (
                 SELECT 1
                   FROM report_standard_applicability sa
                  WHERE sa.user_id = $3
                    AND sa.report_family_id = fp.report_family_id
                    AND sa.company_key = fp.company_key
                    AND sa.item_id = fd.item_id
                    AND sa.mapping_status = 'missing_mapping'
                    AND sa.applicability_class <> 'not_applicable'
               )
             )
        )
      ORDER BY fp.created_at, fp.id
      LIMIT $6`,
    [companyKey, reportFamilyId, userId, reportId, DISCLOSURE_ITEM_COUNT, limit],
  );

  const samples = [];
  const skipped = [];
  for (const row of result.rows) {
    const context = normalizeContext(row.input_context);
    if (!context) {
      skipped.push({ id: row.id, reason: "missing_input_context" });
      continue;
    }
    if (!context.retrieved_context || typeof context.retrieved_context !== "object" || Array.isArray(context.retrieved_context)) {
      skipped.push({ id: row.id, reason: "missing_retrieval_snapshot" });
      continue;
    }
    if (String(context.report_id || "") !== String(row.report_id) || String(context.item_id || "") !== String(row.item_id)) {
      skipped.push({ id: row.id, reason: "context_scope_mismatch" });
      continue;
    }
    const userPayload = {
      ...context,
      task: "根据规则、企业事实和证据生成本披露项候选正文。仅使用给定事实；缺少事实时输出待补充标记。",
    };
    samples.push({
      metadata: {
        feedback_pair_id: row.id,
        report_id: row.report_id,
        company_key: row.company_key,
        report_family_id: row.report_family_id,
        style_code: row.style_code,
        item_id: row.item_id,
        source_notes: row.source_notes || {},
        reviewed_at: row.reviewed_at,
        prompt_version: row.prompt_version,
        model_snapshot: row.model_snapshot,
      },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: JSON.stringify(userPayload) },
        { role: "assistant", content: String(row.accepted_text || "").trim() },
      ],
    });
  }

  const summary = {
    generated_at: new Date().toISOString(),
    user_id: userId,
    company_key: companyKey,
    report_family_id: reportFamilyId,
    report_id: reportId || null,
    queried_rows: result.rows.length,
    exported_rows: samples.length,
    skipped_rows: skipped.length,
    skipped,
    note: "仅导出指定用户、企业、报告族和单份报告中，范围已由人工留存凭证确认、逐项标准适用性已确认、192 项正文审批已完成，且当前人工决定为最新版本、decision=approved、review_status=approved、usable_for_training=true 并具备同报告同披露项 input_context 的人工确认样本；导出文件不包含数据库连接信息。",
  };

  console.log(`[TRAINING] 查询到 ${summary.queried_rows} 条可训练候选`);
  console.log(`[TRAINING] 可导出 ${summary.exported_rows} 条，跳过 ${summary.skipped_rows} 条`);
  if (dryRun) {
    console.log("[TRAINING] 模式：仅统计（使用 --out <文件> 才会写出 JSONL）");
  } else {
    const resolved = path.resolve(outputFile);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, samples.map(sample => JSON.stringify(sample)).join("\n") + (samples.length ? "\n" : ""), "utf8");
    fs.writeFileSync(`${resolved}.summary.json`, JSON.stringify(summary, null, 2) + "\n", "utf8");
    console.log(`[TRAINING] 已写出 ${resolved}`);
    console.log(`[TRAINING] 汇总文件 ${resolved}.summary.json`);
  }
} finally {
  await POOL.end();
}
}
