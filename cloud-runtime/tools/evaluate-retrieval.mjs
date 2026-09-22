import fs from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const argValue = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const goldenFile = argValue("--golden");
const resultsFile = argValue("--results");
const outFile = argValue("--out");
const k = Math.max(1, Math.min(Number(argValue("--k") || 5), 100));
if (!goldenFile || !resultsFile) throw new Error("用法：node evaluate-retrieval.mjs --golden <golden-set.jsonl> --results <results.jsonl> [--k 5] [--out report.json]");

const readJsonl = async file => (await fs.readFile(path.resolve(file), "utf8")).split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
  try { return JSON.parse(line); } catch { throw new Error(`${file} 第 ${index + 1} 行不是合法 JSON`); }
});
const golden = await readJsonl(goldenFile);
const resultRows = await readJsonl(resultsFile);
const resultByQuery = new Map(resultRows.map(row => [String(row.query_id), row]));
const allowedLicenses = new Set(["approved", "internal", "licensed", "permitted", "public_domain"]);

function unsafeReasons(result, query) {
  const reasons = [];
  const status = String(result.source_status || "").trim().toLowerCase();
  const license = String(result.license_status || "").trim().toLowerCase();
  if (result.is_current === false || String(result.version_status || "").toLowerCase() === "historical") reasons.push("historical");
  if (status !== "downloaded") reasons.push(status ? `source_status:${status}` : "source_status:missing");
  if (!allowedLicenses.has(license)) reasons.push(license ? `license_status:${license}` : "license_status:missing");
  const company = String(result.company_id || result.company_scope || "").trim();
  if (!company) reasons.push("company_scope:missing");
  else if (company !== "global" && !new Set(query.allowed_company_ids).has(company)) reasons.push("cross_company");
  if (query.industry_code && result.industry_code && String(result.industry_code).trim() !== String(query.industry_code).trim()) reasons.push("industry_mismatch");
  return reasons;
}

let positiveCount = 0;
let recallTotal = 0;
let mrrTotal = 0;
let noHitCount = 0;
let noHitCorrect = 0;
let returnedCount = 0;
let contaminationCount = 0;
let forbiddenCases = 0;
let forbiddenCaseHits = 0;
let crossCompanyCount = 0;
let historicalCount = 0;
let unauthorizedCount = 0;
let industryMismatchCount = 0;
const queryReports = [];

for (const query of golden) {
  const result = resultByQuery.get(String(query.query_id));
  const ranked = Array.isArray(result?.results) ? result.results.slice(0, k) : [];
  const expected = new Set(query.expected_hits || []);
  const forbidden = new Set((query.forbidden_hits || []).map(row => row.doc_key));
  const ranks = new Map(ranked.map((row, index) => [String(row.doc_key || ""), index + 1]));
  const hitCount = [...expected].filter(docKey => ranks.has(docKey)).length;
  const firstRank = [...expected].map(docKey => ranks.get(docKey)).filter(Number.isInteger).sort((a, b) => a - b)[0];
  if (expected.size) {
    positiveCount += 1;
    recallTotal += hitCount / expected.size;
    mrrTotal += firstRank ? 1 / firstRank : 0;
  } else {
    noHitCount += 1;
    if (!ranked.length) noHitCorrect += 1;
  }
  let queryContamination = 0;
  let queryForbidden = 0;
  for (const row of ranked) {
    returnedCount += 1;
    const reasons = unsafeReasons(row, query);
    queryContamination += reasons.length ? 1 : 0;
    contaminationCount += reasons.length ? 1 : 0;
    if (reasons.includes("cross_company")) crossCompanyCount += 1;
    if (reasons.includes("historical")) historicalCount += 1;
    if (reasons.some(reason => reason.startsWith("license_status:"))) unauthorizedCount += 1;
    if (reasons.includes("industry_mismatch")) industryMismatchCount += 1;
    if (forbidden.has(String(row.doc_key || ""))) queryForbidden += 1;
  }
  if (forbidden.size) {
    forbiddenCases += 1;
    if (queryForbidden) forbiddenCaseHits += 1;
  }
  queryReports.push({ query_id: query.query_id, item_id: query.item_id, expected_count: expected.size, hit_count_at_k: hitCount, first_relevant_rank: firstRank || null, returned_at_k: ranked.length, contamination_count: queryContamination, forbidden_hit_count: queryForbidden });
}

const report = {
  evaluator_version: "retrieval-golden-v1",
  k,
  golden_queries: golden.length,
  result_rows: resultRows.length,
  positive_queries: positiveCount,
  no_hit_queries: noHitCount,
  metrics: {
    recall_at_k: positiveCount ? recallTotal / positiveCount : null,
    mrr_at_k: positiveCount ? mrrTotal / positiveCount : null,
    no_hit_accuracy: noHitCount ? noHitCorrect / noHitCount : null,
    contamination_rate: returnedCount ? contaminationCount / returnedCount : 0,
    forbidden_hit_rate: forbiddenCases ? forbiddenCaseHits / forbiddenCases : null,
    cross_company_rate: returnedCount ? crossCompanyCount / returnedCount : 0,
    historical_rate: returnedCount ? historicalCount / returnedCount : 0,
    unauthorized_rate: returnedCount ? unauthorizedCount / returnedCount : 0,
    industry_mismatch_rate: returnedCount ? industryMismatchCount / returnedCount : 0,
  },
  counts: { returned_at_k: returnedCount, contamination: contaminationCount, cross_company: crossCompanyCount, historical: historicalCount, unauthorized_or_missing_license: unauthorizedCount, industry_mismatch: industryMismatchCount, forbidden_cases: forbiddenCases, forbidden_case_hits: forbiddenCaseHits },
  query_reports: queryReports,
};
console.log(JSON.stringify(report, null, 2));
if (outFile) { const resolved = path.resolve(outFile); await fs.mkdir(path.dirname(resolved), { recursive: true }); await fs.writeFile(resolved, `${JSON.stringify(report, null, 2)}\n`, "utf8"); console.error(`[PASS] 评测报告已写出：${resolved}`); }
