-- 商业化权限解锁、站内通知、个人资料与客户首页公告/文章表
-- 全部操作严格幂等；存量客户 export_unlocked 默认 TRUE 不受影响，新创建客户由业务代码显式写入 FALSE。

ALTER TABLE users ADD COLUMN IF NOT EXISTS export_unlocked BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS unlocked_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS unlocked_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_generate_used INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_generate_batch_id VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name VARCHAR(80) NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS company_name VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS client_password_enc TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'users' AND column_name = 'username' AND COALESCE(character_maximum_length, 0) < 160
  ) THEN
    ALTER TABLE users ALTER COLUMN username TYPE VARCHAR(160);
  END IF;
END $$;

DROP INDEX IF EXISTS idx_users_phone_unique;
DROP INDEX IF EXISTS idx_users_email_unique;
CREATE INDEX IF NOT EXISTS idx_users_phone_lookup ON users (phone) WHERE phone <> '';
CREATE INDEX IF NOT EXISTS idx_users_email_lookup ON users (lower(email)) WHERE email <> '';

CREATE TABLE IF NOT EXISTS auth_verification_codes (
  id BIGSERIAL PRIMARY KEY,
  target VARCHAR(160) NOT NULL,
  channel VARCHAR(20) NOT NULL DEFAULT 'sms',
  purpose VARCHAR(32) NOT NULL DEFAULT 'login',
  code_hash CHAR(64) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  request_ip VARCHAR(80) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_verification_target_created
  ON auth_verification_codes (target, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_verification_ip_created
  ON auth_verification_codes (request_ip, created_at DESC);

CREATE TABLE IF NOT EXISTS user_notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category VARCHAR(40) NOT NULL DEFAULT 'system',
  title VARCHAR(180) NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_unread
  ON user_notifications (user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS home_announcements (
  id BIGSERIAL PRIMARY KEY,
  kind VARCHAR(24) NOT NULL DEFAULT 'article' CHECK (kind IN ('promo', 'notice', 'article')),
  badge VARCHAR(40) NOT NULL DEFAULT '',
  title VARCHAR(200) NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  link_url VARCHAR(500) NOT NULL DEFAULT '',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  published BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_home_announcements_published
  ON home_announcements (published, pinned DESC, sort_order ASC, created_at DESC);

CREATE TABLE IF NOT EXISTS system_settings (
  key VARCHAR(80) PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS client_files (
  id BIGSERIAL PRIMARY KEY,
  client_user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name VARCHAR(255) NOT NULL,
  file_ext VARCHAR(16) NOT NULL,
  mime_type VARCHAR(120) NOT NULL DEFAULT 'application/octet-stream',
  file_size BIGINT NOT NULL DEFAULT 0,
  sha256 VARCHAR(64) NOT NULL DEFAULT '',
  storage_rel_path TEXT NOT NULL,
  uploaded_by INT REFERENCES users(id) ON DELETE SET NULL,
  uploaded_by_name VARCHAR(120) NOT NULL DEFAULT '',
  esg_module VARCHAR(48) NOT NULL DEFAULT 'general',
  esg_module_label VARCHAR(80) NOT NULL DEFAULT '待归类',
  matched_topics JSONB NOT NULL DEFAULT '[]'::jsonb,
  parse_status VARCHAR(24) NOT NULL DEFAULT 'uploaded',
  parse_engine VARCHAR(40) NOT NULL DEFAULT '',
  extracted_text TEXT NOT NULL DEFAULT '',
  extracted_chars INT NOT NULL DEFAULT 0,
  ai_summary TEXT NOT NULL DEFAULT '',
  extracted_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  parse_error TEXT NOT NULL DEFAULT '',
  parsed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE client_files ADD COLUMN IF NOT EXISTS esg_module VARCHAR(48) NOT NULL DEFAULT 'general';
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS esg_module_label VARCHAR(80) NOT NULL DEFAULT '待归类';
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS matched_topics JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS parse_status VARCHAR(24) NOT NULL DEFAULT 'uploaded';
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS parse_engine VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS extracted_text TEXT NOT NULL DEFAULT '';
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS extracted_chars INT NOT NULL DEFAULT 0;
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS ai_summary TEXT NOT NULL DEFAULT '';
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS extracted_fields JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS parse_error TEXT NOT NULL DEFAULT '';
ALTER TABLE client_files ADD COLUMN IF NOT EXISTS parsed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_client_files_client_created
  ON client_files (client_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS client_profiles (
  client_user_id INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  company_name VARCHAR(200) NOT NULL DEFAULT '',
  company_address VARCHAR(300) NOT NULL DEFAULT '',
  company_type VARCHAR(120) NOT NULL DEFAULT '',
  company_scale VARCHAR(160) NOT NULL DEFAULT '',
  industry_name VARCHAR(160) NOT NULL DEFAULT '',
  business_summary TEXT NOT NULL DEFAULT '',
  case_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  awards JSONB NOT NULL DEFAULT '[]'::jsonb,
  esg_highlights JSONB NOT NULL DEFAULT '[]'::jsonb,
  established_years VARCHAR(60) NOT NULL DEFAULT '',
  is_listed VARCHAR(20) NOT NULL DEFAULT '',
  qualifications JSONB NOT NULL DEFAULT '[]'::jsonb,
  performance_metrics JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_map JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS established_years VARCHAR(60) NOT NULL DEFAULT '';
ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS is_listed VARCHAR(20) NOT NULL DEFAULT '';
ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS qualifications JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS performance_metrics JSONB NOT NULL DEFAULT '[]'::jsonb;

INSERT INTO home_announcements (kind, badge, title, summary, content, pinned, published, sort_order)
SELECT 'promo', '推荐', '2026 年度 ESG 报告智能填报指南', '上传企业经营资料后，推荐使用“一键批量生成”快速完成 192 项合规初稿撰写与核验。',
  '欢迎使用金言玉策 ESG 智能报告工作台。\n\n快速上手三步走：\n1. 进入左侧「ESG 报告填写」，点击顶部「企业资料分析」上传企业制度、年报或数据台账，确认企业主体信息；\n2. 在右侧 AI 填报助手中点击「开始生成」，系统将按财政部基本准则、沪深北交易所指引与 GRI/IFRS S1/S2 自动核查证据并生成披露正文；\n3. 审阅修改后即可预览打印或导出规范 Word 报告。如需开通完整导出与不限次生成权限，请联系您的专属顾问或客服解锁。',
  TRUE, TRUE, 10
WHERE NOT EXISTS (SELECT 1 FROM home_announcements);

INSERT INTO home_announcements (kind, badge, title, summary, content, pinned, published, sort_order)
SELECT 'notice', '政策动态', '财政部《企业可持续披露准则——基本准则》实务要点', '系统内置 2024–2026 最新监管条款检索，自动匹配治理、战略、风险机遇与指标目标四大支柱。',
  '本工作台已内置《企业可持续披露准则——基本准则（试行）》、应用指南及沪深北三大交易所可持续发展报告指引条款。\n\n在生成每一项披露内容时，智能体会自动检索与当前企业行业、上市状态相匹配的条款依据，并对定量数据执行确定性核验，杜绝凭空编造数据与跨行业套话。',
  FALSE, TRUE, 20
WHERE (SELECT COUNT(*) FROM home_announcements) = 1;

INSERT INTO home_announcements (kind, badge, title, summary, content, pinned, published, sort_order)
SELECT 'article', '精选文章', '如何高效准备企业 ESG 碳排放与员工数据台账', '梳理环境能源、温室气体范围一/二与员工培训等核心定量指标的收集口径与证据留痕方法。',
  '高质量的 ESG 报告离不开真实、可核查的企业数据。\n\n建议企业在填报前提前归集以下三类基础资料：\n- 环境类：年度用电量、天然气/蒸汽消耗、用水量、固废与环保合规记录；\n- 社会类：员工总人数、性别与年龄结构、培训总时长、安全生产与公益投入；\n- 治理类：董事会及专门委员会架构、反商业贿赂与信息安全管理制度。\n\n上传至「企业资料分析」或通过「指标事实台账」CSV 导入后，系统会自动对齐口径并生成规范表述。',
  FALSE, TRUE, 30
WHERE (SELECT COUNT(*) FROM home_announcements) = 2;
