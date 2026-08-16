#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  fetchJson,
  imageEditsEndpoint,
  imageGenerationsEndpoint,
  reasoningEffort,
  responsesEndpoint
} from "./openai-compatible.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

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
  if (typeof response.output_text === "string" && response.output_text.trim()) return response.output_text.trim();
  const parts = [];
  for (const item of response.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && typeof content.text === "string") parts.push(content.text.trim());
    }
  }
  return parts.filter(Boolean).join("\n\n");
}

function imageResults(response) {
  const responseImages = (response.output || [])
    .filter((item) => item.type === "image_generation_call" && typeof item.result === "string")
    .map((item) => ({ id: item.id || null, base64: item.result }));
  const directImages = (response.data || [])
    .filter((item) => typeof item?.b64_json === "string")
    .map((item) => ({ id: null, base64: item.b64_json }));
  return [...responseImages, ...directImages];
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function scanContext(scanFile) {
  try {
    const source = JSON.parse(await fs.readFile(scanFile, "utf8"));
    const compact = (source.pages || []).map((page) => ({
      pageIndex: Number(page.pageIndex),
      section: String(page.section || ""),
      disclosureItems: (page.cards || []).map((card) => String(card.item || "").trim()).filter(Boolean)
    }));
    const serialized = JSON.stringify(compact);
    return serialized.length > 24000 ? `${serialized.slice(0, 24000)}…` : serialized;
  } catch {
    return "";
  }
}

async function buildInput(request) {
  const parts = [];
  if (request.includeScanContext && request.scanFile) {
    const context = await scanContext(path.resolve(request.scanFile));
    if (context) parts.push(`当前 HiESG 扫描目录（仅作上下文，不代表企业事实）：\n${context}`);
  }
  if (request.targetContext && Object.keys(request.targetContext).length) {
    parts.push(`当前拟使用的报告目标：\n${JSON.stringify(request.targetContext, null, 2)}`);
  }
  parts.push(`用户消息：\n${String(request.input || "").trim()}`);
  const text = parts.join("\n\n");
  if (!request.lastImagePath) return text;
  try {
    const imagePath = path.resolve(String(request.lastImagePath));
    const buffer = await fs.readFile(imagePath);
    if (buffer.length > 20 * 1024 * 1024) throw new Error("图片超过 20MB");
    const extension = path.extname(imagePath).toLowerCase();
    const mimeType = extension === ".jpg" || extension === ".jpeg" ? "image/jpeg" : "image/png";
    return [
      { type: "input_text", text },
      { type: "input_image", image_url: `data:${mimeType};base64,${buffer.toString("base64")}`, detail: "high" }
    ];
  } catch (error) {
    throw new Error(`无法读取待修改图片：${error.message}`);
  }
}

function buildPayload(request, input) {
  const mode = request.mode === "image" ? "image" : "chat";
  const instructions = mode === "image"
    ? "你是企业ESG报告视觉设计助手。必须调用 image_generation 工具生成或修改一张原创图片。"
      + "优先采用简洁的中文企业报告风格、清楚的信息层级和充足留白。"
      + "不得复制案例图片、Logo或商标，不得虚构公司金额、人数、比例、事故、处罚、认证或绩效数据。"
      + "如用户未提供经核验数据，使用流程、职责、机制和定性关系表达；避免生成无法辨认的小字。"
    : "你是企业ESG报告协作助手，默认使用中文回答。帮助用户分析披露要求、设计内容结构、改写草稿和规划图表。"
      + "不要把推测当作企业事实，不得虚构金额、人数、比例、事故、处罚、认证或绩效数据；"
      + "需要企业证据时明确说明需要核验什么。回答应直接、实用。";
  const storageEnabled = request.store !== false;
  const payload = {
    model: String(request.model || "gpt-5.6-terra"),
    reasoning: { effort: reasoningEffort(request.reasoningEffort) },
    instructions,
    input,
    store: storageEnabled
  };
  if (storageEnabled && request.previousResponseId) {
    payload.previous_response_id = String(request.previousResponseId);
  } else if (!storageEnabled) {
    const history = (Array.isArray(request.history) ? request.history : [])
      .slice(-20)
      .filter((item) => ["user", "assistant"].includes(item?.role) && String(item?.content || "").trim())
      .map((item) => ({ role: item.role, content: String(item.content).slice(0, 12000) }));
    payload.input = [...history, { role: "user", content: input }];
  }
  if (mode === "image") {
    const image = request.image || {};
    payload.tools = [{
      type: "image_generation",
      action: ["auto", "generate", "edit"].includes(image.action) ? image.action : "auto",
      size: String(image.size || "1536x1024"),
      quality: ["low", "medium", "high", "auto"].includes(image.quality) ? image.quality : "low"
    }];
  }
  return payload;
}

function inputText(input) {
  if (typeof input === "string") return input;
  const text = (Array.isArray(input) ? input : [])
    .find((item) => item?.type === "input_text")?.text;
  return String(text || "");
}

function buildDirectImagePayload(request, input) {
  const image = request.image || {};
  return {
    model: String(request.imageModel || "gpt-image-2"),
    prompt: inputText(input),
    size: String(image.size || "1536x1024"),
    quality: ["low", "medium", "high", "auto"].includes(image.quality) ? image.quality : "low",
    n: 1
  };
}

async function callOpenAI(apiKey, payload) {
  return fetchJson(apiKey, responsesEndpoint(), {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

async function callImageAPI(apiKey, request, input) {
  const payload = buildDirectImagePayload(request, input);
  const previousImage = String(request.lastImagePath || "").trim();
  if (!previousImage) {
    return fetchJson(apiKey, imageGenerationsEndpoint(), {
      method: "POST",
      body: JSON.stringify(payload)
    });
  }
  const imagePath = path.resolve(previousImage);
  const buffer = await fs.readFile(imagePath);
  if (buffer.length > 20 * 1024 * 1024) throw new Error("待修改图片超过 20MB。");
  const extension = path.extname(imagePath).toLowerCase();
  const mimeType = extension === ".jpg" || extension === ".jpeg" ? "image/jpeg" : "image/png";
  const form = new FormData();
  form.set("model", payload.model);
  form.set("prompt", payload.prompt);
  form.set("size", payload.size);
  form.set("quality", payload.quality);
  form.set("image", new Blob([buffer], { type: mimeType }), path.basename(imagePath));
  return fetchJson(apiKey, imageEditsEndpoint(), { method: "POST", body: form });
}

async function saveResult(response, request, outputFile, imageDir) {
  const images = imageResults(response);
  const savedImages = [];
  if (images.length) {
    await fs.mkdir(imageDir, { recursive: true });
    for (let index = 0; index < images.length; index += 1) {
      const filename = `openai_${stamp()}_${String(index + 1).padStart(2, "0")}.png`;
      const target = path.join(imageDir, filename);
      await fs.writeFile(target, Buffer.from(images[index].base64, "base64"));
      savedImages.push(target);
      console.log(`[API_IMAGE] 已保存图片：${target}`);
    }
  }
  const result = {
    version: 1,
    generatedAt: new Date().toISOString(),
    mode: request.mode === "image" ? "image" : "chat",
    model: request.mode === "image" && request.image?.apiMode === "images"
      ? request.imageModel
      : request.model,
    responseId: response.id || null,
    text: responseText(response),
    images: savedImages,
    imageCallIds: images.map((item) => item.id).filter(Boolean),
    usage: response.usage || {},
    store: request.mode === "image" && request.image?.apiMode === "images"
      ? false
      : request.store !== false
  };
  await fs.writeFile(outputFile, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  console.log(`[API_RESULT] 已保存结果：${outputFile}`);
  return result;
}

async function main() {
  const args = parseArgs(process.argv);
  const requestFile = path.resolve(args.request || path.join(ROOT, "api-assistant-request.json"));
  const outputFile = path.resolve(args.output || path.join(ROOT, "api-assistant-response.json"));
  const imageDir = path.resolve(args.imageDir || path.join(ROOT, "api-generated-images"));
  const request = JSON.parse(await fs.readFile(requestFile, "utf8"));
  if (!String(request.input || "").trim()) throw new Error("请求中没有用户消息。");
  const input = await buildInput(request);
  const payload = buildPayload(request, input);
  const directImageApi = request.mode === "image" && String(request.image?.apiMode || "") === "images";

  if (args.selfTest) {
    console.log(JSON.stringify({
      status: "ok",
      mode: request.mode,
      model: directImageApi ? String(request.imageModel || "gpt-image-2") : payload.model,
      endpoint: directImageApi
        ? (request.lastImagePath ? imageEditsEndpoint() : imageGenerationsEndpoint())
        : responsesEndpoint(),
      imageApiMode: directImageApi ? "images" : "responses-tool",
      reasoningEffort: payload.reasoning?.effort || null,
      store: payload.store,
      historyMessages: Array.isArray(request.history) ? request.history.length : 0,
      hasPreviousResponse: Boolean(payload.previous_response_id),
      hasImageTool: !directImageApi && Boolean(payload.tools?.some((tool) => tool.type === "image_generation")),
      imageSize: payload.tools?.[0]?.size || null,
      imageQuality: payload.tools?.[0]?.quality || null
    }));
    return;
  }

  const apiKey = process.env.OPENAI_API_KEY || "";
  let response;
  if (args.mockResponse) {
    response = JSON.parse(await fs.readFile(path.resolve(args.mockResponse), "utf8"));
  } else {
    if (!apiKey) throw new Error("未设置 OpenAI API Key。请在软件 API 页填写，或设置 OPENAI_API_KEY。");
    if (directImageApi) {
      console.log(`[API_IMAGE] 正在通过 Images API ${request.lastImagePath ? "修改" : "生成"}图片；模型：${request.imageModel || "gpt-image-2"}……`);
      response = await callImageAPI(apiKey, request, input);
    } else {
      console.log(request.mode === "image" ? "[API_IMAGE] 正在通过 Responses 图片工具生成或修改图片……" : "[API_CHAT] 正在生成回复……");
      response = await callOpenAI(apiKey, payload);
    }
  }
  const result = await saveResult(response, request, outputFile, imageDir);
  if (request.mode === "image" && !result.images.length) {
    throw new Error("API 已返回，但没有调用图像生成工具。请明确要求生成图片，或确认所选模型支持 image_generation 工具。");
  }
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
