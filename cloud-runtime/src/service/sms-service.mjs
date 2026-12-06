import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import POOL from "../db/pool.mjs";

const CHINA_MOBILE_RE = /^1[3-9]\d{9}$/;
const CODE_TTL_MINUTES = 5;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_IP_PER_HOUR = 20;
const MAX_VERIFY_ATTEMPTS = 5;

const sha256Hex = value => crypto.createHash("sha256").update(String(value)).digest("hex");
const hmacSha256 = (key, msg, encoding = undefined) => crypto.createHmac("sha256", key).update(String(msg)).digest(encoding);

export function normalizeChinaMobile(value) {
  const raw = String(value ?? "").trim().replace(/[\s-]+/g, "").replace(/^\+?86/, "");
  return CHINA_MOBILE_RE.test(raw) ? raw : "";
}

export function hashVerificationCode(phone, code) {
  const pepper = process.env.JWT_SECRET || "hiesg-sms-pepper";
  return sha256Hex(`${pepper}:sms:${phone}:${String(code).trim()}`);
}

export function isTencentSmsConfigured(env = process.env) {
  return Boolean(
    String(env.TENCENT_SMS_SECRET_ID || "").trim()
    && String(env.TENCENT_SMS_SECRET_KEY || "").trim()
    && String(env.TENCENT_SMS_SDK_APP_ID || "").trim()
    && String(env.TENCENT_SMS_SIGN_NAME || "").trim()
    && String(env.TENCENT_SMS_TEMPLATE_ID || "").trim()
  );
}

/**
 * 零依赖腾讯云 SMS v3 (TC3-HMAC-SHA256) 发送器
 */
export async function sendViaTencentSms({ phone, code, ttlMinutes = CODE_TTL_MINUTES, env = process.env, fetchFn = fetch }) {
  const secretId = String(env.TENCENT_SMS_SECRET_ID || "").trim();
  const secretKey = String(env.TENCENT_SMS_SECRET_KEY || "").trim();
  const sdkAppId = String(env.TENCENT_SMS_SDK_APP_ID || "").trim();
  const signName = String(env.TENCENT_SMS_SIGN_NAME || "").trim();
  const templateId = String(env.TENCENT_SMS_TEMPLATE_ID || "").trim();
  const region = String(env.TENCENT_SMS_REGION || "ap-guangzhou").trim();

  if (!secretId || !secretKey || !sdkAppId || !signName || !templateId) {
    if (env.SMS_DEV_LOG_ONLY === "1") {
      console.log(`[SMS_DEV_LOG] phone=+86${phone} code=${code} ttl=${ttlMinutes}m`);
      return { provider: "dev-log", requestId: `dev-${Date.now()}` };
    }
    throw Object.assign(new Error("短信验证码服务尚未配置，请先使用账号密码登录或联系管理员配置腾讯云短信"), {
      statusCode: 503,
      code: "SMS_NOT_CONFIGURED",
    });
  }

  const host = "sms.tencentcloudapi.com";
  const service = "sms";
  const action = "SendSms";
  const version = "2021-01-11";
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);

  const payloadObj = {
    PhoneNumberSet: [`+86${phone}`],
    SmsSdkAppId: sdkAppId,
    SignName: signName,
    TemplateId: templateId,
    TemplateParamSet: [String(code), String(ttlMinutes)],
  };
  const payload = JSON.stringify(payloadObj);
  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${sha256Hex(payload)}`;
  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = `TC3-HMAC-SHA256\n${timestamp}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;

  const secretDate = hmacSha256(`TC3${secretKey}`, date);
  const secretService = hmacSha256(secretDate, service);
  const secretSigning = hmacSha256(secretService, "tc3_request");
  const signature = hmacSha256(secretSigning, stringToSign, "hex");
  const authorization = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetchFn(`https://${host}`, {
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Type": "application/json; charset=utf-8",
      Host: host,
      "X-TC-Action": action,
      "X-TC-Timestamp": String(timestamp),
      "X-TC-Version": version,
      "X-TC-Region": region,
    },
    body: payload,
  });
  const body = await res.json().catch(() => ({}));
  const statusItem = body?.Response?.SendStatusSet?.[0];
  if (!res.ok || body?.Response?.Error || (statusItem && statusItem.Code !== "Ok")) {
    const errMsg = body?.Response?.Error?.Message || statusItem?.Message || `HTTP ${res.status}`;
    throw Object.assign(new Error(`短信发送失败：${errMsg}`), { statusCode: 502, code: "SMS_SEND_FAILED" });
  }
  return { provider: "tencent-sms", requestId: body?.Response?.RequestId || "" };
}

