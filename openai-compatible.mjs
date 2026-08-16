import process from "node:process";

function isLocalHost(hostname) {
  return ["localhost", "127.0.0.1", "::1"].includes(String(hostname || "").toLowerCase());
}

export function normalizeBaseUrl(value = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1") {
  const raw = String(value || "").trim() || "https://api.openai.com/v1";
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
    pathname = /\/v1$/i.test(pathname)
      ? `${pathname}/responses`
      : `${pathname || ""}/v1/responses`;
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
  pathname = /\/v1$/i.test(pathname)
    ? `${pathname}/${suffix}`
    : `${pathname || ""}/v1/${suffix}`;
  parsed.pathname = pathname.replace(/\/+/g, "/");
  return parsed.toString();
}

export function imageGenerationsEndpoint(baseUrl) {
  return endpointFor(baseUrl, "images/generations");
}

export function imageEditsEndpoint(baseUrl) {
  return endpointFor(baseUrl, "images/edits");
}

export function reasoningEffort(value = process.env.OPENAI_REASONING_EFFORT || "medium") {
  const normalized = String(value || "").trim().toLowerCase();
  return ["none", "low", "medium", "high", "xhigh"].includes(normalized) ? normalized : "medium";
}

function transportMessage(error) {
  const code = String(error?.cause?.code || error?.code || "").trim();
  const detail = String(error?.cause?.message || error?.message || "网络请求失败").trim();
  return code ? `${code}：${detail}` : detail;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function fetchJson(apiKey, endpoint, options = {}) {
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  const requestOptions = { ...options };
  delete requestOptions.onProgress;
  let response;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      if (onProgress) {
        const startedAt = Date.now();
        const heartbeat = setInterval(() => {
          onProgress(Math.round((Date.now() - startedAt) / 1000));
        }, 5000);
        try {
          response = await fetch(endpoint, {
            ...requestOptions,
            headers: {
              Authorization: `Bearer ${apiKey}`,
              ...(!(typeof FormData !== "undefined" && requestOptions.body instanceof FormData)
                ? { "Content-Type": "application/json" }
                : {}),
              ...(requestOptions.headers || {})
            }
          });
        } finally {
          clearInterval(heartbeat);
        }
      } else {
        response = await fetch(endpoint, {
          ...requestOptions,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            ...(!(typeof FormData !== "undefined" && requestOptions.body instanceof FormData)
              ? { "Content-Type": "application/json" }
              : {}),
            ...(requestOptions.headers || {})
          }
        });
      }
      break;
    } catch (error) {
      lastError = error;
      if (attempt < 3) await delay(attempt * 750);
    }
  }
  if (!response) {
    throw new Error(`网络连接连续 3 次失败（${transportMessage(lastError)}）。`);
  }
  const body = await response.text();
  const apiLabel = new URL(endpoint).pathname.includes("/images/") ? "Images API" : "Responses API";
  if (!response.ok) {
    let message = body.slice(0, 1200);
    try {
      const decoded = JSON.parse(body);
      message = decoded?.error?.message || decoded?.message || message;
    } catch {
      // Keep the shortened raw response.
    }
    throw new Error(`${apiLabel} 返回 HTTP ${response.status}：${message}`);
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${apiLabel} 返回的内容不是有效 JSON。`);
  }
}
