# Task 2：非 MinerU 的轻量页级 PDF 文本提取。
# 依赖 PyMuPDF(fitz)，不读取任何 MinerU 产物。
#
# 用法：
#   python extract-pdf-pages.py --per-industry 3              # 抽样验证
#   python extract-pdf-pages.py --all                          # 全量 100 份
#
# 输出页级 JSONL：report_source_id / industry / page_no / char_count /
#                 is_image_page / native_pdf_required / text
# 图片型页面（无文本层但有图像）标记 native_pdf_required=true，
# 交由商业模型原生 PDF/视觉接口处理，不回退到 MinerU。

import argparse
import hashlib
import json
import sys
import time
from collections import defaultdict
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

try:
    import fitz  # type: ignore
except ModuleNotFoundError:  # pragma: no cover - depends on local runtime
    fitz = None

try:
    from pypdf import PdfReader
except ModuleNotFoundError:  # pragma: no cover - depends on local runtime
    PdfReader = None

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_REGISTRY = REPO_ROOT / "tasks/mainline-20260831/data/report-source-registry.jsonl"
DEFAULT_SOURCE = (
    REPO_ROOT
    / "ESG_DeepResearch_Package_2026-08-29/ESG报告采集器/ESG报告采集器/esg_report_crawler/data-100-20260830-v2"
)
DEFAULT_OUT = REPO_ROOT / "tasks/mainline-20260831/data/pdf-page-index.jsonl"

# 文本层少于该字符数且页面存在图像时，判定为图片型页面。
IMAGE_PAGE_TEXT_THRESHOLD = 20


def load_registry(path):
    rows = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def pick_samples(rows, per_industry):
    by_industry = defaultdict(list)
    for row in rows:
        by_industry[row["industry"]].append(row)
    picked = []
    for industry in sorted(by_industry):
        picked.extend(by_industry[industry][:per_industry])
    return picked


def _image_count_pypdf(page):
    """Count page image XObjects without OCR or a MinerU dependency."""

    try:
        return len(page.images)
    except Exception:
        pass
    try:
        resources = page.get("/Resources")
        if resources is None:
            return 0
        xobjects = resources.get("/XObject")
        if xobjects is None:
            return 0
        count = 0
        for reference in xobjects.values():
            xobject = reference.get_object()
            if xobject.get("/Subtype") == "/Image":
                count += 1
        return count
    except Exception:
        return 0


def _extract_pages_fitz(pdf_path, report_source_id, industry, company_name):
    records = []
    with fitz.open(pdf_path) as doc:
        meta = doc.metadata or {}
        total_pages = doc.page_count
        for index in range(total_pages):
            page = doc.load_page(index)
            text = page.get_text("text") or ""
            stripped = text.strip()
            image_count = len(page.get_images(full=False))
            is_image_page = len(stripped) < IMAGE_PAGE_TEXT_THRESHOLD and image_count > 0
            records.append({
                "report_source_id": report_source_id,
                "company_name": company_name,
                "industry": industry,
                "page_no": index + 1,
                "total_pages": total_pages,
                "char_count": len(stripped),
                "image_count": image_count,
                "is_image_page": is_image_page,
                "native_pdf_required": is_image_page,
                "pdf_title": (meta.get("title") or "").strip()[:200],
                "text": stripped,
            })
    return records


def _extract_pages_pypdf(pdf_path, report_source_id, industry, company_name):
    if PdfReader is None:
        raise RuntimeError("no lightweight PDF reader installed (fitz or pypdf required)")
    reader = PdfReader(str(pdf_path))
    if reader.is_encrypted:
        raise RuntimeError("encrypted PDF cannot be read without credentials")
    metadata = reader.metadata or {}
    title = str(metadata.get("/Title") or metadata.get("title") or "").strip()[:200]
    total_pages = len(reader.pages)
    records = []
    for index, page in enumerate(reader.pages):
        text = page.extract_text() or ""
        stripped = text.strip()
        image_count = _image_count_pypdf(page)
        is_image_page = len(stripped) < IMAGE_PAGE_TEXT_THRESHOLD and image_count > 0
        records.append({
            "report_source_id": report_source_id,
            "company_name": company_name,
            "industry": industry,
            "page_no": index + 1,
            "total_pages": total_pages,
            "char_count": len(stripped),
            "image_count": image_count,
            "is_image_page": is_image_page,
            "native_pdf_required": is_image_page,
            "pdf_title": title,
            "text": stripped,
        })
    return records


