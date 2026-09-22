-- ESG 自动填报训练与审计层
-- 仅创建缺失表和索引，不删除、不覆盖业务数据。

CREATE TABLE IF NOT EXISTS document_registry (
  record_id VARCHAR(200) PRIMARY KEY,
  source_category VARCHAR(120) NOT NULL,
  filename TEXT NOT NULL,
  relative_path TEXT,
  source_url TEXT,
  file_kind VARCHAR(32),
  source_scope TEXT,
  source_status VARCHAR(32) NOT NULL,
  asset_role VARCHAR(64) NOT NULL,
  evidence_tier VARCHAR(8) NOT NULL,
  recommended_use VARCHAR(64) NOT NULL,
  legal_force VARCHAR(64),
  priority VARCHAR(8),
  risk_flags TEXT[] NOT NULL DEFAULT '{}',
  screening_reason TEXT,
  exists_on_disk BOOLEAN NOT NULL DEFAULT FALSE,
  manifest_bytes BIGINT,
  actual_bytes BIGINT,
  size_match BOOLEAN,
  sha256 CHAR(64),
  duplicate_group TEXT,
  retrieved_at DATE,
  follow_up TEXT,
  version_label VARCHAR(120),
  effective_date DATE,
  expiry_date DATE,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  license_status VARCHAR(64) NOT NULL DEFAULT 'unreviewed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_registry_use ON document_registry (recommended_use, priority);
CREATE INDEX IF NOT EXISTS idx_document_registry_status ON document_registry (source_status, is_current);
CREATE INDEX IF NOT EXISTS idx_document_registry_sha ON document_registry (sha256);
CREATE INDEX IF NOT EXISTS idx_document_registry_category ON document_registry (source_category);

-- 文档治理层：与原始注册表一对一，保存可回填的分层、检索、训练、版本、许可、重复和行业路由。
-- 不修改既有 document_registry 字段；治理记录不存在时，检索侧沿用现有许可/现行性硬过滤。
CREATE TABLE IF NOT EXISTS document_governance (
  record_id VARCHAR(200) PRIMARY KEY REFERENCES document_registry(record_id) ON DELETE CASCADE,
  content_layer VARCHAR(32) NOT NULL DEFAULT 'unclassified',
  retrieval_policy VARCHAR(64) NOT NULL DEFAULT 'blocked_unreviewed',
  training_policy VARCHAR(64) NOT NULL DEFAULT 'blocked_unreviewed',
  version_status VARCHAR(32) NOT NULL DEFAULT 'unknown',
  version_notes TEXT NOT NULL DEFAULT '',
  rights_holder TEXT,
  permitted_use VARCHAR(64) NOT NULL DEFAULT 'review_required',
  attribution_text TEXT,
  license_review_date DATE,
  license_basis VARCHAR(80) NOT NULL DEFAULT 'unreviewed',
  canonical_record_id VARCHAR(200) REFERENCES document_registry(record_id),
  duplicate_role VARCHAR(32) NOT NULL DEFAULT 'unique',
  duplicate_basis VARCHAR(32) NOT NULL DEFAULT 'none',
  industry_codes TEXT[] NOT NULL DEFAULT '{}',
  industry_names TEXT[] NOT NULL DEFAULT '{}',
  industry_mapping_status VARCHAR(32) NOT NULL DEFAULT 'unmapped',
  jurisdiction VARCHAR(120),
  regulator VARCHAR(200),
  listing_board VARCHAR(80),
  parser_status VARCHAR(32) NOT NULL DEFAULT 'not_run',
  parser_quality VARCHAR(32) NOT NULL DEFAULT 'unassessed',
  manual_override BOOLEAN NOT NULL DEFAULT FALSE,
  review_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_governance_retrieval ON document_governance (retrieval_policy, content_layer);
CREATE INDEX IF NOT EXISTS idx_document_governance_training ON document_governance (training_policy, content_layer);
CREATE INDEX IF NOT EXISTS idx_document_governance_version ON document_governance (version_status, license_basis);
CREATE INDEX IF NOT EXISTS idx_document_governance_duplicate ON document_governance (duplicate_role, canonical_record_id);
CREATE INDEX IF NOT EXISTS idx_document_governance_industry ON document_governance USING GIN (industry_codes);

CREATE TABLE IF NOT EXISTS standard_clauses (
  id BIGSERIAL PRIMARY KEY,
  standard_id VARCHAR(120) NOT NULL,
  clause_id VARCHAR(160) NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  clause_text TEXT NOT NULL DEFAULT '',
  legal_force VARCHAR(64) NOT NULL DEFAULT 'unclassified',
  applicability JSONB NOT NULL DEFAULT '{}'::jsonb,
  required_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  metric_schema JSONB NOT NULL DEFAULT '{}'::jsonb,
  report_structure JSONB NOT NULL DEFAULT '{}'::jsonb,
  missing_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_requirement JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_record_id VARCHAR(200) REFERENCES document_registry(record_id),
  version_label VARCHAR(120),
  effective_date DATE,
  expiry_date DATE,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (standard_id, clause_id, version_label)
);

CREATE INDEX IF NOT EXISTS idx_standard_clauses_current ON standard_clauses (standard_id, is_current);
CREATE INDEX IF NOT EXISTS idx_standard_clauses_applicability ON standard_clauses USING GIN (applicability);

CREATE TABLE IF NOT EXISTS industry_patterns (
  id BIGSERIAL PRIMARY KEY,
  industry_code VARCHAR(80) NOT NULL,
  industry_name VARCHAR(200) NOT NULL DEFAULT '',
  item_id VARCHAR(100) NOT NULL,
  paragraph_plan JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommended_length JSONB NOT NULL DEFAULT '{}'::jsonb,
  preferred_kpis JSONB NOT NULL DEFAULT '[]'::jsonb,
  expression_pattern TEXT NOT NULL DEFAULT '',
  prohibited_copy_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_record_ids TEXT[] NOT NULL DEFAULT '{}',
  license_status VARCHAR(64) NOT NULL DEFAULT 'unreviewed',
  version_label VARCHAR(120),
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (industry_code, item_id, version_label)
);

CREATE INDEX IF NOT EXISTS idx_industry_patterns_item ON industry_patterns (industry_code, item_id, is_current);

CREATE TABLE IF NOT EXISTS company_facts (
  id BIGSERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  report_id UUID REFERENCES reports(id) ON DELETE CASCADE,
  company_name VARCHAR(200) NOT NULL DEFAULT '',
  item_id VARCHAR(100) NOT NULL,
  metric_code VARCHAR(120) NOT NULL,
  metric_name TEXT NOT NULL DEFAULT '',
  value_numeric NUMERIC,
  value_text TEXT,
  unit VARCHAR(80),
  boundary TEXT,
  period_start DATE,
  period_end DATE,
  evidence_status VARCHAR(32) NOT NULL DEFAULT 'to_be_collected',
  confidence NUMERIC(5,4),
  approval_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  entered_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (evidence_status IN ('provided','not_applicable','not_available','to_be_collected','conflicting')),
  CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  CHECK (period_start IS NULL OR period_end IS NULL OR period_start <= period_end)
);

CREATE INDEX IF NOT EXISTS idx_company_facts_lookup ON company_facts (report_id, item_id, metric_code);
CREATE INDEX IF NOT EXISTS idx_company_facts_status ON company_facts (evidence_status, approval_status);

CREATE TABLE IF NOT EXISTS evidence_spans (
  id BIGSERIAL PRIMARY KEY,
  -- 标准/外部资料使用 record_id；企业上传资料使用 report_source_id。
  -- 两者至少有一个存在，避免把 report_sources.id 错当成 document_registry.record_id。
  record_id VARCHAR(200) REFERENCES document_registry(record_id),
  report_source_id UUID REFERENCES report_sources(id) ON DELETE CASCADE,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  company_fact_id BIGINT REFERENCES company_facts(id) ON DELETE SET NULL,
  report_id UUID REFERENCES reports(id) ON DELETE CASCADE,
  segment_index INT NOT NULL DEFAULT 0,
  page_number INT,
  table_reference VARCHAR(120),
  section_heading TEXT,
  evidence_type VARCHAR(64) NOT NULL DEFAULT 'document_text',
  excerpt TEXT NOT NULL DEFAULT '',
  locator JSONB NOT NULL DEFAULT '{}'::jsonb,
  content_hash CHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (record_id IS NOT NULL OR report_source_id IS NOT NULL),
  CHECK (segment_index >= 0)
);

-- 既有数据库需要先补齐列，再创建依赖这些列的索引；全部操作均可重复执行。
ALTER TABLE evidence_spans ADD COLUMN IF NOT EXISTS report_source_id UUID REFERENCES report_sources(id) ON DELETE CASCADE;
ALTER TABLE evidence_spans ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE evidence_spans ADD COLUMN IF NOT EXISTS segment_index INT NOT NULL DEFAULT 0;
ALTER TABLE evidence_spans ALTER COLUMN record_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_evidence_spans_record ON evidence_spans (record_id, page_number);
CREATE INDEX IF NOT EXISTS idx_evidence_spans_fact ON evidence_spans (company_fact_id);
CREATE INDEX IF NOT EXISTS idx_evidence_spans_source ON evidence_spans (report_source_id, segment_index);
CREATE INDEX IF NOT EXISTS idx_evidence_spans_report_user ON evidence_spans (report_id, user_id, segment_index);
CREATE UNIQUE INDEX IF NOT EXISTS uq_evidence_spans_source_segment_hash ON evidence_spans (report_source_id, segment_index, content_hash);

CREATE TABLE IF NOT EXISTS generation_runs (
  id UUID PRIMARY KEY,
  report_id UUID REFERENCES reports(id) ON DELETE CASCADE,
  item_id VARCHAR(100) NOT NULL,
  provider_id VARCHAR(80) NOT NULL,
  model_snapshot VARCHAR(160) NOT NULL,
  prompt_version VARCHAR(80) NOT NULL,
  input_context JSONB NOT NULL DEFAULT '{}'::jsonb,
  retrieved_record_ids TEXT[] NOT NULL DEFAULT '{}',
  output_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_text TEXT NOT NULL DEFAULT '',
  validation_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  publish_status VARCHAR(32) NOT NULL DEFAULT 'blocked',
  override_reason TEXT NOT NULL DEFAULT '',
  overridden_by INT REFERENCES users(id) ON DELETE SET NULL,
  overridden_at TIMESTAMPTZ,
  input_tokens INT,
  output_tokens INT,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_generation_runs_item ON generation_runs (report_id, item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_generation_runs_publish ON generation_runs (publish_status, validation_status);

CREATE TABLE IF NOT EXISTS validation_results (
  id BIGSERIAL PRIMARY KEY,
  generation_run_id UUID NOT NULL REFERENCES generation_runs(id) ON DELETE CASCADE,
  check_code VARCHAR(80) NOT NULL,
  severity VARCHAR(16) NOT NULL DEFAULT 'info',
  passed BOOLEAN NOT NULL DEFAULT FALSE,
  field_path VARCHAR(240),
  message TEXT NOT NULL DEFAULT '',
  evidence_ids BIGINT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_validation_results_run ON validation_results (generation_run_id, severity, passed);

CREATE TABLE IF NOT EXISTS feedback_pairs (
  id BIGSERIAL PRIMARY KEY,
  generation_run_id UUID REFERENCES generation_runs(id) ON DELETE SET NULL,
  report_id UUID REFERENCES reports(id) ON DELETE CASCADE,
  report_family_id VARCHAR(160) NOT NULL DEFAULT '',
  company_key VARCHAR(160) NOT NULL DEFAULT '',
  style_code VARCHAR(40) NOT NULL DEFAULT '',
  item_id VARCHAR(100) NOT NULL,
  draft_text TEXT NOT NULL DEFAULT '',
  accepted_text TEXT NOT NULL DEFAULT '',
  decision VARCHAR(32) NOT NULL DEFAULT 'approved',
  preference_label VARCHAR(32) NOT NULL DEFAULT 'edited',
  edit_reason TEXT NOT NULL DEFAULT '',
  source_notes JSONB NOT NULL DEFAULT '{}'::jsonb,
  usable_for_training BOOLEAN NOT NULL DEFAULT FALSE,
  review_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  review_note TEXT NOT NULL DEFAULT '',
  quality_score INT,
  reviewed_by INT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (review_status IN ('pending','approved','rejected')),
  CHECK (quality_score IS NULL OR (quality_score BETWEEN 1 AND 5))
);

CREATE INDEX IF NOT EXISTS idx_feedback_pairs_training ON feedback_pairs (usable_for_training, item_id);
-- 既有数据库增量补齐人工质量复核字段。
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS review_status VARCHAR(24) NOT NULL DEFAULT 'pending';
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS report_family_id VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS company_key VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS style_code VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS decision VARCHAR(32) NOT NULL DEFAULT 'approved';
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS source_notes JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS review_note TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS quality_score INT;
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS reviewed_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE feedback_pairs ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_feedback_pairs_review ON feedback_pairs (review_status, reviewed_at DESC);
