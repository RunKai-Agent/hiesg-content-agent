import { execFile, spawn } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import POOL from "../db/pool.mjs";
import { DEFAULT_CLIENT_FILES_DIR, listClientFiles } from "./client-file-service.mjs";
import { generate } from "./model-service.mjs";

const execFileAsync = promisify(execFile);

export const ESG_DOCUMENT_MODULES = Object.freeze([
  { id: "company_profile", label: "企业概况与资质", topics: ["报告编制说明 / 公司信息", "公司基本信息与业务布局"] },
  { id: "awards_cases", label: "荣誉奖项与案例", topics: ["企业亮点案例与获奖荣誉", "创新驱动与社会贡献"] },
  { id: "environment", label: "环境维度议题", topics: ["环境合规管理", "能源利用与温室气体排放", "废弃物与气候变化"] },
  { id: "social", label: "社会维度议题", topics: ["员工雇佣与培训", "职业健康安全", "产品服务与供应链", "社会贡献"] },
  { id: "governance", label: "公司治理与合规", topics: ["ESG 治理架构", "反商业贿赂与合规", "数据安全与客户隐私"] },
  { id: "comprehensive", label: "综合资料 / 年报", topics: ["全报告综合参考事实"] },
  { id: "general", label: "通用资料", topics: ["未细分模块资料"] },
]);

const MODULE_MAP = new Map(ESG_DOCUMENT_MODULES.map(m => [m.id, m]));
const MAX_STORED_TEXT_CHARS = 300000;
const MAX_AI_INPUT_CHARS = 18000;
const MINERU_BASE_URL = String(process.env.MINERU_API_BASE || "https://mineru.net").replace(/\/+$/u, "");
const PARSE_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.FILE_PARSE_CONCURRENCY || 1)));

const clean = (v, max = 4000) => String(v ?? "").replace(/\u0000/gu, "").replace(/\r\n?/gu, "\n").trim().slice(0, max);

export function moduleMeta(moduleId) {
  return MODULE_MAP.get(String(moduleId || "").trim()) || MODULE_MAP.get("general");
}

function runPythonStdin(script, args, buffer, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const py = String(process.env.ESG_PDF_PYTHON || "python3").trim() || "python3";
    const child = spawn(py, ["-c", script, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("本地文档解析超时"));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.stdin.on("error", err => {
      if (err?.code !== "EPIPE" && !settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on("error", err => {
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    });
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(stderr.trim().slice(0, 300) || "文档本地解析失败"));
      resolve(stdout.trim());
    });
    child.stdin.end(buffer);
  });
}

/**
 * Tier 1: 本地极速免费轻量提取（适配 2核2G，低内存、零外部依赖）
 */
export async function extractLocalTextFromFile(absPath, ext) {
  const normalizedExt = String(ext || path.extname(absPath) || "").toLowerCase();
  if (normalizedExt === ".doc") {
    for (const cmd of [["antiword", ["-w", "0", absPath]], ["catdoc", ["-w", absPath]]]) {
      try {
        const { stdout } = await execFileAsync(cmd[0], cmd[1], { maxBuffer: 12 * 1024 * 1024, timeout: 25000 });
        const text = clean(stdout, MAX_STORED_TEXT_CHARS);
        if (text.length >= 20) {
          return { text, pages: 1, charsPerPage: text.length, needsOcr: false, engine: `local_${cmd[0]}` };
        }
      } catch { /* binary not installed or unreadable, try next */ }
    }
  }

  const buffer = await fsp.readFile(absPath);
  const pyScript = String.raw`import sys, io, zipfile, re, html, json
from xml.etree import ElementTree as ET

data = sys.stdin.buffer.read()
ext = sys.argv[1].lower()
pages = 1
parts = []

def norm_lines(items):
    out = []
    for raw in items:
        s = html.unescape(re.sub(r"[ \t]+", " ", str(raw))).strip()
        if s:
            out.append(s)
    return "\n".join(out)[:300000]

if ext == ".docx":
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for name in sorted(zf.namelist()):
            if name in ("word/document.xml",) or (name.startswith("word/header") or name.startswith("word/footer")) and name.endswith(".xml"):
                root = ET.fromstring(zf.read(name))
                for p in root.iter():
                    if p.tag.endswith("}p"):
                        line = "".join(t.text or "" for t in p.iter() if t.tag.endswith("}t")).strip()
                        if line:
                            parts.append(line)
elif ext == ".pdf":
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data), strict=False)
    pages = max(1, len(reader.pages))
    for idx, page in enumerate(reader.pages, 1):
        txt = (page.extract_text() or "").strip()
        if txt:
            parts.append(f"【PDF第{idx}页】\n{txt}")
elif ext == ".doc":
    # OLE2 / RTF fallback without LibreOffice
    if data[:6].startswith(b"{\\rtf"):
        raw = data.decode("gb18030", "ignore")
        raw = re.sub(r"\\[a-z]+-?\d* ?", " ", raw)
        raw = re.sub(r"[{}]", " ", raw)
        parts.append(raw)
    else:
        u16 = data.decode("utf-16le", "ignore")
        cjk_chunks = re.findall(r"[\u4e00-\u9fffA-Za-z0-9，。；：、（）()《》“”\-—·\s]{6,}", u16)
        cleaned = [re.sub(r"\s+", " ", c).strip() for c in cjk_chunks if len(re.findall(r"[\u4e00-\u9fff]", c)) >= 3]
        if cleaned:
            parts.extend(cleaned[:2000])
        else:
            raw = data.decode("gb18030", "ignore")
            chunks = re.findall(r"[\u4e00-\u9fffA-Za-z0-9，。；：、（）()\-—·]{8,}", raw)
            parts.extend(chunks[:2000])

text = norm_lines(parts)
print(json.dumps({"text": text, "pages": pages}, ensure_ascii=False))`;

  try {
    const rawJson = await runPythonStdin(pyScript, [normalizedExt], buffer, 45000);
    const parsed = JSON.parse(rawJson || "{}");
    const text = clean(parsed.text || "", MAX_STORED_TEXT_CHARS);
    const pages = Math.max(1, Number(parsed.pages || 1));
    const charsPerPage = Math.round(text.length / pages);
    const needsOcr = text.length < 120 || (normalizedExt === ".pdf" && charsPerPage < 35);
    return { text, pages, charsPerPage, needsOcr, engine: "local_free" };
  } catch (error) {
    return { text: "", pages: 1, charsPerPage: 0, needsOcr: true, engine: "local_failed", error: error.message };
  }
}

