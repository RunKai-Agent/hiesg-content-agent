import { Router } from "express";
import { getUserById, login } from "../service/auth-service.mjs";
import { isTencentSmsConfigured, sendLoginVerificationCode, verifyLoginVerificationCode } from "../service/sms-service.mjs";

const router = Router();

router.get("/verification/status", (_req, res) => {
  res.json({
    ok: true,
    data: {
      smsConfigured: isTencentSmsConfigured() || process.env.SMS_DEV_LOG_ONLY === "1",
    },
  });
});

router.post("/verification/send", async (req, res) => {
  try {
    const requestIp = String(req.headers["x-forwarded-for"] || req.ip || req.socket?.remoteAddress || "").split(",")[0].trim();
    const data = await sendLoginVerificationCode({ phone: req.body?.phone, requestIp });
    res.json({ ok: true, data });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, code: error.code || "VERIFICATION_SEND_FAILED", retryAfter: error.retryAfter, error: error.message });
  }
});

router.post("/verification/login", async (req, res) => {
  try {
    const result = await verifyLoginVerificationCode({ phone: req.body?.phone, code: req.body?.code });
    res.json({ ok: true, token: result.token, user: result.user });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, code: error.code || "VERIFICATION_LOGIN_FAILED", error: error.message });
  }
});

router.post("/register", async (_req, res) => {
  res.status(403).json({ ok: false, code: "SELF_REGISTRATION_DISABLED", error: "自助注册已关闭，请联系工作人员创建订单账号" });
});

router.post("/login", async (req, res) => {
  try {
    const { username, password, selectedUserId } = req.body || {};
    const result = await login(username, password, { selectedUserId });
    if (result.selectAccount) {
      return res.json({ ok: true, selectAccount: true, accounts: result.accounts });
    }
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
