#!/usr/bin/env python3
"""Build a deterministic standard-clause JSONL seed from the screened ESG corpus.

Only official Chinese regulatory/exchange texts are copied as clauses. TCFD is
represented by short Chinese framework summaries so the runtime can retrieve
the method without redistributing the source report. Metadata-only or
license-review sources are deliberately excluded.
"""

from __future__ import annotations

import argparse
import json
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree

from pypdf import PdfReader


ARTICLE_RE = re.compile(r"(?m)^[ \t\u3000]*第\s*([一二三四五六七八九十百千万零〇两](?:\s*[一二三四五六七八九十百千万零〇两])*)\s*条(?=\s)")
HEADING_RE = re.compile(r"第\s*[一二三四五六七八九十百千万零〇两]+\s*[章节]\s*[^\n]{0,50}")
PAGE_MARK_RE = re.compile(r"(?:^|\n)\s*[—-]\s*\d+\s*[—-]\s*(?=\n|$)")

SOURCE_SPECS = (
    {
        "standard_id": "china_mof_basic_standard_trial_2024",
        "source_record_id": "china_mof_basic_trial",
        "relative_path": "02_中国法规与交易所/China_MOF_Sustainability_Disclosure_Basic_Standard_Trial.pdf",
        "version_label": "财会〔2024〕17号",
        "effective_date": None,
        "legal_force": "voluntary_until_scope_defined",
        "applicability_status": "voluntary_until_scope_defined",
        "listing_board": None,
    },
    {
        "standard_id": "china_mof_climate_standard_no1_trial_2025",
        "source_record_id": "china_mof_climate_standard_no1_final",
        "relative_path": "02_中国法规与交易所/China_MOF_Climate_Standard_No1_Final_Official_Gazette.pdf",
        "version_label": "财会〔2025〕34号",
        "effective_date": None,
        "legal_force": "voluntary_until_scope_defined",
        "applicability_status": "voluntary_until_scope_defined",
        "listing_board": None,
    },
    {
        "standard_id": "csrc_governance_code_2025",
        "source_record_id": "china_csrc_governance_2025",
        "relative_path": "02_中国法规与交易所/China_CSRC_Listed_Company_Governance_Code_2025.pdf",
        "version_label": "证监会公告〔2025〕18号",
        "effective_date": "2026-01-01",
        "legal_force": "listed_company_rule",
        "applicability_status": "listed_company_rule",
        "listing_board": "listed_company",
    },
    {
        "standard_id": "sse_guideline_14",
        "source_record_id": "china_sse_guideline_14_full",
        "relative_path": "02_中国法规与交易所/China_SSE_Guideline_14_Full_Current.docx",
        "version_label": "上证发〔2024〕33号",
        "effective_date": "2024-05-01",
        "legal_force": "exchange_self_regulatory_rule",
        "applicability_status": "conditional_mandatory_or_voluntary",
        "listing_board": "SSE",
    },
    {
        "standard_id": "szse_guideline_17",
        "source_record_id": "china_szse_guideline_17_full",
        "relative_path": "02_中国法规与交易所/China_SZSE_Guideline_17_Full_2024.docx",
        "version_label": "深证上〔2024〕284号",
        "effective_date": "2024-05-01",
        "legal_force": "exchange_self_regulatory_rule",
        "applicability_status": "conditional_mandatory_or_voluntary",
        "listing_board": "SZSE",
    },
    {
        "standard_id": "bse_guideline_11",
        "source_record_id": "china_bse_guideline_11_full_2025",
        "relative_path": "02_中国法规与交易所/China_BSE_Guideline_11_Full_2025.pdf",
        "version_label": "2025-04-25第一次修订",
        "effective_date": "2025-04-25",
        "legal_force": "exchange_self_regulatory_rule",
        "applicability_status": "voluntary_disclosure_for_bse_listed_companies",
        "listing_board": "BSE",
    },
)

