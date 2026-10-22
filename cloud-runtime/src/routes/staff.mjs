import { Router } from "express";
import POOL from "../db/pool.mjs";
import { authMiddleware, staffMiddleware } from "../middleware/auth.mjs";
import { issueClientWorkspaceToken } from "../service/auth-service.mjs";

const router = Router();
router.use(authMiddleware, staffMiddleware);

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
        WHERE u.role = 'client' AND u.manager_user_id = $1
        GROUP BY u.id ORDER BY u.username`,
      [req.userId],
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
      "SELECT id, username, order_label FROM users WHERE id = $1 AND manager_user_id = $2 AND role = 'client' AND account_status = 'active'",
      [clientId, req.userId],
    );
    const client = result.rows[0];
    if (!client) return res.status(403).json({ ok: false, error: "该客户不在你的负责范围内，或工作区已停用" });
    res.json({ ok: true, data: { client, token: issueClientWorkspaceToken(req.userId, client.id) } });
  } catch {
    res.status(500).json({ ok: false, error: "客户工作区暂时无法进入" });
  }
});

export default router;
