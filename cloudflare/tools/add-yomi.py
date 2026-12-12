#!/usr/bin/env python3
"""data.json の各バス停に読み（ひらがな）を付ける。

pykakasi で機械的に読みを付け、地名の読み違いは OVERRIDES で直す。
使い方: PYTHONPATH=~/workspace/tools/pylib python3 add-yomi.py <data.jsonのパス> [...]
"""
import json
import sys

import pykakasi

# 熊本の地名で pykakasi が読み違えるもの（前方一致で適用、長い順）
OVERRIDES = {
    "保田窪本町": "ほたくぼほんまち",
    "保田窪": "ほたくぼ",
    "詫麻": "たくま",
    "託麻": "たくま",
    "辛島町": "からしまちょう",
    "合志": "ごうし",
    "御代志": "みよし",
    "龍田": "たつだ",
    "画図": "えず",
    "出水": "いずみ",
    "世安": "よやす",
    "春竹": "はるたけ",
    "近見": "ちかみ",
    "渡鹿": "とろく",
    "子飼": "こかい",
    "再春館": "さいしゅんかん",
    "九品寺": "くほんじ",
    "浄行寺": "じょうぎょうじ",
    "田崎": "たさき",
    "大津": "おおづ",
    "内牧": "うちのまき",
    "的石": "まといし",
}

_kks = pykakasi.kakasi()


def to_yomi(name: str) -> str:
    for key in sorted(OVERRIDES, key=len, reverse=True):
        if name.startswith(key):
            rest = name[len(key):]
            return OVERRIDES[key] + _convert(rest)
    return _convert(name)


def _convert(text: str) -> str:
    if not text:
        return ""
    return "".join(item["hira"] for item in _kks.convert(text))


def main() -> None:
    for path in sys.argv[1:]:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        for stop in data["stops"]:
            stop["yomi"] = to_yomi(stop["name"])
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
        print(f"{path}: {len(data['stops'])} 件に読みを付けた")


if __name__ == "__main__":
    main()