TCFD_SUMMARIES = (
    ("governance-a", "治理：董事会监督", "说明董事会如何监督气候相关风险和机遇，包括审议频率、信息来源以及监督结果如何进入战略、预算和重大决策。"),
    ("governance-b", "治理：管理层职责", "说明管理层评估和管理气候相关风险与机遇的职责分工、汇报路径、监测程序以及与现有管理流程的衔接。"),
    ("strategy-a", "战略：风险与机遇", "识别可能在短期、中期和长期影响业务、战略及财务规划的气候相关风险和机遇，并说明各时间范围的界定。"),
    ("strategy-b", "战略：经营和财务影响", "说明气候相关风险与机遇对业务模式、供应链、战略选择、财务规划和资源配置已经产生或预计产生的影响。"),
    ("strategy-c", "战略：情景与韧性", "结合包括较严格升温控制路径在内的气候情景，说明战略韧性、关键假设、分析边界及由此形成的应对安排。"),
    ("risk-a", "风险管理：识别与评估", "说明识别和评估气候相关风险的流程，包括风险分类、时间尺度、发生可能性、影响程度和重要性判断方法。"),
    ("risk-b", "风险管理：应对流程", "说明管理气候相关风险的流程，包括规避、缓释、转移、接受等措施以及责任部门、资源和跟踪机制。"),
    ("risk-c", "风险管理：整体整合", "说明气候相关风险识别、评估和应对流程如何纳入企业整体风险管理体系，并与其他风险统一排序和报告。"),
    ("metrics-a", "指标与目标：管理指标", "披露用于评估气候相关风险和机遇、并与战略及风险管理相衔接的关键指标，说明口径、边界、期间和变化原因。"),
    ("metrics-b", "指标与目标：温室气体排放", "披露适用的范围一、范围二以及重要的范围三温室气体排放，并说明核算方法、组织边界、基准年和数据质量。"),
    ("metrics-c", "指标与目标：目标和进展", "披露管理气候相关风险与机遇所采用的目标，包括目标期、基准期、覆盖范围、量化指标和报告期进展。"),
)


def chinese_number(value: str) -> int:
    value = re.sub(r"\s+", "", value)
    digits = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
    units = {"十": 10, "百": 100, "千": 1000, "万": 10000}
    total = 0
    section = 0
    number = 0
    for char in value:
        if char in digits:
            number = digits[char]
        elif char in units:
            unit = units[char]
            if unit == 10000:
                section = (section + number) * unit
                total += section
                section = 0
            else:
                section += (number or 1) * unit
            number = 0
    return total + section + number


def clean_text(value: str) -> str:
    value = PAGE_MARK_RE.sub("\n", value.replace("\r", "\n"))
    value = re.sub(r"[ \t\u3000]+", " ", value)
    value = re.sub(r"(?<=[\u4e00-\u9fff，。；：、（）《》]) (?=[\u4e00-\u9fff，。；：、（）《》])", "", value)
    value = re.sub(r"\n{3,}", "\n\n", value)
    value = re.sub(r"(?<=[\u4e00-\u9fff，。；：、（）《》])\n(?=[\u4e00-\u9fff，。；：、（）《》])", "", value)
    return value.strip()


def clean_source_text(value: str) -> str:
    value = PAGE_MARK_RE.sub("\n", value.replace("\r", "\n"))
    value = re.sub(r"[ \t\u3000]+", " ", value)
    value = re.sub(r"\n{3,}", "\n\n", value)
    return value.strip()


def pdf_segments(path: Path) -> list[tuple[str, str]]:
    reader = PdfReader(str(path))
    return [(f"PDF第{index}页", page.extract_text() or "") for index, page in enumerate(reader.pages, 1)]


def docx_segments(path: Path) -> list[tuple[str, str]]:
    with zipfile.ZipFile(path) as archive:
        xml = archive.read("word/document.xml")
    root = ElementTree.fromstring(xml)
    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    paragraphs: list[tuple[str, str]] = []
    for index, paragraph in enumerate(root.iter(f"{namespace}p"), 1):
        value = "".join(node.text or "" for node in paragraph.iter(f"{namespace}t")).strip()
        if value:
            paragraphs.append((f"DOCX段落{index}", value))
    return paragraphs


def infer_required_fields(clause_text: str) -> list[str]:
    rules = (
        (r"董事会|管理层|治理|监督", "治理责任与监督"),
        (r"战略|规划|商业模式", "战略影响与应对"),
        (r"风险|机遇|识别|评估", "风险和机遇管理流程"),
        (r"指标|目标|进展", "指标、目标与进展"),
        (r"温室气体|排放|能源|水资源|废弃物", "口径、边界、期间、单位与数值"),
        (r"员工|供应商|客户|利益相关方", "覆盖对象与实施结果"),
        (r"披露|报告", "披露范围与报告期"),
    )
    return [label for pattern, label in rules if re.search(pattern, clause_text)]


