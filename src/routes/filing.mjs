import { Router } from "express";
import crypto from "node:crypto";
import POOL from "../db/pool.mjs";
import { authMiddleware } from "../middleware/auth.mjs";
import { generate } from "../service/model-service.mjs";
import { recordUsage } from "../service/accounting-service.mjs";

const router = Router();
router.use(authMiddleware);

const TEMPLATE_ID = "chengjian-esg-general";
const TEMPLATE_VERSION = "v0.1";
const cleanText = (value, max = 12000) => String(value ?? "").trim().slice(0, max);
const cleanInputs = (rows) => Array.isArray(rows) ? rows.slice(0, 8).map((row, index) => ({
  key: cleanText(row.key || row.questionKey || `q-${index + 1}`, 100),
  label: cleanText(row.label || row.questionLabel, 500),
  answer: cleanText(row.answer, 4000),
})).filter(row => row.label) : [];
const cleanTable = (rows) => Array.isArray(rows) ? rows.slice(0, 80).map(row => ({
  metric: cleanText(row.metric, 300),
  value: cleanText(row.value, 300),
  unit: cleanText(row.unit, 100),
})).filter(row => row.metric || row.value || row.unit) : [];

async function ensureDefaultReport(userId) {
  const existing = await POOL.query(
    "SELECT id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at FROM reports WHERE user_id = $1 AND status <> 'archived' ORDER BY created_at ASC LIMIT 1",
    [userId]
  );
  if (existing.rows[0]) return existing.rows[0];
  const result = await POOL.query(
    "INSERT INTO reports (id, user_id, name, template_id, template_version) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at",
    [crypto.randomUUID(), userId, "2026 ESG 报告", TEMPLATE_ID, TEMPLATE_VERSION]
  );
  return result.rows[0];
}

async function ownedReport(reportId, userId) {
  if (!reportId) return ensureDefaultReport(userId);
  const result = await POOL.query(
    "SELECT id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at FROM reports WHERE id = $1 AND user_id = $2 AND status <> 'archived'",
    [reportId, userId]
  );
  if (!result.rows[0]) throw new Error("报告不存在或无访问权限");
  return result.rows[0];
}

async function ensureFilingItem(report, userId, raw) {
  const item = {
    itemId: cleanText(raw.itemId, 64),
    pageIndex: Number(raw.pageIndex),
    l1: cleanText(raw.l1, 64),
    l2: cleanText(raw.l2, 64),
    itemTitle: cleanText(raw.itemTitle, 1000),
    guidance: cleanText(raw.guidance, 12000),
  };
  if (!item.itemId || !Number.isInteger(item.pageIndex) || !item.l1 || !item.l2 || !item.itemTitle) throw new Error("当前披露项信息不完整");
  await POOL.query(
    `INSERT INTO filing_data (user_id, report_id, item_id, page_index, l1, l2, item_title, guidance, content, review_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'','draft')
     ON CONFLICT (report_id, item_id) DO NOTHING`,
    [userId, report.id, item.itemId, item.pageIndex, item.l1, item.l2, item.itemTitle, item.guidance]
  );
  return item;
}

function mockDraft(itemTitle, inputs, tableRows) {
  const facts = inputs.filter(row => row.answer).map(row => `${row.label}：${row.answer}`);
  const tableFacts = tableRows.filter(row => row.metric || row.value).map(row => `${row.metric} ${row.value} ${row.unit}`.trim());
  const evidence = [...facts, ...tableFacts];
  if (!evidence.length) return `【待补充】请先补充与“${itemTitle}”直接相关的企业事实、数据或制度信息。系统不会在缺少事实依据时编造内容。`;
  return `本报告期内，企业围绕“${itemTitle}”开展相关工作。\n\n${evidence.map(text => `- ${text}`).join("\n")}\n\n以上内容依据填报人员录入的信息形成，建议结合原始资料进一步核验和完善。`;
}

