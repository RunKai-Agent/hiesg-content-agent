import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

async function loadHarnessTraceExports() {
  const code = await readFile(path.join(ROOT, "outputs", "harness-trace.js"), "utf8");
  const sandbox = { console, crypto: globalThis.crypto, module: { exports: {} } };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox.module.exports;
}

async function loadHarnessTraceFactory() {
  return (await loadHarnessTraceExports()).createHarnessFrontendController;
}

test("点击停止后，迟到返回的 /generate 响应绝不会被前端自动采纳", async () => {
  const createController = await loadHarnessTraceFactory();
  const cancelPayloads = [];
  const adoptCalls = [];

  const ctrl = createController({
    getActiveReportId: () => "rep-A",
    getAuthToken: () => "jwt-token",
    fetchFn: async (url, opts) => {
      if (url === "/api/filing/runs/cancel") {
        cancelPayloads.push(JSON.parse(opts.body));
        return { ok: true, async json() { return { ok: true, cancelledRunIds: ["run-1"], count: 1 }; } };
      }
      return { ok: true, async json() { return { ok: true }; } };
    },
  });

  const batchId = ctrl.nextBatchId("qf");
  const clientRequestId = ctrl.nextClientRequestId("qf-item");

  // 模拟在途 /generate 请求，延迟 120ms 才返回
  let resolveLateGenerate;
  const inFlightGenerate = new Promise(resolve => { resolveLateGenerate = resolve; });

  // 用户在请求完成前点击“停止”
  const cancelRes = await ctrl.cancelServerRun({ reportId: "rep-A", batchId });
  assert.equal(cancelRes.count, 1);
  assert.equal(cancelPayloads.length, 1);
  assert.equal(cancelPayloads[0].batchId, batchId);
  assert.equal(cancelPayloads[0].reportId, "rep-A");

  // 随后迟到的 /generate 响应返回（即便服务端返回了 auto_adopted 与 draft.id）
  resolveLateGenerate({
    ok: true,
    outcome: "auto_adopted",
    autoAdoptAllowed: true,
    draft: { id: "draft-late-1", content: "迟到正文", validationStatus: "passed" },
  });
  const lateGenerated = await inFlightGenerate;

  // 前端守卫必须阻断自动采纳
  if (ctrl.canAutoAdoptGeneratedResult(lateGenerated, { batchId, clientRequestId })) {
    adoptCalls.push(lateGenerated.draft.id);
  }
  assert.equal(adoptCalls.length, 0, "点击停止后，迟到的生成结果绝不能再触发 /adopt");
});

test("多客户页面 WS 事件严格按 reportId 隔离，零串扰", async () => {
  const createController = await loadHarnessTraceFactory();
  let activeReport = "rep-client-A";
  const rendered = [];

  const ctrl = createController({
    getActiveReportId: () => activeReport,
    onRender: bucket => rendered.push({ reportId: bucket.reportId, statusText: bucket.statusText }),
  });

  // 客户 B 的事件到达时，当前停留在客户 A 页面 -> 必须忽略
  const acceptedB = ctrl.handleWsMessage(JSON.stringify({
    type: "agent.step_started",
    data: { reportId: "rep-client-B", companyKey: "comp-B", runId: "run-B1", phase: "tool_call", toolName: "search_evidence_spans" },
  }));
  assert.equal(acceptedB, false);
  assert.equal(rendered.length, 0);
  assert.equal(ctrl.getReportTrace("rep-client-A").recentSteps.length, 0);

  // 客户 A 的事件到达 -> 正常更新轨迹
  const acceptedA1 = ctrl.handleWsMessage(JSON.stringify({
    type: "agent.run_started",
    data: { reportId: "rep-client-A", companyKey: "comp-A", runId: "run-A1", batchId: "batch-A" },
  }));
  const acceptedA2 = ctrl.handleWsMessage(JSON.stringify({
    type: "agent.verifier_result",
    data: { reportId: "rep-client-A", companyKey: "comp-A", runId: "run-A1", passed: true, issueCount: 0, stepIndex: 2 },
  }));
  assert.equal(acceptedA1, true);
  assert.equal(acceptedA2, true);
  const traceA = ctrl.getReportTrace("rep-client-A");
  assert.equal(traceA.activeRuns.size, 1);
  assert.match(traceA.statusText, /质检通过/);
});

