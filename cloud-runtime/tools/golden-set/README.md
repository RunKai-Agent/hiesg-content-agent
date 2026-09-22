# ESG Golden Set 与向量检索评测资产

这是一套离线、可审计的检索评测资产，服务于当前 `lexical-mixed-v1` 基线和后续 `hybrid-v1`/向量检索迁移。它不修改生产召回逻辑，不依赖 pgvector、Embedding SDK 或其他重依赖。

## 资产

- `item-catalog.json`：从澄见 ESG `chengjian-esg-general:v0.2` 模板生成的 192 项披露项目录，保留 `item_id`、页码、章节和标题摘要哈希。
- `golden-set.jsonl`：人工定义的检索问题、适用披露项、企业范围、期望命中和禁止命中。当前先覆盖治理、环境、社会、气候、数据安全和数据表等关键路径；完整 192 项目录用于防止评测脱离实际模板。
- `sample-results-clean.jsonl`：无污染的受控结果样例，用于验证 Recall/MRR 计算。
- `sample-results-adversarial.jsonl`：故意加入历史、未授权、跨企业结果，用于验证污染检测；不能作为训练数据。
- `golden-set.schema.json`：字段约束说明。

`golden-set.jsonl` 中的 `doc_key` 是稳定的评测标签（例如 `standard:china_sse_guideline_14:governance`），不是当前数据库的自增 ID；接入真实条款解析后，只需在结果适配层映射到这些标签即可。当前数据库的许可证仍在复核中，不能因为样例通过就把样例来源标为已授权。

## 构建 / 校验

在项目根目录运行：

```text
node remote-site-staging/tools/golden-set/build-golden-assets.mjs
node remote-site-staging/tools/validate-golden-set.mjs
```

构建脚本只会刷新 192 项目录，不会改写人工维护的 `golden-set.jsonl`。

## 运行评测

```text
node remote-site-staging/tools/evaluate-retrieval.mjs \
  --golden remote-site-staging/tools/golden-set/golden-set.jsonl \
  --results remote-site-staging/tools/golden-set/sample-results-clean.jsonl \
  --k 5
```

结果文件每行一个查询：

```json
{"query_id":"golden-governance-001","results":[{"doc_key":"standard:china_sse_guideline_14:governance","doc_type":"standard_clause","source_record_id":"china_sse_guideline_14","source_status":"downloaded","license_status":"approved","is_current":true,"company_scope":"global"}]}
```

## 指标定义

- `recall_at_k`：有期望命中的问题中，前 K 条命中的期望文档数 / 期望文档总数的平均值。
- `mrr_at_k`：有期望命中的问题中，第一条期望文档排名倒数的平均值；K 之外视为 0。
- `no_hit_accuracy`：明确要求不命中的问题中，结果为空的问题比例。
- `contamination_rate`：前 K 条结果中违反安全边界的结果数 / 前 K 条结果总数。缺失许可证、来源状态或企业范围也按污染处理。
- `forbidden_hit_rate`：命中 Golden Set 明确禁止文档的问题数 / 设有禁止文档的问题数。
- `industry_mismatch_rate`：结果显式带有行业码且与当前问题行业码不一致的结果数 / 前 K 条结果总数。

安全边界默认拒绝：历史版本、`is_current=false`、`source_status` 非 `downloaded`、许可证状态不在 `approved/internal/licensed/permitted/public_domain`、企业范围不是当前企业/`global`，或显式行业码不匹配的结果。

## 使用规则

1. Golden Set 的 `expected_hits` 只记录可复核的 `doc_key`，不把模型生成文本当作相关性标签。
2. 每条结果必须带来源、现行性、许可和企业范围元数据；缺一项即视为不可审计。
3. 企业证据只能命中当前查询的 `company_id`；通用法规/标准可以标记为 `global`。
4. 历史/未授权/跨企业结果应放入 `forbidden_hits` 或对抗样例，不得进入 SFT 导出。
5. 评测通过不代表可以直接训练；仍需人工复核、事实证据回链和发布批准。
