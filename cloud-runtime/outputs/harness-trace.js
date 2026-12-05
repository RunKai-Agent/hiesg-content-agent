(function (globalScope) {
  function randomId(prefix) {
    const base = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}-${base}`;
  }

  function phaseLabel(phase, toolName) {
    if (phase === "tool_call") return toolName ? `取证中（${toolName}）` : "取证中";
    if (phase === "verify") return "确定性质检中";
    if (phase === "repair") return "按校验反馈自动修订";
    if (phase === "llm_step" || phase === "draft") return "起草正文中";
    if (phase === "finalize") return "整理结果中";
    return "执行中";
  }

  function readBrowserToken(win) {
    try {
      const fromSession = win?.sessionStorage?.getItem("chengjian_token");
      if (fromSession) return fromSession;
    } catch { /* ignore */ }
    try {
      const fromLocal = win?.localStorage?.getItem("chengjian_token") || win?.localStorage?.getItem("token");
      if (fromLocal) return fromLocal;
    } catch { /* ignore */ }
    return "";
  }

  function resolveAssistantMountHost(doc) {
    if (!doc) return null;
    const existing = doc.getElementById("harnessTraceBar");
    if (existing) return existing;
    const copilot = doc.querySelector(".copilot");
    const anchor = copilot || doc.getElementById("assistantQuickPanel") || doc.querySelector(".assistant-panel, #assistantPanel");
    if (!anchor) return null;
    const bar = doc.createElement("div");
    bar.id = "harnessTraceBar";
    bar.className = "harness-trace-bar";
    bar.hidden = true;
    const title = copilot?.querySelector(".copilot-title");
    if (title && title.parentNode === copilot) {
      title.insertAdjacentElement("afterend", bar);
    } else {
      anchor.prepend(bar);
    }
    return bar;
  }

  function createHarnessFrontendController(options = {}) {
    let explicitReportId = "";
    let explicitToken = "";
    const getActiveReportId = () => explicitReportId || (typeof options.getActiveReportId === "function" ? String(options.getActiveReportId() || "") : "");
    const getAuthToken = () => explicitToken || (typeof options.getAuthToken === "function" ? String(options.getAuthToken() || "") : "");
    const fetchFn = options.fetchFn || (typeof fetch === "function" ? fetch.bind(globalScope) : null);
    const createWebSocketFn = options.createWebSocketFn || (typeof WebSocket === "function" ? url => new WebSocket(url) : null);
    const getWsBaseUrl = typeof options.getWsBaseUrl === "function"
      ? options.getWsBaseUrl
      : () => {
        if (typeof location !== "undefined" && location?.host) {
          const proto = location.protocol === "https:" ? "wss:" : "ws:";
          return `${proto}//${location.host}`;
        }
        return "ws://localhost";
      };
    const onRender = typeof options.onRender === "function" ? options.onRender : () => {};

    const abortedBatches = new Set();
    const abortedRequests = new Set();
    const traceByReport = new Map();
    let wsInstance = null;
    let connectedToken = "";

    function ensureReportBucket(reportId) {
      const key = String(reportId || "");
      if (!traceByReport.has(key)) {
        traceByReport.set(key, {
          reportId: key,
          activeRuns: new Map(),
          recentSteps: [],
          statusText: "",
          lastOutcome: "",
        });
      }
      return traceByReport.get(key);
    }

    function nextClientRequestId(prefix = "creq") {
      return randomId(prefix);
    }

    function nextBatchId(prefix = "batch") {
      return randomId(prefix);
    }

    function markBatchStopped(batchId) {
      if (batchId) abortedBatches.add(String(batchId));
    }

    function markClientRequestStopped(clientRequestId) {
      if (clientRequestId) abortedRequests.add(String(clientRequestId));
    }

    function isStopped({ batchId = "", clientRequestId = "" } = {}) {
      if (batchId && abortedBatches.has(String(batchId))) return true;
      if (clientRequestId && abortedRequests.has(String(clientRequestId))) return true;
      return false;
    }

    function canAutoAdoptGeneratedResult(generated, { batchId = "", clientRequestId = "" } = {}) {
      if (isStopped({ batchId, clientRequestId })) return false;
      if (!generated || typeof generated !== "object") return false;
      if (generated.skipped) return false;
      if (generated.outcome === "conflict_preserved") return false;
      if (generated.autoAdoptAllowed === false) return false;
      if (!generated.draft?.id) return false;
      return true;
    }

    async function cancelServerRun({ reportId = "", runId = "", clientRequestId = "", batchId = "" } = {}) {
      markBatchStopped(batchId);
      markClientRequestStopped(clientRequestId);
      if (!fetchFn || (!runId && !clientRequestId && !batchId)) {
        return { ok: true, cancelledRunIds: [], count: 0 };
      }
      const token = getAuthToken();
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      try {
        const res = await fetchFn("/api/filing/runs/cancel", {
          method: "POST",
          headers,
          body: JSON.stringify({ reportId: reportId || getActiveReportId(), runId, clientRequestId, batchId }),
        });
        return await res.json().catch(() => ({ ok: res.ok, cancelledRunIds: [], count: 0 }));
      } catch {
        return { ok: false, cancelledRunIds: [], count: 0 };
      }
    }

    async function recoverActiveRuns(reportId = "") {
      const targetReport = String(reportId || getActiveReportId() || "");
      if (!targetReport || !fetchFn) return [];
      const token = getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      try {
        const res = await fetchFn(`/api/filing/runs/active?reportId=${encodeURIComponent(targetReport)}`, { headers });
        if (!res.ok) return [];
        const payload = await res.json().catch(() => ({}));
        const runs = Array.isArray(payload.runs) ? payload.runs : [];
        const bucket = ensureReportBucket(targetReport);
        bucket.activeRuns.clear();
        for (const run of runs) {
          bucket.activeRuns.set(run.runId, run);
        }
        bucket.statusText = runs.length ? `检测到 ${runs.length} 项正在后台执行中` : "";
        onRender(bucket);
        return runs;
      } catch {
        return [];
      }
    }

    function connectTraceWs(tokenOverride = "") {
      const token = String(tokenOverride || getAuthToken() || "").trim();
      if (!token || !createWebSocketFn) return null;
      if (wsInstance && connectedToken === token && (wsInstance.readyState === 0 || wsInstance.readyState === 1)) {
        return wsInstance;
      }
      if (wsInstance) {
        try { wsInstance.close?.(); } catch { /* ignore */ }
      }
      connectedToken = token;
      const wsUrl = `${getWsBaseUrl().replace(/\/$/, "")}/ws?token=${encodeURIComponent(token)}`;
      try {
        wsInstance = createWebSocketFn(wsUrl);
        wsInstance.onmessage = ev => handleWsMessage(ev?.data ?? ev);
        wsInstance.onopen = () => {
          const rid = getActiveReportId();
          if (rid) void recoverActiveRuns(rid);
        };
        return wsInstance;
      } catch {
        return null;
      }
    }

    function disconnect() {
      explicitToken = "";
      explicitReportId = "";
      connectedToken = "";
      if (wsInstance) {
        try { wsInstance.close?.(); } catch { /* ignore */ }
        wsInstance = null;
      }
    }

    function syncSession({ token = "", reportId = "" } = {}) {
      if (token) explicitToken = String(token);
      if (reportId) explicitReportId = String(reportId);
      const effectiveToken = getAuthToken();
      const effectiveReport = getActiveReportId();
      if (effectiveToken) connectTraceWs(effectiveToken);
      if (effectiveReport) {
        onRender(ensureReportBucket(effectiveReport));
        return recoverActiveRuns(effectiveReport);
      }
      return Promise.resolve([]);
    }

    function handleWsMessage(rawMessage) {
      let parsed = rawMessage;
      if (typeof rawMessage === "string") {
        try { parsed = JSON.parse(rawMessage); } catch { return false; }
      }
      if (!parsed || typeof parsed !== "object") return false;
      const type = String(parsed.type || "");
      if (!type.startsWith("agent.")) return false;
      const data = parsed.data || {};
      const activeReport = String(getActiveReportId() || "");
      const eventReport = String(data.reportId || "");
      if (!eventReport || !activeReport || eventReport !== activeReport) return false;

      const bucket = ensureReportBucket(activeReport);
      const runId = String(data.runId || "");
      if (type === "agent.run_started") {
        bucket.activeRuns.set(runId, { ...data, status: "running" });
        bucket.statusText = "智能体已启动，正在准备取证…";
      } else if (type === "agent.step_started") {
        bucket.statusText = phaseLabel(data.phase, data.toolName);
        bucket.recentSteps.push({ type, phase: data.phase, toolName: data.toolName || "", stepIndex: data.stepIndex, at: data.timestamp || "" });
      } else if (type === "agent.tool_called") {
        bucket.statusText = `已完成工具调用：${data.toolName || "检索"}`;
        bucket.recentSteps.push({ type, toolName: data.toolName || "", ok: data.ok !== false, stepIndex: data.stepIndex, at: data.timestamp || "" });
      } else if (type === "agent.verifier_result") {
        bucket.statusText = data.passed ? "确定性质检通过" : `质检发现 ${data.issueCount || 1} 项问题，准备自动修订`;
        bucket.recentSteps.push({ type, passed: Boolean(data.passed), issueCount: data.issueCount || 0, stepIndex: data.stepIndex, at: data.timestamp || "" });
      } else if (type === "agent.run_completed" || type === "agent.run_failed" || type === "agent.run_cancelled") {
        bucket.activeRuns.delete(runId);
        bucket.lastOutcome = data.outcome || data.status || "";
        bucket.statusText = type === "agent.run_cancelled"
          ? "已停止当前生成任务"
          : data.outcome === "conflict_preserved"
            ? "存在冲突或未解校验项，已保留原正文"
            : data.outcome === "skipped"
              ? "无填报资料，已跳过"
              : "校验通过并已完成";
      }
      if (bucket.recentSteps.length > 20) bucket.recentSteps = bucket.recentSteps.slice(-20);
      onRender(bucket);
      return true;
    }

    function getReportTrace(reportId = "") {
      return ensureReportBucket(reportId || getActiveReportId());
    }

    return {
      nextClientRequestId,
      nextBatchId,
      markBatchStopped,
      markClientRequestStopped,
      isStopped,
      canAutoAdoptGeneratedResult,
      cancelServerRun,
      recoverActiveRuns,
      connectTraceWs,
      syncSession,
      disconnect,
      handleWsMessage,
      getReportTrace,
    };
  }

  if (typeof window !== "undefined" && typeof document !== "undefined") {
    const renderTraceBar = bucket => {
      const host = resolveAssistantMountHost(document);
      if (!host) return;
      if (!bucket.statusText && !bucket.activeRuns.size) {
        host.hidden = true;
        return;
      }
      host.hidden = false;
      const stepsHtml = bucket.recentSteps.slice(-5).map(s => `<li>${String(s.toolName || s.phase || s.type)}</li>`).join("");
      host.innerHTML = `<div class="harness-trace-summary"><span>${bucket.statusText || "运行中"}</span>${bucket.activeRuns.size ? `<button type="button" class="btn-mini" data-harness-cancel>停止</button>` : ""}</div>${stepsHtml ? `<details class="harness-trace-details"><summary>步骤轨迹（${bucket.recentSteps.length}）</summary><ul>${stepsHtml}</ul></details>` : ""}`;
      const cancelBtn = host.querySelector("[data-harness-cancel]");
      if (cancelBtn) {
        cancelBtn.onclick = () => {
          for (const run of bucket.activeRuns.values()) {
            controller.cancelServerRun({ reportId: bucket.reportId, runId: run.runId, batchId: run.batchId, clientRequestId: run.clientRequestId });
          }
        };
      }
    };

    const controller = createHarnessFrontendController({
      getActiveReportId: () => document.getElementById("reportSelect")?.value || "",
      getAuthToken: () => readBrowserToken(window),
      onRender: renderTraceBar,
    });

    window.addEventListener("load", () => {
      const token = readBrowserToken(window);
      const rid = document.getElementById("reportSelect")?.value || "";
      if (token) controller.syncSession({ token, reportId: rid });
    });
    window.ChengjianHarnessTrace = Object.assign(controller, {
      createHarnessFrontendController,
      readBrowserToken,
      resolveAssistantMountHost,
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { createHarnessFrontendController, readBrowserToken, resolveAssistantMountHost };
  }
  if (globalScope && typeof globalScope === "object") {
    globalScope.__createHarnessFrontendController = createHarnessFrontendController;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
