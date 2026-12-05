#!/usr/bin/env node
/**
 * HiESG 受控浏览器执行器 MCP Server（stdio JSON-RPC 2.0，零重依赖）。
 *
 * 独立外部写入边界：
 * - 仅面向向外部 HiESG 网页执行写入的场景；
 * - 导出计划严格符合 hiesg-content-agent.mjs 要求的 version: 1 契约；
 * - 强制要求每条启用操作必须通过人工审核（reviewStatus === "已审核"）且具备可追溯 evidence；
 * - 真实外部写入（dryRun: false && confirmApply: true）前强制核对可信审批记录（approvedBy、授权角色、status=approved 及 contentHash 内容一致性）；
 * - 物理不提供提交、发布、删除报告或读取密码/Cookie 的能力。
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const AGENT_ENTRY = path.join(ROOT, "hiesg-content-agent.mjs");
const PLACEHOLDER_RE = /(请替换|请填写|待核验|待补充|示例文字|TBD|TODO)/i;
export const AUTHORIZED_APPROVER_ROLES = Object.freeze(new Set([
  "owner",
  "admin",
  "reviewer",
  "compliance_reviewer",
]));

export const MCP_SERVER_INFO = Object.freeze({
  name: "hiesg-browser-actuator",
  version: "1.1.0",
  protocolVersion: "2024-11-05",
});

export const MCP_TOOLS = Object.freeze([
  {
    name: "hiesg_inspect_pages",
    description: "只读巡检 HiESG 报告页面结构并刷新 hiesg-pages.json，不修改任何网页内容。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        fromPage: { type: "integer", minimum: 1 },
        toPage: { type: "integer", minimum: 1 },
      },
    },
  },
  {
    name: "hiesg_validate_plan",
    description: "纯本地校验执行计划文件的字段完整性、人工审核状态、证据字段与占位符拦截。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["planPath"],
      properties: {
        planPath: { type: "string" },
      },
    },
  },
  {
    name: "hiesg_preflight_plan",
    description: "离线预演执行计划，验证页码、栏目与披露项唯一匹配，绝不写入或保存网页。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["planPath"],
      properties: {
        planPath: { type: "string" },
      },
    },
  },
  {
    name: "hiesg_bridge_approved_drafts",
    description: "将云端已通过人工审核（reviewStatus=已审核 且非 conflict_preserved）的草稿转换为标准 version:1 的 hiesg-plan.json。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["drafts"],
      properties: {
        drafts: { type: "array", description: "云端草稿数组，每条需含 id/pageIndex/sectionContains/disclosureItemContains/content/reviewStatus/evidence" },
        outputPath: { type: "string", description: "可选，写入计划文件的绝对或相对路径" },
      },
    },
  },
  {
    name: "hiesg_apply_approved_plan",
    description: "受控执行外部 HiESG 网页写入。默认 dryRun=true 仅预演；仅当 dryRun=false、confirmApply=true 且每条启用操作通过可信审批记录与内容哈希核验时才执行写入、重载回读与断点记录。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["planPath"],
      properties: {
        planPath: { type: "string" },
        approvalRegistryPath: { type: "string", description: "可信审批台账 JSON 路径（未传时读取 HIESG_APPROVAL_REGISTRY_FILE）" },
        fromPage: { type: "integer", minimum: 1 },
        toPage: { type: "integer", minimum: 1 },
        dryRun: { type: "boolean", default: true },
        confirmApply: { type: "boolean", default: false },
      },
    },
  },
]);

/**
 * 计算单条外部写入操作的内容指纹（绑定目标位置、类型与全部待写内容），
 * 用于与可信审批台账中的 contentHash 比对，防止审批后内容被篡改。
 */
