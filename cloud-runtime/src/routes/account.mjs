import { Router } from "express";
import { authMiddleware } from "../middleware/auth.mjs";
import { getAccountOverview } from "../service/accounting-service.mjs";

const router = Router();
router.use(authMiddleware);

router.get("/overview", async (req, res) => {
  try {
    const data = await getAccountOverview(req.userId);
    if (!data) return res.status(404).json({ ok: false, error: "账号不存在" });
    res.json({ ok: true, data });
  } catch (error) {
    res.status(500).json({ ok: false, error: "账号用量暂时无法读取" });
  }
});

export default router;
