# MinerU 本地证据预览

适配器只读取 MinerU 已下载的输出，不调用 MinerU API，不需要 Token，也不连接数据库。

## 输入

`report_source` 记录需至少包含 `id`、`report_id`、`file_name`/`file_type`，以及 MinerU 输出目录：

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "report_id": "22222222-2222-4222-8222-222222222222",
  "user_id": 7,
  "file_name": "年度报告.pdf",
  "file_type": "pdf",
  "source_hash": "原始文件SHA-256",
  "mineru_output_dir": "D:/mineru-output/年度报告"
}
```

目录中建议保留 `full.md` 与 `full_content_list.json`（也支持
`full_content_list_v2.json`、`content_list.json` 和 `*_content_list.json`）。
`content_list` 中的 `page_idx` 按 MinerU 的 0-based 页码转换为 evidence span 的
`page_number`（1-based）；`bbox`、`table_id`、表格序号会写入 `locator`。

## Dry-run

```text
node remote-site-staging/tools/preview-mineru-evidence.mjs \
  --input report-source.json \
  --out evidence-preview.json
```

默认只生成预览。即使传入 `apply`，适配器也会返回
`MINERU_WRITE_DISABLED`，不会写入 `evidence_spans`。`content_list` 损坏、输出缺失
或来源无法读取时，结果为 `ok=false` 且 `spans=[]`，调用方应停止后续落库。

只有 `content_list` 能提供可靠页码/表格定位；仅有 `full.md` 时允许预览，但会标记
`content_list_missing_page_coordinates`，不会伪造页码。