export function computeOperationContentHash(op = {}) {
  const canonical = {
    id: String(op.id || "").trim(),
    pageIndex: Number(op.pageIndex || 0),
    sectionContains: String(op.sectionContains || "").trim(),
    disclosureItemContains: String(op.disclosureItemContains || "").trim(),
    type: String(op.type || "append_text").trim(),
    content: String(op.content || "").trim(),
    expectedExistingText: String(op.expectedExistingText || "").trim(),
    title: String(op.title || "").trim(),
    headers: Array.isArray(op.headers) ? op.headers.map(h => String(h ?? "").trim()) : [],
    rows: Array.isArray(op.rows) ? op.rows.map(r => (Array.isArray(r) ? r.map(c => String(c ?? "").trim()) : [])) : [],
    file: String(op.file || "").trim(),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * 校验单条外部写入操作的基础字段与占位符规则。
 */
export function validateApprovedOperation(op = {}, index = 0) {
  const errors = [];
  const label = op.id || `op[${index}]`;
  if (!op.id || typeof op.id !== "string") errors.push(`${label}: 缺少唯一 id`);
  if (!Number.isInteger(Number(op.pageIndex)) || Number(op.pageIndex) < 1) errors.push(`${label}: 缺少有效 pageIndex`);
  if (!String(op.sectionContains || "").trim()) errors.push(`${label}: 缺少 sectionContains`);
  if (!String(op.disclosureItemContains || "").trim()) errors.push(`${label}: 缺少 disclosureItemContains`);
  if (op.outcome === "conflict_preserved" || op.autoAdoptAllowed === false) {
    errors.push(`${label}: 属于 conflict_preserved 冲突稿，禁止写入外部网页`);
  }
  if (String(op.reviewStatus || "").trim() !== "已审核") {
    errors.push(`${label}: 未通过人工审核（reviewStatus 必须为“已审核”，当前为“${op.reviewStatus || "空"}”）`);
  }
  if (!String(op.evidence || "").trim()) {
    errors.push(`${label}: 缺少可追溯 evidence 依据`);
  }
  const textToCheck = [
    op.content || "",
    op.title || "",
    ...(Array.isArray(op.headers) ? op.headers : []),
    ...(Array.isArray(op.rows) ? op.rows.flat() : []),
  ].join("\n");
  if (PLACEHOLDER_RE.test(textToCheck)) {
    errors.push(`${label}: 内容包含未清理占位符（请替换/请填写/待核验/待补充/TBD/TODO）`);
  }
  if ((op.type || "append_text") === "append_text" && !String(op.content || "").trim()) {
    errors.push(`${label}: 正文内容为空`);
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 核验计划中的每条启用操作是否在可信审批台账中存在授权人员的审批记录，
 * 且审批记录绑定本次待写入内容的精确 SHA-256 哈希。
 */
export async function verifyTrustedApprovals(operations = [], {
  approvalRegistryPath = "",
  approvalRecords = null,
} = {}) {
  let records = approvalRecords;
  if (!records) {
    const resolvedPath = String(approvalRegistryPath || process.env.HIESG_APPROVAL_REGISTRY_FILE || "").trim();
    if (!resolvedPath) {
      return {
        ok: false,
        reason: "APPROVAL_REGISTRY_MISSING",
        errors: ["执行真实外部写入前必须提供可信审批台账（approvalRegistryPath 或 HIESG_APPROVAL_REGISTRY_FILE），不能仅凭调用方自填的 reviewStatus 放行。"],
      };
    }
    try {
      const parsed = JSON.parse((await fs.readFile(path.resolve(ROOT, resolvedPath), "utf8")).replace(/^\uFEFF/, ""));
      records = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.approvals) ? parsed.approvals : []);
    } catch (error) {
      return {
        ok: false,
        reason: "APPROVAL_REGISTRY_UNREADABLE",
        errors: [`无法读取可信审批台账（${resolvedPath}）：${error.message}`],
      };
    }
  }

  const byOpId = new Map();
  for (const rec of Array.isArray(records) ? records : []) {
    const key = String(rec?.operationId || rec?.draftId || rec?.id || "").trim();
    if (key) byOpId.set(key, rec);
  }

  const errors = [];
  for (const op of operations) {
    const record = byOpId.get(String(op.id));
    if (!record) {
      errors.push(`${op.id}: 在可信审批台账中未找到对应审批记录`);
      continue;
    }
    if (String(record.status || "").trim().toLowerCase() !== "approved") {
      errors.push(`${op.id}: 审批记录状态不是 approved（当前：${record.status || "空"}）`);
    }
    if (!String(record.approvedBy || "").trim()) {
      errors.push(`${op.id}: 审批记录缺少授权审批人 approvedBy`);
    }
    const role = String(record.approverRole || "").trim().toLowerCase();
    if (!AUTHORIZED_APPROVER_ROLES.has(role)) {
      errors.push(`${op.id}: 审批人角色（${role || "空"}）不在授权角色清单内`);
    }
    const actualHash = computeOperationContentHash(op);
    if (!record.contentHash || String(record.contentHash).trim() !== actualHash) {
      errors.push(`${op.id}: 待写入内容哈希与审批记录不一致（审批后内容可能被修改）`);
    }
  }

  return {
    ok: errors.length === 0,
    reason: errors.length ? "UNVERIFIED_APPROVAL_RECORD" : "",
    errors,
  };
}

/**
 * 云端已审核草稿 -> 标准 version: 1 的 hiesg-plan.json 桥接转换器。
 */
export function bridgeApprovedDraftsToPlan(drafts = []) {
  if (!Array.isArray(drafts) || !drafts.length) {
    return { ok: false, errors: ["drafts 不能为空"], plan: null };
  }
  const errors = [];
  const operations = [];
  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i] || {};
    const op = {
      id: String(draft.id || `draft_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, "_"),
      enabled: true,
      pageIndex: Number(draft.pageIndex),
      sectionContains: String(draft.sectionContains || draft.l2 || draft.l1 || "").trim(),
      disclosureItemContains: String(draft.disclosureItemContains || draft.itemTitle || "").trim(),
      type: draft.type || "append_text",
      content: String(draft.content || "").trim(),
      reviewStatus: String(draft.reviewStatus || "").trim(),
      evidence: String(draft.evidence || "").trim(),
      notes: String(draft.notes || "由云端已审核草稿桥接导出").trim(),
      outcome: draft.outcome,
      autoAdoptAllowed: draft.autoAdoptAllowed,
    };
    const check = validateApprovedOperation(op, i);
    if (!check.ok) {
      errors.push(...check.errors);
      continue;
    }
    delete op.outcome;
    delete op.autoAdoptAllowed;
    op.contentHash = computeOperationContentHash(op);
    operations.push(op);
  }
  if (errors.length) return { ok: false, errors, plan: null };
  return {
    ok: true,
    errors: [],
    plan: {
      version: 1,
      schemaVersion: "hiesg-plan-v1",
      exportedAt: new Date().toISOString(),
      operations,
    },
  };
}

export async function validatePlanFile(planPath) {
  const resolved = path.resolve(ROOT, planPath);
  const raw = JSON.parse((await fs.readFile(resolved, "utf8")).replace(/^\uFEFF/, ""));
  const errors = [];
  if (raw?.version !== 1 || !Array.isArray(raw?.operations)) {
    errors.push("计划文件必须包含 version: 1 和 operations 数组。");
  }
  const ops = Array.isArray(raw?.operations) ? raw.operations : [];
  const enabledOps = ops.filter(op => op && op.enabled === true);
  if (!enabledOps.length) {
    errors.push("计划文件中没有 enabled: true 的可执行操作");
  }
  enabledOps.forEach((op, idx) => {
    const check = validateApprovedOperation(op, idx);
    if (!check.ok) errors.push(...check.errors);
  });
  return { ok: errors.length === 0, resolved, enabledCount: enabledOps.length, enabledOps, errors };
}

export function defaultRunAgentCli(args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [AGENT_ENTRY, ...args], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", chunk => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", chunk => stderr.push(Buffer.from(chunk)));
    child.on("error", reject);
    child.on("close", code => {
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}

export function createMcpActuatorHandler({ runAgentCli = defaultRunAgentCli, approvalRecords = null } = {}) {
  async function handleToolCall(name, args = {}) {
    if (name === "hiesg_inspect_pages") {
      const cliArgs = ["inspect"];
      if (args.fromPage) cliArgs.push("--from-page", String(args.fromPage));
      if (args.toPage) cliArgs.push("--to-page", String(args.toPage));
      const res = await runAgentCli(cliArgs);
      return { ok: res.exitCode === 0, command: cliArgs, ...res };
    }

    if (name === "hiesg_validate_plan") {
      if (!args.planPath) throw Object.assign(new Error("缺少 planPath"), { code: -32602 });
      const localCheck = await validatePlanFile(args.planPath);
      if (!localCheck.ok) return { ok: false, ...localCheck };
      const cliArgs = ["validate", "--plan", localCheck.resolved];
      const res = await runAgentCli(cliArgs);
      return { ok: res.exitCode === 0, enabledCount: localCheck.enabledCount, command: cliArgs, ...res };
    }

    if (name === "hiesg_preflight_plan") {
      if (!args.planPath) throw Object.assign(new Error("缺少 planPath"), { code: -32602 });
      const localCheck = await validatePlanFile(args.planPath);
      if (!localCheck.ok) return { ok: false, ...localCheck };
      const cliArgs = ["preflight", "--plan", localCheck.resolved];
      if (args.pagesPath) cliArgs.push("--pages", path.resolve(ROOT, args.pagesPath));
      const res = await runAgentCli(cliArgs);
      return { ok: res.exitCode === 0, enabledCount: localCheck.enabledCount, command: cliArgs, ...res };
    }

    if (name === "hiesg_bridge_approved_drafts") {
      const bridged = bridgeApprovedDraftsToPlan(args.drafts);
      if (!bridged.ok) return bridged;
      if (args.outputPath) {
        const outFile = path.resolve(ROOT, args.outputPath);
        await fs.mkdir(path.dirname(outFile), { recursive: true });
        await fs.writeFile(outFile, `${JSON.stringify(bridged.plan, null, 2)}\n`, "utf8");
        return { ok: true, outputPath: outFile, operationCount: bridged.plan.operations.length, plan: bridged.plan };
      }
      return { ok: true, operationCount: bridged.plan.operations.length, plan: bridged.plan };
    }

    if (name === "hiesg_apply_approved_plan") {
      if (!args.planPath) throw Object.assign(new Error("缺少 planPath"), { code: -32602 });
      const localCheck = await validatePlanFile(args.planPath);
      if (!localCheck.ok) {
        return { ok: false, blocked: true, reason: "APPROVAL_GATE_FAILED", errors: localCheck.errors };
      }
      const dryRun = args.dryRun !== false;
      const confirmApply = args.confirmApply === true;
      if (!dryRun && !confirmApply) {
        return {
          ok: false,
          blocked: true,
          reason: "CONFIRM_APPLY_REQUIRED",
          errors: ["执行真实外部网页写入必须同时显式传入 dryRun: false 与 confirmApply: true。"],
        };
      }
      // 真实外部写入必须核对可信审批台账 + 内容哈希，绝不轻信调用方自填的 reviewStatus
      if (!dryRun && confirmApply) {
        const trustCheck = await verifyTrustedApprovals(localCheck.enabledOps, {
          approvalRegistryPath: args.approvalRegistryPath,
          approvalRecords,
        });
        if (!trustCheck.ok) {
          return { ok: false, blocked: true, reason: trustCheck.reason, errors: trustCheck.errors };
        }
      }

      const cliArgs = ["run", "--plan", localCheck.resolved];
      if (!dryRun && confirmApply) cliArgs.push("--apply", "--save");
      if (args.fromPage) cliArgs.push("--from-page", String(args.fromPage));
      if (args.toPage) cliArgs.push("--to-page", String(args.toPage));
      const res = await runAgentCli(cliArgs);
      return {
        ok: res.exitCode === 0,
        dryRun,
        applied: !dryRun && confirmApply && res.exitCode === 0,
        enabledCount: localCheck.enabledCount,
        command: cliArgs,
        ...res,
      };
    }

    throw Object.assign(new Error(`未知工具: ${name}`), { code: -32601 });
  }

  async function handleJsonRpcRequest(request) {
    if (!request || typeof request !== "object" || request.jsonrpc !== "2.0" || !request.method) {
      return {
        jsonrpc: "2.0",
        id: request?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      };
    }
    const { id, method, params = {} } = request;
    if (method === "notifications/initialized" && id === undefined) return null;

    try {
      if (method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_SERVER_INFO.protocolVersion,
            serverInfo: { name: MCP_SERVER_INFO.name, version: MCP_SERVER_INFO.version },
            capabilities: { tools: {} },
          },
        };
      }
      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }
      if (method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
      }
      if (method === "tools/call") {
        const toolName = String(params?.name || "");
        const toolArgs = params?.arguments || {};
        const payload = await handleToolCall(toolName, toolArgs);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: payload.ok === false,
            content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
            structuredContent: payload,
          },
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: Number(error.code) || -32000, message: error.message || "Internal error" },
      };
    }
  }

  return { handleJsonRpcRequest, handleToolCall };
}

function startStdioServer() {
  const { handleJsonRpcRequest } = createMcpActuatorHandler();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      return;
    }
    const response = await handleJsonRpcRequest(parsed);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStdioServer();
}
