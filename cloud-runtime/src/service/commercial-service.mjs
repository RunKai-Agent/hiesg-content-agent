import crypto from "node:crypto";
import POOL from "../db/pool.mjs";

export const DEFAULT_SERVICE_QR_URL = "/assets/service-qr-default.svg";
export const DEFAULT_SERVICE_QR_NOTE = "请使用微信扫描上方二维码添加专属客服，告知您的企业或登录账号名称，审核确认后即刻为您解锁 Word 导出、预览打印与不限次 AI 生成权限。";

const ALLOWED_AVATAR_RE = /^data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i;
const MAX_AVATAR_BYTES = 480_000;
const MAX_QR_BYTES = 900_000;

function cleanText(value, max = 200) {
  return String(value ?? "").replace(/\r\n?/gu, "\n").trim().slice(0, max);
}

export function isLockedClientSelf(req) {
  return Boolean(req && req.role === "client" && !req.isDelegated && req.account?.export_unlocked === false);
}

export async function notifyUser(userId, { category = "system", title, body = "", meta = {} } = {}, pool = POOL) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid < 1 || !title) return null;
  const result = await pool.query(
    `INSERT INTO user_notifications (user_id, category, title, body, meta)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id, user_id, category, title, body, meta, is_read, created_at`,
    [uid, cleanText(category, 40) || "system", cleanText(title, 180), cleanText(body, 2000), JSON.stringify(meta || {})],
  );
  return result.rows[0] || null;
}

export async function notifyStaffAndOwners({ category = "client", title, body = "", meta = {}, dedupKey = "", dedupMinutes = 10 } = {}, pool = POOL) {
  if (!title) return 0;
  if (dedupKey) {
    const recent = await pool.query(
      `SELECT 1 FROM user_notifications
        WHERE category = $1
          AND meta->>'dedupKey' = $2
          AND created_at >= NOW() - ($3::int * INTERVAL '1 minute')
        LIMIT 1`,
      [cleanText(category, 40) || "client", String(dedupKey), Math.max(1, Number(dedupMinutes) || 10)],
    ).catch(() => ({ rows: [] }));
    if (recent.rows.length > 0) return 0;
  }
  const recipients = await pool.query(
    "SELECT id FROM users WHERE role IN ('staff', 'owner') AND account_status = 'active'",
  );
  let count = 0;
  const payloadMeta = dedupKey ? { ...(meta || {}), dedupKey } : (meta || {});
  for (const row of recipients.rows) {
    await notifyUser(row.id, { category, title, body, meta: payloadMeta }, pool);
    count += 1;
  }
  return count;
}

export async function listUserNotifications(userId, { limit = 30 } = {}, pool = POOL) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
  const [rowsRes, unreadRes] = await Promise.all([
    pool.query(
      `SELECT id, category, title, body, meta, is_read, created_at
         FROM user_notifications
        WHERE user_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2`,
      [userId, safeLimit],
    ),
    pool.query(
      "SELECT COUNT(*)::INT AS count FROM user_notifications WHERE user_id = $1 AND is_read = FALSE",
      [userId],
    ),
  ]);
  return {
    items: rowsRes.rows,
    unreadCount: Number(unreadRes.rows[0]?.count || 0),
  };
}

export async function markNotificationRead(userId, notificationId, pool = POOL) {
  const id = Number(notificationId);
  if (!Number.isInteger(id) || id < 1) throw new Error("通知编号无效");
  await pool.query(
    "UPDATE user_notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2",
    [id, userId],
  );
  return { id, is_read: true };
}

export async function markAllNotificationsRead(userId, pool = POOL) {
  const res = await pool.query(
    "UPDATE user_notifications SET is_read = TRUE WHERE user_id = $1 AND is_read = FALSE",
    [userId],
  );
  return { updated: res.rowCount || 0 };
}

export async function getUserProfile(userId, pool = POOL) {
  const res = await pool.query(
    `SELECT id, username, role, account_status, order_label,
            display_name, company_name, phone, email, avatar_data,
            export_unlocked, unlocked_at, trial_generate_used, created_at, last_login_at
       FROM users WHERE id = $1`,
    [userId],
  );
  return res.rows[0] || null;
}

export async function updateUserProfile(userId, { displayName, companyName, phone, avatarData } = {}, pool = POOL) {
  const fields = [];
  const params = [userId];
  let idx = 2;

  if (displayName !== undefined) {
    fields.push(`display_name = $${idx++}`);
    params.push(cleanText(displayName, 80));
  }
  if (companyName !== undefined) {
    fields.push(`company_name = $${idx++}`);
    params.push(cleanText(companyName, 160));
  }
  if (phone !== undefined) {
    fields.push(`phone = $${idx++}`);
    params.push(cleanText(phone, 40));
  }
  if (avatarData !== undefined) {
    const raw = String(avatarData || "").trim();
    if (raw) {
      if (!ALLOWED_AVATAR_RE.test(raw)) throw new Error("头像格式仅支持 PNG、JPEG、WebP 图片");
      if (raw.length > MAX_AVATAR_BYTES) throw new Error("头像图片过大，请选择较小的图片或重新裁剪");
    }
    fields.push(`avatar_data = $${idx++}`);
    params.push(raw);
  }
  if (!fields.length) return getUserProfile(userId, pool);

  const res = await pool.query(
    `UPDATE users SET ${fields.join(", ")} WHERE id = $1
     RETURNING id, username, role, account_status, order_label,
               display_name, company_name, phone, avatar_data,
               export_unlocked, unlocked_at, trial_generate_used, created_at, last_login_at`,
    params,
  );
  return res.rows[0] || null;
}

