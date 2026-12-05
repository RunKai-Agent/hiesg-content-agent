import process from "node:process";
import { classifyHttpModelError, createModelError } from "./model-adapter.mjs";

function isLocalHost(hostname) {
  return ["localhost", "127.0.0.1", "::1"].includes(String(hostname || "").toLowerCase());
}

export function normalizeBaseUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) throw new Error("API Base URL 未配置；服务不会回退到默认 Provider。请注入 ESG_MODEL_API_URL 或图片服务专用地址。");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("API Base URL 无效，请填写完整的 https:// 地址。");
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocalHost(parsed.hostname))) {
    throw new Error("API Base URL 必须使用 HTTPS；仅本机 localhost 调试允许 HTTP。");
  }
  if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("API Base URL 不得包含账号、密码、查询参数或片段。");
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  return parsed.toString().replace(/\/$/, "");
}

export function responsesEndpoint(baseUrl) {
  const parsed = new URL(normalizeBaseUrl(baseUrl));
  let pathname = parsed.pathname.replace(/\/+$/, "");
  if (!/\/responses$/i.test(pathname)) {
    pathname = /\/v1$/i.test(pathname) ? `${pathname}/responses` : `${pathname || ""}/v1/responses`;
  }
  parsed.pathname = pathname.replace(/\/+/g, "/");
  return parsed.toString();
}

export function modelsEndpoint(baseUrl) {
  const parsed = new URL(normalizeBaseUrl(baseUrl));
  let pathname = parsed.pathname.replace(/\/+$/, "");
  if (/\/responses$/i.test(pathname)) pathname = pathname.replace(/\/responses$/i, "/models");
  else pathname = /\/v1$/i.test(pathname) ? `${pathname}/models` : `${pathname || ""}/v1/models`;
  parsed.pathname = pathname.replace(/\/+/g, "/");
  return parsed.toString();
}

function endpointFor(baseUrl, suffix) {
  const parsed = new URL(normalizeBaseUrl(baseUrl));
  let pathname = parsed.pathname.replace(/\/+$/, "");
  pathname = pathname.replace(/\/(responses|models|images\/generations|images\/edits)$/i, "");
  pathname = /\/v1$/i.test(pathname) ? `${pathname}/${suffix}` : `${pathname || ""}/v1/${suffix}`;
  parsed.pathname = pathname.replace(/\/+/g, "/");
  return parsed.toString();
}

export function imageGenerationsEndpoint(baseUrl) {
  return endpointFor(baseUrl, "images/generations");
}

export function imageEditsEndpoint(baseUrl) {
  return endpointFor(baseUrl, "images/edits");
}

export function reasoningEffort(value = "medium") {
  const normalized = String(value || "").trim().toLowerCase();
  return ["none", "low", "medium", "high", "xhigh"].includes(normalized) ? normalized : "medium";
}

function transportMessage(error) {
  const code = String(error?.cause?.code || error?.code || "").trim();
  const detail = String(error?.cause?.message || error?.message || "网络请求失败").trim();
  return code ? `${code}：${detail}` : detail;
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

export async function fetchJson(apiKey, endpoint, options = {}) {
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  const timeoutMs = Math.max(1000, Number(options.timeoutMs || process.env.MODEL_REQUEST_TIMEOUT_MS || 45000));
  const maxAttempts = Math.max(1, Number(options.maxAttempts || process.env.MODEL_REQUEST_MAX_ATTEMPTS || 1));
  const requestOptions = { ...options };
  delete requestOptions.onProgress;
  delete requestOptions.timeoutMs;
  delete requestOptions.maxAttempts;
  const externalSignal = requestOptions.signal;
  delete requestOptions.signal;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "User-Agent": "undici",
    "Accept-Encoding": "identity",
    ...(!(typeof FormData !== "undefined" && requestOptions.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
    ...(requestOptions.headers || {}),
  };
  const requestOnce = async () => {
    if (externalSignal?.aborted) {
      throw createModelError("模型请求已被取消。", { code: "MODEL_REQUEST_ABORTED", retryable: false, category: "aborted" });
    }
    const controller = new AbortController();
    let abortHandler;
    if (externalSignal) {
      abortHandler = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener("abort", abortHandler, { once: true });
    }
    const timer = setTimeout(() => controller.abort(new Error(`请求超过 ${Math.ceil(timeoutMs / 1000)} 秒未返回`)), timeoutMs);
    try {
      const res = await fetch(endpoint, { ...requestOptions, signal: controller.signal, headers });
      const body = await res.text();
      return { ok: res.ok, status: res.status, body };
    } catch (error) {
      if (externalSignal?.aborted) {
        throw createModelError("模型请求已被取消。", { code: "MODEL_REQUEST_ABORTED", retryable: false, category: "aborted", cause: error });
      }
      if (controller.signal.aborted) {
        throw createModelError(`模型请求超过 ${Math.ceil(timeoutMs / 1000)} 秒未返回，请检查接口地址或稍后重试。`, { code: "MODEL_REQUEST_TIMEOUT", retryable: true, category: "transient", cause: error });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (abortHandler) externalSignal.removeEventListener("abort", abortHandler);
    }
  };
  let response;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      if (onProgress) {
        const startedAt = Date.now();
        const heartbeat = setInterval(() => onProgress(Math.round((Date.now() - startedAt) / 1000)), 5000);
        try { response = await requestOnce(); } finally { clearInterval(heartbeat); }
      } else response = await requestOnce();
      break;
    } catch (error) {
      if (error?.category === "aborted" || externalSignal?.aborted) throw error;
      lastError = error;
      if (attempt < maxAttempts) await delay(attempt * 750);
    }
  }
  if (!response) throw new Error(`模型请求失败（尝试 ${maxAttempts} 次）：${transportMessage(lastError)}。`);
  const body = response.body;
  const apiLabel = new URL(endpoint).pathname.includes("/images/") ? "Images API" : "Responses API";
  if (!response.ok) {
    let message = body.slice(0, 1200);
    try {
      const decoded = JSON.parse(body);
      message = decoded?.error?.message || decoded?.message || message;
    } catch {
      // Keep the shortened raw response.
    }
    const classified = classifyHttpModelError(response.status, message);
    throw createModelError(`${apiLabel} 返回 HTTP ${response.status}：${message}`, {
      code: classified.code,
      status: response.status,
      retryable: classified.retryable,
      category: classified.category,
    });
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${apiLabel} 返回的内容不是有效 JSON。`);
  }
}
