-- Agent Harness 运行态、轨迹、防重扣费与评测持久化层
-- 全部操作严格幂等，仅增量建表/加列/建索引，不删除、不改写既有业务表与历史账单。

CREATE TABLE IF NOT EXISTS agent_runs (
  id UUID PRIMARY KEY,
  trace_id VARCHAR(120) NOT NULL DEFAULT '',
  client_request_id VARCHAR(160) NOT NULL DEFAULT '',
  batch_id VARCHAR(160) NOT NULL DEFAULT '',
  report_id UUID REFERENCES reports(id) ON DELETE CASCADE,
  company_key VARCHAR(160) NOT NULL DEFAULT '',
  item_id VARCHAR(100) NOT NULL,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  actor_user_id INT REFERENCES users(id) ON DELETE SET NULL,
  idempotency_key VARCHAR(200) NOT NULL DEFAULT '',
  request_fingerprint CHAR(64) NOT NULL DEFAULT '',
  harness_version VARCHAR(64) NOT NULL DEFAULT 'harness-v1',
  status VARCHAR(32) NOT NULL DEFAULT 'queued',
  outcome VARCHAR(32) NOT NULL DEFAULT '',
  unresolved_reason JSONB NOT NULL DEFAULT '{}'::jsonb,
  current_step INT NOT NULL DEFAULT 0,
  budget_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  usage_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  final_generation_run_id UUID REFERENCES generation_runs(id) ON DELETE SET NULL,
  error_code VARCHAR(80) NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (status IN (
    'queued',
    'running',
    'completed',
    'failed',
    'cancelled',
    'budget_exceeded',
    'loop_detected',
    'reconciliation_required'
  )),
  CHECK (outcome IN ('', 'auto_adopted', 'skipped', 'conflict_preserved')),
  CHECK (current_step >= 0)
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_active
  ON agent_runs (user_id, report_id, status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_client_req
  ON agent_runs (user_id, report_id, client_request_id)
  WHERE client_request_id <> '';
CREATE INDEX IF NOT EXISTS idx_agent_runs_batch
  ON agent_runs (user_id, report_id, batch_id)
  WHERE batch_id <> '';
CREATE INDEX IF NOT EXISTS idx_agent_runs_idempotency
  ON agent_runs (report_id, item_id, user_id, idempotency_key)
  WHERE idempotency_key <> '';

CREATE TABLE IF NOT EXISTS agent_steps (
  id BIGSERIAL PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step_index INT NOT NULL CHECK (step_index >= 0),
  phase VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'dispatched',
  provider_request_id UUID,
  ledger_tx_id UUID,
  provider_id VARCHAR(80) NOT NULL DEFAULT '',
  model_id VARCHAR(160) NOT NULL DEFAULT '',
  prompt_hash CHAR(64) NOT NULL DEFAULT '',
  prefix_hash CHAR(64) NOT NULL DEFAULT '',
  tool_name VARCHAR(120) NOT NULL DEFAULT '',
  tool_args JSONB NOT NULL DEFAULT '{}'::jsonb,
  tool_result_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  artifact_ref TEXT NOT NULL DEFAULT '',
  verifier_verdict JSONB NOT NULL DEFAULT '{}'::jsonb,
  input_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  cached_tokens INT NOT NULL DEFAULT 0,
  cost NUMERIC(24,12) NOT NULL DEFAULT 0,
  latency_ms INT NOT NULL DEFAULT 0,
  error_code VARCHAR(80) NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, step_index),
  CHECK (phase IN (
    'init',
    'context_build',
    'plan',
    'llm_step',
    'tool_call',
    'draft',
    'verify',
    'repair',
    'compact',
    'finalize'
  )),
  CHECK (status IN (
    'dispatched',
    'completed',
    'failed',
    'reconciliation_required',
    'cancelled'
  ))
);

CREATE INDEX IF NOT EXISTS idx_agent_steps_run_status
  ON agent_steps (run_id, status, step_index);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_steps_provider_request_id
  ON agent_steps (provider_request_id)
  WHERE provider_request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_steps_ledger_tx_id
  ON agent_steps (ledger_tx_id)
  WHERE ledger_tx_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS agent_eval_runs (
  id UUID PRIMARY KEY,
  git_sha VARCHAR(64) NOT NULL DEFAULT '',
  harness_version VARCHAR(64) NOT NULL DEFAULT 'harness-v1',
  suite_name VARCHAR(80) NOT NULL,
  model_id VARCHAR(160) NOT NULL DEFAULT '',
  baseline_ref VARCHAR(200) NOT NULL DEFAULT '',
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  passed_gate BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_eval_runs_suite
  ON agent_eval_runs (suite_name, created_at DESC);

-- 客户账本按 ledger_tx_id 强去重，避免故障恢复或并发补账导致重复扣费。
ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS ledger_tx_id UUID;
ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS agent_run_id UUID REFERENCES agent_runs(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_usage_logs_ledger_tx_id
  ON usage_logs (ledger_tx_id)
  WHERE ledger_tx_id IS NOT NULL;
