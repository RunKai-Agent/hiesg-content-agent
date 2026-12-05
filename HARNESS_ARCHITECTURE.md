# ESG 智能体现代化 Agent Harness 架构文档

> 本文档总结本项目从“单轮静态 Prompt-Stuffing Pipeline”升级为符合现代 **Agent Harness Engineering** 标准的全栈智能体系统的核心架构、关键工程取舍（ADR）、验收门禁与复现指南。

---

## 一、核心架构分工：Workflow 管调度，Agent Harness 管单项决策

本项目最核心的架构边界是清晰拆分 **“怎么跑完整份 192 项报告”** 与 **“怎么高质量生成一项 ESG 披露正文”**：

- **外层确定性控制面（Programmatic Control Plane）**：负责 192 项分组调度、并发限流、前后端请求标识绑定（`clientRequestId` / `batchId`）、精准停止与防迟到采纳、账本 `ledger_tx_id` 唯一去重、以及三态结果落库。
- **内层有界智能体（Bounded Agent Harness）**：负责单披露项的不确定性判断——当前证据够不够、应该调用哪个检索工具补查、两份材料数字是否矛盾、以及依据确定性 Verifier 报错如何定点修订。

```mermaid
flowchart TD
    subgraph FE["Frontend Workbench (app.js / ux-v5.js / harness-trace.js)"]
        UI_GEN["单项生成 & 192 项批量快填 (预生成 clientRequestId / batchId)"]
        UI_TRACE["实时轨迹条 (.copilot) + 多客户 reportId WS 隔离 + 防迟到采纳守卫"]
    end

    UI_GEN -->|"POST /api/filing/generate (batchMode: true)"| ROUTE["Thin Route (routes/filing.mjs, < 60 lines)"]
    UI_TRACE <-->|"WS /ws + /runs/active + /runs/cancel"| ROUTE

    ROUTE --> SVC["Filing Harness Service (filing-harness-service.mjs)"]
    SVC --> CP["Harness Control Plane (control-plane.mjs: Concurrency, Idempotency, Cancel, Crash Recovery)"]
    CP --> LOOP["Bounded Runtime Loop (runtime-loop.mjs: Plan -> Tool -> Draft -> Verify -> Repair)"]

    subgraph MW["Middleware Pipeline"]
        M1["budget-guard (Steps / Tokens / Time / Cost / RepairRounds)"]
        M2["loop-breaker (Repeated Tool & Verifier Stagnation)"]
        M3["security-guard (Tool Whitelist / Tier / Untrusted Boundary)"]
        M4["trajectory-logger (Write-Ahead agent_steps + Scoped WS Events)"]
    end

    LOOP <--> MW
    LOOP --> CE["Context Engine (Immutable Prefix Cache + Progressive Disclosure + Atomic Turn Compaction)"]
    LOOP --> ADAPTER["Unified Model Adapter (chat.mjs DeepSeek Flash + responses.mjs gpt-5.6-sol)"]
    LOOP --> REG["Tool Registry (JSON Schema + Timeout + Artifact Offload)"]

    subgraph TOOLS["ESG Domain Tools & Verifier"]
        T_READ["search_evidence_spans / get_standard_clauses / get_company_facts / get_industry_patterns"]
        T_ANALYZE["check_fact_conflicts / check_data_availability"]
        T_VERIFY["Deterministic Verifier (3-Outcome: auto_adopted / skipped / conflict_preserved)"]
    end

    REG --> TOOLS
    CP --> DB[("PostgreSQL: agent_runs / agent_steps / agent_eval_runs / usage_logs(UNIQUE ledger_tx_id)")]
    DB --> EVAL["Deterministic Replay & 3-Tier Eval Harness"]
    DB -->|"Approved Drafts Only"| MCP["Root MCP Browser Actuator (mcp-hiesg-actuator.mjs -> hiesg-content-agent.mjs)"]
```

---

## 二、关键架构决策记录（ADR）

### ADR-1：为什么选择 Single-Agent + Deterministic Verifier Loop，而非盲目引入 Multi-Agent？
- **取舍**：单披露项 ESG 起草的核心瓶颈是**证据精准召回与数值/口径零幻觉**，而不是多角色开放式讨论。引入多个 LLM Agent 会带来上下文重复计费、状态漂移与延迟翻倍。
- **方案**：用零重依赖的原生 Node.js ESM 构建 ~1,000 行透明 Harness 内核：模型负责按需调用只读检索/冲突分析工具与定点修订，所有合规红线（结构分离、数值事实核对、行业场景匹配、冲突拦截）由**确定性代码 Verifier** 在 `onBeforeFinish` 强制把关。