router.get("/reports", async (req, res) => {
  try {
    await ensureDefaultReport(req.userId);
    const result = await POOL.query(
      `SELECT r.id, r.name, r.company_name, r.report_year, r.report_period, r.template_id, r.template_version, r.status, r.created_at, r.updated_at,
        (SELECT COUNT(*)::INT FROM filing_data f WHERE f.report_id = r.id AND length(trim(f.content)) > 0) AS filled_items
       FROM reports r WHERE r.user_id = $1 AND r.status <> 'archived' ORDER BY r.updated_at DESC`,
      [req.userId]
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post("/reports", async (req, res) => {
  try {
    const name = cleanText(req.body.name, 200) || "未命名 ESG 报告";
    const companyName = cleanText(req.body.companyName, 200);
    const reportYear = cleanText(req.body.reportYear, 12) || "2026";
    const reportPeriod = cleanText(req.body.reportPeriod, 100);
    const result = await POOL.query(
      `INSERT INTO reports (id, user_id, name, company_name, report_year, report_period, template_id, template_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at`,
      [crypto.randomUUID(), req.userId, name, companyName, reportYear, reportPeriod, TEMPLATE_ID, TEMPLATE_VERSION]
    );
    res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.patch("/reports/:reportId", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const name = cleanText(req.body.name ?? report.name, 200) || report.name;
    const companyName = cleanText(req.body.companyName ?? report.company_name, 200);
    const reportYear = cleanText(req.body.reportYear ?? report.report_year, 12) || report.report_year;
    const reportPeriod = cleanText(req.body.reportPeriod ?? report.report_period, 100);
    const result = await POOL.query(
      `UPDATE reports SET name = $1, company_name = $2, report_year = $3, report_period = $4, updated_at = NOW()
       WHERE id = $5 RETURNING id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at`,
      [name, companyName, reportYear, reportPeriod, report.id]
    );
    res.json({ ok: true, data: result.rows[0] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/reports/:reportId/archive", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    await POOL.query("UPDATE reports SET status = 'archived', updated_at = NOW() WHERE id = $1", [report.id]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get("/", async (req, res) => {
  try {
    const report = await ownedReport(req.query.reportId, req.userId);
    const result = await POOL.query(
      "SELECT id, item_id, page_index, l1, l2, item_title, guidance, content, review_status, updated_at FROM filing_data WHERE report_id = $1 ORDER BY page_index, id",
      [report.id]
    );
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
      const item = {
        itemId: cleanText(raw.itemId, 64), pageIndex: Number(raw.pageIndex), l1: cleanText(raw.l1, 64), l2: cleanText(raw.l2, 64),
        itemTitle: cleanText(raw.itemTitle, 1000), guidance: cleanText(raw.guidance, 12000), content: cleanText(raw.content, 12000),
        reviewStatus: ["draft", "pending_review", "approved"].includes(raw.reviewStatus) ? raw.reviewStatus : "draft",
      };
      if (!item.itemId || !Number.isInteger(item.pageIndex) || !item.l1 || !item.l2 || !item.itemTitle) throw new Error("存在不完整的披露项数据");
      await client.query(
        `INSERT INTO filing_data (user_id, report_id, item_id, page_index, l1, l2, item_title, guidance, content, review_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (report_id, item_id) DO UPDATE SET page_index = EXCLUDED.page_index, l1 = EXCLUDED.l1, l2 = EXCLUDED.l2, item_title = EXCLUDED.item_title, guidance = EXCLUDED.guidance, content = EXCLUDED.content, review_status = EXCLUDED.review_status, updated_at = NOW()`,
        [req.userId, report.id, item.itemId, item.pageIndex, item.l1, item.l2, item.itemTitle, item.guidance, item.content, item.reviewStatus]
      );
    }
    await client.query("UPDATE reports SET updated_at = NOW() WHERE id = $1", [report.id]);
    await client.query("COMMIT");
    res.json({ ok: true, reportId: report.id });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally { client.release(); }
});

router.get("/reports/:reportId/items/:itemId/context", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const [inputs, table] = await Promise.all([
      POOL.query("SELECT question_key, question_label, answer FROM report_inputs WHERE report_id = $1 AND item_id = $2 ORDER BY id", [report.id, req.params.itemId]),
      POOL.query("SELECT table_data FROM report_tables WHERE report_id = $1 AND item_id = $2", [report.id, req.params.itemId]),
    ]);
    res.json({ ok: true, inputs: inputs.rows, table: table.rows[0]?.table_data || [] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.put("/reports/:reportId/items/:itemId/context", async (req, res) => {
  const client = await POOL.connect();
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const inputs = cleanInputs(req.body.inputs);
    const table = cleanTable(req.body.table);
    await client.query("BEGIN");
    await client.query("DELETE FROM report_inputs WHERE report_id = $1 AND item_id = $2", [report.id, req.params.itemId]);
    for (const row of inputs) {
      await client.query(
        "INSERT INTO report_inputs (report_id, item_id, user_id, question_key, question_label, answer) VALUES ($1,$2,$3,$4,$5,$6)",
        [report.id, req.params.itemId, req.userId, row.key, row.label, row.answer]
      );
    }
    await client.query(
      `INSERT INTO report_tables (report_id, item_id, user_id, table_data) VALUES ($1,$2,$3,$4::jsonb)
       ON CONFLICT (report_id, item_id) DO UPDATE SET table_data = EXCLUDED.table_data, updated_at = NOW()`,
      [report.id, req.params.itemId, req.userId, JSON.stringify(table)]
    );
    await client.query("UPDATE reports SET updated_at = NOW() WHERE id = $1", [report.id]);
    await client.query("COMMIT");
    res.json({ ok: true, inputs, table });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally { client.release(); }
});

router.get("/reports/:reportId/items/:itemId/chat", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const result = await POOL.query(
      "SELECT id, role, content, created_at FROM chat_messages WHERE report_id = $1 AND item_id = $2 AND user_id = $3 ORDER BY created_at ASC LIMIT 30",
      [report.id, req.params.itemId, req.userId]
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get("/:itemId/drafts", async (req, res) => {
  try {
    const report = await ownedReport(req.query.reportId, req.userId);
    const result = await POOL.query(
      "SELECT id, content, instruction, source, status, rejection_reason, created_at FROM draft_versions WHERE report_id = $1 AND item_id = $2 AND user_id = $3 ORDER BY created_at DESC LIMIT 20",
      [report.id, req.params.itemId, req.userId]
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/generate", async (req, res) => {
  try {
    const { itemId, itemTitle, guidance, templates, questions, reportId, instruction = "", pageIndex, l1, l2 } = req.body;
    if (!cleanText(itemId, 64) || !cleanText(itemTitle, 1000)) throw new Error("缺少 itemId 或 itemTitle");
    const report = await ownedReport(reportId, req.userId);
    const item = await ensureFilingItem(report, req.userId, { itemId, itemTitle, guidance, pageIndex, l1, l2 });
    const [storedInputs, storedTable, recentChat] = await Promise.all([
      POOL.query("SELECT question_label, answer FROM report_inputs WHERE report_id = $1 AND item_id = $2 ORDER BY id", [report.id, item.itemId]),
      POOL.query("SELECT table_data FROM report_tables WHERE report_id = $1 AND item_id = $2", [report.id, item.itemId]),
      POOL.query("SELECT role, content FROM chat_messages WHERE report_id = $1 AND item_id = $2 AND user_id = $3 ORDER BY created_at DESC LIMIT 12", [report.id, item.itemId, req.userId]),
    ]);
    const userInstruction = cleanText(instruction, 3000) || "请根据当前已填写资料生成候选正文。";
    await POOL.query("INSERT INTO chat_messages (report_id, item_id, user_id, role, content) VALUES ($1,$2,$3,'user',$4)", [report.id, item.itemId, req.userId, userInstruction]);
    const inputs = storedInputs.rows.map(row => ({ label: row.question_label, answer: row.answer }));
    const tableRows = cleanTable(storedTable.rows[0]?.table_data || []);
    const questionText = cleanInputs(questions).map(row => `- ${row.label}`).join("\n");
    const reference = Array.isArray(templates) ? templates.slice(0, 6).map(t => `模板参考（${cleanText(t.source, 80)}）：\n${cleanText(t.text || t.note, 3000)}`).join("\n\n") : "";
    const facts = inputs.filter(row => row.answer).map(row => `- ${row.label}：${row.answer}`).join("\n") || "（尚未填写本项资料）";
    const tableText = tableRows.map(row => `- ${row.metric}：${row.value} ${row.unit}`.trim()).join("\n") || "（无结构化数据表）";
    const history = recentChat.rows.reverse().map(row => `${row.role === "user" ? "填报人员" : "助手"}：${cleanText(row.content, 1200)}`).join("\n");
    let result;
    if (process.env.DEMO_MOCK_AI === "1") {
      result = { text: mockDraft(item.itemTitle, inputs, tableRows), usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } };
    } else {
      if (!process.env.RESPONSES_API_KEY) throw new Error("模型服务尚未配置。请由运营人员在服务器配置 RESPONSES_API_KEY 后再生成候选稿。");
      result = await generate("draft", [
        { role: "system", content: "你是澄见 ESG 的模板驱动填报助手。严格依据模板、填报人员输入和当前报告资料撰写候选正文。不得编造数字、制度、认证、处罚、事故、目标或结论。缺少关键事实时，用【待补充：具体需要的信息】标记；不要声称已核验资料。避免空泛套话，使用正式、克制、具体的企业报告语气。输出仅为可供人工确认的正文，不要输出解释。" },
        { role: "user", content: `模板版本：${report.template_id} ${report.template_version}\n披露项：${item.itemTitle}\n填报指引：${item.guidance}\n\n本项建议询问：\n${questionText || "请围绕披露项收集必要事实。"}\n\n本项已填写资料：\n${facts}\n\n本项数据表：\n${tableText}\n\n对话上下文：\n${history || "（暂无）"}\n\n当前要求：${userInstruction}\n\n${reference}` }
      ]);
      await recordUsage(req.userId, "draft", result.usage);
    }
    const id = crypto.randomUUID();
    await POOL.query(
      "INSERT INTO draft_versions (id, report_id, item_id, user_id, content, instruction, status) VALUES ($1,$2,$3,$4,$5,$6,'pending_review')",
      [id, report.id, item.itemId, req.userId, result.text, userInstruction]
    );
    await POOL.query("INSERT INTO chat_messages (report_id, item_id, user_id, role, content) VALUES ($1,$2,$3,'assistant',$4)", [report.id, item.itemId, req.userId, "已生成候选草稿，请确认写入或拒绝后补充信息。"]);
    res.json({ ok: true, draft: { id, content: result.text, status: "pending_review" }, usage: result.usage });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post("/:itemId/drafts/:draftId/adopt", async (req, res) => {
  const client = await POOL.connect();
  try {
    const report = await ownedReport(req.body.reportId, req.userId);
    const draft = await client.query(
      "SELECT id, content FROM draft_versions WHERE id = $1 AND report_id = $2 AND item_id = $3 AND user_id = $4 AND status = 'pending_review'",
      [req.params.draftId, report.id, req.params.itemId, req.userId]
    );
    if (!draft.rows[0]) throw new Error("候选草稿不存在、已处理或无访问权限");
    await client.query("BEGIN");
    const changed = await client.query(
      "UPDATE filing_data SET content = $1, review_status = 'pending_review', updated_at = NOW() WHERE report_id = $2 AND item_id = $3 RETURNING item_id",
      [draft.rows[0].content, report.id, req.params.itemId]
    );
    if (!changed.rows[0]) throw new Error("当前披露项尚未初始化");
    await client.query("UPDATE draft_versions SET status = 'adopted' WHERE id = $1", [draft.rows[0].id]);
    await client.query("UPDATE reports SET updated_at = NOW() WHERE id = $1", [report.id]);
    await client.query("COMMIT");
    res.json({ ok: true, content: draft.rows[0].content, reviewStatus: "pending_review" });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally { client.release(); }
});

router.post("/:itemId/drafts/:draftId/reject", async (req, res) => {
  try {
    const report = await ownedReport(req.body.reportId, req.userId);
    const reason = cleanText(req.body.reason, 2000);
    if (!reason) throw new Error("请填写拒绝原因或需要补充的信息");
    const updated = await POOL.query(
      `UPDATE draft_versions SET status = 'rejected', rejection_reason = $1
       WHERE id = $2 AND report_id = $3 AND item_id = $4 AND user_id = $5 AND status = 'pending_review'
       RETURNING id`,
      [reason, req.params.draftId, report.id, req.params.itemId, req.userId]
    );
    if (!updated.rows[0]) throw new Error("候选草稿不存在或已处理");
    await POOL.query("INSERT INTO chat_messages (report_id, item_id, user_id, role, content) VALUES ($1,$2,$3,'user',$4)", [report.id, req.params.itemId, req.userId, `拒绝草稿，需要补充或调整：${reason}`]);
    res.json({ ok: true, followUp: "已保留本次草稿。请补充上述信息或说明调整方向后，再生成新版本。" });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

export { ensureDefaultReport, ownedReport };
export default router;
