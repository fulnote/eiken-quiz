#!/usr/bin/env python3
"""Validate Eiken quiz question JSON files without external dependencies.

Checks performed:
1. JSON Schema-equivalent validation (required fields, types, ranges, enums,
   unique IDs, 4 unique choices, valid segment structure).
2. MEXT kanji grade chart check (grade 1: 80 chars, grade 2: 160 chars) against
   each question's `kanji_grade_max`.
3. Ruby coverage check: detects CJK Unified Ideographs inside `text` segments
   (missing `rt`) and missing/empty/whitespace-only `rt` inside `ruby` segments.

Usage:
    python scripts/validate_questions.py
    python scripts/validate_questions.py data/questions_sample.json

Intentional NG verification examples (PowerShell):
    # 1) 未ルビ漢字・配当外漢字の検出テスト（一時ファイルで実行）
    @'
    [
      {
        "id": "ng-001",
        "level": "3",
        "pos": "verb",
        "kanji_grade_max": 1,
        "question_en": "Please _____ the book.",
        "choices_en": ["borrow", "sell", "climb", "wash"],
        "answer_index": 0,
        "translation_ja_segments": [
          {"type": "text", "value": "本を かります。"}
        ],
        "explanation_segments": [
          {"type": "ruby", "base": "時間", "rt": ""},
          {"type": "ruby", "base": "練習", "rt": "れんしゅう"}
        ]
      }
    ]
    '@ | Set-Content -Encoding UTF8 _tmp_ng.json
    python scripts/validate_questions.py _tmp_ng.json
    # -> 未ルビ漢字「本」、空 rt「時間」、小1配当外漢字「時」「間」「練」「習」を検出し終了コード 1 を返す
    Remove-Item _tmp_ng.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

# 文部科学省 小学校学習指導要領（別表）学年別漢字配当表
# 第一学年（80字）
GRADE_1_KANJI_LIST = (
    "一右雨円王音下火花貝学気九休玉金空月犬見"
    "五口校左三山子四糸字耳七車手十出女小上森"
    "人水正生青夕石赤千川先早草足村大男竹中虫"
    "町天田土二日入年白八百文木本名目立力林六"
)

# 第二学年（160字）
GRADE_2_KANJI_LIST = (
    "引羽雲園遠何科夏家歌画回会海絵外角楽活間"
    "丸岩顔汽記帰弓牛魚京強教近兄形計元言原戸"
    "古午後語工公広交光考行高黄合谷国黒今才細"
    "作算止市矢姉思紙寺自時室社弱首秋週春書少"
    "場色食心新親図数西声星晴切雪船線前組走多"
    "太体台地池知茶昼長鳥朝直通弟店点電刀冬当"
    "東答頭同道読内南肉馬売買麦半番父風分聞米"
    "歩母方北毎妹万明鳴毛門夜野友用曜来里理話"
)

GRADE_1_KANJI = frozenset(GRADE_1_KANJI_LIST)
GRADE_2_KANJI = frozenset(GRADE_2_KANJI_LIST)
GRADE_1_TO_2_KANJI = GRADE_1_KANJI | GRADE_2_KANJI

assert len(GRADE_1_KANJI) == 80, f"Expected 80 grade-1 kanji, got {len(GRADE_1_KANJI)}"
assert len(GRADE_2_KANJI) == 160, f"Expected 160 grade-2 kanji, got {len(GRADE_2_KANJI)}"
assert GRADE_1_KANJI.isdisjoint(GRADE_2_KANJI), "Grade 1 and Grade 2 kanji sets must not overlap"

REQUIRED_FIELDS = (
    "id",
    "level",
    "pos",
    "kanji_grade_max",
    "question_en",
    "choices_en",
    "answer_index",
    "translation_ja_segments",
    "explanation_segments",
)
OPTIONAL_FIELDS = ("hint_segments", "speech_text")
ALLOWED_FIELDS = frozenset(REQUIRED_FIELDS + OPTIONAL_FIELDS)
ALLOWED_LEVELS = frozenset({"3", "pre2", "2"})
ALLOWED_KANJI_GRADES = frozenset({1, 2})
ALLOWED_LANGS = frozenset({"ja", "en"})
ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")

# CJK統合漢字（基本・拡張A・互換・拡張B〜F）
KANJI_PATTERN = re.compile(
    r"[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\U00020000-\U0002CEAF]"
)


def is_non_empty_str(value: Any) -> bool:
    return isinstance(value, str) and len(value) > 0


def is_non_blank_str(value: Any) -> bool:
    return isinstance(value, str) and value.strip() != ""


def is_strict_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def find_kanji(text: str) -> list[str]:
    """Return unique kanji characters in order of appearance."""
    seen: set[str] = set()
    found: list[str] = []
    for ch in KANJI_PATTERN.findall(text):
        if ch not in seen:
            seen.add(ch)
            found.append(ch)
    return found


def format_error(
    file_name: str,
    question_id: str,
    field: str,
    code: str,
    detail: str,
    ng_char: str | None = None,
) -> str:
    parts = [
        f"[ERROR] file={file_name}",
        f"id={question_id}",
        f"field={field}",
        f"code={code}",
    ]
    if ng_char is not None:
        parts.append(f"char={ng_char}")
    parts.append(f"detail={detail}")
    return " ".join(parts)


def validate_segments(
    file_name: str,
    question_id: str,
    field_name: str,
    segments: Any,
    kanji_grade_max: int | None,
    errors: list[str],
) -> None:
    if not isinstance(segments, list) or len(segments) == 0:
        errors.append(
            format_error(
                file_name,
                question_id,
                field_name,
                "INVALID_TYPE",
                "セグメント配列は1件以上の list である必要があります",
            )
        )
        return

    allowed_kanji: frozenset[str] | None = None
    if kanji_grade_max == 1:
        allowed_kanji = GRADE_1_KANJI
    elif kanji_grade_max == 2:
        allowed_kanji = GRADE_1_TO_2_KANJI

    for idx, seg in enumerate(segments):
        seg_field = f"{field_name}[{idx}]"
        if not isinstance(seg, dict):
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    seg_field,
                    "INVALID_TYPE",
                    "セグメントは object である必要があります",
                )
            )
            continue

        seg_type = seg.get("type")
        if "lang" in seg and seg["lang"] not in ALLOWED_LANGS:
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    f"{seg_field}.lang",
                    "INVALID_ENUM",
                    f"lang は {sorted(ALLOWED_LANGS)} のいずれかである必要があります（値: {seg['lang']!r}）",
                )
            )

        if seg_type == "text":
            unexpected = sorted(set(seg.keys()) - {"type", "value", "lang"})
            if unexpected:
                errors.append(
                    format_error(
                        file_name,
                        question_id,
                        seg_field,
                        "UNEXPECTED_FIELD",
                        f"text セグメントに未定義のキーがあります: {unexpected}",
                    )
                )

            value = seg.get("value")
            if not is_non_empty_str(value):
                errors.append(
                    format_error(
                        file_name,
                        question_id,
                        f"{seg_field}.value",
                        "INVALID_VALUE",
                        "value は空でない文字列である必要があります",
                    )
                )
                continue

            for ch in find_kanji(value):
                errors.append(
                    format_error(
                        file_name,
                        question_id,
                        f"{seg_field}.value",
                        "MISSING_RUBY",
                        "text セグメント内にルビなし漢字があります",
                        ng_char=ch,
                    )
                )
                if allowed_kanji is not None and ch not in allowed_kanji:
                    errors.append(
                        format_error(
                            file_name,
                            question_id,
                            f"{seg_field}.value",
                            "KANJI_OUT_OF_GRADE",
                            f"小{kanji_grade_max}配当外の漢字です",
                            ng_char=ch,
                        )
                    )

        elif seg_type == "ruby":
            unexpected = sorted(set(seg.keys()) - {"type", "base", "rt", "lang"})
            if unexpected:
                errors.append(
                    format_error(
                        file_name,
                        question_id,
                        seg_field,
                        "UNEXPECTED_FIELD",
                        f"ruby セグメントに未定義のキーがあります: {unexpected}",
                    )
                )

            base = seg.get("base")
            if not is_non_empty_str(base):
                errors.append(
                    format_error(
                        file_name,
                        question_id,
                        f"{seg_field}.base",
                        "INVALID_VALUE",
                        "base は空でない文字列である必要があります",
                    )
                )
            elif allowed_kanji is not None:
                for ch in find_kanji(base):
                    if ch not in allowed_kanji:
                        errors.append(
                            format_error(
                                file_name,
                                question_id,
                                f"{seg_field}.base",
                                "KANJI_OUT_OF_GRADE",
                                f"小{kanji_grade_max}配当外の漢字です",
                                ng_char=ch,
                            )
                        )

            if "rt" not in seg:
                ng_char = base if isinstance(base, str) and base else None
                errors.append(
                    format_error(
                        file_name,
                        question_id,
                        f"{seg_field}.rt",
                        "MISSING_RT",
                        "ruby セグメントに rt がありません",
                        ng_char=ng_char,
                    )
                )
            else:
                rt = seg.get("rt")
                if not is_non_blank_str(rt):
                    ng_char = base if isinstance(base, str) and base else None
                    errors.append(
                        format_error(
                            file_name,
                            question_id,
                            f"{seg_field}.rt",
                            "EMPTY_RT",
                            "rt は空文字・空白のみ不可です",
                            ng_char=ng_char,
                        )
                    )
                else:
                    for ch in find_kanji(rt):
                        errors.append(
                            format_error(
                                file_name,
                                question_id,
                                f"{seg_field}.rt",
                                "KANJI_IN_RT",
                                "rt（ふりがな）に漢字が含まれています",
                                ng_char=ch,
                            )
                        )

        else:
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    f"{seg_field}.type",
                    "INVALID_ENUM",
                    f"type は 'text' または 'ruby' である必要があります（値: {seg_type!r}）",
                )
            )


def validate_question(
    file_name: str,
    index: int,
    item: Any,
    seen_ids: dict[str, str],
    errors: list[str],
) -> None:
    if not isinstance(item, dict):
        errors.append(
            format_error(
                file_name,
                f"<index:{index}>",
                "$",
                "INVALID_TYPE",
                "各問題は object である必要があります",
            )
        )
        return

    raw_id = item.get("id")
    question_id = raw_id if is_non_blank_str(raw_id) else f"<index:{index}>"

    # 必須項目チェック
    for key in REQUIRED_FIELDS:
        if key not in item:
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    key,
                    "MISSING_FIELD",
                    f"必須項目 '{key}' がありません",
                )
            )

    # 未定義フィールドチェック
    unexpected = sorted(set(item.keys()) - ALLOWED_FIELDS)
    if unexpected:
        errors.append(
            format_error(
                file_name,
                question_id,
                ", ".join(unexpected),
                "UNEXPECTED_FIELD",
                f"未定義の項目があります: {unexpected}",
            )
        )

    # id
    if "id" in item:
        if not is_non_blank_str(raw_id) or not ID_PATTERN.match(raw_id):
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    "id",
                    "INVALID_VALUE",
                    f"id の形式が不正です: {raw_id!r}",
                )
            )
        elif raw_id in seen_ids:
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    "id",
                    "DUPLICATE_ID",
                    f"id '{raw_id}' が {seen_ids[raw_id]} と重複しています",
                )
            )
        else:
            seen_ids[raw_id] = file_name

    # level
    if "level" in item and item["level"] not in ALLOWED_LEVELS:
        errors.append(
            format_error(
                file_name,
                question_id,
                "level",
                "INVALID_ENUM",
                f"level は {sorted(ALLOWED_LEVELS)} のいずれかである必要があります（値: {item['level']!r}）",
            )
        )

    # pos
    if "pos" in item and not is_non_blank_str(item["pos"]):
        errors.append(
            format_error(
                file_name,
                question_id,
                "pos",
                "INVALID_VALUE",
                "pos は空でない文字列である必要があります",
            )
        )

    # kanji_grade_max
    kanji_grade_max: int | None = None
    if "kanji_grade_max" in item:
        raw_grade = item["kanji_grade_max"]
        if not is_strict_int(raw_grade) or raw_grade not in ALLOWED_KANJI_GRADES:
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    "kanji_grade_max",
                    "INVALID_RANGE",
                    f"kanji_grade_max は整数 1 または 2 である必要があります（値: {raw_grade!r}）",
                )
            )
        else:
            kanji_grade_max = raw_grade

    # question_en
    if "question_en" in item and not is_non_blank_str(item["question_en"]):
        errors.append(
            format_error(
                file_name,
                question_id,
                "question_en",
                "INVALID_VALUE",
                "question_en は空でない文字列である必要があります",
            )
        )

    # choices_en
    if "choices_en" in item:
        choices = item["choices_en"]
        if not isinstance(choices, list) or len(choices) != 4:
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    "choices_en",
                    "INVALID_LENGTH",
                    f"choices_en は要素数 4 の配列である必要があります（現在: {len(choices) if isinstance(choices, list) else type(choices).__name__}）",
                )
            )
        else:
            seen_choices: set[str] = set()
            for c_idx, choice in enumerate(choices):
                if not is_non_blank_str(choice):
                    errors.append(
                        format_error(
                            file_name,
                            question_id,
                            f"choices_en[{c_idx}]",
                            "INVALID_VALUE",
                            "選択肢は空でない文字列である必要があります",
                        )
                    )
                elif choice in seen_choices:
                    errors.append(
                        format_error(
                            file_name,
                            question_id,
                            f"choices_en[{c_idx}]",
                            "DUPLICATE_CHOICE",
                            f"選択肢 '{choice}' が重複しています",
                        )
                    )
                else:
                    seen_choices.add(choice)

    # answer_index
    if "answer_index" in item:
        ans = item["answer_index"]
        if not is_strict_int(ans) or not (0 <= ans <= 3):
            errors.append(
                format_error(
                    file_name,
                    question_id,
                    "answer_index",
                    "INVALID_RANGE",
                    f"answer_index は整数 0..3 である必要があります（値: {ans!r}）",
                )
            )

    # speech_text (optional)
    if "speech_text" in item and not is_non_blank_str(item["speech_text"]):
        errors.append(
            format_error(
                file_name,
                question_id,
                "speech_text",
                "INVALID_VALUE",
                "speech_text は空でない文字列である必要があります",
            )
        )

    # segment fields
    for seg_field in ("translation_ja_segments", "explanation_segments"):
        if seg_field in item:
            validate_segments(
                file_name,
                question_id,
                seg_field,
                item[seg_field],
                kanji_grade_max,
                errors,
            )

    if "hint_segments" in item:
        validate_segments(
            file_name,
            question_id,
            "hint_segments",
            item["hint_segments"],
            kanji_grade_max,
            errors,
        )


def validate_file(path: Path, seen_ids: dict[str, str], errors: list[str]) -> int:
    file_name = path.as_posix()
    try:
        raw_text = path.read_text(encoding="utf-8-sig")
    except OSError as exc:
        errors.append(
            format_error(file_name, "<file>", "$", "READ_ERROR", f"読み込み失敗: {exc}")
        )
        return 0

    try:
        data = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        errors.append(
            format_error(
                file_name,
                "<file>",
                "$",
                "JSON_PARSE_ERROR",
                f"JSON パース失敗 (line {exc.lineno}, col {exc.colno}): {exc.msg}",
            )
        )
        return 0

    if not isinstance(data, list) or len(data) == 0:
        errors.append(
            format_error(
                file_name,
                "<file>",
                "$",
                "INVALID_ROOT",
                "ルートは1件以上の問題を含む配列である必要があります",
            )
        )
        return 0

    for idx, item in enumerate(data):
        validate_question(file_name, idx, item, seen_ids, errors)
    return len(data)


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(
        description="英検ミニクイズ問題 JSON のスキーマ・漢字レベル・総ルビ検証ツール"
    )
    parser.add_argument(
        "files",
        nargs="*",
        default=["data/questions_sample.json"],
        help="検証対象の JSON ファイル（省略時: data/questions_sample.json）",
    )
    args = parser.parse_args(argv)

    seen_ids: dict[str, str] = {}
    errors: list[str] = []
    total_questions = 0

    for target in args.files:
        total_questions += validate_file(Path(target), seen_ids, errors)

    if errors:
        for err in errors:
            print(err, file=sys.stderr)
        print(
            f"\nFAILED: {len(errors)} error(s) found across {len(args.files)} file(s) ({total_questions} question(s)).",
            file=sys.stderr,
        )
        return 1

    print(
        f"OK: {len(args.files)} file(s), {total_questions} question(s) validated "
        f"(grade1={len(GRADE_1_KANJI)}, grade2={len(GRADE_2_KANJI)} kanji)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
