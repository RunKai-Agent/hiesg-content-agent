import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  bridgeApprovedDraftsToPlan,
  computeOperationContentHash,
  createMcpActuatorHandler,
  MCP_TOOLS,
} from "./mcp-hiesg-actuator.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

test("MCP Actuator 协议握手、tools/list 与未知方法错误处理", async () => {
  const { handleJsonRpcRequest } = createMcpActuatorHandler();
  const initRes = await handleJsonRpcRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(initRes.result.serverInfo.name, "hiesg-browser-actuator");

  const listRes = await handleJsonRpcRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(listRes.result.tools.length, MCP_TOOLS.length);
  assert.ok(listRes.result.tools.some(t => t.name === "hiesg_apply_approved_plan"));

  const unknown = await handleJsonRpcRequest({ jsonrpc: "2.0", id: 3, method: "unknown/method" });
  assert.equal(unknown.error.code, -32601);
});

test("桥接导出携带 version: 1，并能直接通过真实 hiesg-content-agent.mjs CLI 校验与预演", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hiesg-bridge-cli-"));
  try {
    const planPath = path.join(tmpDir, "bridged-plan.json");
    const { handleJsonRpcRequest } = createMcpActuatorHandler(); // 使用真实 CLI

    const bridgeRes = await handleJsonRpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "hiesg_bridge_approved_drafts",
        arguments: {
          outputPath: planPath,
          drafts: [{
            id: "draft_cli_ok_1",
            pageIndex: 1,
            sectionContains: "公司信息",
            disclosureItemContains: "公司简介",
            content: "示例管理咨询有限公司聚焦企业管理咨询与ESG专业服务，建立完善的公司治理体系与合规审查机制。",
            reviewStatus: "已审核",
            evidence: "《2025年公司章程》第1章",
          }],
        },
      },
    });
    assert.equal(bridgeRes.result.isError, false);
    assert.equal(bridgeRes.result.structuredContent.plan.version, 1);

    // 直接用真实 CLI validate 校验桥接导出的文件
    const validateRes = await handleJsonRpcRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "hiesg_validate_plan", arguments: { planPath } },
    });
    assert.equal(validateRes.result.isError, false, `真实 CLI validate 失败: ${validateRes.result.structuredContent.stderr || validateRes.result.structuredContent.stdout}`);
    assert.equal(validateRes.result.structuredContent.exitCode, 0);

    // 再用真实 CLI preflight 对桥接导出的计划执行离线预演
    const pagesPath = path.join(tmpDir, "pages.json");
    await fs.writeFile(pagesPath, JSON.stringify({
      pages: [{
        pageIndex: 1,
        section: "公司信息",
        cards: [{ item: "公司简介", textBlocks: [] }],
      }],
    }), "utf8");
    const preflightRes = await handleJsonRpcRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "hiesg_preflight_plan", arguments: { planPath, pagesPath } },
    });
    assert.equal(preflightRes.result.isError, false, `真实 CLI preflight 失败: ${preflightRes.result.structuredContent.stderr || preflightRes.result.structuredContent.stdout}`);
    assert.equal(preflightRes.result.structuredContent.exitCode, 0);
    assert.match(preflightRes.result.structuredContent.stdout, /匹配 1 项，错误 0 项/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("hiesg_bridge_approved_drafts 严格拦截未审核、冲突稿、缺证据与占位符草稿", () => {
  const rejected = bridgeApprovedDraftsToPlan([
    {
      id: "draft_unapproved",
      pageIndex: 5,
      sectionContains: "气候变化",
      disclosureItemContains: "范围二排放",
      content: "公司范围二排放量为100吨。",
      reviewStatus: "pending_review",
      evidence: "《2025年能源台账》第3页",
    },
    {
      id: "draft_conflict",
      pageIndex: 6,
      sectionContains: "气候变化",
      disclosureItemContains: "范围一排放",
      content: "公司范围一排放量为50吨。",
      reviewStatus: "已审核",
      evidence: "《2025年能源台账》第2页",
      outcome: "conflict_preserved",
      autoAdoptAllowed: false,
    },
    {
      id: "draft_placeholder",
      pageIndex: 7,
      sectionContains: "公司治理",
      disclosureItemContains: "治理架构",
      content: "公司治理架构【待补充】。",
      reviewStatus: "已审核",
      evidence: "《公司章程》第10页",
    },
  ]);
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errors.some(e => /未通过人工审核/.test(e)));
  assert.ok(rejected.errors.some(e => /conflict_preserved/.test(e)));
  assert.ok(rejected.errors.some(e => /占位符/.test(e)));
});

