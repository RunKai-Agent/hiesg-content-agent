import POOL from "../db/pool.mjs";
import { getProvider, getPricing } from "./model-service.mjs";

export async function recordUsage(userId, taskType, usage) {
  const { provider, model } = getProvider(taskType);
  const pricing = getPricing(taskType);
  const cost = provider.calculateCost(usage);

  await POOL.query(
    `INSERT INTO usage_logs (user_id, task_type, provider_id, model, input_tokens, output_tokens, cost)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [userId, taskType, provider.id, model, usage.inputTokens, usage.outputTokens, cost]
  );

  return { cost, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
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
