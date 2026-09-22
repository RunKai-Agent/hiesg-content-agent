# PDF / DOCX / XLSX 证据源样例

二进制证据必须提供原始文件路径或 base64，不能只提供已经丢失页码/单元格坐标的 `extracted_text`。下面是本地 dry-run 的最小输入结构（路径替换为实际文件）：

```jsonl
{"id":"src-pdf-001","report_id":"report-001","user_id":7,"file_name":"年度报告.pdf","file_type":"pdf","file_path":"D:/evidence/年度报告.pdf"}
{"id":"src-docx-001","report_id":"report-001","user_id":7,"file_name":"制度.docx","file_type":"docx","file_path":"D:/evidence/制度.docx"}
{"id":"src-xlsx-001","report_id":"report-001","user_id":7,"file_name":"指标台账.xlsx","file_type":"xlsx","file_path":"D:/evidence/指标台账.xlsx"}
```

运行：

```text
node src/db/slice-report-sources.mjs --input tools/fixtures/binary-sources.jsonl --out tools/fixtures/evidence_spans.jsonl --python <python可执行文件>
```

解析定位规则：PDF保留 `page_number`；DOCX保留段落和表格行定位，不伪造页码；XLSX保留工作表、行号和单元格地址。扫描型 PDF、加密文件、损坏文件或无可提取文字时会产生 `skipped`/warning，不生成无坐标证据。XLSX 公式只保留公式文本，不会擅自计算缓存值。

当前 `--apply` 只适合数据库中已经有 `extracted_text` 的文本源；PDF/DOCX/XLSX 的本地原始文件需要先在受控导入流程中提供，阶段 D 不执行线上写入。
