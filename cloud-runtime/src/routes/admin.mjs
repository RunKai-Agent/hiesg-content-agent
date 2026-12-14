import { Router } from "express";
import { authMiddleware, adminMiddleware } from "../middleware/auth.mjs";
import { getUserStats, getUsageLogs, getProviderStats, getDailyCosts, getSystemStats } from "../service/accounting-service.mjs";
import { DISCLOSURE_ITEM_COUNT } from "../service/enterprise-report-variants.mjs";
import { buildStandardApplicabilitySuggestions } from "../service/standard-applicability.mjs";
import { getClauseCrosswalk, getTemplateItems } from "../templates/chengjian-template.mjs";
import POOL from "../db/pool.mjs";
import bcrypt from "bcryptjs";
import { loadQualityTestArchive, qualityTestItem, qualityTestSnapshot } from "../service/quality-test-review.mjs";
import { createManagedUser, deleteManagedUser, updateManagedUser, createStaffUser, deleteStaffUser, createClientAccount, deleteClientAccount, decryptClientPassword, resetClientPassword, updateClientAccount, convertLegacyClient } from "../service/auth-service.mjs";
import { createAnnouncement, deleteAnnouncement, getServiceQrConfig, listAnnouncements, notifyUser, saveServiceQrConfig, unlockClientAccount, updateAnnouncement } from "../service/commercial-service.mjs";

const router = Router();

const parsePositiveInteger = (value) => {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};
// Training and quality-review APIs are internal administrator functions.
router.use(authMiddleware);

const loadTrainingApprovalGate = async (client, row) => {
  const [scopeResult, filingResult, standardResult] = await Promise.all([
    client.query(
      `SELECT 1
         FROM report_scope_confirmations
        WHERE user_id = $1 AND report_family_id = $2 AND company_key = $3
          AND decision_status = 'confirmed'
          AND decided_by IS NOT NULL AND decided_at IS NOT NULL
          AND length(trim(decision_reason)) > 0
        LIMIT 1`,
      [row.report_user_id, row.report_family_id, row.company_key],
    ),
    client.query(
      `SELECT ARRAY_AGG(DISTINCT fd.item_id) AS item_ids,
              COUNT(DISTINCT fd.item_id)::INT AS item_count,
              COUNT(DISTINCT fd.item_id) FILTER (
                WHERE COALESCE(fd.review_status, 'draft') NOT IN ('approved', 'confirmed', 'published', 'reviewed', 'quality_approved', 'not_applicable')
              )::INT AS pending_count,
              COUNT(DISTINCT fd.item_id) FILTER (
                WHERE EXISTS (
                  SELECT 1
                    FROM feedback_pairs fp
                   WHERE fp.report_id = fd.report_id
                     AND fp.item_id = fd.item_id
                     AND fp.report_family_id = $3
                     AND fp.company_key = $2
                     AND fp.decision IN ('approved', 'rejected', 'not_applicable')
                     AND fp.created_at >= COALESCE(fd.updated_at, fp.created_at)
                     AND fp.id = (
                       SELECT latest.id
                         FROM feedback_pairs latest
                        WHERE latest.report_id = fd.report_id
                          AND latest.item_id = fd.item_id
                          AND latest.report_family_id = $3
                          AND latest.company_key = $2
                        ORDER BY latest.created_at DESC, latest.id DESC
                        LIMIT 1
                     )
                )
              )::INT AS human_decision_count
         FROM filing_data fd
        WHERE fd.report_id = $1`,
      [row.report_id, row.company_key, row.report_family_id],
    ),
    client.query(
      `SELECT item_id, standard_id, mapping_status, applicability_class, decision_status,
              decided_by, decided_at, decision_reason
         FROM report_standard_applicability
        WHERE user_id = $1 AND report_family_id = $2 AND company_key = $3
        ORDER BY item_id, standard_id, id`,
      [row.report_user_id, row.report_family_id, row.company_key],
    ),
  ]);
  const filing = filingResult.rows[0] || {};
  const templates = await getTemplateItems();
  const crosswalk = await getClauseCrosswalk();
  const expectedItemIds = new Set(templates.map(item => String(item.id)));
  const filingItemIds = new Set((filing.item_ids || []).map(itemId => String(itemId)));
  const standardRowsByItem = new Map();
  for (const standardRow of standardResult.rows) {
    const itemId = String(standardRow.item_id || "");
    const list = standardRowsByItem.get(itemId) || [];
    list.push(standardRow);
    standardRowsByItem.set(itemId, list);
  }
  let standardSetComplete = templates.length === DISCLOSURE_ITEM_COUNT;
  for (const template of templates) {
    const expected = new Set(buildStandardApplicabilitySuggestions({ templateItem: template, crosswalk }).standards.map(standard => String(standard.standard_id || "")));
    const actualRows = standardRowsByItem.get(String(template.id)) || [];
    const actual = new Set(actualRows.map(standard => String(standard.standard_id || "")));
    if (expected.size !== actual.size || [...expected].some(standardId => !actual.has(standardId))) { standardSetComplete = false; break; }
    if (actualRows.some(standard => !["mandatory", "conditional", "reference", "not_applicable"].includes(standard.applicability_class) || standard.decision_status !== "confirmed" || !standard.decided_by || !standard.decided_at || !String(standard.decision_reason || "").trim() || (standard.mapping_status === "missing_mapping" && standard.applicability_class !== "not_applicable"))) { standardSetComplete = false; break; }
  }
  const context = row.input_context && typeof row.input_context === "object" && !Array.isArray(row.input_context) ? row.input_context : null;
  const blockers = [];
  if (!row.report_id || !row.report_user_id || Number(row.report_user_id) !== Number(row.created_by) || row.report_status === "archived") blockers.push("报告归属或状态未通过校验");
  if (!row.profile_report_id) blockers.push("反馈样本未回链到当前报告族资料");
  if (!row.generation_run_id || !row.matched_generation_id) blockers.push("生成记录未回链到同一报告、披露项和创建人");
  if (row.validation_status !== "passed") blockers.push("生成校验尚未通过");
  if (row.publish_status !== "approved") blockers.push("生成发布状态尚未通过");
  if (!context?.retrieved_context || typeof context.retrieved_context !== "object" || Array.isArray(context.retrieved_context)) blockers.push("缺少检索内容快照");
  if (String(context?.report_id || "") !== String(row.report_id) || String(context?.item_id || "") !== String(row.item_id)) blockers.push("生成输入上下文与当前报告或披露项不一致");
  if (!scopeResult.rows[0]) blockers.push("企业范围与采用框架尚未留存人工确认凭证");
  if (Number(filing.item_count || 0) !== DISCLOSURE_ITEM_COUNT) blockers.push(`当前报告披露项未完整初始化（需 ${DISCLOSURE_ITEM_COUNT} 项）`);
  if (Number(filing.pending_count || 0) > 0) blockers.push(`当前报告还有 ${filing.pending_count} 项正文未完成最终审批`);
  if (Number(filing.human_decision_count || 0) !== Number(filing.item_count || 0)) blockers.push(`逐项人工决定未完整留存（已留存 ${filing.human_decision_count || 0}/${filing.item_count || 0} 项）`);
  if (filingItemIds.size !== expectedItemIds.size || [...expectedItemIds].some(itemId => !filingItemIds.has(itemId)) || [...filingItemIds].some(itemId => !expectedItemIds.has(itemId))) blockers.push("当前报告披露项与标准模板集合不完全一致");
  if (!standardSetComplete) blockers.push("逐项标准适用性未覆盖模板要求的完整标准集合，或缺少人工决定凭证");
  return { blockers };
};

