import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QUALITY_TEST_HTML = path.resolve(__dirname, "..", "..", "outputs", "quality-tests", "20260914-shunfeng", "quality-analysis.html");

const extractJsonScript = (html, id) => {
  const pattern = new RegExp(`<script\\s+id=["']${id}["']\\s+type=["']application/json["']>([\\s\\S]*?)</script>`, "i");
  const match = html.match(pattern);
  if (!match?.[1]) throw new Error(`质量测试留档缺少 ${id}`);
  return JSON.parse(match[1]);
};

export async function loadQualityTestArchive() {
  const html = await readFile(QUALITY_TEST_HTML, "utf8");
  const payload = extractJsonScript(html, "payload");
  const standards = extractJsonScript(html, "standardsPayload");
  const items = Array.isArray(payload.results) ? payload.results : [];
  if (!payload.reportId || !payload.sourceSha256 || !items.length) throw new Error("质量测试留档数据不完整");
  return { payload, standards, items };
}

export function qualityTestSnapshot({ payload, standards, item }) {
  const audit = (standards?.items || []).find(row => String(row.id) === String(item.id)) || null;
  return {
    schema_version: "quality-test-review-snapshot-v1",
    archive: {
      report_id: String(payload.reportId),
      source_id: String(payload.sourceId || ""),
      source_file: String(payload.sourceFile || ""),
      source_sha256: String(payload.sourceSha256 || ""),
      company: String(payload.company || ""),
      industry: String(payload.industry || ""),
      tested_at: payload.testedAt || null,
    },
    item,
    standard_audit: audit,
  };
}

export function qualityTestItem(items, itemId) {
  return items.find(item => String(item.id) === String(itemId)) || null;
}
