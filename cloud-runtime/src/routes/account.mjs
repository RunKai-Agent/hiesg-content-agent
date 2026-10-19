import { Router } from "express";
import { authMiddleware } from "../middleware/auth.mjs";
import { getAccountOverview } from "../service/accounting-service.mjs";
import POOL from "../db/pool.mjs";

const router = Router();
router.use(authMiddleware);

router.get("/overview", async (req, res) => {
  try {
    if (req.isDelegated) return res.status(403).json({ ok: false, error: "员工工作区不能查看客户额度" });
    if (req.role === "staff") {
      const result = await POOL.query(
        "SELECT id, username, order_label, account_status FROM users WHERE role = 'client' AND manager_user_id = $1 ORDER BY username", [req.userId],
      );
      return res.json({ ok: true, data: { account: { username: req.username, role: "staff", account_status: req.account.account_status }, clients: result.rows } });
    }
    const data = await getAccountOverview(req.userId);
    if (!data) return res.status(404).json({ ok: false, error: "账号不存在" });
    data.costCurrency = process.env.ESG_BILLING_CURRENCY || "部署计价单位";
    res.json({ ok: true, data });
  } catch (error) {
    res.status(500).json({ ok: false, error: "账号用量暂时无法读取" });
  }
});

export default router;
