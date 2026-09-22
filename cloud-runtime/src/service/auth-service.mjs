import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import POOL from "../db/pool.mjs";

const JWT_SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === "production" ? "" : "hiesg-local-development-only");
const JWT_EXPIRE = process.env.JWT_EXPIRE || "24h";
const SALT_ROUNDS = 10;

export async function register(username, password) {
  throw new Error("自助注册已关闭，请联系工作人员创建订单账号");
}

function validateManagedAccountInput(username, password) {
  if (!username || !password) throw new Error("用户名和密码不能为空");
  if (username.length < 2 || username.length > 50) throw new Error("用户名长度需在2-50之间");
  if (password.length < 6) throw new Error("密码长度需至少6位");
}

export async function createManagedUser({ username, password, tokenBudget = 500000, billingLimit = 100, orderLabel = "" }) {
  if (!JWT_SECRET) throw new Error("服务端未配置 JWT_SECRET");
  validateManagedAccountInput(username, password);
  if (String(username).trim().toLowerCase() === "wang") throw new Error("wang 是总管理员账号，不能作为订单员工账号重复创建");
  const normalizedBudget = Math.max(1, Math.min(1000000000, Number.parseInt(tokenBudget, 10) || 500000));
  const normalizedLimit = Math.max(0, Math.min(100000000, Number(billingLimit) || 0));
  const existing = await POOL.query("SELECT id FROM users WHERE username = $1", [username]);
  if (existing.rows.length > 0) throw new Error("用户名已存在");
  const hash = await bcrypt.hash(password, SALT_ROUNDS);
  const apiKey = crypto.randomBytes(32).toString("hex");
  const apiKeyHash = crypto.createHash("sha256").update(apiKey).digest("hex");
  const result = await POOL.query(
    `INSERT INTO users (username, password_hash, api_key, role, account_status, token_budget, billing_enabled, billing_limit, order_label)
     VALUES ($1, $2, $3, 'employee', 'active', $4, TRUE, $5, $6)
     RETURNING id, username, role, account_status, token_budget, billing_enabled, billing_limit, order_label, created_at`,
    [String(username).trim(), hash, apiKeyHash, normalizedBudget, normalizedLimit, String(orderLabel || "").trim().slice(0, 160)]
  );
  // api_key 仅保留服务端哈希；创建账号接口不再把原始密钥返回给浏览器。
  return { user: result.rows[0] };
}

export async function updateManagedUser(userId, changes = {}) {
  const status = ["active", "revoked"].includes(String(changes.accountStatus)) ? String(changes.accountStatus) : null;
  const tokenBudget = changes.tokenBudget === undefined ? null : Math.max(1, Math.min(1000000000, Number.parseInt(changes.tokenBudget, 10) || 500000));
  const billingLimit = changes.billingLimit === undefined ? null : Math.max(0, Math.min(100000000, Number(changes.billingLimit) || 0));
  const billingEnabled = changes.billingEnabled === undefined ? null : Boolean(changes.billingEnabled);
  const orderLabel = changes.orderLabel === undefined ? null : String(changes.orderLabel || "").trim().slice(0, 160);
  const result = await POOL.query(
    `UPDATE users
        SET account_status = COALESCE($2, account_status),
            token_budget = COALESCE($3, token_budget),
            billing_limit = COALESCE($4, billing_limit),
            billing_enabled = COALESCE($5, billing_enabled),
            order_label = COALESCE($6, order_label)
      WHERE id = $1 AND role = 'employee'
      RETURNING id, username, role, account_status, token_budget, billing_enabled, billing_limit, order_label, created_at, last_login_at`,
    [userId, status, tokenBudget, billingLimit, billingEnabled, orderLabel]
  );
  if (!result.rows[0]) throw new Error("员工账号不存在，或不能修改总管理员账号");
  return result.rows[0];
}

export async function deleteManagedUser(userId) {
  const client = await POOL.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      "SELECT id, username, role, account_status FROM users WHERE id = $1 FOR UPDATE",
      [userId],
    );
    const user = result.rows[0];
    if (!user || user.role !== "employee") throw new Error("只能删除员工账号，总管理员账号受保护");
    if (user.account_status !== "revoked") throw new Error("请先收回账号权限，再执行删除");
    const [reports, usage] = await Promise.all([
      client.query("SELECT COUNT(*)::INT AS count FROM reports WHERE user_id = $1", [userId]),
      client.query("SELECT COUNT(*)::INT AS count FROM usage_logs WHERE user_id = $1", [userId]),
    ]);
    const reportCount = Number(reports.rows[0]?.count || 0);
    const usageCount = Number(usage.rows[0]?.count || 0);
    if (reportCount > 0 || usageCount > 0) {
      throw new Error(`该账号已有留档数据（${reportCount} 份报告、${usageCount} 条调用记录），不能删除，只能收回权限`);
    }
    await client.query("DELETE FROM users WHERE id = $1 AND role = 'employee'", [userId]);
    await client.query("COMMIT");
    return user;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function login(username, password) {
  if (!JWT_SECRET) throw new Error("服务端未配置 JWT_SECRET");
  if (!username || !password) throw new Error("用户名和密码不能为空");

  const result = await POOL.query("SELECT id, username, password_hash, role, account_status FROM users WHERE username = $1", [username]);
  if (result.rows.length === 0) throw new Error("用户名或密码错误");

  const user = result.rows[0];
  if (user.account_status !== "active") throw new Error("账号已停用，请联系工作人员");
  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) throw new Error("用户名或密码错误");

  await POOL.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [user.id]);

  const token = jwt.sign({ userId: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRE });
  return { token, user: { id: user.id, username: user.username, role: user.role, account_status: user.account_status } };
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

export async function getUserById(userId) {
  const result = await POOL.query("SELECT id, username, role, account_status, token_budget, billing_enabled, billing_limit, order_label, created_at, last_login_at FROM users WHERE id = $1", [userId]);
  return result.rows[0] || null;
}
