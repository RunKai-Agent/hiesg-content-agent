# 数据结构说明

以下结构用于接口设计，示例字段均为公开框架字段，不包含任何真实企业数据。

## 披露项

```json
{
  "item_id": "E-001",
  "title": "示例披露项",
  "requirement": "描述本项要求回答的问题",
  "topic": "environment",
  "table_required": true,
  "standard_refs": ["basic-standard:article-18"],
  "validation_rules": ["period_required", "unit_required", "body_table_consistent"]
}
```

## 企业事实

```json
{
  "fact_id": "fact-demo-001",
  "subject": "示例企业",
  "period": "2025",
  "metric": "能源消耗量",
  "value": 1200,
  "unit": "MWh",
  "scope": "总部办公场所",
  "provenance": {
    "kind": "enterprise_document",
    "file_id": "redacted-file",
    "page": 4,
    "location": "table-2-row-3",
    "confirmed": true
  }
}
```

## 生成结果

```json
{
  "sample_id": "sample-demo-001",
  "item_id": "E-001",
  "style": "concise",
  "body": "  报告期内，……。",
  "tables": [],
  "basis": [{"name": "示例标准", "section": "第X条", "page": 10}],
  "validation": {"status": "passed", "warnings": []},
  "review_status": "pending_review"
}
```

