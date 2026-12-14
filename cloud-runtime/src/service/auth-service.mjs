import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import POOL from "../db/pool.mjs";
import { DEFAULT_CLIENT_FILES_DIR } from "./client-file-service.mjs";

const JWT_SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === "production" ? "" : "hiesg-local-development-only");
const JWT_EXPIRE = process.env.JWT_EXPIRE || "24h";
const SALT_ROUNDS = 10;
const BATCH_SALT_ROUNDS = 8;

function resolveCredentialKey(secretOverride = "") {
  const secret = String(secretOverride || process.env.CLIENT_CREDENTIAL_KEY || JWT_SECRET || "").trim();
  if (!secret) return null;
  return crypto.createHash("sha256").update(`hiesg-client-cred-v1:${secret}`).digest();
}

export function encryptClientPassword(plainText, secretOverride = "") {
  const plain = String(plainText || "");
  if (!plain) return "";
  const key = resolveCredentialKey(secretOverride);
  if (!key) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptClientPassword(encoded, secretOverride = "") {
  const raw = String(encoded || "").trim();
  if (!raw || !raw.startsWith("v1:")) return "";
  const key = resolveCredentialKey(secretOverride);
  if (!key) return "";
  try {
    const [, ivHex, tagHex, dataHex] = raw.split(":");
    if (!ivHex || !tagHex || !dataHex) return "";
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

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

const CHINA_MOBILE_RE = /^1[3-9]\d{9}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function parseContactAccountIdentifier(rawValue) {
  const raw = String(rawValue ?? "").trim();
  const compactPhone = raw.replace(/[\s-]+/g, "").replace(/^\+?86/, "");
  if (CHINA_MOBILE_RE.test(compactPhone)) {
    return { type: "phone", normalized: compactPhone, phone: compactPhone, email: "" };
  }
  const lowerEmail = raw.toLowerCase();
  if (lowerEmail.length <= 160 && EMAIL_RE.test(lowerEmail)) {
    return { type: "email", normalized: lowerEmail, phone: "", email: lowerEmail };
  }
  return null;
}

export async function createStaffUser({ username, password, displayName = "" }) {
  if (!JWT_SECRET) throw new Error("服务端未配置 JWT_SECRET");
  validateManagedAccountInput(username, password);
  const contact = parseContactAccountIdentifier(username);
  if (!contact) throw new Error("员工登录账号必须为 11 位手机号或合法邮箱地址");
  if (contact.normalized === "wang") throw new Error("管理员账号名不可复用");
  const hash = await bcrypt.hash(password, SALT_ROUNDS);
  const result = await POOL.query(
    `INSERT INTO users (username, password_hash, role, account_status, login_enabled, phone, email, display_name)
     VALUES ($1, $2, 'staff', 'active', TRUE, $3, $4, $5)
     RETURNING id, username, role, account_status, phone, email, display_name, created_at`,
    [contact.normalized, hash, contact.phone, contact.email, String(displayName || "").trim().slice(0, 80)],
  );
  return result.rows[0];
}

function allocateUniqueUsername(base, usedSet) {
  if (!usedSet.has(base)) {
    usedSet.add(base);
    return base;
  }
  for (let seq = 2; seq <= 9999; seq += 1) {
    const candidate = `${base}#${seq}`;
    if (!usedSet.has(candidate)) {
      usedSet.add(candidate);
      return candidate;
    }
  }
  const fallback = `${base}#${Date.now().toString(36).slice(-4)}`;
  usedSet.add(fallback);
  return fallback;
}

export async function createClientAccount({ username, password, managerUserId, tokenBudget = 500000, billingLimit = 100, orderLabel = "", companyName = "", exportUnlocked = false, allowSharedContact = false, resolvedUsername = "", pool = POOL, hashPasswordFn = null }) {
  if (!JWT_SECRET && pool === POOL) throw new Error("服务端未配置 JWT_SECRET");
  const contact = parseContactAccountIdentifier(username);
  if (!contact) throw new Error("客户登录账号必须为 11 位手机号或合法邮箱地址");
  const managerId = Number(managerUserId) || null;
  if (password && String(password).length < 8) throw new Error("客户密码至少8位");
  const budget = Number(tokenBudget);
  const limit = Number(billingLimit);
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > 1000000000) throw new Error("令牌额度须为 1–10 亿的整数");
  if (!Number.isFinite(limit) || limit < 0 || limit > 100000000) throw new Error("计费上限无效");
  const rawPwd = password || crypto.randomBytes(48).toString("hex");
  const hash = hashPasswordFn ? await hashPasswordFn(rawPwd) : await bcrypt.hash(rawPwd, SALT_ROUNDS);
  const encryptedPwd = password ? encryptClientPassword(password) : "";
  const resolvedCompany = String(companyName || "").trim().slice(0, 160) || contact.normalized;
  let finalUsername = String(resolvedUsername || "").trim() || contact.normalized;
  if (pool === POOL && !allowSharedContact) {
    const dup = await pool.query(
      `SELECT id, username, company_name, role FROM users
        WHERE username = $1
           OR ($2 <> '' AND phone = $2)
           OR ($3 <> '' AND lower(email) = lower($3))
        LIMIT 1`,
      [contact.normalized, contact.phone, contact.email],
    );
    if (dup.rows[0]) {
      const holder = dup.rows[0].company_name || dup.rows[0].username;
      const err = new Error(`该手机号或邮箱已被「${holder}」占用，请更换账号或先删除对应测试账号`);
      err.statusCode = 409;
      throw err;
    }
  } else if (allowSharedContact && !resolvedUsername) {
    const existing = await pool.query(
      "SELECT username FROM users WHERE username = $1 OR username LIKE $2",
      [contact.normalized, `${contact.normalized}#%`],
    );
    const used = new Set((existing.rows || []).map(r => String(r.username || "")));
    finalUsername = allocateUniqueUsername(contact.normalized, used);
  }
  const result = await pool.query(
    `INSERT INTO users (username, password_hash, role, account_status, manager_user_id, login_enabled, token_budget, billing_limit, order_label, company_name, phone, email, export_unlocked, trial_generate_used, client_password_enc)
     VALUES ($1, $2, 'client', 'active', $3, $7, $4, $5, $6, $8, $9, $10, $11, 0, $12)
     RETURNING id, username, role, account_status, manager_user_id, token_budget, billing_limit, order_label, company_name, phone, email, export_unlocked, trial_generate_used`,
    [finalUsername, hash, managerId, budget, limit, String(orderLabel || "").trim().slice(0, 160), Boolean(password), resolvedCompany, contact.phone, contact.email, Boolean(exportUnlocked), encryptedPwd],
  );
  return result.rows[0];
}

export async function deleteClientAccount(clientId, { actorRole = "staff", forceUnlocked = false, pool = POOL, storageRoot = DEFAULT_CLIENT_FILES_DIR } = {}) {
  const id = Number(clientId);
  if (!Number.isSafeInteger(id) || id < 1) throw Object.assign(new Error("客户编号无效"), { statusCode: 400 });
  const existing = await pool.query(
    "SELECT id, username, company_name, role, export_unlocked FROM users WHERE id = $1 AND role = 'client'",
    [id],
  );
  const target = existing.rows[0];
  if (!target) throw Object.assign(new Error("客户账号不存在"), { statusCode: 404 });
  if (target.export_unlocked !== false && !(actorRole === "owner" && forceUnlocked)) {
    throw Object.assign(
      new Error("该客户为已解锁的正式客户；如需删除，请先由总管理员在 /ops 恢复锁定或勾选强制删除"),
      { statusCode: 403, code: "UNLOCKED_CLIENT_PROTECTED" },
    );
  }
  const deleted = await pool.query(
    "DELETE FROM users WHERE id = $1 AND role = 'client' RETURNING id, username, company_name",
    [id],
  );
  if (!deleted.rows[0]) throw Object.assign(new Error("客户账号删除失败"), { statusCode: 404 });
  if (storageRoot) {
    const rootResolved = path.resolve(storageRoot);
    const clientDir = path.resolve(rootResolved, String(id));
    if (clientDir.startsWith(`${rootResolved}${path.sep}`)) {
      await fsp.rm(clientDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return deleted.rows[0];
}

export async function deleteStaffUser(staffId, { pool = POOL } = {}) {
  const id = Number(staffId);
  if (!Number.isSafeInteger(id) || id < 1) throw Object.assign(new Error("员工编号无效"), { statusCode: 400 });
  const deleted = await pool.query(
    "DELETE FROM users WHERE id = $1 AND role = 'staff' RETURNING id, username, display_name",
    [id],
  );
  if (!deleted.rows[0]) throw Object.assign(new Error("员工账号不存在或受保护"), { statusCode: 404 });
  return deleted.rows[0];
}

export async function resetClientPassword(clientId, newPassword, { pool = POOL, hashPasswordFn = null, secretOverride = "" } = {}) {
  const id = Number(clientId);
  const pwd = String(newPassword || "");
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("客户编号无效");
  if (pwd.length < 8 || pwd.length > 200) throw new Error("客户登录密码长度需在 8-200 位之间");
  const hash = hashPasswordFn ? await hashPasswordFn(pwd) : await bcrypt.hash(pwd, SALT_ROUNDS);
  const encryptedPwd = encryptClientPassword(pwd, secretOverride);
  const result = await pool.query(
    `UPDATE users
        SET password_hash = $2,
            login_enabled = TRUE,
            client_password_enc = $3
      WHERE id = $1 AND role = 'client'
      RETURNING id, username, company_name, login_enabled`,
    [id, hash, encryptedPwd],
  );
  if (!result.rows[0]) throw new Error("客户账号不存在");
  return { ...result.rows[0], initial_password: pwd };
}

export const MAX_BATCH_CLIENT_ACCOUNTS = 100;

export function generateInitialClientPassword(length = 10) {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const all = upper + lower + digits;
  const len = Math.max(8, Math.min(24, Number(length) || 10));
  const chars = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
  ];
  while (chars.length < len) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

export async function createClientAccountsBatch({
  items = [],
  sharedContact = "",
  companyNames = [],
  orderLabel: sharedOrderLabel = "",
  allowSharedContact = false,
  managerUserId = null,
  defaultPassword = "",
  autoGeneratePassword = true,
  tokenBudget = 500000,
  billingLimit = 100,
  exportUnlocked = false,
  pool = POOL,
  hashPasswordFn = null,
} = {}) {
  let effectiveItems = Array.isArray(items) ? items : [];
  let effectiveAllowShared = Boolean(allowSharedContact);
  const sharedContactTrimmed = String(sharedContact || "").trim();
  if (sharedContactTrimmed && Array.isArray(companyNames) && companyNames.length > 0) {
    effectiveAllowShared = true;
    effectiveItems = companyNames.map(name => ({
      companyName: typeof name === "string" ? name : (name?.companyName || name?.name || ""),
      username: sharedContactTrimmed,
      password: "",
      orderLabel: typeof name === "object" && name?.orderLabel ? name.orderLabel : sharedOrderLabel,
    }));
  }

  if (!Array.isArray(effectiveItems) || effectiveItems.length === 0) {
    throw new Error("请至少填写一条客户账号记录");
  }
  if (effectiveItems.length > MAX_BATCH_CLIENT_ACCOUNTS) {
    throw new Error(`单次最多批量创建 ${MAX_BATCH_CLIENT_ACCOUNTS} 个客户账号`);
  }
  const sharedPwd = String(defaultPassword || "").trim();
  if (sharedPwd && sharedPwd.length < 8) {
    throw new Error("统一初始密码至少 8 位");
  }

  const seenInBatch = new Set();
  const results = [];
  const candidates = [];

  for (let i = 0; i < effectiveItems.length; i += 1) {
    const raw = effectiveItems[i] || {};
    const companyName = String(raw.companyName || raw.company_name || "").trim().slice(0, 160);
    const rawUsername = String(raw.username || raw.account || sharedContactTrimmed || "").trim();
    const rowPwd = String(raw.password || "").trim();
    const orderLabel = String(raw.orderLabel || raw.order_label || sharedOrderLabel || "").trim().slice(0, 160);

    if (!companyName || companyName.length < 2) {
      results.push({ index: i + 1, ok: false, companyName, username: rawUsername, orderLabel, error: "企业 / 客户名称至少 2 个字" });
      continue;
    }
    const contact = parseContactAccountIdentifier(rawUsername);
    if (!contact) {
      results.push({ index: i + 1, ok: false, companyName, username: rawUsername, orderLabel, error: "登录账号须为 11 位手机号或合法邮箱" });
      continue;
    }
    if (!effectiveAllowShared) {
      if (seenInBatch.has(contact.normalized)) {
        results.push({ index: i + 1, ok: false, companyName, username: contact.normalized, orderLabel, error: "本次批量列表中存在重复账号" });
        continue;
      }
      seenInBatch.add(contact.normalized);
    }

    let effectivePassword = rowPwd || sharedPwd;
    if (!effectivePassword && autoGeneratePassword) {
      effectivePassword = generateInitialClientPassword(10);
    }
    if (!effectivePassword || effectivePassword.length < 8) {
      results.push({ index: i + 1, ok: false, companyName, username: contact.normalized, orderLabel, error: "初始密码至少 8 位" });
      continue;
    }
    candidates.push({ index: i + 1, companyName, contact, effectivePassword, orderLabel });
  }

  // 一次批量查重，避免在 2核2G 主机上产生 100 次串行 SELECT
  const existingUsernames = new Set();
  const existingPhones = new Set();
  const existingEmails = new Set();
  if (candidates.length > 0) {
    const usernames = [...new Set(candidates.map(c => c.contact.normalized))];
    const phones = [...new Set(candidates.map(c => c.contact.phone).filter(Boolean))];
    const emails = [...new Set(candidates.map(c => c.contact.email).filter(Boolean))];
    const existingRes = await pool.query(
      `SELECT username, phone, lower(email) AS email FROM users
        WHERE username = ANY($1::text[])
           OR (phone <> '' AND phone = ANY($2::text[]))
           OR (email <> '' AND lower(email) = ANY($3::text[]))`,
      [usernames, phones, emails],
    );
    for (const row of existingRes.rows || []) {
      if (row.username) existingUsernames.add(String(row.username));
      if (row.phone) existingPhones.add(String(row.phone));
      if (row.email) existingEmails.add(String(row.email).toLowerCase());
    }
  }

  const batchHasher = hashPasswordFn || (raw => bcrypt.hash(raw, BATCH_SALT_ROUNDS));

  for (const cand of candidates) {
    const { index, companyName, contact, effectivePassword, orderLabel } = cand;
    if (
      !effectiveAllowShared && (
        existingUsernames.has(contact.normalized)
        || (contact.phone && existingPhones.has(contact.phone))
        || (contact.email && existingEmails.has(contact.email))
      )
    ) {
      results.push({ index, ok: false, companyName, username: contact.normalized, orderLabel, error: "该手机号或邮箱已被注册" });
      continue;
    }

    const allocatedUsername = effectiveAllowShared
      ? allocateUniqueUsername(contact.normalized, existingUsernames)
      : contact.normalized;

    try {
      // 每条间主动让出事件循环，避免纯 JS bcrypt 阻塞其他在线用户的请求
      await new Promise(resolve => setImmediate(resolve));
      const client = await createClientAccount({
        username: contact.normalized,
        resolvedUsername: allocatedUsername,
        allowSharedContact: effectiveAllowShared,
        password: effectivePassword,
        managerUserId,
        tokenBudget,
        billingLimit,
        orderLabel,
        companyName,
        exportUnlocked,
        pool,
        hashPasswordFn: batchHasher,
      });
      existingUsernames.add(client.username || allocatedUsername);
      if (contact.phone) existingPhones.add(contact.phone);
      if (contact.email) existingEmails.add(contact.email);
      results.push({
        index,
        ok: true,
        companyName: client.company_name || companyName,
        username: client.username,
        contact: contact.normalized,
        orderLabel: client.order_label || orderLabel,
        initialPassword: effectivePassword,
        client,
      });
    } catch (error) {
      const msg = /duplicate key|unique/i.test(String(error?.message || "")) ? "该手机号或邮箱已被注册" : (error?.message || "创建失败");
      results.push({ index, ok: false, companyName, username: allocatedUsername, orderLabel, error: msg });
    }
  }

  results.sort((a, b) => a.index - b.index);

  const created = results.filter(r => r.ok);
  const failed = results.filter(r => !r.ok);
  return {
    total: results.length,
    createdCount: created.length,
    failedCount: failed.length,
    created,
    failed,
    results,
  };
}

export async function updateClientAccount(userId, { managerUserId, accountStatus, tokenBudget, billingLimit, orderLabel } = {}) {
  const id = Number(userId);
  if (!Number.isInteger(id) || id < 1) throw new Error("客户账号编号无效");
  const managerId = Number(managerUserId) || null;
  const budget = Number(tokenBudget);
  const limit = Number(billingLimit);
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > 1000000000) throw new Error("令牌额度须为 1–10 亿的整数");
  if (!Number.isFinite(limit) || limit < 0 || limit > 100000000) throw new Error("计费上限无效");
  if (!["active", "revoked"].includes(accountStatus)) throw new Error("账号状态无效");
  const result = await POOL.query(
    `UPDATE users SET manager_user_id = $2, account_status = $3, token_budget = $4, billing_limit = $5,
       order_label = $6 WHERE id = $1 AND role = 'client'
     RETURNING id, username, role, account_status, manager_user_id, token_budget, billing_limit, order_label`,
    [id, managerId, accountStatus, budget, limit, String(orderLabel || "").trim().slice(0, 160)],
  );
  if (!result.rows[0]) throw new Error("客户账号不存在");
  return result.rows[0];
}

export async function convertLegacyClient(userId, managerUserId) {
  const managerId = Number(managerUserId);
  if (!Number.isInteger(managerId) || managerId < 1) throw new Error("请选择负责员工");
  const manager = await POOL.query("SELECT id FROM users WHERE id = $1 AND role = 'staff' AND account_status = 'active'", [managerId]);
  if (!manager.rows[0]) throw new Error("负责员工不存在或已停用");
  const result = await POOL.query(
    `UPDATE users SET role = 'client', manager_user_id = $2, login_enabled = FALSE
      WHERE id = $1 AND role = 'employee'
      RETURNING id, username, role, account_status, manager_user_id, token_budget, billing_limit, order_label`,
    [Number(userId), managerId],
  );
  if (!result.rows[0]) throw new Error("待迁移客户账号不存在");
  return result.rows[0];
}

export function issueClientWorkspaceToken(staffId, clientId) {
  if (!JWT_SECRET) throw new Error("服务端未配置 JWT_SECRET");
  return jwt.sign({ userId: clientId, actorUserId: staffId, purpose: "client-workspace" }, JWT_SECRET, { expiresIn: JWT_EXPIRE });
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

export async function login(username, password, { selectedUserId = null } = {}) {
  if (!JWT_SECRET) throw new Error("服务端未配置 JWT_SECRET");
  if (!username || !password) throw new Error("用户名和密码不能为空");

  const identifier = String(username || "").trim();
  const compactPhone = identifier.replace(/[\s-]+/g, "").replace(/^\+?86/, "");
  const result = await POOL.query(
    `SELECT id, username, password_hash, role, account_status, login_enabled, last_login_at,
            display_name, company_name, phone, email, avatar_data, export_unlocked, trial_generate_used
       FROM users
      WHERE username = $1
         OR (phone <> '' AND phone = $2)
         OR (email <> '' AND lower(email) = lower($1))
      ORDER BY (username = $1) DESC, id ASC
      LIMIT 50`,
    [identifier, compactPhone],
  );
  if (result.rows.length === 0) throw new Error("用户名或密码错误");

  const exactSubAccount = identifier.includes("#")
    ? result.rows.find(r => r.username === identifier)
    : null;
  const targetPool = exactSubAccount
    ? [exactSubAccount]
    : (selectedUserId ? result.rows.filter(r => Number(r.id) === Number(selectedUserId)) : result.rows);
  if (targetPool.length === 0) throw new Error("所选企业账号不存在或与当前登录信息不匹配");

  const matched = [];
  let hasDisabled = false;
  let hasRevoked = false;
  for (const row of targetPool) {
    if (row.account_status !== "active") { hasRevoked = true; continue; }
    if (!row.login_enabled) { hasDisabled = true; continue; }
    const valid = await bcrypt.compare(password, row.password_hash);
    if (valid) matched.push(row);
  }
  if (matched.length === 0) {
    if (hasRevoked && targetPool.length === 1) throw new Error("账号已停用，请联系工作人员");
    if (hasDisabled && targetPool.length === 1) throw new Error("该客户工作区不支持直接登录，请由负责员工进入");
    throw new Error("用户名或密码错误");
  }
  if (matched.length > 1 && !selectedUserId) {
    return {
      selectAccount: true,
      accounts: matched.map(u => ({
        id: u.id,
        username: u.username,
        company_name: u.company_name || u.username,
        role: u.role,
      })),
    };
  }

  const user = matched[0];
  const firstLogin = !user.last_login_at;
  await POOL.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [user.id]);

  const token = jwt.sign({ userId: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRE });
  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      account_status: user.account_status,
      first_login: firstLogin,
      display_name: user.display_name || "",
      company_name: user.company_name || "",
      phone: user.phone || "",
      email: user.email || "",
      avatar_data: user.avatar_data || "",
      export_unlocked: user.export_unlocked !== false,
      trial_generate_used: Number(user.trial_generate_used || 0),
    },
  };
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

export async function getUserById(userId) {
  const result = await POOL.query("SELECT id, username, role, account_status, manager_user_id, login_enabled, token_budget, billing_enabled, billing_limit, order_label, display_name, company_name, phone, email, avatar_data, export_unlocked, unlocked_at, trial_generate_used, trial_generate_batch_id, created_at, last_login_at FROM users WHERE id = $1", [userId]);
  return result.rows[0] || null;
}
