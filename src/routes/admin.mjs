import { Router } from "express";
import { authMiddleware, adminMiddleware } from "../middleware/auth.mjs";
import { getUserStats, getUsageLogs, getProviderStats, getDailyCosts, getSystemStats } from "../service/accounting-service.mjs";
import POOL from "../db/pool.mjs";

const router = Router();

router.use(authMiddleware);

router.get("/stats", adminMiddleware, async (req, res) => {
  try {
    const stats = await getSystemStats();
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
      `SELECT u.id, u.username, u.created_at, u.last_login_at,
        (SELECT SUM(cost)::DECIMAL(10,4) FROM usage_logs WHERE user_id = u.id) as total_cost,
        (SELECT COUNT(*)::INT FROM usage_logs WHERE user_id = u.id) as total_requests,
        (SELECT COUNT(*)::INT FROM reports WHERE user_id = u.id AND status <> 'archived') as report_count
       FROM users u ORDER BY u.created_at DESC LIMIT 100`
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;
