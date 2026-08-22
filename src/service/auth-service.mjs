import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import POOL from "../db/pool.mjs";

const JWT_SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === "production" ? "" : "hiesg-local-development-only");
const JWT_EXPIRE = process.env.JWT_EXPIRE || "24h";
const SALT_ROUNDS = 10;

export async function register(username, password) {
  if (!JWT_SECRET) throw new Error("服务端未配置 JWT_SECRET");
  if (!username || !password) throw new Error("用户名和密码不能为空");
  if (username.length < 2 || username.length > 50) throw new Error("用户名长度需在2-50之间");
  if (password.length < 6) throw new Error("密码长度需至少6位");

  const existing = await POOL.query("SELECT id FROM users WHERE username = $1", [username]);
  if (existing.rows.length > 0) throw new Error("用户名已存在");

  const hash = await bcrypt.hash(password, SALT_ROUNDS);
  const apiKey = crypto.randomBytes(32).toString("hex");
  const apiKeyHash = crypto.createHash("sha256").update(apiKey).digest("hex");

  const result = await POOL.query(
    "INSERT INTO users (username, password_hash, api_key) VALUES ($1, $2, $3) RETURNING id, username, created_at",
    [username, hash, apiKeyHash]
  );

  const user = result.rows[0];
  const token = jwt.sign({ userId: user.id, username: user.username }, JWT_SECRET, { expiresIn: JWT_EXPIRE });

  return { token, apiKey, user: { id: user.id, username: user.username, created_at: user.created_at } };
}

export async function login(username, password) {
  if (!JWT_SECRET) throw new Error("服务端未配置 JWT_SECRET");
  if (!username || !password) throw new Error("用户名和密码不能为空");

  const result = await POOL.query("SELECT id, username, password_hash FROM users WHERE username = $1", [username]);
  if (result.rows.length === 0) throw new Error("用户名或密码错误");

  const user = result.rows[0];
  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) throw new Error("用户名或密码错误");

  await POOL.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [user.id]);

  const token = jwt.sign({ userId: user.id, username: user.username }, JWT_SECRET, { expiresIn: JWT_EXPIRE });
  return { token, user: { id: user.id, username: user.username } };
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

export async function getUserById(userId) {
  const result = await POOL.query("SELECT id, username, created_at FROM users WHERE id = $1", [userId]);
  return result.rows[0] || null;
}
