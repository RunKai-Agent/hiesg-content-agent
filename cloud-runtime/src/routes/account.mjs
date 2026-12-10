import { Router } from "express";
import { authMiddleware } from "../middleware/auth.mjs";
import { getAccountOverview } from "../service/accounting-service.mjs";
import {
  getServiceQrConfig,
  getUserProfile,
  listAnnouncements,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  updateUserProfile,
} from "../service/commercial-service.mjs";
import POOL from "../db/pool.mjs";

const router = Router();
router.use(authMiddleware);

router.get("/overview", async (req, res) => {
  try {
    if (req.isDelegated) return res.status(403).json({ ok: false, error: "员工工作区不能查看客户额度" });
    if (req.role === "staff") {
      const result = await POOL.query(
        "SELECT id, username, order_label, company_name, account_status, export_unlocked, trial_generate_used FROM users WHERE role = 'client' ORDER BY created_at DESC, username",
      );
      res.setHeader("Cache-Control", "no-store");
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

router.get("/profile", async (req, res) => {
  try {
    const profile = await getUserProfile(req.actorUserId || req.userId);
    if (!profile) return res.status(404).json({ ok: false, error: "账号不存在" });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: profile });
  } catch {
    res.status(500).json({ ok: false, error: "个人资料暂时无法读取" });
  }
});

router.patch("/profile", async (req, res) => {
  try {
    const targetId = req.actorUserId || req.userId;
    const updated = await updateUserProfile(targetId, {
      displayName: req.body?.displayName,
      companyName: req.body?.companyName,
      phone: req.body?.phone,
      avatarData: req.body?.avatarData,
    });
    res.json({ ok: true, data: updated });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "个人资料保存失败" });
  }
});

router.get("/notifications", async (req, res) => {
  try {
    const targetId = req.actorUserId || req.userId;
    const data = await listUserNotifications(targetId, { limit: req.query.limit });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data });
  } catch {
    res.status(500).json({ ok: false, error: "通知暂时无法读取" });
  }
});

router.post("/notifications/:id/read", async (req, res) => {
  try {
    const targetId = req.actorUserId || req.userId;
    const data = await markNotificationRead(targetId, req.params.id);
    res.json({ ok: true, data });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "标记已读失败" });
  }
});

router.post("/notifications/read-all", async (req, res) => {
  try {
    const targetId = req.actorUserId || req.userId;
    const data = await markAllNotificationsRead(targetId);
    res.json({ ok: true, data });
  } catch {
    res.status(500).json({ ok: false, error: "全部已读失败" });
  }
});

router.get("/announcements", async (_req, res) => {
  try {
    const items = await listAnnouncements({ includeDrafts: false });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: items });
  } catch {
    res.status(500).json({ ok: false, error: "首页栏目暂时无法读取" });
  }
});

router.get("/service-qr", async (_req, res) => {
  try {
    const data = await getServiceQrConfig();
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data });
  } catch {
    res.status(500).json({ ok: false, error: "客服二维码暂时无法读取" });
  }
});

export default router;
