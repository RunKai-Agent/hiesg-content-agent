import { Router } from "express";
import { register, login } from "../service/auth-service.mjs";

const router = Router();

router.post("/register", async (req, res) => {
  try {
    const { username, password } = req.body;
    const result = await register(username, password);
    res.json({ ok: true, token: result.token, user: result.user, apiKey: result.apiKey });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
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
    res.json({ ok: true, userId: decoded.userId, username: decoded.username });
  } catch {
    res.status(401).json({ ok: false, error: "令牌无效" });
  }
});

export default router;
