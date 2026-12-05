import crypto from "node:crypto";

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonicalValue(value[key])]),
    );
  }
  return value;
}

export function toolCallSignature(toolName, args) {
  const payload = JSON.stringify({ name: String(toolName || ""), args: canonicalValue(args ?? {}) });
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

export function createLoopBreaker({
  maxConsecutiveSameTool = 2,
  maxTotalSameTool = 3,
  maxStagnantVerifierRounds = 2,
} = {}) {
  let lastToolSig = "";
  let consecutiveCount = 0;
  const totalToolCounts = new Map();
  let previousErrorSignature = "";
  let stagnantRounds = 0;

  function checkAndRecordToolCall(toolName, args) {
    const sig = toolCallSignature(toolName, args);
    if (sig === lastToolSig) consecutiveCount += 1;
    else {
      lastToolSig = sig;
      consecutiveCount = 1;
    }
    const total = (totalToolCounts.get(sig) || 0) + 1;
    totalToolCounts.set(sig, total);

    if (consecutiveCount >= maxConsecutiveSameTool) {
      return {
        tripped: true,
        code: "LOOP_DETECTED_REPEATED_TOOL",
        detail: `工具 ${toolName} 使用相同参数连续重复调用 ${consecutiveCount} 次，已触发死循环熔断`,
      };
    }
    if (total >= maxTotalSameTool) {
      return {
        tripped: true,
        code: "LOOP_DETECTED_REPEATED_TOOL",
        detail: `工具 ${toolName} 使用相同参数累计重复调用 ${total} 次，已触发死循环熔断`,
      };
    }
    return { tripped: false };
  }

  function checkAndRecordVerifierResult(verdict = {}) {
    const errorCodes = (Array.isArray(verdict.issues) ? verdict.issues : [])
      .filter(issue => issue?.severity === "error")
      .map(issue => String(issue.code || issue.checkCode || "unknown"))
      .sort();
    if (!errorCodes.length) {
      previousErrorSignature = "";
      stagnantRounds = 0;
      return { tripped: false };
    }
    const sig = errorCodes.join("|");
    if (sig === previousErrorSignature) {
      stagnantRounds += 1;
    } else {
      previousErrorSignature = sig;
      stagnantRounds = 1;
    }
    if (stagnantRounds >= maxStagnantVerifierRounds) {
      return {
        tripped: true,
        code: "LOOP_DETECTED_VERIFIER_STAGNATION",
        detail: `连续 ${stagnantRounds} 轮确定性校验错误无收敛（${errorCodes.join("、")}），已触发熔断`,
      };
    }
    return { tripped: false };
  }

  return {
    checkAndRecordToolCall,
    checkAndRecordVerifierResult,
  };
}
