CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  api_key VARCHAR(64) UNIQUE,
  balance DECIMAL(10,4) DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  last_login_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reports (
  id UUID PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(200) NOT NULL,
  company_name VARCHAR(200) NOT NULL DEFAULT '',
  report_year VARCHAR(12) NOT NULL DEFAULT '2026',
  report_period VARCHAR(100) NOT NULL DEFAULT '',
  template_id VARCHAR(80) NOT NULL DEFAULT 'chengjian-esg-general',
  template_version VARCHAR(32) NOT NULL DEFAULT 'v0.2',
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reports_user ON reports(user_id, updated_at DESC);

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
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(report_id, item_id)
);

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
  task_type VARCHAR(16) NOT NULL,
  provider_id VARCHAR(32) NOT NULL,
  model VARCHAR(64) NOT NULL,
  input_tokens INT NOT NULL,
  output_tokens INT NOT NULL,
  cost DECIMAL(10,6) NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_logs(user_id, created_at DESC);
