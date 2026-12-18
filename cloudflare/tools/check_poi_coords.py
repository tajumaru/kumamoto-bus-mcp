"""生成済みの poi.json から、同じ座標に異なる名前がある地点を報告する。"""

import json
import sys
from pathlib import Path


def find_overlaps(places):
    groups = {}
    for category, entries in places.items():
        for name, lat, lon, *extra in entries:
            branch = extra[0] if extra else ""
            groups.setdefault((lat, lon), []).append((name + branch, category))
    return {
        coords: entries for coords, entries in groups.items()
        if len({name for name, _ in entries}) >= 2
    }


def main():
    places = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    overlaps = find_overlaps(places)
    print(f"### 同じ座標に異なる施設名がある地点（{len(overlaps)}地点）")
    print()
    for (lat, lon), entries in sorted(overlaps.items()):
        details = "、".join(f"{' '.join(name.splitlines())}（{category}）"
                           for name, category in entries)
        print(f"    {lat}, {lon}　{len(entries)}件　{details}")


if __name__ == "__main__":
    main()