test("刷新页面通过 /api/filing/runs/active 找回正在跑的任务，且三态守卫严格拦截 conflict_preserved 与 skipped", async () => {
  const createController = await loadHarnessTraceFactory();
  const ctrl = createController({
    getActiveReportId: () => "rep-refresh",
    getAuthToken: () => "jwt-token",
    fetchFn: async url => {
      if (url.startsWith("/api/filing/runs/active")) {
        return {
          ok: true,
          async json() {
            return {
              ok: true,
              runs: [{ runId: "run-bg-1", reportId: "rep-refresh", itemId: "item-5", batchId: "batch-bg-1", status: "running" }],
            };
          },
        };
      }
      return { ok: true, async json() { return { ok: true }; } };
    },
  });

  const recovered = await ctrl.recoverActiveRuns("rep-refresh");
  assert.equal(recovered.length, 1);
  assert.equal(ctrl.getReportTrace("rep-refresh").activeRuns.has("run-bg-1"), true);

  // 三态守卫验证
  assert.equal(ctrl.canAutoAdoptGeneratedResult({ ok: true, skipped: true, outcome: "skipped", draft: null }), false);
  assert.equal(ctrl.canAutoAdoptGeneratedResult({ ok: true, outcome: "conflict_preserved", autoAdoptAllowed: false, draft: { id: "d-conf" } }), false);
  assert.equal(ctrl.canAutoAdoptGeneratedResult({ ok: true, outcome: "auto_adopted", autoAdoptAllowed: true, draft: { id: "d-ok" } }), true);
});

test("前后端源码契约与静态资源版本号一致（app.js / ux-v5.js / server.mjs / filing-harness-service.mjs）", async () => {
  const [app, ux, server, svc] = await Promise.all([
    readFile(path.join(ROOT, "outputs/app.js"), "utf8"),
    readFile(path.join(ROOT, "outputs/ux-v5.js"), "utf8"),
    readFile(path.join(ROOT, "src/server/server.mjs"), "utf8"),
    readFile(path.join(ROOT, "src/harness/filing-harness-service.mjs"), "utf8"),
  ]);

  assert.match(app, /clientRequestId/);
  assert.match(app, /batchMode:\s*true/);
  assert.match(app, /\/drafts\/\$\{encodeURIComponent\(result\.draft\.id\)\}\/adopt/);
  assert.match(app, /syncSession/);
  assert.match(app, /result\.outcome === "conflict_preserved"/);
  assert.match(ux, /quickFillBatchId/);
  assert.match(ux, /cancelServerRun/);
  assert.match(ux, /canAutoAdoptGeneratedResult/);
  assert.match(ux, /conflict_preserved/);
  assert.match(ux, /!generated\.timing\?\.demoMock/);
  assert.match(svc, /providerId:\s*"demo-harness-mock"/);
  assert.match(svc, /demoMock:\s*isMock/);
  assert.match(server, /harness-trace\.js\?v=20261204-01/);
});

test("回归：真实页面读取 sessionStorage 令牌、登录后通过 syncSession 建立 WS 连接并挂载到 .copilot 助手面板", async () => {
  const { createHarnessFrontendController, readBrowserToken, resolveAssistantMountHost } = await loadHarnessTraceExports();

  // 1. 优先从 sessionStorage 读取 chengjian_token
  const token = readBrowserToken({
    sessionStorage: { getItem: k => (k === "chengjian_token" ? "sess-jwt-123" : null) },
    localStorage: { getItem: () => null },
  });
  assert.equal(token, "sess-jwt-123");

  // 2. 页面首次加载时尚未登录 -> 登录后调用 syncSession 必须立刻建立 WS 连接并拉取 /runs/active
  const wsUrls = [];
  const activeCalls = [];
  const ctrl = createHarnessFrontendController({
    getWsBaseUrl: () => "ws://127.0.0.1:3000",
    createWebSocketFn: url => {
      wsUrls.push(url);
      return { readyState: 1, close() {} };
    },
    fetchFn: async url => {
      activeCalls.push(url);
      return { ok: true, async json() { return { ok: true, runs: [] }; } };
    },
  });
  await ctrl.syncSession({ token: "post-login-jwt", reportId: "rep-live-1" });
  assert.equal(wsUrls.length, 1);
  assert.match(wsUrls[0], /\/ws\?token=post-login-jwt$/);
  assert.equal(activeCalls.length, 1);
  assert.match(activeCalls[0], /\/api\/filing\/runs\/active\?reportId=rep-live-1$/);

  // 3. 轨迹条挂载到实际工作台 .copilot 面板内 .copilot-title 之后
  let insertedNode = null;
  const mockTitle = {
    parentNode: null,
    insertAdjacentElement(pos, el) {
      if (pos === "afterend") insertedNode = el;
    },
  };
  const mockCopilot = {
    querySelector: sel => (sel === ".copilot-title" ? mockTitle : null),
    prepend() {},
  };
  mockTitle.parentNode = mockCopilot;
  const mockDoc = {
    getElementById: () => null,
    querySelector: sel => (sel === ".copilot" ? mockCopilot : null),
    createElement: tag => ({ tag, id: "", className: "", hidden: false }),
  };
  const host = resolveAssistantMountHost(mockDoc);
  assert.ok(host);
  assert.equal(host.id, "harnessTraceBar");
  assert.equal(insertedNode, host);
});
