import { verifyToken } from "../service/auth-service.mjs";

export function authMiddleware(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : header;
  if (!token) {
    return res.status(401).json({ error: "缺少认证令牌" });
  }

  const decoded = verifyToken(token);
  if (!decoded) {
    return res.status(401).json({ error: "令牌无效或已过期" });
  }

  req.userId = decoded.userId;
  req.username = decoded.username;
  next();
}

export function adminMiddleware(req, res, next) {
  if (!process.env.ADMIN_SECRET || req.headers["x-admin-secret"] !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: "无管理员权限" });
  }
  next();
}
