import { sanitizeIndustryReferenceContext } from "../../service/fast-generation-policy.mjs";

const text = (v, max = 4000) => String(v ?? "").trim().slice(0, max);

function tokenizeQuery(query) {
  const cleaned = text(query, 400).replace(/[【】（）()、，。；：:／/\-—_]/gu, " ");
  const words = cleaned.split(/\s+/u).map(w => w.trim()).filter(w => w.length >= 2);
  const bigrams = new Set(words);
  for (const word of words) {
    if (word.length > 3) {
      for (let i = 0; i <= word.length - 2 && bigrams.size < 40; i += 1) {
        bigrams.add(word.slice(i, i + 2));
      }
    }
  }
  return [...bigrams];
}

function scoreText(haystack, tokens) {
  const source = text(haystack, 12000).toLowerCase();
  if (!source) return 0;
  if (!tokens.length) return 1;
  let score = 0;
  for (const token of tokens) {
    if (source.includes(token.toLowerCase())) score += token.length >= 3 ? 3 : 2;
  }
  if (/\d+(?:\.\d+)?\s*(?:%|％|吨|千瓦时|兆瓦时|立方米|万元|人|小时|tco2e)/iu.test(source)) score += 1;
  return score;
}

export function createRetrievalTools({
  evidenceSpans = [],
  reportSources = [],
  standardClauses = [],
  companyFacts = [],
  tableRows = [],
  industryPatterns = [],
  serviceIndustry = false,
} = {}) {
  const normalizedSpans = [
    ...(Array.isArray(evidenceSpans) ? evidenceSpans : []).map(span => ({
      evidenceSpanId: span.id ?? null,
      sourceType: "evidence_span",
      fileName: text(span.file_name || span.record_id || "企业证据片段", 200),
      pageNumber: span.page_number ?? null,
      sectionHeading: text(span.section_heading, 200),
      excerpt: text(span.excerpt, 1800),
      sourceLocator: text(span.source_locator || (span.page_number ? `第${span.page_number}页` : ""), 300),
    })),
    ...(Array.isArray(reportSources) ? reportSources : []).flatMap(source => {
      const raw = text(source.extracted_text || source.analysis, 40000);
      if (!raw) return [];
      const lines = raw.split(/\n+/u).map(l => l.trim()).filter(Boolean);
      const chunks = [];
      for (let i = 0; i < lines.length; i += 6) {
        const chunkText = lines.slice(i, i + 6).join("\n");
        chunks.push({
          evidenceSpanId: null,
          sourceType: "report_source",
          reportSourceId: source.id || "",
          fileName: text(source.file_name, 200),
          pageNumber: null,
          sectionHeading: `片段 ${Math.floor(i / 6) + 1}`,
          excerpt: text(chunkText, 1200),
          sourceLocator: `${text(source.file_name, 120)}#chunk-${Math.floor(i / 6) + 1}`,
        });
      }
      return chunks;
    }),
  ];

  return [
    {
      name: "search_evidence_spans",
      description: "按关键词或指标名称检索本企业已上传资料与证据片段，返回带来源定位的原文摘录。",
      tier: "read",
      trustLevel: "untrusted_data",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", maxLength: 300, description: "检索关键词或指标名称，如“范围一排放”“员工培训时长”" },
          topK: { type: "integer", minimum: 1, maximum: 10, description: "最多返回条数，默认 5" },
        },
      },
      async handler({ query, topK = 5 }) {
        const tokens = tokenizeQuery(query);
        const ranked = normalizedSpans
          .map(span => ({
            ...span,
            relevanceScore: scoreText(`${span.fileName} ${span.sectionHeading} ${span.excerpt}`, tokens),
          }))
          .filter(row => row.relevanceScore > 0)
          .sort((a, b) => b.relevanceScore - a.relevanceScore)
          .slice(0, topK);
        return {
          query,
          totalCandidates: normalizedSpans.length,
          hits: ranked,
        };
      },
    },
    {
      name: "get_standard_clauses",
      description: "检索适用于当前披露项的权威 ESG 标准条款原文与披露要求。",
      tier: "read",
      trustLevel: "trusted_standard",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          standardId: { type: "string", maxLength: 120, description: "可选，按标准标识过滤" },
          query: { type: "string", maxLength: 300, description: "可选，按条款关键词过滤" },
          limit: { type: "integer", minimum: 1, maximum: 6, description: "最多返回条数，默认 4" },
        },
      },
      async handler({ standardId = "", query = "", limit = 4 } = {}) {
        const tokens = tokenizeQuery(query);
        const filtered = (Array.isArray(standardClauses) ? standardClauses : [])
          .filter(row => !standardId || String(row.standard_id || "").toLowerCase().includes(standardId.toLowerCase()))
          .map(row => ({
            standardId: text(row.standard_id, 120),
            clauseId: text(row.clause_id, 120),
            title: text(row.title, 240),
            clauseText: text(row.clause_text, 1600),
            legalForce: text(row.legal_force, 64),
            score: tokens.length ? scoreText(`${row.title} ${row.clause_text}`, tokens) : 1,
          }))
          .filter(row => row.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);
        return { clauses: filtered };
      },
    },
    {
      name: "get_company_facts",
      description: "查询本企业已结构化录入的 ESG 事实库（company_facts）与当前披露项数据表。",
      tier: "read",
      trustLevel: "untrusted_data",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          metricQuery: { type: "string", maxLength: 200, description: "可选，按指标名或指标码过滤" },
        },
      },
      async handler({ metricQuery = "" } = {}) {
        const tokens = tokenizeQuery(metricQuery);
        const facts = (Array.isArray(companyFacts) ? companyFacts : [])
          .filter(row => !tokens.length || scoreText(`${row.metric_code || ""} ${row.metric_name || ""} ${row.value_text || ""}`, tokens) > 0)
          .slice(0, 20)
          .map(row => ({
            id: row.id ?? null,
            metricCode: text(row.metric_code, 120),
            metricName: text(row.metric_name, 200),
            value: row.value_numeric ?? row.value_text ?? "",
            unit: text(row.unit, 60),
            period: [row.period_start, row.period_end].filter(Boolean).join("~") || text(row.period, 80),
            boundary: text(row.boundary, 200),
            approvalStatus: text(row.approval_status || "pending", 32),
            evidenceStatus: text(row.evidence_status || "to_be_collected", 32),
          }));
        const tables = (Array.isArray(tableRows) ? tableRows : [])
          .filter(row => !tokens.length || scoreText(`${row.metric || ""} ${row.value || ""} ${row.unit || ""}`, tokens) > 0)
          .slice(0, 30);
        return { facts, tableRows: tables };
      },
    },
    {
      name: "get_industry_patterns",
      description: "获取经过行业净化与授权过滤的写作结构参考（仅借鉴段落结构与术语，严禁复制他企数值或名称）。",
      tier: "read",
      trustLevel: "untrusted_data",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", maxLength: 200, description: "可选，按主题过滤" },
          limit: { type: "integer", minimum: 1, maximum: 5, description: "最多返回条数，默认 3" },
        },
      },
      async handler({ query = "", limit = 3 } = {}) {
        const tokens = tokenizeQuery(query);
        const rows = (Array.isArray(industryPatterns) ? industryPatterns : [])
          .map(row => {
            const rawPattern = text(row.expression_pattern || row.text || "", 1500);
            const sanitized = sanitizeIndustryReferenceContext(rawPattern, { serviceIndustry, limit: 1500 });
            return {
              industryCode: text(row.industry_code, 80),
              industryName: text(row.industry_name, 120),
              expressionPattern: sanitized,
              preferredKpis: Array.isArray(row.preferred_kpis) ? row.preferred_kpis.slice(0, 8) : [],
              score: tokens.length ? scoreText(`${row.industry_name || ""} ${sanitized}`, tokens) : 1,
            };
          })
          .filter(row => row.score > 0 && row.expressionPattern)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);
        return { patterns: rows };
      },
    },
  ];
}