def infer_metric_schema(clause_text: str) -> dict:
    quantitative = bool(re.search(r"数量|比例|比率|金额|排放|能耗|用水|目标|指标|百分|吨|千瓦时", clause_text))
    return {
        "quantitative_candidate": quantitative,
        "required_dimensions": ["value", "unit", "period", "boundary", "source"] if quantitative else [],
    }


def article_records(root: Path, spec: dict) -> list[dict]:
    source_path = root / spec["relative_path"]
    if not source_path.exists():
        raise FileNotFoundError(f"missing standard source: {source_path}")
    segments = pdf_segments(source_path) if source_path.suffix.lower() == ".pdf" else docx_segments(source_path)
    text_parts: list[str] = []
    locators: list[tuple[int, int, str]] = []
    cursor = 0
    for locator, raw in segments:
        value = clean_source_text(raw)
        if not value:
            continue
        text_parts.append(value)
        start = cursor
        cursor += len(value)
        locators.append((start, cursor, locator))
        cursor += 2
    corpus = "\n\n".join(text_parts)
    matches = list(ARTICLE_RE.finditer(corpus))
    records: list[dict] = []
    seen: set[int] = set()
    for index, match in enumerate(matches):
        article_no = chinese_number(match.group(1))
        if article_no in seen:
            continue
        seen.add(article_no)
        end = matches[index + 1].start() if index + 1 < len(matches) else len(corpus)
        clause_text = clean_text(corpus[match.start():end])
        prior = corpus[max(0, match.start() - 160):match.start()]
        headings = HEADING_RE.findall(prior)
        heading = clean_text(headings[-1]) if headings else ""
        locator = next((value for start, stop, value in locators if start <= match.start() <= stop), locators[-1][2] if locators else "")
        required_fields = infer_required_fields(clause_text)
        records.append({
            "standard_id": spec["standard_id"],
            "clause_id": f"article-{article_no}",
            "title": f"第{article_no}条" + (f"｜{heading}" if heading else ""),
            "clause_text": clause_text,
            "legal_force": spec["legal_force"],
            "applicability": {
                "status": spec["applicability_status"],
                "listing_board": spec["listing_board"],
                "source_file": spec["relative_path"],
                "source_locator": locator,
                "extraction_method": "pypdf" if source_path.suffix.lower() == ".pdf" else "docx_xml",
                "review_status": "machine_extracted_source_structure_checked",
            },
            "required_fields": required_fields,
            "metric_schema": infer_metric_schema(clause_text),
            "report_structure": {"core_element_candidates": required_fields},
            "missing_policy": {"enterprise_data_required": "skip_quantitative_claim_when_absent"},
            "evidence_requirement": {"source_locator_required": True, "enterprise_claim_requires_enterprise_evidence": True},
            "source_record_id": spec["source_record_id"],
            "version_label": spec["version_label"],
            "effective_date": spec["effective_date"],
            "expiry_date": None,
            "is_current": True,
        })
    return records


def tcfd_records() -> list[dict]:
    return [{
        "standard_id": "tcfd_2017_recommendations",
        "clause_id": clause_id,
        "title": title,
        "clause_text": summary,
        "legal_force": "historical_framework_summary",
        "applicability": {
            "status": "historical_transition_framework",
            "source_record_id": "tcfd_final_2017",
            "source_file": "04_气候碳与转型/TCFD_Final_Recommendations_2017.pdf",
            "source_locator": clause_id,
            "extraction_method": "curated_chinese_paraphrase",
            "review_status": "framework_summary_not_source_quote",
        },
        "required_fields": infer_required_fields(summary),
        "metric_schema": infer_metric_schema(summary),
        "report_structure": {"tcfd_pillar": clause_id.split("-")[0]},
        "missing_policy": {"enterprise_data_required": "do_not_invent"},
        "evidence_requirement": {"enterprise_claim_requires_enterprise_evidence": True},
        "source_record_id": None,
        "version_label": "2017-final-recommendations-summary-v1",
        "effective_date": None,
        "expiry_date": None,
        "is_current": True,
    } for clause_id, title, summary in TCFD_SUMMARIES]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()

    records: list[dict] = []
    for spec in SOURCE_SPECS:
        records.extend(article_records(args.source_root, spec))
    records.extend(tcfd_records())
    records.sort(key=lambda row: (row["standard_id"], row["clause_id"]))

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8", newline="\n") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")

    counts: dict[str, int] = {}
    for record in records:
        counts[record["standard_id"]] = counts.get(record["standard_id"], 0) + 1
    print(json.dumps({"output": str(args.output), "total": len(records), "counts": counts}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
