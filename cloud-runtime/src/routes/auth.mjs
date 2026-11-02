import { Router } from "express";
import { getUserById, login } from "../service/auth-service.mjs";

const router = Router();

// Reserved contracts only. Never accept or issue codes until delivery,
// persistence, abuse prevention and account workflows are implemented.
router.post("/verification/send", (_req, res) => {
  res.status(503).json({ ok: false, code: "VERIFICATION_NOT_AVAILABLE", error: "手机和邮箱验证码功能暂未开通" });
});

router.post("/verification/login", (_req, res) => {
  res.status(503).json({ ok: false, code: "VERIFICATION_NOT_AVAILABLE", error: "手机和邮箱验证码功能暂未开通" });
});

router.post("/register", async (req, res) => {
  res.status(403).json({ ok: false, code: "SELF_REGISTRATION_DISABLED", error: "自助注册已关闭，请联系工作人员创建订单账号" });
});

router.post("/login", async (req, res) => {
  try {
    const { username, password } = req.body;
    const result = await login(username, password);
    res.json({ ok: true, token: result.token, user: result.user });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

router.post("/verify-token", async (req, res) => {
  const { token } = req.body;
  try {
    const jwt = await import("jsonwebtoken");
    const JWT_SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === "production" ? "" : "hiesg-local-development-only");
    if (!JWT_SECRET) throw new Error("服务端未配置 JWT_SECRET");
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await getUserById(decoded.userId);
    if (!user || user.account_status !== "active") {
      return res.status(403).json({ ok: false, code: "ACCOUNT_REVOKED", error: "账号已停用，请联系工作人员" });
    }
    res.json({
      ok: true,
      userId: user.id,
      username: user.username,
      role: user.role,
      account_status: user.account_status,
    });
  } catch {
    res.status(401).json({ ok: false, error: "令牌无效" });
  }
});

export default router;
