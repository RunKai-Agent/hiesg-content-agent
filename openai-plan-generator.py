from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "hiesg-pages.json"
TARGET = ROOT / "hiesg-auto-plan.json"
REVIEW = ROOT / "hiesg-api-review.md"


def compact_scan(source: dict) -> list[dict]:
    items = []
    for page in source.get("pages", []):
        for card in page.get("cards", []):
            if any(str(value).strip() for value in card.get("textBlocks", [])):
                continue
            items.append(
                {
                    "pageIndex": int(page.get("pageIndex", 0)),
                    "section": str(page.get("section", "")),
                    "disclosureItem": str(card.get("item", "")),
                    "guidance": str(card.get("guidance", "")),
                    "existingTables": len(card.get("tables", [])),
                }
            )
    return items


def schema() -> dict:
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["operations"],
        "properties": {
            "operations": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": [
                        "pageIndex",
                        "sectionContains",
                        "disclosureItemContains",
                        "type",
                        "content",
                        "evidence",
                        "notes",
                    ],
                    "properties": {
                        "pageIndex": {"type": "integer", "minimum": 1},
                        "sectionContains": {"type": "string"},
                        "disclosureItemContains": {"type": "string"},
                        "type": {"type": "string", "enum": ["append_text"]},
                        "content": {"type": "string", "minLength": 20, "maxLength": 1500},
                        "evidence": {"type": "string"},
                        "notes": {"type": "string"},
                    },
                },
            }
        },
    }


def response_text(response: dict) -> str:
    if isinstance(response.get("output_text"), str):
        return response["output_text"]
    for item in response.get("output", []):
        for content in item.get("content", []):
            if content.get("type") == "output_text" and isinstance(content.get("text"), str):
                return content["text"]
    raise RuntimeError("API 响应中没有 output_text。")


def api_request(api_key: str, model: str, items: list[dict]) -> dict:
    instructions = (
        "你是企业ESG报告填报助手。仅根据输入的栏目、披露项和填报指引生成中文审慎初稿。"
        "禁止捏造金额、人数、比例、事故、处罚、认证、审计结论或具体年度绩效；缺少企业事实时，"
        "使用制度性、流程性且不作虚假承诺的表述。每个输入披露项恰好返回一个 append_text 操作；"
        "pageIndex、sectionContains 和 disclosureItemContains 必须原样对应输入。"
        "生成内容可直接作为待人工复核的初稿，不能包含 TODO、TBD、请替换、待填写、待核验等占位词。"
    )
    payload = {
        "model": model,
        "reasoning": {"effort": "low"},
        "instructions": instructions,
        "input": json.dumps({"disclosureItems": items}, ensure_ascii=False),
        "text": {
            "format": {
                "type": "json_schema",
                "name": "hiesg_plan_operations",
                "strict": True,
                "schema": schema(),
            }
        },
        "store": False,
    }
    request = urllib.request.Request(
        "https://api.openai.com/v1/responses",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=300) as result:
            return json.loads(result.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"OpenAI API 返回 HTTP {error.code}: {body[:1200]}") from error


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="gpt-5.6-terra")
    parser.add_argument("--api-key", default="")
    parser.add_argument("--source", default=str(SOURCE))
    parser.add_argument("--target", default=str(TARGET))
    parser.add_argument("--batch-size", type=int, default=25)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    source_path = Path(args.source)
    target_path = Path(args.target)
    if args.self_test:
        parsed = compact_scan(json.loads(source_path.read_text(encoding="utf-8")))
        print(json.dumps({"status": "ok", "emptyItems": len(parsed), "model": args.model}, ensure_ascii=False))
        return 0

    api_key = args.api_key or os.environ.get("OPENAI_API_KEY", "")
    if not api_key:
        raise RuntimeError("未设置 OpenAI API Key。请在软件侧栏填写，或设置 OPENAI_API_KEY。")
    source = json.loads(source_path.read_text(encoding="utf-8"))
    items = compact_scan(source)
    if not items:
        raise RuntimeError("扫描结果中没有空白披露项。")

    operations = []
    batches = [items[index : index + max(1, args.batch_size)] for index in range(0, len(items), max(1, args.batch_size))]
    print(f"将 {len(items)} 个空白披露项分成 {len(batches)} 批调用 Responses API。", flush=True)
    for index, batch in enumerate(batches, start=1):
        print(f"API 生成第 {index}/{len(batches)} 批（{len(batch)} 项）……", flush=True)
        response = api_request(api_key, args.model, batch)
        generated = json.loads(response_text(response)).get("operations", [])
        expected = {(item["pageIndex"], item["disclosureItem"]) for item in batch}
        actual = {(item.get("pageIndex"), item.get("disclosureItemContains")) for item in generated}
        if expected != actual:
            raise RuntimeError(f"第 {index} 批的 API 输出未与输入披露项一一对应，已停止生成。")
        operations.extend(generated)

    for operation in operations:
        stable = f'{operation["pageIndex"]}\x1f{operation["sectionContains"]}\x1f{operation["disclosureItemContains"]}'
        operation["id"] = f'api_{hashlib.sha256(stable.encode("utf-8")).hexdigest()[:14]}'
        operation["enabled"] = False
        operation["reviewStatus"] = "待审核"

    plan = {
        "$schema": "./hiesg-plan.schema.json",
        "version": 1,
        "description": f"由 OpenAI Responses API（{args.model}）根据扫描结果生成；共 {len(operations)} 项，默认待审核且不启用。",
        "operations": operations,
    }
    target_path.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    REVIEW.write_text(
        "# API 初稿复核清单\n\n"
        f"- 模型：`{args.model}`\n"
        f"- 初稿数量：{len(operations)}\n"
        "- 当前所有操作均为 `enabled: false`、`reviewStatus: 待审核`。\n"
        "- 人工核对企业事实、制度依据和口径后，将批准项改为 `enabled: true`、`reviewStatus: 已审核`。\n"
        "- 软件的离线预演通过后才能正式填写。\n\n"
        + "\n\n".join(
            f"## 第 {item['pageIndex']} 页｜{item['disclosureItemContains']}\n\n"
            f"栏目：{item['sectionContains']}\n\n"
            f"{item['content']}\n\n"
            f"依据说明：{item['evidence']}\n\n"
            f"复核提示：{item['notes']}"
            for item in operations
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"API 初稿已保存：{target_path}")
    print(f"复核说明：{REVIEW}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"错误：{error}", file=sys.stderr)
        raise SystemExit(1)