export async function unlockClientAccount(clientId, actorUserId, { unlocked = true } = {}, pool = POOL) {
  const id = Number(clientId);
  if (!Number.isInteger(id) || id < 1) throw new Error("客户编号无效");
  const flag = Boolean(unlocked);
  const res = await pool.query(
    `UPDATE users
        SET export_unlocked = $2,
            unlocked_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
            unlocked_by = CASE WHEN $2 THEN $3 ELSE NULL END
      WHERE id = $1 AND role = 'client'
     RETURNING id, username, order_label, account_status, export_unlocked, unlocked_at, unlocked_by, trial_generate_used`,
    [id, flag, actorUserId || null],
  );
  const client = res.rows[0];
  if (!client) throw new Error("客户账号不存在");
  if (flag) {
    await notifyUser(client.id, {
      category: "unlock",
      title: "账号已解锁，完整功能已开通",
      body: "您的企业账号已完成解锁，现可正常使用 Word 导出、报告预览打印以及不限次 AI 生成功能。",
      meta: { unlockedBy: actorUserId || null },
    }, pool).catch(() => {});
  }
  return client;
}

/**
 * 原子检查并消耗未解锁客户的 1 次免费生成机会（同一 batchId 内多并发请求共享第 1 次机会）。
 */
export async function consumeClientTrialGenerate(req, sessionKey = "", pool = POOL) {
  if (!isLockedClientSelf(req)) {
    return { allowed: true, trialRemaining: null, unlocked: true };
  }
  const key = cleanText(sessionKey, 160) || `single-${crypto.randomUUID()}`;
  const res = await pool.query(
    `UPDATE users
        SET trial_generate_used = CASE WHEN trial_generate_used = 0 THEN 1 ELSE trial_generate_used END,
            trial_generate_batch_id = CASE WHEN trial_generate_used = 0 THEN $2 ELSE trial_generate_batch_id END
      WHERE id = $1
        AND role = 'client'
        AND (
          export_unlocked = TRUE
          OR trial_generate_used = 0
          OR (trial_generate_used = 1 AND trial_generate_batch_id <> '' AND trial_generate_batch_id = $2)
        )
     RETURNING id, export_unlocked, trial_generate_used, trial_generate_batch_id`,
    [req.userId, key],
  );
  if (res.rows[0]) {
    req.account.trial_generate_used = Number(res.rows[0].trial_generate_used || 0);
    req.account.trial_generate_batch_id = res.rows[0].trial_generate_batch_id || "";
    req.account.export_unlocked = Boolean(res.rows[0].export_unlocked);
    return { allowed: true, trialRemaining: res.rows[0].export_unlocked ? null : 0, unlocked: Boolean(res.rows[0].export_unlocked) };
  }
  await notifyStaffAndOwners({
    category: "unlock_request",
    title: `客户「${req.username}」触发生成解锁提醒`,
    body: `客户 ${req.username} 已用完 1 次免费试用生成，再次尝试点击开始生成时已弹出客服二维码，请及时联系跟进并在客户列表确认解锁。`,
    meta: { clientId: req.userId, clientUsername: req.username, reason: "generate_limit" },
    dedupKey: `unlock-req-${req.userId}-generate`,
    dedupMinutes: 10,
  }, pool).catch(() => {});
  return {
    allowed: false,
    code: "CLIENT_UNLOCK_REQUIRED",
    reason: "generate_limit",
    error: "免费试用生成次数已用完，请扫码联系客服解锁后继续使用",
  };
}

export async function checkClientExportAccess(req, reason = "export", pool = POOL) {
  if (!isLockedClientSelf(req)) return { allowed: true };
  await notifyStaffAndOwners({
    category: "unlock_request",
    title: `客户「${req.username}」尝试${reason === "print" ? "预览打印" : "导出 Word"}`,
    body: `未解锁客户 ${req.username} 点击了${reason === "print" ? "预览与打印" : "导出 Word"}，已展示客服联系二维码，请在确认后于客户列表点击解锁。`,
    meta: { clientId: req.userId, clientUsername: req.username, reason },
    dedupKey: `unlock-req-${req.userId}-${reason}`,
    dedupMinutes: 10,
  }, pool).catch(() => {});
  return {
    allowed: false,
    code: "CLIENT_UNLOCK_REQUIRED",
    reason,
    error: reason === "print"
      ? "当前账号尚未解锁，请扫码联系客服解锁后使用预览与打印功能"
      : "当前账号尚未解锁，请扫码联系客服解锁后导出 Word 报告",
  };
}

