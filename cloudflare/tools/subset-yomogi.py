"""記録画像の固定文と停留所名から Yomogi を再生成する。"""
import json
import string
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

public = Path(__file__).resolve().parents[1] / "public"
fixed = """
待つココの番号　時分まで有効　送る　コピー　選び直す
遅れの記録　くまもとバスどこ？ の観測にもとづく記録
日付　区間　定刻　観測された最大の遅れ　右の印のとおり　約
この記録は、バスの位置情報をもとに観測された遅れをまとめたものです。バス会社が発行する遅延証明書ではありません。
発行　くまもとバスどこ？ norukuma.com
→（）？！・：／％年月日時分発曜日月火水木金土
"""
chars = set(fixed + string.ascii_letters + string.digits + string.punctuation)
with (public / "data.json").open(encoding="utf-8") as data:
    for stop in json.load(data)["stops"]:
        chars.update(stop["name"])

font = TTFont(Path.home() / ".fonts/Yomogi.ttf")
subsetter = subset.Subsetter()
subsetter.populate(text="".join(sorted(chars)))
subsetter.subset(font)
font.flavor = "woff2"
output = public / "fonts/yomogi-subset.woff2"
output.parent.mkdir(exist_ok=True)
font.save(output)
print(output, output.stat().st_size, "bytes")
