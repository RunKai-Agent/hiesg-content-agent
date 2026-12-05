import POOL from "../db/pool.mjs";
import crypto from "node:crypto";
import { getProvider } from "./model-service.mjs";
import { normalizeUsage } from './usage-pricing.mjs';

export async function assertUsageAllowance(userId, estimatedTokens = 0) {
  const result = await POOL.query(
    `SELECT u.account_status, u.token_budget, u.billing_enabled, u.billing_limit,
            COALESCE(SUM(ul.input_tokens + ul.output_tokens), 0)::BIGINT AS used_tokens,
            COALESCE(SUM(ul.cost), 0)::DECIMAL(12,4) AS total_cost
       FROM users u
       LEFT JOIN usage_logs ul ON ul.user_id = u.id
      WHERE u.id = $1
      GROUP BY u.id, u.account_status, u.token_budget, u.billing_enabled, u.billing_limit`,
    [userId],
  );
  const account = result.rows[0];
  if (!account) throw Object.assign(new Error("账号不存在"), { statusCode: 403, code: "ACCOUNT_NOT_FOUND" });
  if (account.account_status !== "active") throw Object.assign(new Error("账号已停用，请联系工作人员"), { statusCode: 403, code: "ACCOUNT_REVOKED" });
  const usedTokens = Number(account.used_tokens || 0);
  const tokenBudget = Number(account.token_budget || 0);
  const totalCost = Number(account.total_cost || 0);
  const requested = Math.max(0, Number(estimatedTokens) || 0);
  const pending = await POOL.query("SELECT COALESCE(SUM(reserved_tokens), 0)::BIGINT AS tokens FROM usage_reservations WHERE user_id = $1 AND expires_at > NOW()", [userId]);
  const reservedTokens = Number(pending.rows[0]?.tokens || 0);
  if (tokenBudget > 0 && usedTokens + reservedTokens + requested > tokenBudget) {
    throw Object.assign(new Error(`已达到本账号令牌预算墙（${usedTokens}/${tokenBudget} tokens），请联系工作人员调整额度`), { statusCode: 429, code: "TOKEN_BUDGET_EXCEEDED" });
  }
  const billingLimit = Number(account.billing_limit || 0);
  if (account.billing_enabled && billingLimit > 0 && totalCost >= billingLimit) {
    throw Object.assign(new Error(`已达到本账号计费上限（${totalCost.toFixed(4)}/${billingLimit.toFixed(4)}），请联系工作人员处理`), { statusCode: 429, code: "BILLING_LIMIT_EXCEEDED" });
  }
  return { usedTokens, reservedTokens, tokenBudget, totalCost, billingLimit, billingEnabled: account.billing_enabled };
}