export async function listAnnouncements({ includeDrafts = false } = {}, pool = POOL) {
  const where = includeDrafts ? "" : "WHERE published = TRUE";
  const res = await pool.query(
    `SELECT id, kind, badge, title, summary, content, link_url, pinned, published, sort_order, created_at, updated_at
       FROM home_announcements
      ${where}
      ORDER BY pinned DESC, sort_order ASC, created_at DESC, id DESC
      LIMIT 30`,
  );
  return res.rows;
}

export async function createAnnouncement({ kind = "article", badge = "", title, summary = "", content = "", linkUrl = "", pinned = false, published = true, sortOrder = 0, createdBy = null } = {}, pool = POOL) {
  const normalizedKind = ["promo", "notice", "article"].includes(kind) ? kind : "article";
  const cleanTitle = cleanText(title, 200);
  if (!cleanTitle) throw new Error("标题不能为空");
  const res = await pool.query(
    `INSERT INTO home_announcements (kind, badge, title, summary, content, link_url, pinned, published, sort_order, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [normalizedKind, cleanText(badge, 40), cleanTitle, cleanText(summary, 500), cleanText(content, 10000), cleanText(linkUrl, 500), Boolean(pinned), published !== false, Number(sortOrder) || 0, createdBy || null],
  );
  return res.rows[0];
}

export async function updateAnnouncement(id, changes = {}, pool = POOL) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw new Error("公告编号无效");
  const fields = ["updated_at = NOW()"];
  const params = [numId];
  let idx = 2;
  if (changes.kind !== undefined && ["promo", "notice", "article"].includes(changes.kind)) { fields.push(`kind = $${idx++}`); params.push(changes.kind); }
  if (changes.badge !== undefined) { fields.push(`badge = $${idx++}`); params.push(cleanText(changes.badge, 40)); }
  if (changes.title !== undefined) { const t = cleanText(changes.title, 200); if (!t) throw new Error("标题不能为空"); fields.push(`title = $${idx++}`); params.push(t); }
  if (changes.summary !== undefined) { fields.push(`summary = $${idx++}`); params.push(cleanText(changes.summary, 500)); }
  if (changes.content !== undefined) { fields.push(`content = $${idx++}`); params.push(cleanText(changes.content, 10000)); }
  if (changes.linkUrl !== undefined) { fields.push(`link_url = $${idx++}`); params.push(cleanText(changes.linkUrl, 500)); }
  if (changes.pinned !== undefined) { fields.push(`pinned = $${idx++}`); params.push(Boolean(changes.pinned)); }
  if (changes.published !== undefined) { fields.push(`published = $${idx++}`); params.push(Boolean(changes.published)); }
  if (changes.sortOrder !== undefined) { fields.push(`sort_order = $${idx++}`); params.push(Number(changes.sortOrder) || 0); }
  const res = await pool.query(`UPDATE home_announcements SET ${fields.join(", ")} WHERE id = $1 RETURNING *`, params);
  if (!res.rows[0]) throw new Error("公告不存在");
  return res.rows[0];
}

export async function deleteAnnouncement(id, pool = POOL) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw new Error("公告编号无效");
  const res = await pool.query("DELETE FROM home_announcements WHERE id = $1 RETURNING id", [numId]);
  if (!res.rows[0]) throw new Error("公告不存在");
  return { id: numId, deleted: true };
}

export async function getServiceQrConfig(pool = POOL) {
  const res = await pool.query("SELECT key, value, updated_at FROM system_settings WHERE key IN ('customer_service_qr', 'customer_service_note')");
  const map = new Map(res.rows.map(r => [r.key, r.value]));
  const customQr = String(map.get("customer_service_qr") || "").trim();
  const note = String(map.get("customer_service_note") || "").trim() || DEFAULT_SERVICE_QR_NOTE;
  return {
    qrUrl: customQr || DEFAULT_SERVICE_QR_URL,
    isCustom: Boolean(customQr),
    note,
  };
}

export async function saveServiceQrConfig({ qrData, note, updatedBy = null } = {}, pool = POOL) {
  if (qrData !== undefined) {
    const raw = String(qrData || "").trim();
    if (raw) {
      if (!ALLOWED_AVATAR_RE.test(raw)) throw new Error("二维码图片仅支持 PNG、JPEG、WebP 或 SVG 格式");
      if (raw.length > MAX_QR_BYTES) throw new Error("二维码图片过大，请控制在 600KB 以内");
    }
    await pool.query(
      `INSERT INTO system_settings (key, value, updated_by, updated_at)
       VALUES ('customer_service_qr', $1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [raw, updatedBy || null],
    );
  }
  if (note !== undefined) {
    await pool.query(
      `INSERT INTO system_settings (key, value, updated_by, updated_at)
       VALUES ('customer_service_note', $1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [cleanText(note, 500), updatedBy || null],
    );
  }
  return getServiceQrConfig(pool);
}
