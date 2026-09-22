import { getUserById, verifyToken } from "../service/auth-service.mjs";

export async function authMiddleware(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : header;
  if (!token) {
    return res.status(401).json({ error: "缺少认证令牌" });
  }

  const decoded = verifyToken(token);
  if (!decoded) {
    return res.status(401).json({ error: "令牌无效或已过期" });
  }
  try {
    const user = await getUserById(decoded.userId);
    if (!user || user.account_status !== "active") return res.status(403).json({ error: "账号已停用，请联系工作人员" });
    req.userId = user.id;
    req.username = user.username;
    req.role = user.role;
    req.account = user;
    next();
  } catch {
    return res.status(503).json({ error: "账号状态暂时无法确认，请稍后重试" });
  }
}

export function adminMiddleware(req, res, next) {
  const ownerUsername = String(process.env.OWNER_USERNAME || "wang").trim();
  if (req.username !== ownerUsername || req.role !== "owner" || !process.env.ADMIN_SECRET || req.headers["x-admin-secret"] !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: "无管理员权限" });
  }
  next();
}