export async function sendLoginVerificationCode({ phone, requestIp = "", pool = POOL, smsSender = sendViaTencentSms, env = process.env } = {}) {
  const mobile = normalizeChinaMobile(phone);
  if (!mobile) {
    throw Object.assign(new Error("请输入有效的 11 位中国大陆手机号"), { statusCode: 400, code: "INVALID_PHONE" });
  }

  // 检查短信能力是否可用（避免没开通短信时写入无效记录）
  if (!isTencentSmsConfigured(env) && env.SMS_DEV_LOG_ONLY !== "1" && smsSender === sendViaTencentSms) {
    throw Object.assign(new Error("短信验证码服务尚未配置，请先使用账号密码登录或联系管理员配置腾讯云短信"), {
      statusCode: 503,
      code: "SMS_NOT_CONFIGURED",
    });
  }

  // 查找绑定的有效账号（按 phone 或 username）
  const userRes = await pool.query(
    `SELECT id, username, role, account_status, login_enabled
       FROM users
      WHERE (phone = $1 OR username = $1)
      LIMIT 1`,
    [mobile],
  );
  const user = userRes.rows[0];
  if (!user) {
    throw Object.assign(new Error("该手机号尚未开通账号，请联系工作人员创建"), { statusCode: 404, code: "ACCOUNT_NOT_FOUND" });
  }
  if (user.account_status !== "active") {
    throw Object.assign(new Error("账号已停用，请联系工作人员"), { statusCode: 403, code: "ACCOUNT_REVOKED" });
  }
  if (!user.login_enabled) {
    throw Object.assign(new Error("该账号不支持直接登录，请由负责员工进入"), { statusCode: 403, code: "LOGIN_DISABLED" });
  }

  // 60 秒单手机号冷却校验
  const cooldownRes = await pool.query(
    `SELECT EXTRACT(EPOCH FROM (NOW() - created_at))::INT AS elapsed
       FROM auth_verification_codes
      WHERE target = $1 AND purpose = 'login' AND created_at >= NOW() - INTERVAL '60 seconds'
      ORDER BY created_at DESC LIMIT 1`,
    [mobile],
  );
  if (cooldownRes.rows[0]) {
    const wait = Math.max(1, RESEND_COOLDOWN_SECONDS - Number(cooldownRes.rows[0].elapsed || 0));
    throw Object.assign(new Error(`发送过于频繁，请 ${wait} 秒后再试`), { statusCode: 429, code: "RATE_LIMITED", retryAfter: wait });
  }

  // 单 IP 每小时防刷限流
  const ip = String(requestIp || "").trim().slice(0, 80);
  if (ip) {
    const ipRes = await pool.query(
      `SELECT COUNT(*)::INT AS cnt
         FROM auth_verification_codes
        WHERE request_ip = $1 AND created_at >= NOW() - INTERVAL '1 hour'`,
      [ip],
    );
    if (Number(ipRes.rows[0]?.cnt || 0) >= MAX_IP_PER_HOUR) {
      throw Object.assign(new Error("当前网络请求验证码次数过多，请稍后再试"), { statusCode: 429, code: "IP_RATE_LIMITED" });
    }
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const codeHash = hashVerificationCode(mobile, code);
  await smsSender({ phone: mobile, code, ttlMinutes: CODE_TTL_MINUTES, env });

  await pool.query(
    `INSERT INTO auth_verification_codes (target, channel, purpose, code_hash, expires_at, request_ip)
     VALUES ($1, 'sms', 'login', $2, NOW() + ($3::int * INTERVAL '1 minute'), $4)`,
    [mobile, codeHash, CODE_TTL_MINUTES, ip],
  );

  return { sent: true, cooldownSeconds: RESEND_COOLDOWN_SECONDS, ttlMinutes: CODE_TTL_MINUTES };
}

export async function verifyLoginVerificationCode({ phone, code, pool = POOL, env = process.env } = {}) {
  const JWT_SECRET = env.JWT_SECRET || (env.NODE_ENV === "production" ? "" : "hiesg-local-development-only");
  const JWT_EXPIRE = env.JWT_EXPIRE || "24h";
  if (!JWT_SECRET) throw Object.assign(new Error("服务端未配置 JWT_SECRET"), { statusCode: 500 });

  const mobile = normalizeChinaMobile(phone);
  const cleanCode = String(code ?? "").trim();
  if (!mobile) throw Object.assign(new Error("请输入有效的 11 位手机号"), { statusCode: 400 });
  if (!/^\d{6}$/.test(cleanCode)) throw Object.assign(new Error("请输入 6 位数字验证码"), { statusCode: 400 });

  const codeRes = await pool.query(
    `SELECT id, code_hash, attempts, expires_at, consumed_at
       FROM auth_verification_codes
      WHERE target = $1 AND purpose = 'login' AND consumed_at IS NULL AND expires_at > NOW()
      ORDER BY created_at DESC LIMIT 1`,
    [mobile],
  );
  const record = codeRes.rows[0];
  if (!record) {
    throw Object.assign(new Error("验证码无效或已过期，请重新获取"), { statusCode: 400, code: "CODE_EXPIRED" });
  }
  if (Number(record.attempts || 0) >= MAX_VERIFY_ATTEMPTS) {
    await pool.query("UPDATE auth_verification_codes SET consumed_at = NOW() WHERE id = $1", [record.id]);
    throw Object.assign(new Error("验证码错误次数过多，请重新获取"), { statusCode: 400, code: "CODE_LOCKED" });
  }

  const expectedHash = hashVerificationCode(mobile, cleanCode);
  const matched = expectedHash.length === String(record.code_hash || "").length
    && crypto.timingSafeEqual(Buffer.from(expectedHash, "utf8"), Buffer.from(String(record.code_hash), "utf8"));

  if (!matched) {
    const nextAttempts = Number(record.attempts || 0) + 1;
    await pool.query(
      "UPDATE auth_verification_codes SET attempts = $2, consumed_at = CASE WHEN $2 >= $3 THEN NOW() ELSE consumed_at END WHERE id = $1",
      [record.id, nextAttempts, MAX_VERIFY_ATTEMPTS],
    );
    throw Object.assign(new Error("验证码错误，请检查后重试"), { statusCode: 400, code: "CODE_MISMATCH" });
  }

  await pool.query("UPDATE auth_verification_codes SET consumed_at = NOW() WHERE id = $1", [record.id]);

  const userRes = await pool.query(
    `SELECT id, username, role, account_status, login_enabled, last_login_at,
            display_name, company_name, phone, email, avatar_data, export_unlocked, trial_generate_used
       FROM users
      WHERE (phone = $1 OR username = $1)
      LIMIT 1`,
    [mobile],
  );
  const user = userRes.rows[0];
  if (!user || user.account_status !== "active" || !user.login_enabled) {
    throw Object.assign(new Error("账号状态异常，请联系工作人员"), { statusCode: 403 });
  }

  const firstLogin = !user.last_login_at;
  await pool.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [user.id]);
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