async function extractMarkdownFromZipBuffer(zipBuffer) {
  const pyScript = String.raw`import sys, io, zipfile
data = sys.stdin.buffer.read()
with zipfile.ZipFile(io.BytesIO(data)) as zf:
    md_names = [n for n in zf.namelist() if n.lower().endswith(".md")]
    md_names.sort(key=lambda n: (0 if n.endswith("full.md") else 1, len(n)))
    if not md_names:
        sys.stdout.write("")
    else:
        sys.stdout.write(zf.read(md_names[0]).decode("utf-8", "ignore"))`;
  return runPythonStdin(pyScript, [], zipBuffer, 30000);
}

/**
 * Tier 2: 免费 MinerU 云端解析引擎（优先 v4 精准解析 API，无 Token 且 ≤10MB 时自动走免 Token Agent 轻量 API）
 * 同时预留日后扩容的沉睡模块入口：DOC_OCR_PROVIDER=mineru_local + MINERU_LOCAL_ENDPOINT
 */
export async function extractWithMinerU(absPath, fileName, { fileSize = 0, env = process.env, fetchImpl = fetch, pollIntervalMs = 3000 } = {}) {
  const intervalMs = Math.max(0, Number(pollIntervalMs ?? 3000));
  const ocrProvider = String(env.DOC_OCR_PROVIDER || "").trim().toLowerCase();
  const localEndpoint = String(env.MINERU_LOCAL_ENDPOINT || "").trim();
  const apiToken = String(env.MINERU_API_TOKEN || "").trim();

  // 沉睡模块：日后自建本地/GPU MinerU HTTP 服务直连入口
  if (ocrProvider === "mineru_local" && localEndpoint) {
    const fileBuf = await fsp.readFile(absPath);
    const res = await fetchImpl(localEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(fileName) },
      body: fileBuf,
    });
    if (!res.ok) throw new Error(`本地 MinerU 服务返回 HTTP ${res.status}`);
    const payload = await res.json().catch(async () => ({ markdown: await res.text() }));
    const text = clean(payload.markdown || payload.text || payload.data?.markdown || "", MAX_STORED_TEXT_CHARS);
    if (!text) throw new Error("本地 MinerU 服务未返回有效文本");
    return { text, engine: "mineru_local" };
  }

  // 模式 A：MinerU v4 精准解析 API（需免费 MINERU_API_TOKEN，支持 ≤200MB / ≤200页）
  if (apiToken) {
    const fileBuf = await fsp.readFile(absPath);
    const modelVersion = String(env.MINERU_MODEL_VERSION || "vlm").trim() || "vlm";
    const reqRes = await fetchImpl(`${MINERU_BASE_URL}/api/v4/file-urls/batch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiToken}`,
      },
      body: JSON.stringify({
        files: [{ name: fileName, is_ocr: true, data_id: `cf-${Date.now()}` }],
        model_version: modelVersion,
        language: "ch",
      }),
    });
    const reqJson = await reqRes.json().catch(() => ({}));
    if (!reqRes.ok || reqJson.code !== 0 || !reqJson.data?.batch_id || !reqJson.data?.file_urls?.[0]) {
      throw new Error(reqJson.msg || `MinerU v4 申请上传链接失败 (HTTP ${reqRes.status})`);
    }
    const { batch_id: batchId, file_urls: fileUrls } = reqJson.data;
    // PUT 至签名直传地址时不能附带多余 Header，否则触发 403 SignatureDoesNotMatch
    const putRes = await fetchImpl(fileUrls[0], { method: "PUT", body: fileBuf });
    if (!putRes.ok) throw new Error(`MinerU 文件上传失败 (HTTP ${putRes.status})`);

    const deadline = Date.now() + Math.min(180000, Math.max(30000, Number(env.MINERU_POLL_TIMEOUT_MS || 120000)));
    while (Date.now() < deadline) {
      if (intervalMs > 0) await new Promise(r => setTimeout(r, intervalMs));
      const pollRes = await fetchImpl(`${MINERU_BASE_URL}/api/v4/extract-results/batch/${encodeURIComponent(batchId)}`, {
        headers: { Authorization: `Bearer ${apiToken}` },
      });
      const pollJson = await pollRes.json().catch(() => ({}));
      const item = pollJson?.data?.extract_result?.[0];
      if (!item) continue;
      if (item.state === "failed") throw new Error(item.err_msg || "MinerU 解析任务失败");
      if (item.state === "done" && item.full_zip_url) {
        const zipRes = await fetchImpl(item.full_zip_url);
        if (!zipRes.ok) throw new Error(`MinerU 结果包下载失败 (HTTP ${zipRes.status})`);
        const zipBuf = Buffer.from(await zipRes.arrayBuffer());
        const md = clean(await extractMarkdownFromZipBuffer(zipBuf), MAX_STORED_TEXT_CHARS);
        if (!md) throw new Error("MinerU 结果包中未找到有效文本");
        return { text: md, engine: "mineru_v4_cloud" };
      }
    }
    throw new Error("MinerU 云端解析等待超时，请稍后重试");
  }

  // 模式 B：MinerU v1 Agent 轻量解析 API（完全免 Token，≤10MB / ≤20页）
  const statSize = fileSize || (await fsp.stat(absPath)).size;
  if (env.MINERU_AGENT_FALLBACK !== "0" && statSize <= 10 * 1024 * 1024) {
    const fileBuf = await fsp.readFile(absPath);
    const reqRes = await fetchImpl(`${MINERU_BASE_URL}/api/v1/agent/parse/file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file_name: fileName, language: "ch" }),
    });
    const reqJson = await reqRes.json().catch(() => ({}));
    const taskId = reqJson?.data?.task_id;
    const uploadUrl = reqJson?.data?.file_url;
    if (!reqRes.ok || reqJson.code !== 0 || !taskId || !uploadUrl) {
      throw new Error(reqJson.msg || "MinerU 轻量解析申请失败");
    }
    const putRes = await fetchImpl(uploadUrl, { method: "PUT", body: fileBuf });
    if (!putRes.ok) throw new Error(`MinerU 轻量上传失败 (HTTP ${putRes.status})`);

    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      if (intervalMs > 0) await new Promise(r => setTimeout(r, intervalMs));
      const pollRes = await fetchImpl(`${MINERU_BASE_URL}/api/v1/agent/parse/${encodeURIComponent(taskId)}`);
      const pollJson = await pollRes.json().catch(() => ({}));
      const data = pollJson?.data || {};
      const state = String(data.state || data.status || "").toLowerCase();
      if (state === "failed" || state === "error") throw new Error(data.err_msg || "MinerU 轻量解析失败");
      if (state === "done" || state === "completed" || state === "success") {
        const mdUrl = data.markdown_url || data.md_url || data.full_md_url || data.result_url;
        let md = clean(data.markdown || data.full_md || "", MAX_STORED_TEXT_CHARS);
        if (!md && mdUrl) {
          const mdRes = await fetchImpl(mdUrl);
          if (mdRes.ok) md = clean(await mdRes.text(), MAX_STORED_TEXT_CHARS);
        }
        if (md) return { text: md, engine: "mineru_agent_free" };
      }
    }
    throw new Error("MinerU 轻量解析等待超时");
  }

  return null;
}

/**
 * 确定性规则基线：自动判定文档所属 ESG 模块 + 抓取 6 大企业字段（离线、零费用、可单测兜底）
 */
export function deterministicExtractDossier(text = "", fileName = "") {
  const source = clean(text, 120000);
  const combined = `${fileName}\n${source}`;

  const moduleRules = [
    { id: "awards_cases", re: /获奖|奖项|荣誉|资质|认证|示范|标杆|典型案例|优秀案例|案例简介|项目案例|专精特新|高新技术企业/gu },
    { id: "company_profile", re: /企业简介|公司简介|公司概况|企业名称|注册地址|总部地址|企业地址|企业类型|企业规模|主营业务|法定代表人|成立时间|统一社会信用代码/gu },
    { id: "environment", re: /碳排放|温室气体|范围一|范围二|能耗|能源|节水|污染物|危废|固废|环保|绿色工厂|双碳|气候变化/gu },
    { id: "social", re: /员工人数|员工培训|职业健康|安全生产|工伤|供应链|客户满意|乡村振兴|公益|志愿服务|研发投入|专利/gu },
    { id: "governance", re: /董事会|监事会|公司治理|内部控制|反商业贿赂|反贪污|廉洁|数据安全|隐私保护|信息安全|合规管理/gu },
  ];
  const scores = moduleRules.map(rule => ({
    id: rule.id,
    score: [...combined.matchAll(rule.re)].length,
  })).sort((a, b) => b.score - a.score);

  let esgModule = "general";
  const matchedModules = scores.filter(s => s.score >= 2);
  if (matchedModules.length >= 3 && source.length > 3000) {
    esgModule = "comprehensive";
  } else if (scores[0]?.score > 0) {
    esgModule = scores[0].id;
  }

  const pickField = patterns => {
    for (const re of patterns) {
      const m = source.match(re);
      if (m?.[1]) {
        const val = m[1].replace(/[。；;，,\s]+$/u, "").trim();
        if (val.length >= 2 && val.length <= 240) return val;
      }
    }
    return "";
  };

  const companyName = pickField([
    /(?:企业名称|公司名称|单位名称|公司全称|申报单位)\s*[:：]\s*([^\n]{2,120})/u,
    /([\u4e00-\u9fffA-Za-z0-9（）()]{3,60}(?:股份有限公司|有限责任公司|有限公司|集团有限公司))/u,
  ]);
  const companyAddress = pickField([
    /(?:企业地址|公司地址|注册地址|总部地址|办公地址|详细地址|联系地址|住所)\s*[:：]\s*([^\n]{4,200})/u,
  ]);
  const companyType = pickField([
    /(?:企业类型|公司类型|企业性质|所有权性质|组织形式|机构类型)\s*[:：]\s*([^\n]{2,100})/u,
  ]);
  const companyScale = pickField([
    /(?:企业规模|公司规模|人员规模|员工规模|资产规模|营收规模)\s*[:：]\s*([^\n]{2,120})/u,
    /(?:现有员工|从业人员|员工总人数|在职员工)\s*(?:约|共|达)?\s*(\d[\d,.]*(?:\s*余)?\s*(?:人|名)[^\n。；;]{0,40})/u,
  ]);
  const industryName = pickField([
    /(?:所属行业|行业类别|主营行业|所处行业)\s*[:：]\s*([^\n]{2,80})/u,
  ]);

  const awards = [];
  const awardLines = source.split(/\n+/u).filter(line => /(?:获得|荣获|评为|入选|授予|认定为|奖项|荣誉|称号|奖$|证书|认证)/u.test(line));
  for (const line of awardLines) {
    const cleanedLine = line.replace(/^[•·\-*\d.、\s]+/u, "").trim();
    if (cleanedLine.length < 4 || cleanedLine.length > 180) continue;
    if (/^(?:获得奖项|荣誉资质|主要奖项|获奖情况)[:：]?$/u.test(cleanedLine)) continue;
    const yearMatch = cleanedLine.match(/(20\d{2}|19\d{2})\s*年?/u);
    const quoteMatches = [...cleanedLine.matchAll(/[“《「]([^”》」]{3,60})[”》」]/gu)].map(m => m[1].trim());
    if (quoteMatches.length) {
      for (const name of quoteMatches) {
        if (!awards.some(a => a.name === name)) {
          awards.push({ name, issuer: "", year: yearMatch ? yearMatch[1] : "", source_file: fileName });
        }
      }
    } else if (/^(?:获得奖项|奖项|荣誉|资质)\s*[:：]/u.test(cleanedLine)) {
      const body = cleanedLine.replace(/^(?:获得奖项|主要奖项|荣誉资质|奖项|荣誉|资质)\s*[:：]\s*/u, "");
      for (const part of body.split(/[、；;，,]+/u).map(s => s.trim()).filter(s => s.length >= 3)) {
        if (!awards.some(a => a.name === part)) {
          awards.push({ name: part, issuer: "", year: yearMatch ? yearMatch[1] : "", source_file: fileName });
        }
      }
    } else if (awards.length < 12 && /(?:获|奖|示范|标杆|高新技术|专精特新|ISO|AAA)/u.test(cleanedLine)) {
      if (!awards.some(a => a.name === cleanedLine)) {
        awards.push({ name: cleanedLine.slice(0, 100), issuer: "", year: yearMatch ? yearMatch[1] : "", source_file: fileName });
      }
    }
    if (awards.length >= 15) break;
  }

  const caseSummary = [];
  const caseSectionMatch = source.match(/(?:案例简介|典型案例|代表案例|项目案例|实践案例|优秀案例)\s*[:：]?\s*([\s\S]{15,1500}?)(?=\n(?:获得奖项|主要荣誉|荣誉资质|企业地址|企业规模|联系方式|$))/u);
  if (caseSectionMatch?.[1]) {
    const body = caseSectionMatch[1].trim();
    const paras = body.split(/\n+/u).map(s => s.trim()).filter(s => s.length >= 12);
    for (const p of paras.slice(0, 5)) {
      const titleMatch = p.match(/^([^：:。]{3,40})[：:]\s*(.+)$/u);
      caseSummary.push({
        title: titleMatch ? titleMatch[1].replace(/^[•·\-*\d.、\s]+/u, "").trim() : `${fileName.replace(/\.[^.]+$/u, "")} 案例`,
        summary: (titleMatch ? titleMatch[2] : p).slice(0, 500),
        module: moduleMeta(esgModule).label,
        source_file: fileName,
      });
    }
  }

  const meta = moduleMeta(esgModule);
  const summaryParts = [];
  if (companyName) summaryParts.push(`企业：${companyName}`);
  if (companyType) summaryParts.push(`类型：${companyType}`);
  if (companyScale) summaryParts.push(`规模：${companyScale}`);
  if (awards.length) summaryParts.push(`识别奖项 ${awards.length} 项`);
  if (caseSummary.length) summaryParts.push(`识别案例 ${caseSummary.length} 条`);

  return {
    esg_module: meta.id,
    esg_module_label: meta.label,
    matched_topics: meta.topics,
    summary: summaryParts.join(" · ") || `已提取 ${source.length} 字，归类至「${meta.label}」`,
    company_name: companyName,
    company_address: companyAddress,
    company_type: companyType,
    company_scale: companyScale,
    industry_name: industryName,
    business_summary: "",
    case_summary: caseSummary,
    awards,
    esg_highlights: [],
  };
}

function buildSmartExcerptForAi(text) {
  const full = clean(text, MAX_STORED_TEXT_CHARS);
  if (full.length <= MAX_AI_INPUT_CHARS) return full;
  const head = full.slice(0, 9000);
  const lines = full.slice(9000).split(/\n+/u);
  const interesting = lines
    .filter(l => /企业|地址|规模|类型|行业|主营|案例|项目|奖项|荣誉|认证|资质|员工|排放|能耗|治理|公益|专利/u.test(l))
    .join("\n")
    .slice(0, 8500);
  return `${head}\n...\n${interesting}`.slice(0, MAX_AI_INPUT_CHARS);
}

/**
 * Tier 3: 调用已有轻量模型进行精准 JSON 结构化抓取（一次调用同时完成：模块归类 + 6 大企业档案字段提取）
 */
export async function extractDossierWithAi(text, fileName, { generateFn = generate } = {}) {
  const baseline = deterministicExtractDossier(text, fileName);
  const excerpt = buildSmartExcerptForAi(text);
  if (excerpt.length < 30 || process.env.DEMO_MOCK_AI === "1") return baseline;

  const allowedModuleText = ESG_DOCUMENT_MODULES.map(m => `${m.id}（${m.label}）`).join("、");
  const messages = [
    {
      role: "system",
      content: "你是严谨的 ESG 企业资料结构化抽取助手。只从用户提供的原文中提取明确出现的客观信息，严禁猜测或编造未提及的内容。严格输出单个合法 JSON 对象，不要输出 Markdown 代码块或任何解释。",
    },
    {
      role: "user",
      content: [
        `文件名：${fileName}`,
        `请分析以下企业文档，输出严格 JSON：`,
        `{`,
        `  "esg_module": "从以下枚举中选最匹配的一个：${allowedModuleText}",`,
        `  "matched_topics": ["最多3个最相关的ESG报告章节名称"],`,
        `  "summary": "一句话总结该文档的核心内容（不超过80字）",`,
        `  "company_name": "企业全称，未提及留空字符串",`,
        `  "company_address": "企业注册地址或总部地址，未提及留空字符串",`,
        `  "company_type": "企业类型/性质（如民营有限责任公司、高新技术企业、上市公司等），未提及留空字符串",`,
        `  "company_scale": "企业规模（如大型/中型/小型、员工人数、营收或资产规模等原文信息），未提及留空字符串",`,
        `  "industry_name": "所属行业，未提及留空字符串",`,
        `  "business_summary": "主营业务简要概括（不超过150字），未提及留空字符串",`,
        `  "case_summary": [{"title":"案例标题","summary":"案例简介（不超过260字）","module":"对应ESG维度"}],`,
        `  "awards": [{"name":"奖项或荣誉/资质名称","issuer":"颁发机构（未提留空）","year":"年份（未提留空）"}],`,
        `  "esg_highlights": ["文档中涉及环保/员工/安全/治理的关键事实或量化指标，每条不超过100字，最多8条"]`,
        `}`,
        "",
        "文档原文：",
        excerpt,
      ].join("\n"),
    },
  ];

  try {
    const res = await generateFn("draft", messages, { maxTokens: 1500, temperature: 0.1 });
    const raw = String(res?.content || res || "").trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/u);
    if (!jsonMatch) return baseline;
    const parsed = JSON.parse(jsonMatch[0]);
    const mod = moduleMeta(parsed.esg_module || baseline.esg_module);
    const normCases = (Array.isArray(parsed.case_summary) ? parsed.case_summary : [])
      .map(c => typeof c === "string"
        ? { title: "企业实践案例", summary: clean(c, 500), module: mod.label, source_file: fileName }
        : { title: clean(c?.title, 100) || "企业实践案例", summary: clean(c?.summary || c?.description, 500), module: clean(c?.module, 60) || mod.label, source_file: fileName })
      .filter(c => c.summary.length >= 6);
    const normAwards = (Array.isArray(parsed.awards) ? parsed.awards : [])
      .map(a => typeof a === "string"
        ? { name: clean(a, 140), issuer: "", year: "", source_file: fileName }
        : { name: clean(a?.name || a?.title, 140), issuer: clean(a?.issuer || a?.org, 100), year: clean(a?.year, 20), source_file: fileName })
      .filter(a => a.name.length >= 2);
    const normHighlights = (Array.isArray(parsed.esg_highlights) ? parsed.esg_highlights : [])
      .map(h => clean(h, 200))
      .filter(h => h.length >= 4)
      .slice(0, 10);

    return {
      esg_module: mod.id,
      esg_module_label: mod.label,
      matched_topics: Array.isArray(parsed.matched_topics) && parsed.matched_topics.length
        ? parsed.matched_topics.map(t => clean(t, 80)).filter(Boolean).slice(0, 4)
        : mod.topics,
      summary: clean(parsed.summary, 240) || baseline.summary,
      company_name: clean(parsed.company_name, 200) || baseline.company_name,
      company_address: clean(parsed.company_address, 300) || baseline.company_address,
      company_type: clean(parsed.company_type, 120) || baseline.company_type,
      company_scale: clean(parsed.company_scale, 160) || baseline.company_scale,
      industry_name: clean(parsed.industry_name, 160) || baseline.industry_name,
      business_summary: clean(parsed.business_summary, 500) || baseline.business_summary,
      case_summary: normCases.length ? normCases : baseline.case_summary,
      awards: normAwards.length ? normAwards : baseline.awards,
      esg_highlights: normHighlights,
    };
  } catch {
    return baseline;
  }
}

function dedupeByKey(existing = [], incoming = [], keyFn) {
  const out = [];
  const seen = new Set();
  for (const item of [...existing, ...incoming]) {
    if (!item) continue;
    const key = String(keyFn(item) || "").trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function getClientProfile(clientUserId, pool = POOL) {
  const cid = Number(clientUserId);
  if (!Number.isInteger(cid) || cid < 1) throw new Error("客户编号无效");
  const [userRes, profileRes] = await Promise.all([
    pool.query("SELECT id, username, company_name, order_label FROM users WHERE id = $1", [cid]),
    pool.query("SELECT * FROM client_profiles WHERE client_user_id = $1", [cid]).catch(() => ({ rows: [] })),
  ]);
  const user = userRes.rows[0];
  if (!user) return null;
  const p = profileRes.rows[0] || {};
  return {
    client_user_id: cid,
    username: user.username,
    company_name: p.company_name || user.company_name || "",
    company_address: p.company_address || "",
    company_type: p.company_type || "",
    company_scale: p.company_scale || "",
    industry_name: p.industry_name || "",
    business_summary: p.business_summary || "",
    case_summary: Array.isArray(p.case_summary) ? p.case_summary : [],
    awards: Array.isArray(p.awards) ? p.awards : [],
    esg_highlights: Array.isArray(p.esg_highlights) ? p.esg_highlights : [],
    source_map: p.source_map && typeof p.source_map === "object" ? p.source_map : {},
    updated_at: p.updated_at || null,
  };
}

export async function upsertClientProfile(clientUserId, patch = {}, { updatedBy = null, mergeOnlyEmptyScalars = false, sourceFileName = "", pool = POOL } = {}) {
  const current = (await getClientProfile(clientUserId, pool)) || {
    client_user_id: Number(clientUserId),
    company_name: "", company_address: "", company_type: "", company_scale: "",
    industry_name: "", business_summary: "", case_summary: [], awards: [], esg_highlights: [], source_map: {},
  };
  const nextSourceMap = { ...(current.source_map || {}) };
  const pickScalar = (field, max) => {
    const incoming = patch[field] !== undefined ? clean(patch[field], max) : undefined;
    if (incoming === undefined) return current[field] || "";
    if (mergeOnlyEmptyScalars) {
      const existingVal = String(current[field] || "").trim();
      const isPlaceholderCompany = field === "company_name" && existingVal && existingVal === current.username;
      if (existingVal && !isPlaceholderCompany) return existingVal;
      if (incoming && sourceFileName) nextSourceMap[field] = sourceFileName;
      return incoming || existingVal;
    }
    if (sourceFileName && incoming) nextSourceMap[field] = sourceFileName;
    return incoming;
  };

  const next = {
    company_name: pickScalar("company_name", 200),
    company_address: pickScalar("company_address", 300),
    company_type: pickScalar("company_type", 120),
    company_scale: pickScalar("company_scale", 160),
    industry_name: pickScalar("industry_name", 160),
    business_summary: pickScalar("business_summary", 800),
    case_summary: Array.isArray(patch.case_summary)
      ? (mergeOnlyEmptyScalars
        ? dedupeByKey(current.case_summary, patch.case_summary, c => `${c.title || ""}|${(c.summary || "").slice(0, 40)}`).slice(0, 30)
        : patch.case_summary.slice(0, 30))
      : current.case_summary,
    awards: Array.isArray(patch.awards)
      ? (mergeOnlyEmptyScalars
        ? dedupeByKey(current.awards, patch.awards, a => a.name || "").slice(0, 50)
        : patch.awards.slice(0, 50))
      : current.awards,
    esg_highlights: Array.isArray(patch.esg_highlights)
      ? (mergeOnlyEmptyScalars
        ? dedupeByKey(current.esg_highlights, patch.esg_highlights, h => h).slice(0, 30)
        : patch.esg_highlights.slice(0, 30))
      : current.esg_highlights,
    source_map: nextSourceMap,
  };

  await pool.query(
    `INSERT INTO client_profiles (
       client_user_id, company_name, company_address, company_type, company_scale,
       industry_name, business_summary, case_summary, awards, esg_highlights, source_map, updated_by, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12,NOW())
     ON CONFLICT (client_user_id) DO UPDATE SET
       company_name = EXCLUDED.company_name,
       company_address = EXCLUDED.company_address,
       company_type = EXCLUDED.company_type,
       company_scale = EXCLUDED.company_scale,
       industry_name = EXCLUDED.industry_name,
       business_summary = EXCLUDED.business_summary,
       case_summary = EXCLUDED.case_summary,
       awards = EXCLUDED.awards,
       esg_highlights = EXCLUDED.esg_highlights,
       source_map = EXCLUDED.source_map,
       updated_by = COALESCE(EXCLUDED.updated_by, client_profiles.updated_by),
       updated_at = NOW()`,
    [
      Number(clientUserId),
      next.company_name,
      next.company_address,
      next.company_type,
      next.company_scale,
      next.industry_name,
      next.business_summary,
      JSON.stringify(next.case_summary),
      JSON.stringify(next.awards),
      JSON.stringify(next.esg_highlights),
      JSON.stringify(next.source_map),
      updatedBy || null,
    ],
  );
  if (next.company_name && (!current.company_name || current.company_name === current.username)) {
    await pool.query("UPDATE users SET company_name = $2 WHERE id = $1 AND (company_name = '' OR company_name = username)", [Number(clientUserId), next.company_name]).catch(() => {});
  }
  return getClientProfile(clientUserId, pool);
}

/**
 * 进程内轻量串行解析队列（默认并发=1，保障 2核2G 主机绝不卡顿 / OOM；升配后调 FILE_PARSE_CONCURRENCY 即可加速）
 */
const parseQueue = [];
const activeFileIds = new Set();
let runningWorkers = 0;

export async function parseAndEnrichClientFile(fileId, { forceOcr = false, pool = POOL, storageRoot = DEFAULT_CLIENT_FILES_DIR, generateFn = generate } = {}) {
  const fid = Number(fileId);
  const rowRes = await pool.query(
    "SELECT id, client_user_id, file_name, file_ext, file_size, storage_rel_path, uploaded_by FROM client_files WHERE id = $1",
    [fid],
  );
  const file = rowRes.rows[0];
  if (!file) throw new Error("文件不存在");

  await pool.query("UPDATE client_files SET parse_status = 'parsing', parse_error = '' WHERE id = $1", [fid]);

  const absPath = path.resolve(storageRoot, file.storage_rel_path);
  let extractedText = "";
  let parseEngine = "local_free";
  let ocrNote = "";

  try {
    if (!forceOcr) {
      const local = await extractLocalTextFromFile(absPath, file.file_ext);
      extractedText = local.text;
      parseEngine = local.engine;
      if (local.needsOcr) {
        try {
          const mineru = await extractWithMinerU(absPath, file.file_name, { fileSize: Number(file.file_size || 0) });
          if (mineru?.text && mineru.text.length > extractedText.length) {
            extractedText = mineru.text;
            parseEngine = mineru.engine;
          }
        } catch (ocrErr) {
          ocrNote = `扫描件 OCR 尝试未成功（${ocrErr.message}）`;
        }
      }
    } else {
      const mineru = await extractWithMinerU(absPath, file.file_name, { fileSize: Number(file.file_size || 0) });
      if (!mineru?.text) throw new Error("未配置 MinerU Token 且文件超过轻量接口 10MB 限制");
      extractedText = mineru.text;
      parseEngine = mineru.engine;
    }

    if (!extractedText || extractedText.length < 10) {
      const msg = ocrNote || "未从文件中提取到足够文字（可能是加密文档或纯图片扫描件；配置 MINERU_API_TOKEN 后可自动 OCR 识别）";
      await pool.query(
        "UPDATE client_files SET parse_status = 'failed', parse_engine = $2, parse_error = $3, parsed_at = NOW() WHERE id = $1",
        [fid, parseEngine, msg.slice(0, 500)],
      );
      return { ok: false, error: msg };
    }

    const extracted = await extractDossierWithAi(extractedText, file.file_name, { generateFn });
    await pool.query(
      `UPDATE client_files
          SET esg_module = $2,
              esg_module_label = $3,
              matched_topics = $4::jsonb,
              parse_status = 'parsed',
              parse_engine = $5,
              extracted_text = $6,
              extracted_chars = $7,
              ai_summary = $8,
              extracted_fields = $9::jsonb,
              parse_error = '',
              parsed_at = NOW()
        WHERE id = $1`,
      [
        fid,
        extracted.esg_module,
        extracted.esg_module_label,
        JSON.stringify(extracted.matched_topics || []),
        parseEngine,
        extractedText,
        extractedText.length,
        extracted.summary || "",
        JSON.stringify({
          company_name: extracted.company_name,
          company_address: extracted.company_address,
          company_type: extracted.company_type,
          company_scale: extracted.company_scale,
          industry_name: extracted.industry_name,
          case_count: (extracted.case_summary || []).length,
          award_count: (extracted.awards || []).length,
        }),
      ],
    );

    await upsertClientProfile(file.client_user_id, extracted, {
      updatedBy: file.uploaded_by,
      mergeOnlyEmptyScalars: true,
      sourceFileName: file.file_name,
      pool,
    });

    return { ok: true, fileId: fid, parseEngine, extractedChars: extractedText.length, extracted };
  } catch (error) {
    await pool.query(
      "UPDATE client_files SET parse_status = 'failed', parse_error = $2, parsed_at = NOW() WHERE id = $1",
      [fid, String(error?.message || "文档解析失败").slice(0, 500)],
    ).catch(() => {});
    return { ok: false, error: error?.message || "文档解析失败" };
  }
}

function pumpParseQueue() {
  while (runningWorkers < PARSE_CONCURRENCY && parseQueue.length > 0) {
    const job = parseQueue.shift();
    if (!job) break;
    runningWorkers += 1;
    parseAndEnrichClientFile(job.fileId, job.options)
      .catch(err => console.warn(`[CLIENT_FILE_PARSE] file=${job.fileId} error=${err?.message}`))
      .finally(() => {
        activeFileIds.delete(job.fileId);
        runningWorkers -= 1;
        setImmediate(pumpParseQueue);
      });
  }
}

export function enqueueClientFileParsing(fileId, options = {}) {
  const fid = Number(fileId);
  if (!Number.isInteger(fid) || fid < 1 || activeFileIds.has(fid)) return false;
  activeFileIds.add(fid);
  parseQueue.push({ fileId: fid, options });
  setImmediate(pumpParseQueue);
  return true;
}

export async function getClientDossier(clientUserId, pool = POOL) {
  const [profile, files] = await Promise.all([
    getClientProfile(clientUserId, pool),
    listClientFiles(clientUserId, pool),
  ]);
  return { profile, files, modules: ESG_DOCUMENT_MODULES };
}

/**
 * 供 ESG 填报工作台直连调用客户资料库：
 * 将 client_profiles（企业全息档案）+ client_files（已解析企业文档）转为权威本企业来源，
 * 避免用户在「企业资料分析」重复上传，同时自动补全报告主体与行业。
 */
export function buildProfileSummaryText(profile) {
  if (!profile) return "";
  const lines = [];
  if (profile.company_name) lines.push(`企业名称：${profile.company_name}`);
  if (profile.company_address) lines.push(`企业地址：${profile.company_address}`);
  if (profile.company_type) lines.push(`企业类型：${profile.company_type}`);
  if (profile.company_scale) lines.push(`企业规模：${profile.company_scale}`);
  if (profile.industry_name) lines.push(`所属行业：${profile.industry_name}`);
  if (profile.business_summary) lines.push(`主营业务：${profile.business_summary}`);
  if (Array.isArray(profile.case_summary) && profile.case_summary.length) {
    lines.push("代表案例简介：");
    for (const c of profile.case_summary.slice(0, 12)) {
      lines.push(`- ${c.title || "实践案例"}${c.module ? `（${c.module}）` : ""}：${c.summary || ""}`);
    }
  }
  if (Array.isArray(profile.awards) && profile.awards.length) {
    lines.push("获得奖项与荣誉资质：");
    for (const a of profile.awards.slice(0, 20)) {
      lines.push(`- ${a.year ? `${a.year}年 ` : ""}${a.name}${a.issuer ? `（颁发机构：${a.issuer}）` : ""}`);
    }
  }
  if (Array.isArray(profile.esg_highlights) && profile.esg_highlights.length) {
    lines.push("其他关键 ESG 事实：");
    for (const h of profile.esg_highlights.slice(0, 12)) lines.push(`- ${h}`);
  }
  return lines.join("\n").trim();
}

export async function loadClientVaultSourcesForFiling(clientUserId, pool = POOL) {
  const cid = Number(clientUserId);
  if (!Number.isInteger(cid) || cid < 1) return { profile: null, sources: [] };
  const [profile, parsedFilesRes] = await Promise.all([
    getClientProfile(cid, pool).catch(() => null),
    pool.query(
      `SELECT id, file_name, file_ext, sha256, esg_module, esg_module_label, extracted_text, extracted_chars, ai_summary, created_at
         FROM client_files
        WHERE client_user_id = $1 AND parse_status = 'parsed' AND length(trim(extracted_text)) > 0
        ORDER BY created_at DESC
        LIMIT 12`,
      [cid],
    ).catch(() => ({ rows: [] })),
  ]);

  const sources = [];
  const profileText = buildProfileSummaryText(profile);
  if (profileText.length >= 10) {
    sources.push({
      id: `client-profile-${cid}`,
      file_name: `【客户资料库】${profile?.company_name || "企业"}全息档案`,
      file_type: "profile",
      extracted_text: profileText,
      analysis: profileText,
      analysis_status: "completed",
      analysis_error: "",
      extracted_chars: profileText.length,
      source_sha256: "",
      source_role: "enterprise_profile",
      is_current: true,
      identity_status: "confirmed",
      from_client_vault: true,
      esg_module_label: "企业全息档案",
      created_at: profile?.updated_at || new Date().toISOString(),
    });
  }
  for (const f of parsedFilesRes.rows || []) {
    sources.push({
      id: `client-file-${f.id}`,
      file_name: `【资料库·${f.esg_module_label || "企业资料"}】${f.file_name}`,
      file_type: String(f.file_ext || "").replace(/^\./u, ""),
      extracted_text: f.extracted_text || "",
      analysis: f.ai_summary || "",
      analysis_status: "completed",
      analysis_error: "",
      extracted_chars: Number(f.extracted_chars || (f.extracted_text || "").length),
      source_sha256: f.sha256 || "",
      source_role: "enterprise_profile",
      is_current: true,
      identity_status: "confirmed",
      from_client_vault: true,
      esg_module: f.esg_module,
      esg_module_label: f.esg_module_label,
      created_at: f.created_at,
    });
  }
  return { profile, sources };
}
