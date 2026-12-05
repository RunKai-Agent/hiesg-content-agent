import crypto from "node:crypto";

export function validateToolArguments(schema = {}, args = {}) {
  const errors = [];
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { valid: false, errors: ["工具参数必须是 JSON 对象"] };
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const field of required) {
    if (args[field] === undefined || args[field] === null || args[field] === "") {
      errors.push(`缺少必填参数: ${field}`);
    }
  }
  const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!(key in properties)) errors.push(`不允许的未知参数: ${key}`);
    }
  }
  for (const [key, prop] of Object.entries(properties)) {
    const val = args[key];
    if (val === undefined || val === null) continue;
    if (prop.type === "string" && typeof val !== "string") errors.push(`参数 ${key} 必须为字符串`);
    else if (prop.type === "integer" && (!Number.isInteger(val))) errors.push(`参数 ${key} 必须为整数`);
    else if (prop.type === "number" && (typeof val !== "number" || !Number.isFinite(val))) errors.push(`参数 ${key} 必须为数字`);
    else if (prop.type === "boolean" && typeof val !== "boolean") errors.push(`参数 ${key} 必须为布尔值`);
    else if (prop.type === "array" && !Array.isArray(val)) errors.push(`参数 ${key} 必须为数组`);
    else if (prop.type === "object" && (typeof val !== "object" || Array.isArray(val))) errors.push(`参数 ${key} 必须为对象`);
    if (Array.isArray(prop.enum) && !prop.enum.includes(val)) errors.push(`参数 ${key} 必须属于枚举值: ${prop.enum.join(", ")}`);
    if (typeof prop.minimum === "number" && typeof val === "number" && val < prop.minimum) errors.push(`参数 ${key} 不能小于 ${prop.minimum}`);
    if (typeof prop.maximum === "number" && typeof val === "number" && val > prop.maximum) errors.push(`参数 ${key} 不能大于 ${prop.maximum}`);
    if (typeof prop.maxLength === "number" && typeof val === "string" && val.length > prop.maxLength) errors.push(`参数 ${key} 长度超过限制 ${prop.maxLength}`);
  }
  return { valid: errors.length === 0, errors };
}

export function createToolRegistry({
  maxOutputChars = 4000,
  defaultTimeoutMs = 10000,
  artifactStore = null,
} = {}) {
  const tools = new Map();
  const artifacts = artifactStore || new Map();

  function register(spec) {
    const name = String(spec?.name || "").trim();
    if (!name) throw new Error("工具注册失败：缺少 name");
    if (typeof spec.handler !== "function") throw new Error(`工具 ${name} 缺少 handler 函数`);
    tools.set(name, {
      name,
      description: String(spec.description || "").trim(),
      parameters: spec.parameters || { type: "object", properties: {} },
      tier: spec.tier || "read",
      trustLevel: spec.trustLevel || (spec.tier === "verify" ? "trusted_verifier" : "untrusted_data"),
      timeoutMs: Math.max(200, Number(spec.timeoutMs || defaultTimeoutMs)),
      handler: spec.handler,
    });
  }

  function registerAll(specs = []) {
    for (const spec of specs) register(spec);
  }

  function getToolDefinitions() {
    return [...tools.values()].map(tool => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }

  function getAllowedToolsMap() {
    const map = new Map();
    for (const [name, tool] of tools.entries()) {
      map.set(name, { tier: tool.tier, trustLevel: tool.trustLevel });
    }
    return map;
  }

  function offloadIfOversized(toolName, rawResult) {
    const serialized = typeof rawResult === "string" ? rawResult : JSON.stringify(rawResult ?? null);
    if (serialized.length <= maxOutputChars) {
      return { output: rawResult, truncated: false, artifactRef: "", originalChars: serialized.length };
    }
    const artifactRef = `artifact://tool/${toolName}/${crypto.randomUUID()}`;
    artifacts.set(artifactRef, { toolName, createdAt: new Date().toISOString(), payload: rawResult, originalChars: serialized.length });
    const previewChars = Math.max(400, maxOutputChars - 300);
    return {
      output: {
        truncated: true,
        artifactRef,
        originalChars: serialized.length,
        preview: serialized.slice(0, previewChars),
        notice: `工具输出超过 ${maxOutputChars} 字符，完整结果已卸载至 ${artifactRef}；请使用更精确的关键词或分页参数检索。`,
      },
      truncated: true,
      artifactRef,
      originalChars: serialized.length,
    };
  }

  async function execute(toolName, args = {}, ctx = {}) {
    const tool = tools.get(toolName);
    if (!tool) {
      const error = new Error(`未注册的工具: ${toolName}`);
      error.code = "TOOL_NOT_FOUND";
      throw error;
    }
    const validation = validateToolArguments(tool.parameters, args);
    if (!validation.valid) {
      const error = new Error(`工具 ${toolName} 参数校验失败：${validation.errors.join("；")}`);
      error.code = "TOOL_ARGS_SCHEMA_ERROR";
      throw error;
    }
    if (ctx.signal?.aborted) {
      const error = new Error(`工具 ${toolName} 执行前已被取消`);
      error.code = "RUN_CANCELLED";
      throw error;
    }

    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`工具 ${toolName} 执行超时（>${tool.timeoutMs}ms）`);
        err.code = "TOOL_TIMEOUT";
        reject(err);
      }, tool.timeoutMs);
      timer.unref?.();
    });

    try {
      const rawResult = await Promise.race([
        Promise.resolve().then(() => tool.handler(args, ctx)),
        timeoutPromise,
      ]);
      const processed = offloadIfOversized(toolName, rawResult);
      return processed.output;
    } finally {
      clearTimeout(timer);
    }
  }

  function getArtifact(ref) {
    return artifacts.get(ref) || null;
  }

  return {
    register,
    registerAll,
    getToolDefinitions,
    getAllowedToolsMap,
    execute,
    getArtifact,
    has: name => tools.has(name),
  };
}
