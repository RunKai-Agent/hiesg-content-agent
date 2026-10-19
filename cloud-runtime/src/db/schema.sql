CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  api_key VARCHAR(64) UNIQUE,
  role VARCHAR(16) NOT NULL DEFAULT 'employee',
  account_status VARCHAR(16) NOT NULL DEFAULT 'active',
  manager_user_id INT REFERENCES users(id) ON DELETE SET NULL,
  login_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  token_budget BIGINT NOT NULL DEFAULT 500000,
  billing_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  billing_limit DECIMAL(12,4) NOT NULL DEFAULT 100.0000,
  order_label VARCHAR(160) NOT NULL DEFAULT '',
  balance DECIMAL(10,4) DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  last_login_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reports (
  id UUID PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(200) NOT NULL,
  company_name VARCHAR(200) NOT NULL DEFAULT '',
  company_key VARCHAR(160) NOT NULL DEFAULT '',
  company_id VARCHAR(160) NOT NULL DEFAULT '',
  company_identity_status VARCHAR(32) NOT NULL DEFAULT 'unconfirmed',
  company_identity_source_id UUID,
  company_identity_confirmed_at TIMESTAMPTZ,
  profile_source_id UUID,
  profile_source_hash CHAR(64) NOT NULL DEFAULT '',
  source_version VARCHAR(160) NOT NULL DEFAULT '',
  industry_code VARCHAR(80) NOT NULL DEFAULT '',
  industry_name VARCHAR(200) NOT NULL DEFAULT '',
  business_activities JSONB NOT NULL DEFAULT '[]'::jsonb,
  organizational_boundary TEXT NOT NULL DEFAULT '',
  reporting_boundary TEXT NOT NULL DEFAULT '',
  applicable_frameworks JSONB NOT NULL DEFAULT '[]'::jsonb,
  style_code VARCHAR(40) NOT NULL DEFAULT 'compliance',
  report_year VARCHAR(12) NOT NULL DEFAULT '2026',
  report_period VARCHAR(100) NOT NULL DEFAULT '',
  template_id VARCHAR(80) NOT NULL DEFAULT 'chengjian-esg-general',
  template_version VARCHAR(32) NOT NULL DEFAULT 'v0.2',
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reports_user ON reports(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_manager ON users(manager_user_id) WHERE manager_user_id IS NOT NULL;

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
);

CREATE INDEX IF NOT EXISTS idx_report_contexts_user ON report_contexts(user_id, updated_at DESC);

-- 同一家公司三种报告风格的关系层；报告正文仍保存在各自 report_id 下，事实和来源通过 report_family_id 隔离/复用。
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
);

CREATE INDEX IF NOT EXISTS idx_report_variant_family ON report_variant_profiles(user_id, report_family_id, variant_code);

CREATE TABLE IF NOT EXISTS report_profile_confirmations (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_family_id VARCHAR(160) NOT NULL,
  company_key VARCHAR(160) NOT NULL,
  legal_name VARCHAR(200) NOT NULL,
  pdf_name_variant VARCHAR(240) NOT NULL,
  confirmation_note TEXT NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_profile_confirmations_scope ON report_profile_confirmations(user_id, report_family_id, confirmed_at DESC);

-- 企业范围与逐项标准适用性均须由人工确认；系统建议与最终决定分开保存。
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
);

CREATE INDEX IF NOT EXISTS idx_report_scope_confirmations_scope ON report_scope_confirmations(user_id, report_family_id, updated_at DESC);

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
);