export async function reserveUsageAllowance(userId, estimatedTokens) {
  const requested = Math.max(1, Math.ceil(Number(estimatedTokens) || 0));
  const client = await POOL.connect();
  try {
    await client.query("BEGIN");
    const accountResult = await client.query("SELECT account_status, token_budget, billing_enabled, billing_limit FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const account = accountResult.rows[0];
    if (!account || account.account_status !== "active") throw Object.assign(new Error("客户工作区已停用"), { statusCode: 403 });
    await client.query("DELETE FROM usage_reservations WHERE user_id = $1 AND expires_at <= NOW()", [userId]);
    const usage = await client.query("SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::BIGINT AS used_tokens, COALESCE(SUM(cost), 0)::DECIMAL(12,4) AS total_cost FROM usage_logs WHERE user_id = $1", [userId]);
    const reserved = await client.query("SELECT COALESCE(SUM(reserved_tokens), 0)::BIGINT AS tokens FROM usage_reservations WHERE user_id = $1 AND expires_at > NOW()", [userId]);
    const usedTokens = Number(usage.rows[0].used_tokens);
    const pendingTokens = Number(reserved.rows[0].tokens);
    const budget = Number(account.token_budget);
    if (budget > 0 && usedTokens + pendingTokens + requested > budget) {
      throw Object.assign(new Error(`已达到当前客户的令牌额度（已使用 ${usedTokens} / 上限 ${budget}）`), { statusCode: 429, code: "TOKEN_BUDGET_EXCEEDED" });
    }
    if (account.billing_enabled && Number(account.billing_limit) > 0 && Number(usage.rows[0].total_cost) >= Number(account.billing_limit)) {
      throw Object.assign(new Error("已达到当前客户的计费上限"), { statusCode: 429, code: "BILLING_LIMIT_EXCEEDED" });
    }
    const id = crypto.randomUUID();
    await client.query("INSERT INTO usage_reservations (id, user_id, reserved_tokens) VALUES ($1, $2, $3)", [id, userId, requested]);
    await client.query("COMMIT");
    return id;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

export async function releaseUsageReservation(userId, reservationId) {
  if (!reservationId) return;
  await POOL.query("DELETE FROM usage_reservations WHERE id = $1 AND user_id = $2", [reservationId, userId]);
}

export async function recordUsage(userId, taskType, usage, { actorUserId = null, reservationId = null, ledgerTxId = null, agentRunId = null } = {}) {
  const { provider, model, imageModel } = getProvider(taskType);
  const normalized = normalizeUsage(usage);
  if (!normalized.usageComplete && normalized.reportedTotalTokens === null) throw new Error('模型用量不完整，保留额度预留，不记录为零费用');
  const actualModel = String(model || imageModel || provider.model || "configured-model").trim();
  const charge = provider.calculateCharge(normalized), cost = charge.cost;
  const pricingSnapshot = { model: actualModel, ...charge.snapshot, currency: provider.pricing.currency || process.env.ESG_BILLING_CURRENCY || '部署计价单位' };
  const rateIdentity = { model: actualModel, currency: pricingSnapshot.currency, mode: pricingSnapshot.calculation_mode, tariff: pricingSnapshot.tariff_version, period: pricingSnapshot.period, input: pricingSnapshot.input_price_per_token, cached: pricingSnapshot.cached_input_price_per_token, output: pricingSnapshot.output_price_per_token };
  pricingSnapshot.rate_version = crypto.createHash("sha256").update(JSON.stringify(rateIdentity)).digest("hex").slice(0, 16);

  let duplicate = false;
  const client = await POOL.connect();
  try {
    await client.query("BEGIN");
    if (reservationId) {
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      const reserved = await client.query("SELECT id FROM usage_reservations WHERE id = $1 AND user_id = $2 FOR UPDATE", [reservationId, userId]);
      if (!reserved.rows[0]) throw new Error("模型用量预留记录不存在，不能完成记账");
    }
    if (ledgerTxId) {
      const inserted = await client.query(
        `INSERT INTO usage_logs (user_id, actor_user_id, task_type, provider_id, model, input_tokens, output_tokens, cost, pricing_snapshot, ledger_tx_id, agent_run_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
         ON CONFLICT (ledger_tx_id) WHERE ledger_tx_id IS NOT NULL DO NOTHING
         RETURNING id`,
        [userId, actorUserId || userId, taskType, provider.id, actualModel, normalized.inputTokens, normalized.outputTokens, cost, JSON.stringify(pricingSnapshot), ledgerTxId, agentRunId || null],
      );
      duplicate = inserted.rows.length === 0;
    } else {
      await client.query(
        `INSERT INTO usage_logs (user_id, actor_user_id, task_type, provider_id, model, input_tokens, output_tokens, cost, pricing_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
        [userId, actorUserId || userId, taskType, provider.id, actualModel, normalized.inputTokens, normalized.outputTokens, cost, JSON.stringify(pricingSnapshot)],
      );
    }
    if (reservationId) await client.query("DELETE FROM usage_reservations WHERE id = $1 AND user_id = $2", [reservationId, userId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }

  return { cost, model: actualModel, duplicate, ...normalized };
}

export async function getUserStats(userId) {
  const result = await POOL.query(
    `SELECT
       COUNT(*)::INT as total_requests,
       SUM(input_tokens)::INT as total_input_tokens,
       SUM(output_tokens)::INT as total_output_tokens,
       SUM(cost)::DECIMAL(10,4) as total_cost,
       COUNT(*)::INT FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours') as requests_today
     FROM usage_logs WHERE user_id = $1`,
    [userId]
  );
  return result.rows[0];
}

export async function getAccountOverview(userId) {
  const [accountResult, reportsResult, recentResult] = await Promise.all([
    POOL.query(
      `SELECT u.id, u.username, u.role, u.account_status, u.token_budget, u.billing_enabled, u.billing_limit,
              u.order_label, u.created_at, u.last_login_at,
              COALESCE(SUM(ul.input_tokens + ul.output_tokens), 0)::BIGINT AS used_tokens,
              COALESCE(SUM(ul.cost), 0)::DECIMAL(12,4) AS total_cost,
              COUNT(ul.id)::INT AS total_requests
         FROM users u
         LEFT JOIN usage_logs ul ON ul.user_id = u.id
        WHERE u.id = $1
        GROUP BY u.id`,
      [userId],
    ),
    POOL.query("SELECT COUNT(*)::INT AS report_count FROM reports WHERE user_id = $1 AND status <> 'archived'", [userId]),
    POOL.query(
      `SELECT task_type, provider_id, model, input_tokens, output_tokens, cost, pricing_snapshot, created_at
         FROM usage_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
      [userId],
    ),
  ]);
  const account = accountResult.rows[0];
  if (!account) return null;
  const usedTokens = Number(account.used_tokens || 0);
  const tokenBudget = Number(account.token_budget || 0);
  const totalCost = Number(account.total_cost || 0);
  const billingLimit = Number(account.billing_limit || 0);
  return {
    account: {
      ...account,
      token_budget: tokenBudget,
      billing_limit: billingLimit,
      token_remaining: tokenBudget > 0 ? Math.max(0, tokenBudget - usedTokens) : null,
      billing_remaining: account.billing_enabled && billingLimit > 0 ? Math.max(0, billingLimit - totalCost) : null,
      report_count: Number(reportsResult.rows[0]?.report_count || 0),
    },
    recentUsage: recentResult.rows,
  };
}

export async function getUsageLogs(userId, offset = 0, limit = 50) {
  const result = await POOL.query(
    `SELECT * FROM usage_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );
  return result.rows;
}

export async function getProviderStats() {
  const result = await POOL.query(`
    SELECT provider_id, model,
      COUNT(*)::INT as requests,
      SUM(input_tokens)::INT as input_tokens,
      SUM(output_tokens)::INT as output_tokens,
      SUM(cost)::DECIMAL(10,4) as total_cost
    FROM usage_logs
    GROUP BY provider_id, model
    ORDER BY total_cost DESC
  `);
  return result.rows;
}

export async function getDailyCosts(days = 30) {
  const result = await POOL.query(`
    SELECT DATE(created_at) as date,
      COUNT(*)::INT as requests,
      SUM(input_tokens)::INT as input_tokens,
      SUM(output_tokens)::INT as output_tokens,
      SUM(cost)::DECIMAL(10,4) as total_cost
    FROM usage_logs
    WHERE created_at >= NOW() - INTERVAL '${days} days'
    GROUP BY DATE(created_at)
    ORDER BY date ASC
  `);
  return result.rows;
}

export async function getSystemStats() {
  const result = await POOL.query(`
    SELECT
      (SELECT COUNT(*)::INT FROM users) as total_users,
      (SELECT SUM(total_cost)::DECIMAL(10,4) FROM (
        SELECT SUM(cost) as total_cost FROM usage_logs GROUP BY DATE(created_at)
      ) sub) as total_revenue,
      (SELECT COUNT(*)::INT FROM usage_logs WHERE created_at >= NOW() - INTERVAL '24 hours') as requests_today
  `);
  return result.rows[0];
}
