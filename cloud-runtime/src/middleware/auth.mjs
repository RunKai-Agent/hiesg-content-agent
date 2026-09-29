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
    if (decoded.purpose === "client-workspace") {
      const actor = await getUserById(decoded.actorUserId);
      if (user.role !== "client" || actor?.role !== "staff" || actor.account_status !== "active" || !actor.login_enabled || Number(user.manager_user_id) !== Number(actor.id)) {
        return res.status(403).json({ error: "员工与客户的授权关系已失效，请重新选择客户" });
      }
      req.userId = user.id;
      req.actorUserId = actor.id;
      req.username = user.username;
      req.role = user.role;
      req.account = user;
      req.isDelegated = true;
      return next();
    }
    if (!user.login_enabled) return res.status(403).json({ error: "客户工作区不支持直接登录" });
    req.userId = user.id;
    req.actorUserId = user.id;
    req.username = user.username;
    req.role = user.role;
    req.account = user;
    next();
  } catch {
    return res.status(503).json({ error: "账号状态暂时无法确认，请稍后重试" });
  }
}

export function staffMiddleware(req, res, next) {
  if (req.isDelegated || req.role !== "staff") return res.status(403).json({ error: "仅员工账号可访问" });
  next();
}

export function adminMiddleware(req, res, next) {
  const ownerUsername = String(process.env.OWNER_USERNAME || "wang").trim();
  if (req.username !== ownerUsername || req.role !== "owner" || !process.env.ADMIN_SECRET || req.headers["x-admin-secret"] !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: "无管理员权限" });
  }
  next();
}
