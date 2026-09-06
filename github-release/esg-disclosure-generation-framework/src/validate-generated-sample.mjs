const FORBIDDEN_WORKFLOW_WORDS = ["待核实", "审批动作", "快速填报内容编写方式"];

function numbers(text) {
  return String(text || "").match(/\d+(?:\.\d+)?%?/g) || [];
}

/**
 * Lightweight deterministic checks. It does not judge truth; it checks that
 * the generated artifact is internally consistent and ready for review.
 */
export function validateGeneratedSample(sample = {}) {
  const warnings = [];
  const body = String(sample.body || "");
  const tableText = JSON.stringify(sample.tables || []);
  for (const word of FORBIDDEN_WORKFLOW_WORDS) if (body.includes(word)) warnings.push(`formal_body_contains_workflow_word:${word}`);
  if (!body.trim()) warnings.push("empty_body");
  if (sample.tables?.length && !numbers(body).some(value => tableText.includes(value))) warnings.push("body_table_numeric_overlap_missing");
  if (sample.item?.table_required && !sample.tables?.length) warnings.push("required_table_missing");
  if (!Array.isArray(sample.basis) || !sample.basis.length) warnings.push("basis_missing");
  return { status: warnings.length ? "warning" : "passed", warnings };
}

