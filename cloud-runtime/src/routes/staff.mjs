import { Router } from "express";
import POOL from "../db/pool.mjs";
import { authMiddleware, staffMiddleware } from "../middleware/auth.mjs";
import { issueClientWorkspaceToken } from "../service/auth-service.mjs";
import { calculateDashboardProgress } from "../service/dashboard-progress.mjs";
import { getTemplateItems } from "../templates/chengjian-template.mjs";

const router = Router();
router.use(authMiddleware, staffMiddleware);

// Shared overview exposes progress and usage counts, not report contents or fees.
router.get("/shared-overview", async (_req, res) => {
  try {
    const [clients, reports, filings, inputs, tables, calls, templates] = await Promise.all([
      POOL.query("SELECT id, username, order_label, account_status FROM users WHERE role='client' ORDER BY username, id"),
      POOL.query("SELECT r.id, r.user_id, r.name, r.company_name, r.report_year, r.updated_at FROM reports r JOIN users u ON u.id=r.user_id WHERE u.role='client' AND r.status <> 'archived' ORDER BY r.updated_at DESC"),
      POOL.query("SELECT f.report_id, f.item_id, f.page_index, f.content FROM filing_data f JOIN reports r ON r.id=f.report_id JOIN users u ON u.id=r.user_id WHERE u.role='client' AND r.status <> 'archived'"),
      POOL.query("SELECT i.report_id, i.item_id, i.question_label, i.answer FROM report_inputs i JOIN reports r ON r.id=i.report_id JOIN users u ON u.id=r.user_id WHERE u.role='client' AND r.status <> 'archived'"),
      POOL.query("SELECT t.report_id, t.item_id, t.table_data FROM report_tables t JOIN reports r ON r.id=t.report_id JOIN users u ON u.id=r.user_id WHERE u.role='client' AND r.status <> 'archived'"),
      POOL.query("SELECT l.user_id, COUNT(*)::INT AS call_count FROM usage_logs l JOIN users u ON u.id=l.user_id WHERE u.role='client' GROUP BY l.user_id"),
      getTemplateItems(),
    ]);
    const group = (rows, key) => rows.reduce((map, row) => { const id = String(row[key]); if (!map.has(id)) map.set(id, []); map.get(id).push(row); return map; }, new Map());
    const reportByUser = group(reports.rows, 'user_id'), filingByReport = group(filings.rows, 'report_id');
    const inputsByReport = group(inputs.rows, 'report_id'), tablesByReport = group(tables.rows, 'report_id');
    const callsByUser = new Map(calls.rows.map(row => [String(row.user_id), row.call_count]));
    const data = clients.rows.map(client => ({
      ...client, ai_call_count: callsByUser.get(String(client.id)) || 0,
      reports: (reportByUser.get(String(client.id)) || []).map(report => ({
        ...report, progress: calculateDashboardProgress({ templates, rows: filingByReport.get(String(report.id)) || [], inputs: inputsByReport.get(String(report.id)) || [], tables: tablesByReport.get(String(report.id)) || [] }),
      })),
    }));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, data });
  } catch { res.status(500).json({ ok: false, error: '客户进度暂时无法读取' }); }
});

// Uses the employee's own login token, never a delegated client token or body ID.
router.get("/onboarding", async (req, res) => {
  try {
    const result = await POOL.query("SELECT onboarding_completed_at FROM users WHERE id = $1 AND role = 'staff'", [req.userId]);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: { completed: Boolean(result.rows[0].onboarding_completed_at) } });
  } catch { res.status(503).json({ ok: false, error: "新手指引状态暂时无法读取，请稍后重试" }); }
});

router.post("/onboarding/complete", async (req, res) => {
  try {
    await POOL.query("UPDATE users SET onboarding_completed_at = COALESCE(onboarding_completed_at, NOW()) WHERE id = $1 AND role = 'staff'", [req.userId]);
    res.json({ ok: true, data: { completed: true } });
  } catch { res.status(503).json({ ok: false, error: "新手指引状态未保存，请重试" }); }
});

router.get("/clients", async (req, res) => {
  try {
    const result = await POOL.query(
      `SELECT u.id, u.username, u.order_label, u.account_status,
              COUNT(r.id) FILTER (WHERE r.status <> 'archived')::INT AS report_count
         FROM users u LEFT JOIN reports r ON r.user_id = u.id
        WHERE u.role = 'client'
        GROUP BY u.id ORDER BY u.username`,
    );
    res.json({ ok: true, data: result.rows });
  } catch {
    res.status(500).json({ ok: false, error: "客户列表暂时无法读取" });
  }
});

router.post("/clients/:clientId/workspace", async (req, res) => {
  const clientId = Number(req.params.clientId);
  if (!Number.isInteger(clientId) || clientId < 1) return res.status(400).json({ ok: false, error: "客户编号无效" });
  try {
    const result = await POOL.query(
      "SELECT id, username, order_label FROM users WHERE id = $1 AND role = 'client' AND account_status = 'active'",
      [clientId],
    );
    const client = result.rows[0];
    if (!client) return res.status(403).json({ ok: false, error: "该客户不在你的负责范围内，或工作区已停用" });
    res.json({ ok: true, data: { client, token: issueClientWorkspaceToken(req.userId, client.id) } });
  } catch {
    res.status(500).json({ ok: false, error: "客户工作区暂时无法进入" });
  }
});

export default router;