CREATE INDEX IF NOT EXISTS idx_report_standard_applicability_item ON report_standard_applicability(user_id, report_family_id, item_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS report_profile_confirmations (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_family_id VARCHAR(160) NOT NULL,
  company_key VARCHAR(160) NOT NULL,
  legal_name VARCHAR(200) NOT NULL,
  pdf_name_variant VARCHAR(240) NOT NULL,
  confirmation_note TEXT NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_profile_confirmations_scope ON report_profile_confirmations(user_id, report_family_id, confirmed_at DESC);

CREATE TABLE IF NOT EXISTS report_compilation (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  field_key VARCHAR(100) NOT NULL,
  field_label TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(report_id, field_key)
);

CREATE INDEX IF NOT EXISTS idx_report_compilation_report ON report_compilation(report_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS report_focus_versions (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  schema_version VARCHAR(80) NOT NULL,
  selection JSONB NOT NULL DEFAULT '[]'::jsonb,
  source VARCHAR(32) NOT NULL DEFAULT 'manual',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_focus_versions_report ON report_focus_versions(report_id, created_at DESC);

CREATE TABLE IF NOT EXISTS report_sources (
  id UUID PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name VARCHAR(200) NOT NULL,
  file_type VARCHAR(24) NOT NULL,
  extracted_text TEXT NOT NULL,
  analysis TEXT NOT NULL,
  analysis_status VARCHAR(24) NOT NULL DEFAULT 'extracted',
  analysis_error TEXT NOT NULL DEFAULT '',
  extracted_chars INT NOT NULL DEFAULT 0,
  source_sha256 CHAR(64) NOT NULL DEFAULT '',
  source_role VARCHAR(32) NOT NULL DEFAULT 'reference',
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  identity_status VARCHAR(32) NOT NULL DEFAULT 'not_applicable',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_sources_report ON report_sources(report_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_sources_current ON report_sources(report_id, user_id, source_role, source_sha256, is_current);

CREATE TABLE IF NOT EXISTS filing_data (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  item_id VARCHAR(64) NOT NULL,
  page_index INT NOT NULL,
  l1 VARCHAR(64) NOT NULL,
  l2 VARCHAR(64) NOT NULL,
  item_title TEXT NOT NULL,
  guidance TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  review_status VARCHAR(24) NOT NULL DEFAULT 'draft',
  revision INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(report_id, item_id)
);

CREATE TABLE IF NOT EXISTS filing_review_events (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  item_id VARCHAR(64) NOT NULL,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_status VARCHAR(24) NOT NULL,
  to_status VARCHAR(24) NOT NULL,
  decision VARCHAR(32) NOT NULL DEFAULT '',
  operator VARCHAR(120) NOT NULL,
  reason TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_filing_review_events_item ON filing_review_events(report_id, item_id, changed_at DESC);

CREATE TABLE IF NOT EXISTS draft_versions (
  id UUID PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  item_id VARCHAR(64) NOT NULL,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  instruction TEXT NOT NULL DEFAULT '',
  source VARCHAR(32) NOT NULL DEFAULT 'ai',
  source_type VARCHAR(32) NOT NULL DEFAULT 'ai',
  provider_id VARCHAR(64) NOT NULL DEFAULT '',
  model VARCHAR(128) NOT NULL DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending_review',
  rejection_reason TEXT NOT NULL DEFAULT '',
  base_filing_revision INT NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_drafts_item ON draft_versions(report_id, item_id, created_at DESC);

CREATE TABLE IF NOT EXISTS report_inputs (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  item_id VARCHAR(64) NOT NULL,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_key VARCHAR(100) NOT NULL,
  question_label TEXT NOT NULL,
  answer TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(report_id, item_id, question_key)
);

CREATE INDEX IF NOT EXISTS idx_report_inputs_item ON report_inputs(report_id, item_id);

CREATE TABLE IF NOT EXISTS report_tables (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  item_id VARCHAR(64) NOT NULL,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  table_data JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(report_id, item_id)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  item_id VARCHAR(64) NOT NULL,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_item ON chat_messages(report_id, item_id, created_at ASC);

CREATE TABLE IF NOT EXISTS report_assets (
  id UUID PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  item_id VARCHAR(64) NOT NULL,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  asset_type VARCHAR(24) NOT NULL DEFAULT 'visual',
  prompt TEXT NOT NULL DEFAULT '',
  source_type VARCHAR(32) NOT NULL DEFAULT 'ai',
  provider_id VARCHAR(64) NOT NULL DEFAULT '',
  model VARCHAR(128) NOT NULL DEFAULT '',
  data_url TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'pending_review',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_assets_item ON report_assets(report_id, item_id, created_at DESC);

CREATE TABLE IF NOT EXISTS usage_logs (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id),
  actor_user_id INT REFERENCES users(id) ON DELETE SET NULL,
  task_type VARCHAR(16) NOT NULL,
  provider_id VARCHAR(32) NOT NULL,
  model VARCHAR(64) NOT NULL,
  input_tokens INT NOT NULL,
  output_tokens INT NOT NULL,
  cost NUMERIC(24,12) NOT NULL,
  pricing_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_logs(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS usage_reservations (
  id UUID PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reserved_tokens BIGINT NOT NULL CHECK (reserved_tokens > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours'
);
CREATE INDEX IF NOT EXISTS idx_usage_reservations_user ON usage_reservations(user_id, expires_at);
