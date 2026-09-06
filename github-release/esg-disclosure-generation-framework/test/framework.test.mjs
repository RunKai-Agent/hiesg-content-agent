import test from "node:test";
import assert from "node:assert/strict";
import { normalizeExchange, routeStandards, validateGeneratedSample } from "../src/index.mjs";

test("standard router selects climate and exchange references", () => {
  assert.equal(normalizeExchange("深交所"), "SZSE");
  const refs = routeStandards({ topic: "climate", listed: true, listing_place: "SZSE" });
  assert.equal(refs.some(ref => ref.name.includes("气候")), true);
  assert.equal(refs.some(ref => ref.name.includes("深交所")), true);
});

test("validator checks body and table together", () => {
  const result = validateGeneratedSample({
    body: "　报告期内，能源消耗量为 1200 MWh。",
    tables: [{ rows: [["能源", 1200, "MWh"]] }],
    basis: [{ name: "示例标准" }]
  });
  assert.equal(result.status, "passed");
});

test("validator catches workflow wording", () => {
  const result = validateGeneratedSample({ body: "待核实", tables: [], basis: [] });
  assert.equal(result.status, "warning");
  assert.equal(result.warnings.includes("formal_body_contains_workflow_word:待核实"), true);
});
