import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appPath = path.join(root, "outputs", "app.js");
const serverPath = path.join(root, "src", "server", "server.mjs");
const smokePath = path.join(root, "tools", "public-readonly-smoke.mjs");

test("main preview and print payload preserve the backend coverage matrix", async () => {
  const source = await readFile(appPath, "utf8");
  assert.match(source, /coverage_matrix:\s*Array\.isArray\(payload\.coverage_matrix\)\s*\?\s*payload\.coverage_matrix\s*:\s*\[\]/);
  assert.match(source, /report_sources:\s*Array\.isArray\(payload\.report_sources\)\s*\?\s*payload\.report_sources\s*:\s*\[\]/);
});

test("application cache key is aligned across the server and public smoke", async () => {
  const [server, smoke] = await Promise.all([readFile(serverPath, "utf8"), readFile(smokePath, "utf8")]);
  const serverUrl = server.match(/app\.js\?v=20260901-[0-9]+/)?.[0];
  const smokeUrl = smoke.match(/app\.js\?v=20260901-[0-9]+/)?.[0];
  assert.ok(serverUrl);
  assert.equal(smokeUrl, serverUrl);
});

test("industry context is persisted per report and sent to reference generation", async () => {
  const source = await readFile(appPath, "utf8");
  assert.match(source, /id="industryName"/);
  assert.match(source, /chengjian_industry_\$\{state\.report\.id\}/);
  assert.match(source, /industry:\s*getReportIndustry\(\)/);
  assert.match(source, /industryName:\s*getReportIndustry\(\)/);
  assert.match(source, /referenceMode:\s*"reference"/);
});
