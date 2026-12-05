export function createMemoryStepStore() {
  const runs = new Map();
  const stepsByRun = new Map();

  return {
    async upsertRun(run) {
      const existing = runs.get(run.runId) || {};
      const merged = { ...existing, ...run, updatedAt: new Date().toISOString() };
      runs.set(run.runId, merged);
      return merged;
    },
    async getRun(runId) {
      return runs.get(runId) || null;
    },
    async listSteps(runId) {
      const rows = stepsByRun.get(runId) || [];
      return [...rows].sort((a, b) => a.stepIndex - b.stepIndex).map(row => ({ ...row }));
    },
    async recordStepDispatched(step) {
      const rows = stepsByRun.get(step.runId) || [];
      const idx = rows.findIndex(row => row.stepIndex === step.stepIndex);
      const record = {
        ...step,
        status: "dispatched",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      if (idx >= 0) rows[idx] = record;
      else rows.push(record);
      stepsByRun.set(step.runId, rows);
      return { ...record };
    },
    async updateStep(runId, stepIndex, patch) {
      const rows = stepsByRun.get(runId) || [];
      const idx = rows.findIndex(row => row.stepIndex === stepIndex);
      if (idx < 0) {
        const created = {
          runId,
          stepIndex,
          ...patch,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        rows.push(created);
        stepsByRun.set(runId, rows);
        return { ...created };
      }
      rows[idx] = { ...rows[idx], ...patch, updatedAt: new Date().toISOString() };
      return { ...rows[idx] };
    },
  };
}

export function createTrajectoryLogger({
  runMeta = {},
  stepStore = null,
  eventSink = null,
} = {}) {
  const store = stepStore || createMemoryStepStore();
  const events = [];

  function emitEvent(type, payload = {}) {
    const event = {
      type,
      timestamp: new Date().toISOString(),
      runId: runMeta.runId || "",
      traceId: runMeta.traceId || "",
      reportId: runMeta.reportId || "",
      companyKey: runMeta.companyKey || "",
      itemId: runMeta.itemId || "",
      clientRequestId: runMeta.clientRequestId || "",
      batchId: runMeta.batchId || "",
      ...payload,
    };
    events.push(event);
    if (typeof eventSink === "function") {
      try { eventSink(event); } catch { /* telemetry must not break runtime */ }
    }
    return event;
  }

  return {
    store,
    events,
    emitEvent,
    async saveRun(patch) {
      return store.upsertRun({ ...runMeta, ...patch });
    },
    async dispatchStep(step) {
      const saved = await store.recordStepDispatched({ ...step, runId: runMeta.runId });
      emitEvent("agent.step_started", {
        stepIndex: saved.stepIndex,
        phase: saved.phase,
        toolName: saved.toolName || "",
        providerRequestId: saved.providerRequestId || "",
      });
      return saved;
    },
    async completeStep(stepIndex, patch = {}) {
      const saved = await store.updateStep(runMeta.runId, stepIndex, { status: "completed", ...patch });
      if (saved.phase === "tool_call") {
        emitEvent("agent.tool_called", {
          stepIndex,
          toolName: saved.toolName || "",
          latencyMs: saved.latencyMs || 0,
          ok: !saved.errorCode,
        });
      } else if (saved.phase === "verify") {
        emitEvent("agent.verifier_result", {
          stepIndex,
          passed: Boolean(saved.verifierVerdict?.passed),
          status: saved.verifierVerdict?.status || "",
          issueCount: Array.isArray(saved.verifierVerdict?.issues) ? saved.verifierVerdict.issues.length : 0,
        });
      }
      return saved;
    },
    async failStep(stepIndex, patch = {}) {
      return store.updateStep(runMeta.runId, stepIndex, { status: "failed", ...patch });
    },
    async markStepReconciliationRequired(stepIndex, patch = {}) {
      return store.updateStep(runMeta.runId, stepIndex, { status: "reconciliation_required", ...patch });
    },
    async markStepCancelled(stepIndex, patch = {}) {
      return store.updateStep(runMeta.runId, stepIndex, { status: "cancelled", ...patch });
    },
    async listSteps() {
      return store.listSteps(runMeta.runId);
    },
  };
}
