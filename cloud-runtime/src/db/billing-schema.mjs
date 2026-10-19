export async function ensureBillingCostPrecision(pool) {
  const result = await pool.query("SELECT numeric_precision, numeric_scale FROM information_schema.columns WHERE table_schema='public' AND table_name='usage_logs' AND column_name='cost'");
  const column = result.rows[0];
  if (column && Number(column.numeric_scale) < 12) {
    // Widen storage only: never recompute or update historical charges.
    const size = await pool.query("SELECT pg_total_relation_size('usage_logs') AS bytes");
    if (Number(size.rows[0].bytes) > 64 * 1024 * 1024) throw new Error('用量表超过64MB，请在维护窗口执行费用精度迁移；本次启动不自动长时间重写');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='30s'");
      await client.query('ALTER TABLE usage_logs ALTER COLUMN cost TYPE NUMERIC(24,12)');
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }
}
