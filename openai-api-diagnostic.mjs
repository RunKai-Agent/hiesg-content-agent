#!/usr/bin/env node

import process from "node:process";
import { fetchJson, modelsEndpoint, reasoningEffort, responsesEndpoint } from "./openai-compatible.mjs";

function parseArgs(argv) {
  const result = {};
  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) result[key] = true;
    else {
      result[key] = next;
      index += 1;
    }
  }
  return result;
}

function responseText(response) {
  if (typeof response.output_text === "string") return response.output_text.trim();
  return (response.output || []).flatMap((item) => item.content || [])
    .filter((item) => item.type === "output_text" && typeof item.text === "string")
    .map((item) => item.text.trim()).filter(Boolean).join("\n");
}

function transportMessage(error) {
  const code = String(error?.cause?.code || error?.code || "").trim();
  const detail = String(error?.cause?.message || error?.message || "网络请求失败").trim();
  return code ? `${code}：${detail}` : detail;
}

function isImageModel(model) {
  return /(^|[-_])(gpt[-_]?image|image|dall[-_]?e|flux)([-_]|$)/i.test(String(model || ""));
}

async function inspectModels(apiKey, model) {
  const endpoint = modelsEndpoint();
  console.log(`[API_DIAG] 检查模型列表：${new URL(endpoint).origin}${new URL(endpoint).pathname}`);
  let response;
  try {
    response = await fetch(endpoint, { headers: { Authorization: `Bearer ${apiKey}` } });
  } catch (error) {
    console.log(`[API_DIAG] 模型列表连接失败（${transportMessage(error)}）；不终止，继续测试 Responses 端点。`);
    return { available: false, listed: null, count: null };
  }
  const body = await response.text();
  if (!response.ok) {
    console.log(`[API_DIAG] 模型列表不可用（HTTP ${response.status}）；继续测试 Responses 端点。`);
    return { available: false, listed: null, count: null };
  }
  try {
    const decoded = JSON.parse(body);
    const ids = (decoded.data || []).map((item) => String(item.id || ""));
    console.log(`[API_MODELS] ${JSON.stringify(ids)}`);
    console.log(`[API_DIAG] 模型列表可读，共 ${ids.length} 项；目标模型${ids.includes(model) ? "已列出" : "未列出"}。`);
    return { available: true, listed: ids.includes(model), count: ids.length, ids };
  } catch {
    console.log("[API_DIAG] 模型端点返回非标准 JSON；继续测试 Responses 端点。");
    return { available: false, listed: null, count: null };
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const apiKey = process.env.OPENAI_API_KEY || "";
  const model = String(args.model || "gpt-5.5");
  const endpoint = responsesEndpoint();
  if (args.selfTest) {
    console.log(JSON.stringify({
      status: "ok",
      model,
      modelsEndpoint: modelsEndpoint(),
      responsesEndpoint: endpoint,
      reasoningEffort: reasoningEffort()
    }));
    return;
  }
  if (!apiKey) throw new Error("未设置当前服务商的 API Key。");
  const models = await inspectModels(apiKey, model);
  let testModel = model;
  if (models.available && models.listed === false && models.ids?.length) {
    const textModels = models.ids.filter((item) => !isImageModel(item));
    const imageModels = models.ids.filter((item) => isImageModel(item));
    if (!textModels.length) {
      console.log(`[API_CAPABILITY] ${JSON.stringify({ textModels, imageModels })}`);
      console.log("[API_DIAG_RESULT] 鉴权与模型列表读取成功；当前密钥只提供图片模型，不能据此判定对话可用。未发起收费生图测试。");
      return;
    }
    testModel = textModels.includes("gpt-5.5")
      ? "gpt-5.5"
      : textModels.find((item) => item.startsWith("gpt-5.5"))
        || textModels.find((item) => item.startsWith("gpt-"))
        || textModels[0];
    console.log(`[API_MODEL_SWITCH] ${testModel}`);
    console.log(`[API_DIAG] 当前对话模型不可用；本次诊断改用服务商已列出的文本模型：${testModel}。`);
  } else if (models.available && isImageModel(testModel)) {
    const imageModels = models.ids.filter((item) => isImageModel(item));
    console.log(`[API_CAPABILITY] ${JSON.stringify({ textModels: [], imageModels })}`);
    console.log("[API_DIAG_RESULT] 鉴权与图片模型列表读取成功；图片模型不作为普通对话能力测试。未发起收费生图测试。");
    return;
  }
  console.log(`[API_DIAG] 发起一次最小文本调用：${new URL(endpoint).origin}${new URL(endpoint).pathname}`);
  const response = await fetchJson(apiKey, endpoint, {
    method: "POST",
    body: JSON.stringify({
      model: testModel,
      reasoning: { effort: reasoningEffort() },
      instructions: "这是API连通性测试。不要调用任何工具。",
      input: "只回复两个大写字母：OK",
      max_output_tokens: 32,
      store: false
    })
  });
  const text = responseText(response);
  console.log(`[API_DIAG_RESULT] 认证、模型和 Responses 文本调用成功；回复：${text.slice(0, 80) || "（无文本）"}`);
  if (testModel !== model) {
    console.log(`[API_DIAG] 已将软件模型建议更新为：${testModel}。`);
  }
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
