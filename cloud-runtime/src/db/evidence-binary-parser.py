#!/usr/bin/env python3
"""Local-only binary evidence extractor.

Reads base64 bytes from stdin and writes one JSON result to stdout.  It is
deliberately a parser, not a database client: every unit carries a stable
source coordinate and callers must decide whether to persist it.

The parser never invents page numbers.  DOCX has no reliable pagination in
the OOXML package and therefore emits paragraph/table coordinates only.
XLSX formulas are preserved as formula text because this parser does not
recalculate workbooks.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import io
import json
import sys
from typing import Any


MAX_BYTES = 50 * 1024 * 1024
MAX_UNITS = 100_000
MAX_CELLS_PER_ROW = 512
MAX_ROWS_PER_SHEET = 100_000


def result(units: list[dict[str, Any]], warnings: list[str], error: str | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"ok": error is None, "units": units, "warnings": warnings}
    if error:
        body["error"] = error
    return body


def emit(body: dict[str, Any]) -> None:
    # Write bytes explicitly: on Windows a pipe can otherwise inherit the
    # console code page and Node would decode Chinese coordinates as U+FFFD.
    sys.stdout.buffer.write(json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def nonempty_lines(text: str) -> list[str]:
    # PDF extractors often use one line per visual line; blank lines are a
    # useful conservative paragraph boundary, while joining wrapped lines
    # retains the page-level provenance.
    paragraphs: list[str] = []
    current: list[str] = []
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = " ".join(line.split())
        if line:
            current.append(line)
        elif current:
            paragraphs.append(" ".join(current))
            current = []
    if current:
        paragraphs.append(" ".join(current))
    return paragraphs


def parse_pdf(data: bytes) -> tuple[list[dict[str, Any]], list[str]]:
    try:
        from pypdf import PdfReader  # type: ignore
    except Exception as exc:
        return [], [f"pdf_dependency_unavailable:{exc.__class__.__name__}"]

    warnings: list[str] = []
    units: list[dict[str, Any]] = []
    try:
        reader = PdfReader(io.BytesIO(data), strict=False)
    except Exception as exc:
        return [], [f"pdf_open_failed:{exc.__class__.__name__}"]
    if getattr(reader, "is_encrypted", False):
        return [], ["pdf_encrypted_skipped"]
    for page_index, page in enumerate(reader.pages, start=1):
        try:
            text = page.extract_text() or ""
        except Exception as exc:
            warnings.append(f"pdf_page_{page_index}_extract_failed:{exc.__class__.__name__}")
            continue
        paragraphs = nonempty_lines(text)
        if not paragraphs:
            warnings.append(f"pdf_page_{page_index}_no_extractable_text")
            continue
        for paragraph_index, paragraph in enumerate(paragraphs, start=1):
            if len(units) >= MAX_UNITS:
                warnings.append("unit_limit_reached")
                return units, warnings
            units.append(
                {
                    "text": paragraph,
                    "page_number": page_index,
                    "locator": {
                        "source_coordinate": "pdf_page",
                        "page_number": page_index,
                        "paragraph_index": paragraph_index,
                    },
                }
            )
    if not units:
        warnings.append("no_extractable_text")
    return units, warnings


def cell_text(cell: Any) -> str:
    value = cell.text if hasattr(cell, "text") else ""
    return " ".join(str(value or "").split())


def parse_docx(data: bytes) -> tuple[list[dict[str, Any]], list[str]]:
    try:
        from docx import Document  # type: ignore
    except Exception as exc:
        return [], [f"docx_dependency_unavailable:{exc.__class__.__name__}"]

    warnings: list[str] = ["docx_page_number_unavailable"]
    units: list[dict[str, Any]] = []
    try:
        document = Document(io.BytesIO(data))
    except Exception as exc:
        return [], [f"docx_open_failed:{exc.__class__.__name__}"]

    section_heading = ""
    for paragraph_index, paragraph in enumerate(document.paragraphs, start=1):
        text = " ".join(str(paragraph.text or "").split())
        if not text:
            continue
        style_name = str(getattr(paragraph.style, "name", "") or "")
        if style_name.lower().startswith("heading") or style_name.startswith("标题"):
            section_heading = text
            continue
        if len(units) >= MAX_UNITS:
            warnings.append("unit_limit_reached")
            return units, warnings
        units.append(
            {
                "text": text,
                "section_heading": section_heading,
                "locator": {
                    "source_coordinate": "docx_paragraph",
                    "paragraph_index": paragraph_index,
                    "style": style_name,
                },
            }
        )

    for table_index, table in enumerate(document.tables, start=1):
        for row_index, row in enumerate(table.rows, start=1):
            values = [cell_text(cell) for cell in row.cells]
            if not any(values):
                continue
            # A table row is represented as one evidence unit to preserve the
            # row relationship without guessing a semantic header.
            rendered = "；".join(f"列{index + 1}：{value}" for index, value in enumerate(values) if value)
            if len(units) >= MAX_UNITS:
                warnings.append("unit_limit_reached")
                return units, warnings
            units.append(
                {
                    "text": rendered,
                    "section_heading": section_heading,
                    "table_reference": f"table_{table_index}",
                    "locator": {
                        "source_coordinate": "docx_table",
                        "table_index": table_index,
                        "row_index": row_index,
                        "cell_count": len(values),
                    },
                }
            )
    if not units:
        warnings.append("no_extractable_text")
    return units, warnings


def parse_xlsx(data: bytes) -> tuple[list[dict[str, Any]], list[str]]:
    try:
        from openpyxl import load_workbook  # type: ignore
        from openpyxl.utils import get_column_letter  # type: ignore
    except Exception as exc:
        return [], [f"xlsx_dependency_unavailable:{exc.__class__.__name__}"]

    warnings: list[str] = []
    units: list[dict[str, Any]] = []
    try:
        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
    except Exception as exc:
        return [], [f"xlsx_open_failed:{exc.__class__.__name__}"]

    try:
        for worksheet in workbook.worksheets:
            sheet_name = str(worksheet.title)
            for row_number, row in enumerate(worksheet.iter_rows(), start=1):
                if row_number > MAX_ROWS_PER_SHEET:
                    warnings.append(f"xlsx_sheet_{sheet_name}_row_limit_reached")
                    break
                values: list[tuple[str, str]] = []
                has_formula = False
                for cell in row[:MAX_CELLS_PER_ROW]:
                    value = cell.value
                    if value is None or str(value).strip() == "":
                        continue
                    rendered = " ".join(str(value).split())
                    values.append((f"{get_column_letter(cell.column)}{row_number}", rendered))
                    if isinstance(value, str) and value.startswith("="):
                        has_formula = True
                if not values:
                    continue
                if len(row) > MAX_CELLS_PER_ROW:
                    warnings.append(f"xlsx_sheet_{sheet_name}_cell_limit_reached")
                if has_formula:
                    warnings.append(f"xlsx_formula_preserved:{sheet_name}!{row_number}")
                if len(units) >= MAX_UNITS:
                    warnings.append("unit_limit_reached")
                    return units, warnings
                rendered = "；".join(f"{address}：{value}" for address, value in values)
                units.append(
                    {
                        "text": rendered,
                        "table_reference": f"{sheet_name}!{row_number}",
                        "locator": {
                            "source_coordinate": "xlsx_cell",
                            "worksheet": sheet_name,
                            "row_number": row_number,
                            "cells": [address for address, _ in values],
                            "cell_values": [{"address": address, "value": value} for address, value in values],
                        },
                    }
                )
    finally:
        workbook.close()
    if not units:
        warnings.append("no_extractable_text")
    return units, warnings


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--format", required=True, choices=("pdf", "docx", "xlsx"))
    args = parser.parse_args()
    encoded = sys.stdin.buffer.read()
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        emit(result([], [], f"invalid_base64:{exc}"))
        return 0
    if len(data) > MAX_BYTES:
        emit(result([], ["binary_size_limit_exceeded"], "binary_size_limit_exceeded"))
        return 0
    parser_by_format = {"pdf": parse_pdf, "docx": parse_docx, "xlsx": parse_xlsx}
    try:
        units, warnings = parser_by_format[args.format](data)
        emit(result(units, warnings))
    except Exception as exc:  # Parser errors are data quality skips, not crashes.
        emit(result([], [f"parser_failed:{exc.__class__.__name__}"], str(exc)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
