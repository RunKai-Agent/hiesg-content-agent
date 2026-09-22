import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { sliceReportSourceFile } from "../src/db/evidence-file-slicer.mjs";

const execFileAsync = promisify(execFile);
const python = process.env.PYTHON_BIN || process.env.PYTHON_EXECUTABLE || (process.platform === "win32" ? "python" : "python3");

async function createSamples(outputDir) {
  const script = String.raw`
import sys
from reportlab.pdfgen import canvas
from docx import Document
from openpyxl import Workbook
out = sys.argv[1]
pdf = canvas.Canvas(out + '/sample.pdf')
pdf.drawString(72, 760, '环境管理体系运行情况')
pdf.drawString(72, 740, '本页披露能源与排放管理措施。')
pdf.showPage()
pdf.drawString(72, 760, '员工健康与安全')
pdf.drawString(72, 740, '本页披露职业健康安全目标。')
pdf.showPage()
pdf.save()
doc = Document()
doc.add_paragraph('公司建立了可持续发展治理机制。')
table = doc.add_table(rows=1, cols=2)
table.rows[0].cells[0].text = '指标'
table.rows[0].cells[1].text = '2025年数值'
row = table.add_row().cells
row[0].text = '温室气体排放量'
row[1].text = '1000 tCO2e'
doc.save(out + '/sample.docx')
book = Workbook()
sheet = book.active
sheet.title = '指标'
sheet['A1'] = '指标'
sheet['B1'] = '数值'
sheet['A2'] = '用水量'
sheet['B2'] = 1234
sheet['A3'] = '计算公式'
sheet['B3'] = '=B2*2'
book.save(out + '/sample.xlsx')
`;
  await execFileAsync(python, ["-c", script, outputDir], { windowsHide: true });
}

const tmpDir = await mkdtemp(path.join(os.tmpdir(), "esg-evidence-binary-"));
try {
  await createSamples(tmpDir);
  const common = { report_id: "report-binary-1", user_id: 7 };

  const pdf = await sliceReportSourceFile({ ...common, id: "src-pdf", file_name: "sample.pdf", file_type: "pdf", file_path: path.join(tmpDir, "sample.pdf") }, { pythonBin: python });
  assert.ok(pdf.spans.length >= 2, "PDF should produce page evidence");
  assert.ok(pdf.spans.some(span => span.page_number === 1 && span.locator.source_coordinate === "pdf_page"));
  assert.ok(pdf.spans.some(span => span.page_number === 2 && span.locator.page_number === 2));
  assert.equal(pdf.spans[0].report_source_id, "src-pdf");

  const docx = await sliceReportSourceFile({ ...common, id: "src-docx", file_name: "sample.docx", file_type: "docx", file_path: path.join(tmpDir, "sample.docx") }, { pythonBin: python });
  assert.ok(docx.spans.some(span => span.locator.source_coordinate === "docx_paragraph"));
  assert.ok(docx.spans.some(span => span.locator.source_coordinate === "docx_table" && span.table_reference === "table_1"));
  assert.ok(docx.spans.every(span => span.page_number === null), "DOCX must not invent page numbers");
  assert.ok(docx.warnings.includes("docx_page_number_unavailable"));

  const xlsx = await sliceReportSourceFile({ ...common, id: "src-xlsx", file_name: "sample.xlsx", file_type: "xlsx", file_path: path.join(tmpDir, "sample.xlsx") }, { pythonBin: python });
  assert.ok(xlsx.spans.some(span => span.locator.source_coordinate === "xlsx_cell" && span.locator.worksheet === "指标"));
  assert.ok(xlsx.spans.some(span => span.locator.cells.includes("A2")));
  assert.ok(xlsx.spans.every(span => span.page_number === null), "XLSX must not invent page numbers");
  assert.ok(xlsx.warnings.some(warning => warning.startsWith("xlsx_formula_preserved:")));

  await execFileAsync(python, ["-c", "from reportlab.pdfgen import canvas; import sys; c=canvas.Canvas(sys.argv[1]); c.showPage(); c.save()", path.join(tmpDir, "blank.pdf")], { windowsHide: true });
  const skipped = await sliceReportSourceFile({ ...common, id: "src-blank", file_name: "blank.pdf", file_type: "pdf", file_path: path.join(tmpDir, "blank.pdf") }, { pythonBin: python });
  assert.equal(skipped.spans.length, 0);
  assert.ok(skipped.warnings.includes("pdf_page_1_no_extractable_text"));

  await assert.rejects(
    () => sliceReportSourceFile({ ...common, id: "src-no-bytes", file_name: "missing.pdf", file_type: "pdf", extracted_text: "不应无页码入库" }, { pythonBin: python }),
    error => error.code === "MISSING_BINARY",
  );
  console.log("[PASS] PDF/DOCX/XLSX 本地证据解析、定位与明确跳过校验通过");
} finally {
  await rm(tmpDir, { recursive: true, force: true });
}
