// Backfill existing staff once, in the same transaction that adds the column.
// Never use last_login_at to complete onboarding for subsequently created staff.
export async function ensureOnboardingSchema(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='30s'");
    await client.query('SELECT pg_advisory_xact_lock(20261022, 1)');
    const existing = await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='onboarding_completed_at'");
    if (!existing.rows.length) {
      await client.query('ALTER TABLE users ADD COLUMN onboarding_completed_at TIMESTAMPTZ');
      await client.query("UPDATE users SET onboarding_completed_at = NOW() WHERE role = 'staff' AND last_login_at IS NOT NULL");
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}