test("hiesg_apply_approved_plan 真实写入强制核对可信审批台账与内容哈希，拦截伪造或篡改", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hiesg-mcp-trust-"));
  try {
    const cliInvocations = [];
    const { handleJsonRpcRequest } = createMcpActuatorHandler({
      runAgentCli: async args => {
        cliInvocations.push(args);
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    });

    const op = {
      id: "ok_trusted_1",
      enabled: true,
      pageIndex: 12,
      sectionContains: "公司治理",
      disclosureItemContains: "治理架构",
      type: "append_text",
      content: "经授权审批人核定的正式披露正文。",
      reviewStatus: "已审核",
      evidence: "《ESG制度》第2页",
    };
    const planPath = path.join(tmpDir, "approved-plan.json");
    await fs.writeFile(planPath, JSON.stringify({ version: 1, operations: [op] }), "utf8");

    // 1. 默认 dryRun=true -> 仅预演不带 --apply --save
    const dryRes = await handleJsonRpcRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "hiesg_apply_approved_plan", arguments: { planPath } },
    });
    assert.equal(dryRes.result.structuredContent.dryRun, true);
    assert.equal(dryRes.result.structuredContent.applied, false);
    assert.ok(!cliInvocations[0].includes("--apply"));

    // 2. dryRun=false && confirmApply=true 但未提供可信审批台账 -> 拦截 APPROVAL_REGISTRY_MISSING
    const noRegRes = await handleJsonRpcRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "hiesg_apply_approved_plan", arguments: { planPath, dryRun: false, confirmApply: true } },
    });
    assert.equal(noRegRes.result.isError, true);
    assert.equal(noRegRes.result.structuredContent.reason, "APPROVAL_REGISTRY_MISSING");

    // 3. 提供可信审批台账，但审批记录哈希与当前内容不匹配（模拟审批后篡改内容）-> 拦截 UNVERIFIED_APPROVAL_RECORD
    const tamperedRegPath = path.join(tmpDir, "approvals-tampered.json");
    await fs.writeFile(tamperedRegPath, JSON.stringify({
      approvals: [{
        operationId: "ok_trusted_1",
        status: "approved",
        approvedBy: "wang",
        approverRole: "owner",
        contentHash: "0000000000000000000000000000000000000000000000000000000000000000",
      }],
    }), "utf8");
    const tamperedRes = await handleJsonRpcRequest({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "hiesg_apply_approved_plan", arguments: { planPath, approvalRegistryPath: tamperedRegPath, dryRun: false, confirmApply: true } },
    });
    assert.equal(tamperedRes.result.isError, true);
    assert.equal(tamperedRes.result.structuredContent.reason, "UNVERIFIED_APPROVAL_RECORD");
    assert.match(tamperedRes.result.structuredContent.errors.join("\n"), /内容哈希与审批记录不一致/);

    // 4. 提供授权角色且 contentHash 完全一致的可信审批台账 -> 放行并带 --apply --save
    const validRegPath = path.join(tmpDir, "approvals-valid.json");
    await fs.writeFile(validRegPath, JSON.stringify({
      approvals: [{
        operationId: "ok_trusted_1",
        status: "approved",
        approvedBy: "wang",
        approverRole: "owner",
        contentHash: computeOperationContentHash(op),
      }],
    }), "utf8");
    const applyRes = await handleJsonRpcRequest({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "hiesg_apply_approved_plan", arguments: { planPath, approvalRegistryPath: validRegPath, dryRun: false, confirmApply: true } },
    });
    assert.equal(applyRes.result.isError, false);
    assert.equal(applyRes.result.structuredContent.applied, true);
    assert.ok(cliInvocations[1].includes("--apply"));
    assert.ok(cliInvocations[1].includes("--save"));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("hiesg-content-agent.mjs 保存后必须检查错误提示、重载页面并重新定位到目标页后再回读与写断点", async () => {
  const src = await fs.readFile(path.join(ROOT, "hiesg-content-agent.mjs"), "utf8");
  const saveIdx = src.indexOf("await save.click();");
  const reloadIdx = src.indexOf("await page.reload({ waitUntil: \"domcontentloaded\"", saveIdx);
  const navBackIdx = src.indexOf("await navigateToPage(page, config, snapshot.pageIndex);", reloadIdx);
  const verifyIdx = src.indexOf("if (!await verifyOperation(page, operation, item))", navBackIdx);
  const checkpointIdx = src.indexOf("verifiedAfterReload: true", verifyIdx);

  assert.ok(saveIdx > 0, "应包含保存点击");
  assert.match(src, /el-message--error/);
  assert.ok(reloadIdx > saveIdx, "保存后必须调用 page.reload 重载页面");
  assert.ok(navBackIdx > reloadIdx, "重载后必须重新导航回目标页");
  assert.ok(verifyIdx > navBackIdx, "必须在重载并回到目标页之后再执行 verifyOperation 回读校验");
  assert.ok(checkpointIdx > verifyIdx, "只有重载回读通过后才能写入 verifiedAfterReload 断点");
});

test("stdio 子进程模式真实 JSON-RPC 往返握手与 tools/list", async () => {
  const child = spawn(process.execPath, [path.join(ROOT, "mcp-hiesg-actuator.mjs")], {
    cwd: ROOT,
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    const responses = [];
    const done = new Promise((resolve, reject) => {
      let buffer = "";
      child.stdout.on("data", chunk => {
        buffer += chunk.toString("utf8");
        let idx;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line) responses.push(JSON.parse(line));
          if (responses.length >= 2) resolve();
        }
      });
      child.on("error", reject);
      setTimeout(() => reject(new Error("MCP stdio timeout")), 5000).unref?.();
    });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    await done;

    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, "hiesg-browser-actuator");
    assert.equal(responses[1].id, 2);
    assert.equal(responses[1].result.tools.length, MCP_TOOLS.length);
  } finally {
    child.kill("SIGTERM");
  }
});