const buildTrainingApprovalPreflight = async (client, row) => {
  const blockers = [];
  const addBlocker = (code, message, source, category = "sample") => blockers.push({ code, category, severity: "blocking", message, source });
  const context = row.input_context && typeof row.input_context === "object" && !Array.isArray(row.input_context) ? row.input_context : null;
  const generationLinked = Boolean(row.generation_run_id && row.matched_generation_id);
  if (row.review_status !== "pending") addBlocker("SAMPLE_NOT_PENDING", "该训练样本已经完成管理员复核，请刷新后再处理", "feedback_pairs.review_status");
  if (row.decision !== "approved") addBlocker("ORIGINAL_DECISION_NOT_APPROVED", "原始人工决定不是通过，不能进入训练集", "feedback_pairs.decision");
  if (!row.accepted_text?.trim()) addBlocker("ACCEPTED_TEXT_MISSING", "没有人工终稿，不能进入训练集", "feedback_pairs.accepted_text");
  if (!generationLinked) addBlocker("GENERATION_LINK_MISSING", "生成记录未回链到同一报告、披露项和创建人", "generation_runs.report_id/item_id/created_by");
  if (row.validation_status !== "passed") addBlocker("GENERATION_VALIDATION_NOT_PASSED", "生成校验尚未通过", "generation_runs.validation_status");
  if (row.publish_status !== "approved") addBlocker("GENERATION_PUBLISH_NOT_APPROVED", "生成发布状态尚未通过", "generation_runs.publish_status");
  if (!context?.retrieved_context || typeof context.retrieved_context !== "object" || Array.isArray(context.retrieved_context)) addBlocker("RETRIEVED_CONTEXT_MISSING", "缺少检索内容快照", "generation_runs.input_context.retrieved_context");
  if (String(context?.report_id || "") !== String(row.report_id) || String(context?.item_id || "") !== String(row.item_id)) addBlocker("INPUT_CONTEXT_SCOPE_MISMATCH", "生成输入上下文与当前报告或披露项不一致", "generation_runs.input_context.report_id/item_id");
  const gate = await loadTrainingApprovalGate(client, row);
  gate.blockers.forEach((message, index) => addBlocker(`REPORT_TRAINING_GATE_${index + 1}`, message, "training_approval_gate", "report"));
  const checks = [
    { id: "sample_pending", label: "样本仍处于待复核状态", passed: row.review_status === "pending", detail: row.review_status || "—" },
    { id: "original_decision", label: "原始人工决定为通过", passed: row.decision === "approved", detail: row.decision || "—" },
    { id: "accepted_text", label: "人工终稿已留存", passed: Boolean(row.accepted_text?.trim()), detail: row.accepted_text?.trim() ? "已留存" : "缺少" },
    { id: "generation_link", label: "生成记录与本报告披露项一致", passed: generationLinked, detail: generationLinked ? "已回链" : "未回链" },
    { id: "generation_validation", label: "生成校验与发布状态通过", passed: row.validation_status === "passed" && row.publish_status === "approved", detail: `${row.validation_status || "—"} / ${row.publish_status || "—"}` },
    { id: "retrieved_context", label: "检索内容快照与当前披露项一致", passed: Boolean(context?.retrieved_context) && String(context?.report_id || "") === String(row.report_id) && String(context?.item_id || "") === String(row.item_id), detail: context?.retrieved_context ? "已留存" : "缺少" },
    { id: "report_gate", label: "当前报告范围、正文和标准适用性通过", passed: gate.blockers.length === 0, detail: gate.blockers.length ? `${gate.blockers.length} 项阻断` : "已通过" },
  ];
  const ready = blockers.length === 0;
  return {
    schema_version: "training-approval-preflight-v1",
    feedback_id: row.id,
    status: ready ? "ready" : "blocked",
    ready,
    approval_allowed: ready,
    scope: { report_id: row.report_id, report_family_id: row.report_family_id, company_key: row.company_key, style_code: row.style_code, item_id: row.item_id },
    sample: { review_status: row.review_status, decision: row.decision, accepted_text_present: Boolean(row.accepted_text?.trim()) },
    checks,
    blockers,
    next_action: ready ? null : "complete_prerequisites",
    evaluated_at: new Date().toISOString(),
    note: "只读预检，不会改变审批状态；最终通过时仍由管理员审批接口重新校验。",
  };
};

