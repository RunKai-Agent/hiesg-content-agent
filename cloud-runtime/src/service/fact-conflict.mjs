import crypto from "node:crypto";

const text = (value, max = 1200) => String(value ?? "").trim().slice(0, max);

function stableValue(value) {
  if (value === null || value === undefined || text(value) === "") return "";
  const numeric = typeof value === "number" ? value : Number(text(value).replace(/,/g, ""));
  return Number.isFinite(numeric) && /^-?(?:\d+\.?\d*|\.\d+)$/u.test(text(value).replace(/,/g, ""))
    ? `numeric:${numeric}`
    : `text:${text(value)}`;
}

function valueSignature(row = {}) {
  const numeric = row.value_numeric ?? row.valueNumeric;
  if (numeric !== null && numeric !== undefined && text(numeric) !== "") return stableValue(numeric);
  return stableValue(row.value_text ?? row.valueText ?? row.value);
}

export function factIdentity(row = {}) {
  return [
    text(row.item_id ?? row.itemId, 100),
    text(row.metric_code ?? row.metricCode, 120),
    text(row.period_start ?? row.periodStart, 20),
    text(row.period_end ?? row.periodEnd, 20),
    text(row.unit, 80),
    text(row.boundary, 1200),
  ].join("|");
}

function compactFact(row = {}) {
  return {
    id: row.id ?? null,
    item_id: text(row.item_id ?? row.itemId, 100),
    metric_code: text(row.metric_code ?? row.metricCode, 120),
    metric_name: text(row.metric_name ?? row.metricName, 300),
    value_numeric: row.value_numeric ?? row.valueNumeric ?? null,
    value_text: text(row.value_text ?? row.valueText ?? row.value, 1200),
    unit: text(row.unit, 80),
    boundary: text(row.boundary, 1200),
    period_start: text(row.period_start ?? row.periodStart, 20),
    period_end: text(row.period_end ?? row.periodEnd, 20),
    evidence_status: text(row.evidence_status ?? row.evidenceStatus, 40),
    approval_status: text(row.approval_status ?? row.approvalStatus, 40),
    source_locator: text(row.source_locator ?? row.sourceLocator, 800),
  };
}

function conflictGroup(identity, rows) {
  const payload = `${identity}|${rows.map(valueSignature).sort().join(",")}`;
  return `fact-conflict-${crypto.createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 32)}`;
}

/**
 * Compare a validated import batch with facts already stored for the same
 * report. Equal values are reported as duplicates; differing values are
 * returned as conflicts and must be resolved before the batch is committed.
 * This function never chooses a winner and never mutates either input.
 */
export function detectFactConflicts({ existingFacts = [], incomingFacts = [] } = {}) {
  const existingByIdentity = new Map();
  for (const fact of Array.isArray(existingFacts) ? existingFacts : []) {
    const identity = factIdentity(fact);
    if (!identity.replace(/\|/g, "")) continue;
    const rows = existingByIdentity.get(identity) || [];
    rows.push(fact);
    existingByIdentity.set(identity, rows);
  }

  const conflicts = [];
  const duplicates = [];
  const cleanIncoming = [];
  for (const incoming of Array.isArray(incomingFacts) ? incomingFacts : []) {
    const identity = factIdentity(incoming);
    const existing = existingByIdentity.get(identity) || [];
    if (!existing.length) {
      cleanIncoming.push(incoming);
      continue;
    }
    const incomingSignature = valueSignature(incoming);
    const existingSignatures = [...new Set(existing.map(valueSignature))];
    if (existingSignatures.length === 1 && existingSignatures[0] === incomingSignature) {
      duplicates.push({
        conflict_group: conflictGroup(identity, [existing[0], incoming]),
        identity,
        incoming: compactFact(incoming),
        existing: existing.map(compactFact),
        resolution_status: "same_value",
      });
      continue;
    }
    conflicts.push({
      conflict_group: conflictGroup(identity, [...existing, incoming]),
      identity,
      incoming: compactFact(incoming),
      existing: existing.map(compactFact),
      existing_value_signatures: existingSignatures,
      incoming_value_signature: incomingSignature,
      resolution_status: "required",
    });
  }

  return {
    conflicts,
    duplicates,
    clean_incoming: cleanIncoming,
    summary: {
      existing_count: Array.isArray(existingFacts) ? existingFacts.length : 0,
      incoming_count: Array.isArray(incomingFacts) ? incomingFacts.length : 0,
      conflict_count: conflicts.length,
      duplicate_count: duplicates.length,
      clean_count: cleanIncoming.length,
      ready_for_commit: conflicts.length === 0,
    },
  };
}

