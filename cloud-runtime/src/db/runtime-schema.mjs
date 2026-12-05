import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import POOL from "./pool.mjs";
import { ensureBillingCostPrecision } from './billing-schema.mjs';
import { ensureOnboardingSchema } from './onboarding-schema.mjs';
import { ensureHarnessSchema } from './harness-schema.mjs';
import { ensureCommercialSchema } from './commercial-schema.mjs';

const TRAINING_SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "training-schema.sql");

export async function ensureRuntimeSchema() {
  await POOL.query("ALTER TABLE filing_data ADD COLUMN IF NOT EXISTS revision INT NOT NULL DEFAULT 1");
  await POOL.query("ALTER TABLE draft_versions ADD COLUMN IF NOT EXISTS base_filing_revision INT NOT NULL DEFAULT 1");
  await POOL.query("ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS pricing_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb");
  await ensureBillingCostPrecision(POOL);
  // Keep long-lived cloud databases aligned with the generic multi-company
  // report model. These are additive migrations so existing reports remain
  // readable while new uploads can establish their own company identity.
  await POOL.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(16) NOT NULL DEFAULT 'employee'");
  await POOL.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS account_status VARCHAR(16) NOT NULL DEFAULT 'active'");
  await POOL.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_user_id INT REFERENCES users(id) ON DELETE SET NULL");
  await POOL.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS login_enabled BOOLEAN NOT NULL DEFAULT TRUE");
  await POOL.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS token_budget BIGINT NOT NULL DEFAULT 500000");
  await POOL.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_enabled BOOLEAN NOT NULL DEFAULT TRUE");
  await POOL.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_limit DECIMAL(12,4) NOT NULL DEFAULT 100.0000");
  await POOL.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS order_label VARCHAR(160) NOT NULL DEFAULT ''");
  await ensureOnboardingSchema(POOL);
  await POOL.query("UPDATE users SET role = 'owner' WHERE username = 'wang'");
  await POOL.query("UPDATE users SET role = 'employee' WHERE username <> 'wang' AND role IS NULL");
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_users_manager ON users(manager_user_id) WHERE manager_user_id IS NOT NULL");
  await POOL.query("ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS actor_user_id INT REFERENCES users(id) ON DELETE SET NULL");
  await POOL.query(`CREATE TABLE IF NOT EXISTS usage_reservations (
    id UUID PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reserved_tokens BIGINT NOT NULL CHECK (reserved_tokens > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours'
  )`);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_usage_reservations_user ON usage_reservations(user_id, expires_at)");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS company_key VARCHAR(160) NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS company_id VARCHAR(160) NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS company_identity_status VARCHAR(32) NOT NULL DEFAULT 'unconfirmed'");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS company_identity_source_id UUID");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS company_identity_confirmed_at TIMESTAMPTZ");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS profile_source_id UUID");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS profile_source_hash CHAR(64) NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS source_version VARCHAR(160) NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS industry_code VARCHAR(80) NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS industry_name VARCHAR(200) NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS business_activities JSONB NOT NULL DEFAULT '[]'::jsonb");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS organizational_boundary TEXT NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS reporting_boundary TEXT NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS applicable_frameworks JSONB NOT NULL DEFAULT '[]'::jsonb");
  await POOL.query("ALTER TABLE reports ADD COLUMN IF NOT EXISTS style_code VARCHAR(40) NOT NULL DEFAULT 'compliance'");
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_reports_user_company ON reports(user_id, company_id, updated_at DESC)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS report_contexts (
      report_id UUID PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      context_id VARCHAR(160) NOT NULL,
      company_id VARCHAR(160) NOT NULL DEFAULT '',
      company_name VARCHAR(200) NOT NULL DEFAULT '',
      industry VARCHAR(200) NOT NULL DEFAULT '',
      industry_code VARCHAR(80) NOT NULL DEFAULT '',
      business_activities JSONB NOT NULL DEFAULT '[]'::jsonb,
      ownership VARCHAR(80) NOT NULL DEFAULT '',
      listed_status VARCHAR(40) NOT NULL DEFAULT 'unknown',
      listing_place VARCHAR(80) NOT NULL DEFAULT '',
      reporting_period VARCHAR(100) NOT NULL DEFAULT '',
      organizational_boundary TEXT NOT NULL DEFAULT '',
      applicable_framework_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      catalog_version VARCHAR(120) NOT NULL DEFAULT '',
      standard_snapshot_id VARCHAR(160) NOT NULL DEFAULT '',
      fact_snapshot_id VARCHAR(160) NOT NULL DEFAULT '',
      reference_snapshot_id VARCHAR(160) NOT NULL DEFAULT '',
      source_version VARCHAR(160) NOT NULL DEFAULT '',
      style_code VARCHAR(40),
      model_version VARCHAR(160) NOT NULL DEFAULT '',
      source_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_contexts_user ON report_contexts(user_id, updated_at DESC)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS report_variant_profiles (
      report_id UUID PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      report_family_id VARCHAR(160) NOT NULL,
      company_key VARCHAR(160) NOT NULL,
      legal_name_status VARCHAR(40) NOT NULL DEFAULT 'pending_confirmation',
      variant_code VARCHAR(40) NOT NULL,
      variant_name VARCHAR(120) NOT NULL,
      source_pdf_name VARCHAR(240) NOT NULL DEFAULT '',
      source_pdf_sha256 CHAR(64) NOT NULL DEFAULT '',
      source_notes JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, report_family_id, variant_code)
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_variant_family ON report_variant_profiles(user_id, report_family_id, variant_code)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS report_profile_confirmations (
      id BIGSERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      report_family_id VARCHAR(160) NOT NULL,
      company_key VARCHAR(160) NOT NULL,
      legal_name VARCHAR(200) NOT NULL,
      pdf_name_variant VARCHAR(240) NOT NULL,
      confirmation_note TEXT NOT NULL,
      confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_profile_confirmations_scope ON report_profile_confirmations(user_id, report_family_id, confirmed_at DESC)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS report_scope_confirmations (
      id BIGSERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      report_family_id VARCHAR(160) NOT NULL,
      company_key VARCHAR(160) NOT NULL,
      listed_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
      listing_board VARCHAR(80) NOT NULL DEFAULT '',
      central_enterprise_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
      state_owned_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
      ifrs_s1_adoption_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
      ifrs_s2_adoption_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
      gri_adoption_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
      sasb_adoption_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
      tcfd_usage_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
      report_purpose VARCHAR(80) NOT NULL DEFAULT 'internal_training_review',
      decision_status VARCHAR(24) NOT NULL DEFAULT 'pending',
      decision_reason TEXT NOT NULL DEFAULT '',
      source_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
      decided_by INT REFERENCES users(id) ON DELETE SET NULL,
      decided_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, report_family_id)
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_scope_confirmations_scope ON report_scope_confirmations(user_id, report_family_id, updated_at DESC)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS report_standard_applicability (
      id BIGSERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      report_family_id VARCHAR(160) NOT NULL,
      company_key VARCHAR(160) NOT NULL,
      item_id VARCHAR(64) NOT NULL,
      standard_id VARCHAR(160) NOT NULL DEFAULT '',
      standard_name VARCHAR(240) NOT NULL DEFAULT '',
      clause_id VARCHAR(120) NOT NULL DEFAULT '',
      applicability_class VARCHAR(32),
      decision_status VARCHAR(24) NOT NULL DEFAULT 'pending',
      applicability_basis VARCHAR(120) NOT NULL DEFAULT '',
      applicability_condition TEXT NOT NULL DEFAULT '',
      decision_reason TEXT NOT NULL DEFAULT '',
      source_locator VARCHAR(800) NOT NULL DEFAULT '',
      mapping_status VARCHAR(32) NOT NULL DEFAULT 'mapped',
      decided_by INT REFERENCES users(id) ON DELETE SET NULL,
      decided_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, report_family_id, item_id, standard_id)
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_standard_applicability_item ON report_standard_applicability(user_id, report_family_id, item_id, updated_at DESC)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS report_profile_confirmations (
      id BIGSERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      report_family_id VARCHAR(160) NOT NULL,
      company_key VARCHAR(160) NOT NULL,
      legal_name VARCHAR(200) NOT NULL,
      pdf_name_variant VARCHAR(240) NOT NULL,
      confirmation_note TEXT NOT NULL,
      confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_profile_confirmations_scope ON report_profile_confirmations(user_id, report_family_id, confirmed_at DESC)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS report_sources (
      id UUID PRIMARY KEY,
      report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_name VARCHAR(200) NOT NULL,
      file_type VARCHAR(24) NOT NULL,
      extracted_text TEXT NOT NULL,
      analysis TEXT NOT NULL,
      extracted_chars INT NOT NULL DEFAULT 0,
      source_sha256 CHAR(64) NOT NULL DEFAULT '',
      source_role VARCHAR(32) NOT NULL DEFAULT 'reference',
      is_current BOOLEAN NOT NULL DEFAULT TRUE,
      identity_status VARCHAR(32) NOT NULL DEFAULT 'not_applicable',
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_sources_report ON report_sources(report_id, user_id, created_at DESC)");
  await POOL.query("ALTER TABLE report_sources ADD COLUMN IF NOT EXISTS analysis_status VARCHAR(24) NOT NULL DEFAULT 'extracted'");
  await POOL.query("ALTER TABLE report_sources ADD COLUMN IF NOT EXISTS analysis_error TEXT NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE report_sources ADD COLUMN IF NOT EXISTS source_sha256 CHAR(64) NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE report_sources ADD COLUMN IF NOT EXISTS source_role VARCHAR(32) NOT NULL DEFAULT 'reference'");
  await POOL.query("ALTER TABLE report_sources ADD COLUMN IF NOT EXISTS is_current BOOLEAN NOT NULL DEFAULT TRUE");
  await POOL.query("ALTER TABLE report_sources ADD COLUMN IF NOT EXISTS identity_status VARCHAR(32) NOT NULL DEFAULT 'not_applicable'");
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_sources_current ON report_sources(report_id, user_id, source_role, source_sha256, is_current)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS report_focus_versions (
      id BIGSERIAL PRIMARY KEY,
      report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      schema_version VARCHAR(80) NOT NULL,
      selection JSONB NOT NULL DEFAULT '[]'::jsonb,
      source VARCHAR(32) NOT NULL DEFAULT 'manual',
      note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_report_focus_versions_report ON report_focus_versions(report_id, created_at DESC)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS filing_review_events (
      id BIGSERIAL PRIMARY KEY,
      report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
      item_id VARCHAR(64) NOT NULL,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_status VARCHAR(24) NOT NULL,
      to_status VARCHAR(24) NOT NULL,
      operator VARCHAR(120) NOT NULL,
      reason TEXT NOT NULL,
      changed_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_filing_review_events_item ON filing_review_events(report_id, item_id, changed_at DESC)");
  await POOL.query("ALTER TABLE filing_review_events ADD COLUMN IF NOT EXISTS decision VARCHAR(32) NOT NULL DEFAULT ''");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS quality_test_reviews (
      report_id UUID NOT NULL,
      source_sha256 CHAR(64) NOT NULL DEFAULT '',
      item_id VARCHAR(64) NOT NULL,
      item_title TEXT NOT NULL DEFAULT '',
      review_status VARCHAR(24) NOT NULL DEFAULT 'pending_review',
      review_note TEXT NOT NULL DEFAULT '',
      usable_for_training BOOLEAN NOT NULL DEFAULT FALSE,
      snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
      reviewed_by INT REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (report_id, source_sha256, item_id),
      CHECK (review_status IN ('pending_review','approved','rejected','not_applicable'))
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_quality_test_reviews_status ON quality_test_reviews(report_id, source_sha256, review_status, item_id)");
  await POOL.query(`
    CREATE TABLE IF NOT EXISTS quality_test_review_events (
      id BIGSERIAL PRIMARY KEY,
      report_id UUID NOT NULL,
      source_sha256 CHAR(64) NOT NULL DEFAULT '',
      item_id VARCHAR(64) NOT NULL,
      from_status VARCHAR(24) NOT NULL,
      to_status VARCHAR(24) NOT NULL,
      review_note TEXT NOT NULL DEFAULT '',
      snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
      reviewed_by INT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_quality_test_review_events_item ON quality_test_review_events(report_id, source_sha256, item_id, created_at DESC)");
  await POOL.query("ALTER TABLE filing_data ADD COLUMN IF NOT EXISTS citation_payload JSONB NOT NULL DEFAULT '{}'::jsonb");
  const trainingSchema = await fs.readFile(TRAINING_SCHEMA_FILE, "utf8");
  await POOL.query(trainingSchema);
  await POOL.query("ALTER TABLE draft_versions ADD COLUMN IF NOT EXISTS generation_run_id UUID REFERENCES generation_runs(id) ON DELETE SET NULL");
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_drafts_generation_run ON draft_versions(generation_run_id)");
  await POOL.query("ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS input_context JSONB NOT NULL DEFAULT '{}'::jsonb");
  await POOL.query("ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS override_reason TEXT NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS overridden_by INT REFERENCES users(id) ON DELETE SET NULL");
  await POOL.query("ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS overridden_at TIMESTAMPTZ");
  await ensureHarnessSchema(POOL);
  await ensureCommercialSchema(POOL);
}
