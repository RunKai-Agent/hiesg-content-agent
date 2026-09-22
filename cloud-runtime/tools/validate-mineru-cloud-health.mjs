import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const file = new URL("../audit/mineru-cloud-health.sh", import.meta.url);
const script = await readFile(file, "utf8");

const checks = [
  ["bash script", script.startsWith("#!/usr/bin/env bash")],
  ["read-only dry-run declaration", /read-only dry-run/i.test(script)],
  ["no MinerU API request", !/(?:curl|wget|fetch)[^\n]*(?:mineru\.net|\/api\/v\d+\/file-urls)/i.test(script)],
  ["no package installation", !/pip\s+install|apt(?:-get)?\s+install|yum\s+install/i.test(script)],
  ["no virtual-environment creation", !/python(?:3)?\s+-m\s+venv/i.test(script)],
  ["no service mutation", !/systemctl\s+(?:restart|stop|start|enable|disable)/i.test(script)],
  ["no secret value output", /value hidden/i.test(script) && !/printf[^\n]*MINERU_TOKEN/i.test(script)],
  ["checks dedicated parser venv", /MINERU_PARSER_VENV/.test(script)],
  ["checks required runtime tools", /command -v curl/.test(script) && /command -v soffice/.test(script)],
  ["checks parser modules", /pypdf/.test(script) && /docx/.test(script) && /openpyxl/.test(script)],
];

for (const [name, passed] of checks) assert.equal(passed, true, name);
console.log(`[PASS] MinerU 云端健康检查脚本静态安全契约：${checks.length} 项通过`);
