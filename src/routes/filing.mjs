import { Router } from "express";
import crypto from "node:crypto";
import POOL from "../db/pool.mjs";
import { authMiddleware } from "../middleware/auth.mjs";
import { generate } from "../service/model-service.mjs";
import { recordUsage } from "../service/accounting-service.mjs";

const router = Router();
router.use(authMiddleware);
const cleanText = (value, max = 12000) => String(value ?? "").trim().slice(0, max);

async function ensureDefaultReport(userId) {
  const existing = await POOL.query("SELECT id, name, company_name, status, created_at, updated_at FROM reports WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1", [userId]);
  if (existing.rows[0]) return existing.rows[0];
  const result = await POOL.query("INSERT INTO reports (id, user_id, name) VALUES ($1, $2, $3) RETURNING id, name, company_name, status, created_at, updated_at", [crypto.randomUUID(), userId, "2026 ESG 报告"]);
  return result.rows[0];
}

async function ownedReport(reportId, userId) {
  if (!reportId) return ensureDefaultReport(userId);
  const result = await POOL.query("SELECT id, name, company_name, status, created_at, updated_at FROM reports WHERE id = $1 AND user_id = $2", [reportId, userId]);
  if (!result.rows[0]) throw new Error("报告不存在或无访问权限");
  return result.rows[0];
}

router.get("/reports", async (req, res) => {
  try {
    await ensureDefaultReport(req.userId);
    const result = await POOL.query("SELECT id, name, company_name, status, created_at, updated_at FROM reports WHERE user_id = $1 ORDER BY updated_at DESC", [req.userId]);
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.patch("/reports/:reportId", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const name = cleanText(req.body.name || report.name, 200) || report.name;
    const companyName = cleanText(req.body.companyName ?? report.company_name, 200);
    const result = await POOL.query("UPDATE reports SET name = $1, company_name = $2, updated_at = NOW() WHERE id = $3 RETURNING id, name, company_name, status, created_at, updated_at", [name, companyName, report.id]);
    res.json({ ok: true, data: result.rows[0] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get("/", async (req, res) => {
  try {
    const report = await ownedReport(req.query.reportId, req.userId);
    const result = await POOL.query("SELECT id, item_id, page_index, l1, l2, item_title, guidance, content, review_status, updated_at FROM filing_data WHERE report_id = $1 ORDER BY page_index, id", [report.id]);
    res.json({ ok: true, report, data: result.rows });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/", async (req, res) => {
  const client = await POOL.connect();
  try {
    const { items, reportId } = req.body;
    if (!Array.isArray(items) || items.length > 250) throw new Error("items 必须为不超过 250 项的数组");
    const report = await ownedReport(reportId, req.userId);
    await client.query("BEGIN");
    for (const raw of items) {
      const item = { itemId: cleanText(raw.itemId, 64), pageIndex: Number(raw.pageIndex), l1: cleanText(raw.l1, 64), l2: cleanText(raw.l2, 64), itemTitle: cleanText(raw.itemTitle, 1000), guidance: cleanText(raw.guidance, 12000), content: cleanText(raw.content, 12000), reviewStatus: ["draft", "pending_review", "approved"].includes(raw.reviewStatus) ? raw.reviewStatus : "draft" };
      if (!item.itemId || !Number.isInteger(item.pageIndex) || !item.l1 || !item.l2 || !item.itemTitle) throw new Error("存在不完整的披露项数据");
      await client.query(`INSERT INTO filing_data (user_id, report_id, item_id, page_index, l1, l2, item_title, guidance, content, review_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (report_id, item_id) DO UPDATE SET page_index = EXCLUDED.page_index, l1 = EXCLUDED.l1, l2 = EXCLUDED.l2, item_title = EXCLUDED.item_title, guidance = EXCLUDED.guidance, content = EXCLUDED.content, review_status = EXCLUDED.review_status, updated_at = NOW()`, [req.userId, report.id, item.itemId, item.pageIndex, item.l1, item.l2, item.itemTitle, item.guidance, item.content, item.reviewStatus]);
    }
    await client.query("UPDATE reports SET updated_at = NOW() WHERE id = $1", [report.id]);
    await client.query("COMMIT");
    res.json({ ok: true, reportId: report.id });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally { client.release(); }
});

router.get("/:itemId/drafts", async (req, res) => {
  try {
    const report = await ownedReport(req.query.reportId, req.userId);
    const result = await POOL.query("SELECT id, content, source, status, created_at FROM draft_versions WHERE report_id = $1 AND item_id = $2 AND user_id = $3 ORDER BY created_at DESC LIMIT 20", [report.id, req.params.itemId, req.userId]);
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/generate", async (req, res) => {
  try {
    const { itemId, itemTitle, guidance, templates, reportId, instruction = "" } = req.body;
    if (!cleanText(itemId, 64) || !cleanText(itemTitle, 1000)) throw new Error("缺少 itemId 或 itemTitle");
    const report = await ownedReport(reportId, req.userId);
    const reference = Array.isArray(templates) ? templates.slice(0, 6).map(t => `参考(${cleanText(t.source, 80)}):\n${cleanText(t.text || t.note, 4000)}`).join("\n\n") : "";
    const result = await generate("draft", [{ role: "system", content: "你是专业 ESG 报告撰写助手。只基于用户提供的企业事实和参考资料撰写；没有事实依据时使用审慎、可核验的表述，绝不编造数字、认证、处罚、事故、金额或结论。输出可直接审阅的正文。" }, { role: "user", content: `披露项：${cleanText(itemTitle, 1000)}\n填报指引：${cleanText(guidance, 12000)}\n用户要求：${cleanText(instruction, 2000)}\n\n${reference}` }]);
    const id = crypto.randomUUID();
    await POOL.query("INSERT INTO draft_versions (id, report_id, item_id, user_id, content) VALUES ($1,$2,$3,$4,$5)", [id, report.id, cleanText(itemId, 64), req.userId, result.text]);
    await recordUsage(req.userId, "draft", result.usage);
    res.json({ ok: true, draft: { id, content: result.text, status: "pending_review" }, usage: result.usage });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post("/:itemId/drafts/:draftId/adopt", async (req, res) => {
  const client = await POOL.connect();
  try {
    const report = await ownedReport(req.body.reportId, req.userId);
    const draft = await client.query("SELECT id, content FROM draft_versions WHERE id = $1 AND report_id = $2 AND item_id = $3 AND user_id = $4", [req.params.draftId, report.id, req.params.itemId, req.userId]);
    if (!draft.rows[0]) throw new Error("草稿不存在或无访问权限");
    await client.query("BEGIN");
    const changed = await client.query("UPDATE filing_data SET content = $1, review_status = 'pending_review', updated_at = NOW() WHERE report_id = $2 AND item_id = $3 RETURNING item_id", [draft.rows[0].content, report.id, req.params.itemId]);
    if (!changed.rows[0]) throw new Error("请先保存当前披露项，再采纳草稿");
    await client.query("UPDATE draft_versions SET status = 'adopted' WHERE id = $1", [req.params.draftId]);
    await client.query("COMMIT");
    res.json({ ok: true, content: draft.rows[0].content, reviewStatus: "pending_review" });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally { client.release(); }
});

export { ensureDefaultReport, ownedReport };
export default router;