### ADR-2：云端快速填报“三态写入规则” vs 外部网页 MCP Actuator 独立审批边界
- **云端快速填报三态**（[verifier-tools.mjs](file:///Users/mike_cheng/Desktop/jcyy-ESG/cloud-runtime/src/harness/tools/verifier-tools.mjs)、[filing-harness-service.mjs](file:///Users/mike_cheng/Desktop/jcyy-ESG/cloud-runtime/src/harness/filing-harness-service.mjs)）：
  1. **`auto_adopted`**：有企业资料且通过确定性校验 → 生成候选稿，前端确认未停止后调用 `/adopt` 自动写入正文与结构化数据表。
  2. **`skipped`**：定量缺带单位数据或定性项零企业资料 → 零写入，预览与 PDF 均不占位。
  3. **`conflict_preserved`**：存在同口径数值冲突、正文错写数字、预算/死循环熔断或供应商待核对 → **绝不覆盖原正文**（后端 `/adopt` 同步硬拦截 409 `DRAFT_CONFLICT_PRESERVED_BLOCKED`），在工作台明确说明原因。
- **外部网页写入独立边界**（[mcp-hiesg-actuator.mjs](file:///Users/mike_cheng/Desktop/jcyy-ESG/mcp-hiesg-actuator.mjs)）：向外部 HiESG 系统写入属于高风险外部副作用，封装为标准 stdio MCP Tool Server，独立保留人工审批门禁（`reviewStatus === "已审核"` + 可追溯 `evidence`）与默认 `dryRun: true`。

### ADR-3：故障瞬间的“不重复扣费”双平面设计（Write-Ahead Intent + 账本去重）
```mermaid
sequenceDiagram
    participant Loop as Runtime Loop
    participant DB as PostgreSQL
    participant LLM as DeepSeek / Relay

    Loop->>DB: 1. Write-Ahead: INSERT agent_steps (status='dispatched', provider_request_id, ledger_tx_id)
    Loop->>LLM: 2. generateWithTools (X-Client-Request-Id, AbortSignal, timeoutMs)
    alt 正常返回
        LLM-->>Loop: Response + Usage (含 cachedInputTokens)
        Loop->>DB: 3. INSERT usage_logs ON CONFLICT (ledger_tx_id) DO NOTHING
        Loop->>DB: 4. UPDATE agent_steps SET status='completed'
    else 步骤 2 与 4 之间崩溃重启
        Loop->>DB: 恢复扫描发现 dispatched / reconciliation_required 悬挂步
        Note over Loop,DB: 对不支持反查的供应商绝不静默重发！<br/>保持 status='reconciliation_required' + conflict_preserved
    end
```

### ADR-4：面向 DeepSeek Flash 50x 缓存价差的 Context Engineering
- 最新线上配置 `relay-sol-deepseek-flash-v1` 中，DeepSeek 官方 Flash 缓存命中输入（\$0.003/M）与未命中输入（\$0.15/M）存在 50 倍价差。
- [context-engine.mjs](file:///Users/mike_cheng/Desktop/jcyy-ESG/cloud-runtime/src/harness/context-engine.mjs) 严格锁定 Message 0（系统规则）与工具定义不可变，确保多步循环间 `prefixHash` 100% 恒定；采用 Progressive Disclosure + 定量/复杂项 Step 0 Mandatory Bootstrap 防止漏召回；`compactMessages` 以**整轮 `assistant.toolCalls + 全部 role:"tool"` 为原子单位**压缩历史，绝不拆散工具调用对。
- 最终成本优劣不以局部缓存折扣估算，而以 **`eval:live` 对比冻结旧基线的每份可用报告实际总费用与总耗时** 为准。

### ADR-5：精准停止、刷新恢复与多客户 WS 隔离
- 前端（[harness-trace.js](file:///Users/mike_cheng/Desktop/jcyy-ESG/cloud-runtime/outputs/harness-trace.js)、[app.js](file:///Users/mike_cheng/Desktop/jcyy-ESG/cloud-runtime/outputs/app.js)、[ux-v5.js](file:///Users/mike_cheng/Desktop/jcyy-ESG/cloud-runtime/outputs/ux-v5.js)）在调用 `/generate` 前预生成 `clientRequestId` / `batchId` 且统一传 `batchMode: true`，先落候选稿再经前端守卫校验后 `/adopt`。
- 点击“停止”立即锁定本地中止集并调用 `POST /api/filing/runs/cancel`，**迟到返回的响应绝不触发 `/adopt`**；WS 事件强携带 `reportId`，同一员工多开客户页面零串扰；刷新后通过 `GET /api/filing/runs/active` 找回在途任务。

---

## 三、验收指标与一键复现命令

### 1. 离线全量门禁（0 费用，CI 必跑）
```bash
# 云端 Harness + 前后端契约 + 既有离线回归（110 项全绿）
cd cloud-runtime
npm run preflight
npm run test:offline

# Tier 1 离线 12 组黄金轨迹评测（验证 Repair Lift = +0.5、0 幻觉、0 污染）
npm run eval:offline

# Tier 3 红队 10 组对抗评测（要求 100% 拦截）
npm run eval:redteam

# 根目录 MCP Actuator 协议与审批安全门禁测试
cd ..
npm run test:mcp
```

### 2. 离线确定性轨迹回放（0 Token 排查线上 Bad Case）
```bash
cd cloud-runtime
npm run harness:replay -- --run-id <AGENT_RUN_UUID>
# 或基于本地导出的录制文件
npm run harness:replay -- --file <recording.json>
```

### 3. 拿到真实 LLM API Key 后的同基线 `eval:live` 上线门禁
```bash
# 步骤 A：用 git worktree 拉起旧版 HEAD (3ecc818) 冻结真实旧版成绩单（专用评测账号 + 专用评测报告）
git worktree add /tmp/jcyy-legacy 3ecc818
# 启动旧版服务后执行：
node cloud-runtime/tools/capture-legacy-baseline.mjs \
  --mode live \
  --base-url http://127.0.0.1:3000 \
  --token <专用评测账号JWT> \
  --report-id <专用评测报告UUID>

# 步骤 B：切回新版 Harness 服务，使用同一份企业资料与人工标注 Ground Truth 跑上线对比门禁
cd cloud-runtime
npm run eval:live -- \
  --baseline tools/eval-baselines/legacy-baseline.json \
  --annotations <ground-truth-annotations.json> \
  --base-url http://127.0.0.1:3000 \
  --token <专用评测账号JWT> \
  --report-id <专用评测报告UUID> \
  --persist-db
```