def extract_pages(pdf_path, report_source_id, industry, company_name):
    """Extract one record per page, preferring PyMuPDF then falling back to pypdf."""

    if fitz is not None:
        return _extract_pages_fitz(pdf_path, report_source_id, industry, company_name)
    return _extract_pages_pypdf(pdf_path, report_source_id, industry, company_name)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--registry", default=str(DEFAULT_REGISTRY))
    parser.add_argument("--source-dir", default=str(DEFAULT_SOURCE))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--per-industry", type=int, default=0, help="每个行业抽样份数，0 表示不抽样")
    parser.add_argument("--all", action="store_true", help="处理全部 100 份")
    args = parser.parse_args()

    registry = load_registry(args.registry)
    source_dir = Path(args.source_dir)

    if args.all:
        targets = registry
    elif args.per_industry > 0:
        targets = pick_samples(registry, args.per_industry)
    else:
        targets = registry[:5]

    print(f"[PDF] 注册表 {len(registry)} 条，本次处理 {len(targets)} 份")
    print(f"[PDF] 输出：{args.out}")

    started = time.time()
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    stats = defaultdict(lambda: {"files": 0, "pages": 0, "image_pages": 0, "chars": 0, "failed": 0})
    failures = []

    with open(out_path, "w", encoding="utf-8") as handle:
        for row in targets:
            pdf_path = source_dir / row["relative_path"]
            industry = row["industry"]
            if not pdf_path.exists():
                failures.append(f"文件缺失：{row['relative_path']}")
                stats[industry]["failed"] += 1
                continue
            try:
                records = extract_pages(
                    str(pdf_path), row["report_source_id"], industry, row["company_name"]
                )
            except Exception as error:
                failures.append(f"解析失败：{row['company_name']} {type(error).__name__}: {error}")
                stats[industry]["failed"] += 1
                continue

            for record in records:
                handle.write(json.dumps(record, ensure_ascii=False) + "\n")

            stats[industry]["files"] += 1
            stats[industry]["pages"] += len(records)
            stats[industry]["image_pages"] += sum(1 for r in records if r["is_image_page"])
            stats[industry]["chars"] += sum(r["char_count"] for r in records)
            print(
                f"[PDF] {row['company_name']}（{industry}）"
                f" {len(records)} 页，图片型 {sum(1 for r in records if r['is_image_page'])} 页"
            )

    elapsed = time.time() - started
    print("\n================ 提取统计 ================")
    total_files = total_pages = total_image = total_chars = total_failed = 0
    for industry in sorted(stats):
        item = stats[industry]
        ratio = (item["image_pages"] / item["pages"] * 100) if item["pages"] else 0
        print(
            f"{industry:<8} 文件 {item['files']:>3}  页数 {item['pages']:>5}  "
            f"图片型 {item['image_pages']:>5}（{ratio:5.1f}%）  字符 {item['chars']:>10}"
        )
        total_files += item["files"]
        total_pages += item["pages"]
        total_image += item["image_pages"]
        total_chars += item["chars"]
        total_failed += item["failed"]
    overall = (total_image / total_pages * 100) if total_pages else 0
    print(f"\n合计：{total_files} 份 / {total_pages} 页 / 图片型 {total_image} 页（{overall:.1f}%）")
    print(f"字符总量：{total_chars:,}")
    print(f"耗时：{elapsed:.1f} 秒")

    if failures:
        print(f"\n失败 {len(failures)} 项：")
        for item in failures[:20]:
            print(f"  - {item}")

    print(f"\n[PDF] 已写出：{out_path}")


if __name__ == "__main__":
    main()