// 训练样本必须经过管理员复核后才会进入导出集；默认只列出尚未复核的反馈对。
router.get("/training/feedback", adminMiddleware, async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit || "50", 10) || 50, 1), 200);
    const result = await POOL.query(
      `SELECT fp.id, fp.report_id, fp.report_family_id, fp.company_key, fp.style_code, fp.item_id,
              fp.draft_text, fp.accepted_text, fp.decision, fp.preference_label, fp.edit_reason, fp.source_notes,
              fp.usable_for_training, fp.review_status, fp.review_note, fp.quality_score,
              fp.created_at, gr.validation_status, gr.publish_status, gr.model_snapshot
         FROM feedback_pairs fp
         LEFT JOIN generation_runs gr ON gr.id = fp.generation_run_id
        WHERE fp.review_status = 'pending'
        ORDER BY fp.created_at ASC
        LIMIT $1`,
      [limit],
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get("/training/feedback/:feedbackId/preflight", adminMiddleware, async (req, res) => {
  const client = await POOL.connect();
  try {
    const current = await client.query(
      `SELECT fp.id, fp.accepted_text, fp.generation_run_id, fp.report_id, fp.report_family_id, fp.company_key, fp.style_code, fp.item_id, fp.created_by,
              fp.decision, fp.review_status,
              gr.id AS matched_generation_id, gr.validation_status, gr.publish_status, gr.input_context,
              r.user_id AS report_user_id, r.status AS report_status, rvp.report_id AS profile_report_id
         FROM feedback_pairs fp
         LEFT JOIN generation_runs gr
           ON gr.id = fp.generation_run_id
          AND gr.report_id = fp.report_id
          AND gr.item_id = fp.item_id
          AND gr.created_by = fp.created_by
         LEFT JOIN reports r ON r.id = fp.report_id
         LEFT JOIN report_variant_profiles rvp
           ON rvp.report_id = fp.report_id
          AND rvp.user_id = r.user_id
          AND rvp.report_family_id = fp.report_family_id
          AND rvp.company_key = fp.company_key
        WHERE fp.id = $1`,
      [req.params.feedbackId],
    );
    const row = current.rows[0];
    if (!row) return res.status(404).json({ ok: false, code: "TRAINING_FEEDBACK_NOT_FOUND", error: "反馈样本不存在" });
    const data = await buildTrainingApprovalPreflight(client, row);
    res.json({ ok: true, data });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  } finally {
    client.release();
  }
});

router.post("/training/feedback/:feedbackId/review", adminMiddleware, async (req, res) => {
  const client = await POOL.connect();
  try {
    const reviewStatus = String(req.body.reviewStatus || "").trim();
    const reviewNote = String(req.body.reviewNote || "").trim().slice(0, 2000);
    const qualityScore = Number.parseInt(req.body.qualityScore, 10);
    if (!["approved", "rejected"].includes(reviewStatus)) throw new Error("reviewStatus 必须为 approved 或 rejected");
    if (!reviewNote) throw new Error("请填写质量复核说明");
    if (!Number.isInteger(qualityScore) || qualityScore < 1 || qualityScore > 5) throw new Error("qualityScore 必须为 1 至 5");
    await client.query("BEGIN");
    const current = await client.query(
      `SELECT fp.id, fp.accepted_text, fp.generation_run_id, fp.report_id, fp.report_family_id, fp.company_key, fp.item_id, fp.created_by,
              fp.decision, fp.review_status,
              gr.id AS matched_generation_id, gr.validation_status, gr.publish_status, gr.input_context,
              r.user_id AS report_user_id, r.status AS report_status, rvp.report_id AS profile_report_id
         FROM feedback_pairs fp
         LEFT JOIN generation_runs gr
           ON gr.id = fp.generation_run_id
          AND gr.report_id = fp.report_id
          AND gr.item_id = fp.item_id
          AND gr.created_by = fp.created_by
         LEFT JOIN reports r ON r.id = fp.report_id
         LEFT JOIN report_variant_profiles rvp
           ON rvp.report_id = fp.report_id
          AND rvp.user_id = r.user_id
          AND rvp.report_family_id = fp.report_family_id
          AND rvp.company_key = fp.company_key
        WHERE fp.id = $1
        FOR UPDATE OF fp`,
      [req.params.feedbackId],
    );
    const row = current.rows[0];
    if (!row) throw new Error("反馈样本不存在");
    if (row.review_status !== "pending") throw new Error("该训练样本已经完成管理员复核，不能重复处理");
    if (reviewStatus === "approved") {
      const preflight = await buildTrainingApprovalPreflight(client, row);
      if (!preflight.approval_allowed) throw new Error(`训练样本暂不能通过：${preflight.blockers.map(blocker => blocker.message).join("；")}`);
    }
    const updated = await client.query(
      `UPDATE feedback_pairs
          SET review_status = $1,
              review_note = $2,
              quality_score = $3,
              reviewed_by = $4,
              reviewed_at = NOW(),
              usable_for_training = ($1 = 'approved')
        WHERE id = $5 AND review_status = 'pending'
      RETURNING id, review_status, quality_score, usable_for_training, reviewed_at`,
      [reviewStatus, reviewNote, qualityScore, req.userId, req.params.feedbackId],
    );
    if (!updated.rows[0]) throw new Error("该训练样本已被其他管理员处理，请刷新后重试");
    await client.query("COMMIT");
    res.json({ ok: true, data: updated.rows[0] });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally {
    client.release();
  }
});

router.get("/training-samples", adminMiddleware, async (req, res) => {
  try {
    const batchId = String(req.query.batch || "mainline-20260904").trim().slice(0, 120);
    const companyKey = String(req.query.company || "").trim().slice(0, 160);
    const reviewStatus = String(req.query.status || "").trim().slice(0, 24);
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit || "600", 10) || 600, 1), 600);
    const offset = Math.max(Number.parseInt(req.query.offset || "0", 10) || 0, 0);
    const [summaryResult, samplesResult] = await Promise.all([
      POOL.query(
        `SELECT company_key, review_status, COUNT(*)::INT AS count
           FROM training_sample_library
          WHERE batch_id = $1
          GROUP BY company_key, review_status
          ORDER BY company_key, review_status`,
        [batchId],
      ),
      POOL.query(
        `SELECT id, batch_id, company_key, company_name, industry, case_name, item_id, item_title,
                item_markdown, source_path, source_sha256, review_status, review_note, reviewed_by, reviewed_at
           FROM training_sample_library
          WHERE batch_id = $1
            AND ($2 = '' OR company_key = $2)
            AND ($3 = '' OR review_status = $3)
          ORDER BY company_key, item_id
          LIMIT $4 OFFSET $5`,
        [batchId, companyKey, reviewStatus, limit, offset],
      ),
    ]);
    const summary = summaryResult.rows.reduce((result, row) => {
      const company = result[row.company_key] || {};
      company[row.review_status] = Number(row.count || 0);
      company.total = Object.entries(company).filter(([key]) => key !== "total").reduce((sum, [, value]) => sum + Number(value || 0), 0);
      result[row.company_key] = company;
      return result;
    }, {});
    res.json({ ok: true, data: { batchId, filters: { companyKey, reviewStatus, limit, offset }, summary, samples: samplesResult.rows, nextOffset: samplesResult.rows.length === limit ? offset + limit : null } });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post("/training-samples/:sampleId/review", adminMiddleware, async (req, res) => {
  const sampleId = parsePositiveInteger(req.params.sampleId);
  if (sampleId === null) return res.status(400).json({ ok: false, error: "sampleId 必须为正整数" });
  const reviewedBy = req.userId;
  const client = await POOL.connect();
  try {
    const reviewStatus = String(req.body.reviewStatus || "").trim();
    const reviewNote = String(req.body.reviewNote || "").trim().slice(0, 2000);
    if (!["approved", "rejected"].includes(reviewStatus)) throw new Error("reviewStatus 必须为 approved 或 rejected");
    if (reviewStatus === "rejected" && !reviewNote) throw new Error("拒绝时必须填写理由");
    await client.query("BEGIN");
    const current = await client.query(
      `SELECT id, batch_id, company_key, item_id, item_markdown, source_sha256, review_status
         FROM training_sample_library
        WHERE id = $1
        FOR UPDATE`,
      [sampleId],
    );
    const row = current.rows[0];
    if (!row) throw new Error("训练样稿不存在");
    if (row.review_status !== "pending_review") {
      const error = new Error("该训练样稿已经完成审批，不能重复处理");
      error.statusCode = 409;
      throw error;
    }
    if (!String(row.item_markdown || "").trim()) throw new Error("训练样稿正文为空，不能完成审批");
    const note = (reviewNote || "人工确认正文、统计表和逐项依据已完成核对").slice(0, 2000);
    const updated = await client.query(
      `UPDATE training_sample_library
          SET review_status = $1,
              review_note = $2,
              reviewed_by = $3,
              reviewed_at = NOW(),
              updated_at = NOW()
        WHERE id = $4 AND review_status = 'pending_review'
      RETURNING id, batch_id, company_key, item_id, review_status, review_note, reviewed_by, reviewed_at`,
      [reviewStatus, note, reviewedBy, row.id],
    );
    if (!updated.rows[0]) {
      const error = new Error("该训练样稿已被其他管理员处理，请刷新后重试");
      error.statusCode = 409;
      throw error;
    }
    await client.query(
      `INSERT INTO training_sample_review_events
        (sample_id, batch_id, company_key, item_id, from_status, to_status, review_note, item_markdown, source_sha256, reviewed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [row.id, row.batch_id, row.company_key, row.item_id, row.review_status, reviewStatus, note, row.item_markdown, row.source_sha256, reviewedBy],
    );
    await client.query("COMMIT");
    res.json({ ok: true, data: updated.rows[0] });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(e.statusCode || 400).json({ ok: false, error: e.message });
  } finally {
    client.release();
  }
});

router.get("/quality-test", adminMiddleware, async (req, res) => {
  try {
    const archive = await loadQualityTestArchive();
    const reviewsResult = await POOL.query(
      `SELECT item_id, review_status, review_note, usable_for_training, reviewed_by, reviewed_at, updated_at
         FROM quality_test_reviews
        WHERE report_id = $1 AND source_sha256 = $2
        ORDER BY item_id`,
      [archive.payload.reportId, archive.payload.sourceSha256],
    );
    const reviewByItem = new Map(reviewsResult.rows.map(row => [String(row.item_id), row]));
    const items = archive.items.map(item => ({
      ...item,
      review_status: reviewByItem.get(String(item.id))?.review_status || "pending_review",
      review_note: reviewByItem.get(String(item.id))?.review_note || "",
      usable_for_training: Boolean(reviewByItem.get(String(item.id))?.usable_for_training),
      reviewed_at: reviewByItem.get(String(item.id))?.reviewed_at || null,
    }));
    const summary = items.reduce((result, item) => {
      result.total += 1;
      result[item.review_status] = (result[item.review_status] || 0) + 1;
      if (item.quality?.status !== "passed") result.quality_attention += 1;
      return result;
    }, { total: 0, pending_review: 0, approved: 0, rejected: 0, not_applicable: 0, quality_attention: 0 });
    res.json({ ok: true, data: {
      archive: {
        reportId: archive.payload.reportId,
        sourceId: archive.payload.sourceId,
        sourceFile: archive.payload.sourceFile,
        sourceSha256: archive.payload.sourceSha256,
        company: archive.payload.company,
        industry: archive.payload.industry,
        testedAt: archive.payload.testedAt,
        elapsedMs: archive.payload.elapsedMs,
        model: archive.payload.runtime?.data?.draftConfigurationSource || archive.payload.results[0]?.model || "—",
      },
      summary,
      items,
      standards: archive.standards,
    } });
  } catch (error) {
    console.error("[QUALITY_TEST_REVIEW] 读取质量测试留档失败:", error.message);
    res.status(503).json({ ok: false, error: "质量测试留档暂不可用" });
  }
});

router.post("/quality-test/:itemId/review", adminMiddleware, async (req, res) => {
  const reviewedBy = req.userId;
  const reviewStatus = String(req.body.reviewStatus || "").trim();
  const reviewNote = String(req.body.reviewNote || "").trim().slice(0, 2000);
  if (!["approved", "rejected", "not_applicable"].includes(reviewStatus)) return res.status(400).json({ ok: false, error: "审批状态不正确" });
  if ((reviewStatus === "rejected" || reviewStatus === "not_applicable") && !reviewNote) return res.status(400).json({ ok: false, error: "拒绝或标记不适用时必须填写理由" });
  const client = await POOL.connect();
  try {
    const archive = await loadQualityTestArchive();
    const item = qualityTestItem(archive.items, req.params.itemId);
    if (!item) return res.status(404).json({ ok: false, error: "质量测试披露项不存在" });
    const snapshot = qualityTestSnapshot({ ...archive, item });
    await client.query("BEGIN");
    const current = await client.query(
      `SELECT review_status
         FROM quality_test_reviews
        WHERE report_id = $1 AND source_sha256 = $2 AND item_id = $3
        FOR UPDATE`,
      [archive.payload.reportId, archive.payload.sourceSha256, item.id],
    );
    const currentStatus = current.rows[0]?.review_status || "pending_review";
    if (currentStatus !== "pending_review") {
      const error = new Error("该披露项已完成审批，请先撤回后再处理");
      error.statusCode = 409;
      throw error;
    }
    const note = (reviewNote || "人工查看正文、质检提醒和标准提示后确认").slice(0, 2000);
    const updated = await client.query(
      `INSERT INTO quality_test_reviews
        (report_id, source_sha256, item_id, item_title, review_status, review_note, usable_for_training, snapshot, reviewed_by, reviewed_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,NOW(),NOW())
       ON CONFLICT (report_id, source_sha256, item_id)
       DO UPDATE SET item_title = EXCLUDED.item_title,
                     review_status = EXCLUDED.review_status,
                     review_note = EXCLUDED.review_note,
                     usable_for_training = EXCLUDED.usable_for_training,
                     snapshot = EXCLUDED.snapshot,
                     reviewed_by = EXCLUDED.reviewed_by,
                     reviewed_at = EXCLUDED.reviewed_at,
                     updated_at = EXCLUDED.updated_at
       RETURNING item_id, review_status, review_note, usable_for_training, reviewed_at`,
      [archive.payload.reportId, archive.payload.sourceSha256, item.id, item.title, reviewStatus, note, reviewStatus === "approved", JSON.stringify(snapshot), reviewedBy],
    );
    await client.query(
      `INSERT INTO quality_test_review_events
        (report_id, source_sha256, item_id, from_status, to_status, review_note, snapshot, reviewed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
      [archive.payload.reportId, archive.payload.sourceSha256, item.id, currentStatus, reviewStatus, note, JSON.stringify(snapshot), reviewedBy],
    );
    await client.query("COMMIT");
    res.json({ ok: true, data: updated.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(error.statusCode || 400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

router.post("/quality-test/:itemId/retract", adminMiddleware, async (req, res) => {
  const reviewedBy = req.userId;
  const note = String(req.body.reviewNote || "撤回审批，重新查看该披露项").trim().slice(0, 2000);
  const client = await POOL.connect();
  try {
    const archive = await loadQualityTestArchive();
    const item = qualityTestItem(archive.items, req.params.itemId);
    if (!item) return res.status(404).json({ ok: false, error: "质量测试披露项不存在" });
    const snapshot = qualityTestSnapshot({ ...archive, item });
    await client.query("BEGIN");
    const current = await client.query(
      `SELECT review_status, snapshot
         FROM quality_test_reviews
        WHERE report_id = $1 AND source_sha256 = $2 AND item_id = $3
        FOR UPDATE`,
      [archive.payload.reportId, archive.payload.sourceSha256, item.id],
    );
    const currentStatus = current.rows[0]?.review_status || "pending_review";
    if (currentStatus === "pending_review") {
      const error = new Error("该披露项当前就是待审批状态");
      error.statusCode = 409;
      throw error;
    }
    const updated = await client.query(
      `UPDATE quality_test_reviews
          SET review_status = 'pending_review', review_note = $4, usable_for_training = FALSE, reviewed_by = $5, reviewed_at = NULL, snapshot = $6::jsonb, updated_at = NOW()
        WHERE report_id = $1 AND source_sha256 = $2 AND item_id = $3
      RETURNING item_id, review_status, review_note, usable_for_training, reviewed_at`,
      [archive.payload.reportId, archive.payload.sourceSha256, item.id, note, reviewedBy, JSON.stringify(snapshot)],
    );
    await client.query(
      `INSERT INTO quality_test_review_events
        (report_id, source_sha256, item_id, from_status, to_status, review_note, snapshot, reviewed_by)
       VALUES ($1,$2,$3,$4,'pending_review',$5,$6::jsonb,$7)`,
      [archive.payload.reportId, archive.payload.sourceSha256, item.id, currentStatus, note, JSON.stringify(snapshot), reviewedBy],
    );
    await client.query("COMMIT");
    res.json({ ok: true, data: updated.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(error.statusCode || 400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

router.get("/stats", adminMiddleware, async (req, res) => {
  try {
    const stats = await getSystemStats();
    stats.costCurrency = process.env.ESG_BILLING_CURRENCY || "部署计价单位";
    res.json({ ok: true, data: stats });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get("/usage", adminMiddleware, async (req, res) => {
  try {
    const { userId, offset, limit } = req.query;
    const offsetNum = parseInt(offset || "0");
    const limitNum = parseInt(limit || "50");
    let stats = [];
    if (userId) {
      stats = await getUsageLogs(parseInt(userId), offsetNum, limitNum);
    } else {
      const result = await POOL.query(
        `SELECT u.id as user_id, u.username,
          COUNT(ul.id)::INT as requests,
          SUM(ul.input_tokens)::INT as input_tokens,
          SUM(ul.output_tokens)::INT as output_tokens,
          SUM(ul.cost)::DECIMAL(10,4) as total_cost
        FROM users u
        LEFT JOIN usage_logs ul ON u.id = ul.user_id
        GROUP BY u.id, u.username
        ORDER BY total_cost DESC NULLS LAST
        LIMIT $1 OFFSET $2`,
        [limitNum, offsetNum]
      );
      stats = result.rows;
    }
    res.json({ ok: true, data: stats });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get("/providers", adminMiddleware, async (req, res) => {
  try {
    const stats = await getProviderStats();
    res.json({ ok: true, data: stats });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get("/daily", adminMiddleware, async (req, res) => {
  try {
    const { days } = req.query;
    const data = await getDailyCosts(parseInt(days || "30"));
    res.json({ ok: true, data });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get("/users", adminMiddleware, async (req, res) => {
  try {
    const result = await POOL.query(
      `SELECT u.id, u.username, u.role, u.account_status, u.token_budget, u.billing_enabled, u.billing_limit, u.order_label, u.created_at, u.last_login_at,
        (SELECT SUM(cost)::DECIMAL(10,4) FROM usage_logs WHERE user_id = u.id) as total_cost,
        (SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::BIGINT FROM usage_logs WHERE user_id = u.id) as used_tokens,
        (SELECT COUNT(*)::INT FROM usage_logs WHERE user_id = u.id) as total_requests,
        (SELECT COUNT(*)::INT FROM reports WHERE user_id = u.id AND status <> 'archived') as report_count
       FROM users u ORDER BY u.created_at DESC LIMIT 100`
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post("/users", adminMiddleware, async (req, res) => {
  try {
    const user = await createManagedUser({
      username: String(req.body?.username || "").trim(),
      password: String(req.body?.password || ""),
      tokenBudget: req.body?.tokenBudget,
      billingLimit: req.body?.billingLimit,
      orderLabel: req.body?.orderLabel,
    });
    res.status(201).json({ ok: true, data: user });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

router.patch("/users/:userId", adminMiddleware, async (req, res) => {
  try {
    const userId = Number.parseInt(req.params.userId, 10);
    if (!Number.isInteger(userId) || userId < 1) throw new Error("用户编号无效");
    const user = await updateManagedUser(userId, {
      accountStatus: req.body?.accountStatus,
      tokenBudget: req.body?.tokenBudget,
      billingLimit: req.body?.billingLimit,
      billingEnabled: req.body?.billingEnabled,
      orderLabel: req.body?.orderLabel,
    });
    res.json({ ok: true, data: user });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

router.delete("/users/:userId", adminMiddleware, async (req, res) => {
  try {
    const userId = Number.parseInt(req.params.userId, 10);
    if (!Number.isInteger(userId) || userId < 1) throw new Error("用户编号无效");
    const user = await deleteManagedUser(userId);
    res.json({ ok: true, data: user });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

router.get("/team", adminMiddleware, async (_req, res) => {
  try {
    const [staff, clients, legacy] = await Promise.all([
      POOL.query(`SELECT s.id, s.username, s.account_status, s.last_login_at,
                          COUNT(c.id)::INT AS client_count
                     FROM users s LEFT JOIN users c ON c.manager_user_id = s.id AND c.role = 'client'
                    WHERE s.role = 'staff' GROUP BY s.id ORDER BY s.username`),
      POOL.query(`SELECT c.id, c.username, c.order_label, c.company_name, c.account_status, c.manager_user_id,
                          c.export_unlocked, c.unlocked_at, c.trial_generate_used, c.client_password_enc,
                          c.token_budget, c.billing_limit, c.billing_enabled,
                          COALESCE(usage.used_tokens, 0)::BIGINT AS used_tokens,
                          COALESCE(usage.total_cost, 0)::DECIMAL(12,4) AS total_cost,
                          COALESCE(reports.report_count, 0)::INT AS report_count
                     FROM users c
                     LEFT JOIN (SELECT user_id, SUM(input_tokens + output_tokens) AS used_tokens, SUM(cost) AS total_cost
                                  FROM usage_logs GROUP BY user_id) usage ON usage.user_id = c.id
                     LEFT JOIN (SELECT user_id, COUNT(*) AS report_count FROM reports WHERE status <> 'archived' GROUP BY user_id) reports ON reports.user_id = c.id
                    WHERE c.role = 'client' ORDER BY c.created_at DESC, c.username`),
      POOL.query(`SELECT u.id, u.username, u.order_label, u.account_status,
                          COUNT(r.id) FILTER (WHERE r.status <> 'archived')::INT AS report_count
                     FROM users u LEFT JOIN reports r ON r.user_id = u.id
                    WHERE u.role = 'employee' GROUP BY u.id ORDER BY u.username`),
    ]);
    const sanitizedClients = clients.rows.map(({ client_password_enc, ...row }) => ({
      ...row,
      client_password: decryptClientPassword(client_password_enc),
    }));
    res.json({ ok: true, data: { staff: staff.rows, clients: sanitizedClients, legacy: legacy.rows } });
  } catch (error) {
    res.status(500).json({ ok: false, error: `团队账号暂时无法读取：${error.message}` });
  }
});

router.post("/team/staff", adminMiddleware, async (req, res) => {
  try {
    const user = await createStaffUser({ username: req.body?.username, password: req.body?.password, displayName: req.body?.displayName });
    res.status(201).json({ ok: true, data: user });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.patch("/team/staff/:staffId", adminMiddleware, async (req, res) => {
  const staffId = Number(req.params.staffId);
  const status = String(req.body?.accountStatus || "");
  if (!Number.isInteger(staffId) || staffId < 1 || !["active", "revoked"].includes(status)) return res.status(400).json({ ok: false, error: "员工编号或状态无效" });
  try {
    const result = await POOL.query("UPDATE users SET account_status = $2 WHERE id = $1 AND role = 'staff' RETURNING id, username, role, account_status", [staffId, status]);
    if (!result.rows[0]) return res.status(404).json({ ok: false, error: "员工账号不存在" });
    res.json({ ok: true, data: result.rows[0] });
  } catch { res.status(500).json({ ok: false, error: "员工状态更新失败" }); }
});

router.delete("/team/staff/:staffId", adminMiddleware, async (req, res) => {
  try {
    const deleted = await deleteStaffUser(req.params.staffId);
    res.json({ ok: true, data: deleted });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "删除员工失败" });
  }
});

router.post("/team/clients", adminMiddleware, async (req, res) => {
  try {
    const client = await createClientAccount({ ...(req.body || {}), allowSharedContact: req.body?.allowSharedContact !== false });
    res.status(201).json({ ok: true, data: client });
  } catch (error) { res.status(error.statusCode || 400).json({ ok: false, error: error.message }); }
});

router.delete("/team/clients/:clientId", adminMiddleware, async (req, res) => {
  try {
    const deleted = await deleteClientAccount(req.params.clientId, {
      actorRole: "owner",
      forceUnlocked: Boolean(req.body?.force || req.query?.force === "1"),
    });
    res.json({ ok: true, data: deleted });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "删除客户失败" });
  }
});

router.post("/team/clients/:clientId/login", adminMiddleware, async (req, res) => {
  try {
    const updated = await resetClientPassword(req.params.clientId, req.body?.password);
    res.json({ ok: true, data: { id: updated.id, login_enabled: true, initial_password: updated.initial_password } });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "客户登录设置失败" });
  }
});

router.patch("/team/clients/:clientId", adminMiddleware, async (req, res) => {
  try {
    const client = await updateClientAccount(req.params.clientId, req.body || {});
    res.json({ ok: true, data: client });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.post("/team/clients/:clientId/unlock", adminMiddleware, async (req, res) => {
  try {
    const unlocked = req.body?.unlocked === undefined ? true : Boolean(req.body.unlocked);
    const client = await unlockClientAccount(req.params.clientId, req.userId, { unlocked });
    res.json({ ok: true, data: client });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.get("/announcements", adminMiddleware, async (_req, res) => {
  try { res.json({ ok: true, data: await listAnnouncements({ includeDrafts: true }) }); }
  catch (error) { res.status(500).json({ ok: false, error: error.message || "公告列表读取失败" }); }
});

router.post("/announcements", adminMiddleware, async (req, res) => {
  try {
    const created = await createAnnouncement({ ...(req.body || {}), createdBy: req.userId });
    res.status(201).json({ ok: true, data: created });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.patch("/announcements/:id", adminMiddleware, async (req, res) => {
  try {
    const updated = await updateAnnouncement(req.params.id, req.body || {});
    res.json({ ok: true, data: updated });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.delete("/announcements/:id", adminMiddleware, async (req, res) => {
  try {
    const deleted = await deleteAnnouncement(req.params.id);
    res.json({ ok: true, data: deleted });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.post("/notifications/broadcast", adminMiddleware, async (req, res) => {
  try {
    const title = String(req.body?.title || "").trim();
    const body = String(req.body?.body || "").trim();
    const targetRole = String(req.body?.targetRole || "all").trim();
    if (!title) return res.status(400).json({ ok: false, error: "通知标题不能为空" });
    const where = targetRole === "client" ? "role = 'client'" : targetRole === "staff" ? "role IN ('staff', 'owner')" : "role IN ('client', 'staff', 'owner')";
    const users = await POOL.query(`SELECT id FROM users WHERE account_status = 'active' AND ${where}`);
    for (const row of users.rows) {
      await notifyUser(row.id, { category: "announcement", title, body, meta: { fromAdmin: req.userId } });
    }
    res.status(201).json({ ok: true, data: { sent: users.rows.length } });
  } catch (error) { res.status(500).json({ ok: false, error: error.message || "发送通知失败" }); }
});

router.get("/settings/service-qr", adminMiddleware, async (_req, res) => {
  try { res.json({ ok: true, data: await getServiceQrConfig() }); }
  catch (error) { res.status(500).json({ ok: false, error: error.message || "客服二维码读取失败" }); }
});

router.put("/settings/service-qr", adminMiddleware, async (req, res) => {
  try {
    const saved = await saveServiceQrConfig({ qrData: req.body?.qrData, note: req.body?.note, updatedBy: req.userId });
    res.json({ ok: true, data: saved });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.post("/team/legacy/:userId/convert", adminMiddleware, async (req, res) => {
  try {
    const client = await convertLegacyClient(req.params.userId, req.body?.managerUserId);
    res.json({ ok: true, data: client });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

export default router;
