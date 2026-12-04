#!/usr/bin/env python3
"""OSM（Overpass API）から熊本県域の施設データを集め、public/poi.json を生成する。

カテゴリ検索（病院・スーパー等）は、実行時に Overpass へ問い合わせると
応答が遅く不安定で「探しています…」のまま固まることがあった。そのため
時刻表データと同じく静的データとして同梱し、検索は端末内で完結させる。
このスクリプトはビルド時（手元と bus-data-refresh ワークフロー）だけ
Overpass を叩くので、時間がかかってもよい（リトライあり）。

- 対象範囲は地名検索（Nominatim）の viewbox と同じ熊本県域
  （南 32.35 / 西 130.15 / 北 33.22 / 東 131.38）。GTFS のカバー範囲を
  十分に含む。
- Overpass の公開インスタンスは重いクエリに 502 を返すことがあるため、
  範囲をタイル状に分割し、タイルごとに全カテゴリ分をまとめて取得して
  手元でカテゴリに振り分ける。エンドポイントは複数を順に試す
  （kumi.systems は DB 障害で HTML のエラーページを返すことがあるので、
  JSON として読めなければ失敗として次へ進む）。
- カテゴリと OSM タグの対応はクライアント側のチップと 1:1：
    hospital:    amenity=hospital ＋ amenity=clinic
    supermarket: shop=supermarket
    convenience: shop=convenience
    pharmacy:    amenity=pharmacy
    station:     railway=station
    school:      amenity=school / kindergarten / childcare /
                 university / college
    mall:        shop=mall / department_store / shopping_centre
- 例外の手当て（OSM 側のタグ付けが実態とずれている主要施設）：
    * サクラマチ熊本は shop=mall で収録できるが、name が英字表記
      （SAKURA MACHI Kumamoto）しかないため、NAME_OVERRIDES で日本語の
      通称に置き換える（利用者は「サクラマチ」で探す）。
    * アミュプラザ熊本は OSM に施設として未収録（建物は JR熊本駅ビル
      としてのみ存在）なため、EXTRA_PLACES で座標つきで補う。
- 名前（name タグ）のある施設だけを収録する。座標は node はそのまま、
  way / relation は中心点（out center）。小数5桁（約1m）に丸める。
- 出力は {カテゴリ: [[名前, 緯度, 経度, 店舗名?, 読み?], ...]} の軽い
  形式。店舗名（branch タグ）があれば4要素目、漢字を含む名前には
  読み（ひらがな、add-yomi.py と同じ生成）を5要素目に付け、端末側が
  読みでも探せるようにする（店舗名が無く読みだけ付く場合は4要素目を
  空文字で埋める）。
  カテゴリ内は名前順に並べ、同名・同座標の重複は1件にまとめる
  （週次再生成の差分が安定するよう決定的な並びにする）。さらに
  同名で座標が 100m 以内の近接重複（同じ店舗が建物の way と入口の
  node など複数要素で登録され、中心点がずれて別エントリになる
  ケース）も dedupe() で1件に寄せる。

使い方:
    python3 build-poi.py [出力先]
    出力先の既定は ../public/poi.json
"""
import json
import math
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

# (南, 西, 北, 東)。index.html の Nominatim viewbox と一致させる。
BBOX = (32.35, 130.15, 33.22, 131.38)
# タイル分割（緯度方向 × 経度方向）。1クエリを軽くして 502 を避ける。
TILES_LAT = 3
TILES_LON = 4

# (カテゴリ, タグキー, タグ値)。1つの施設が複数カテゴリに当てはまる
# 場合はそれぞれに収録する。
TAG_RULES = [
    ("hospital", "amenity", "hospital"),
    ("hospital", "amenity", "clinic"),
    ("supermarket", "shop", "supermarket"),
    ("convenience", "shop", "convenience"),
    ("pharmacy", "amenity", "pharmacy"),
    ("station", "railway", "station"),
    ("school", "amenity", "school"),
    ("school", "amenity", "kindergarten"),
    ("school", "amenity", "childcare"),
    ("school", "amenity", "university"),
    ("school", "amenity", "college"),
    ("mall", "shop", "mall"),
    ("mall", "shop", "department_store"),
    ("mall", "shop", "shopping_centre"),
]
CATEGORIES = ["hospital", "supermarket", "convenience", "pharmacy", "station", "school", "mall"]

# OSM の name が英字表記しかない主要施設の表示名の置き換え（キー=OSM の
# name、値=利用者が探す日本語の通称）。
NAME_OVERRIDES = {
    "SAKURA MACHI Kumamoto": "サクラマチ熊本",
}

# OSM に施設として収録されていない主要施設の補完（カテゴリ, 名前, 緯度,
# 経度）。座標は施設が入る建物の重心。
EXTRA_PLACES = [
    # JR熊本駅ビル内の商業施設。OSM では建物名（JR熊本駅ビル）しかない。
    ("mall", "アミュプラザ熊本", 32.78881, 130.68857),
]

# 読みの生成はバス停と同じ add-yomi.py の to_yomi を使う（上書き辞書も
# 共有する）。pykakasi が無い環境では読みを付けずに従来形式で出す
# （端末側は読みが無いエントリもそのまま検索できる）。
try:
    import importlib.util as _importlib_util

    _yomi_spec = _importlib_util.spec_from_file_location(
        "add_yomi", Path(__file__).with_name("add-yomi.py"))
    _yomi_module = _importlib_util.module_from_spec(_yomi_spec)
    _yomi_spec.loader.exec_module(_yomi_module)
    to_yomi = _yomi_module.to_yomi
except Exception:  # noqa: BLE001 - 読みは任意要素なので失敗しても続行
    to_yomi = None


def make_entry(name, lat, lon, branch=""):
    """poi.json の1エントリを作る。[名前, 緯度, 経度, 店舗名?, 読み?]。

    読みは「名前＋店舗名」に漢字が含まれる時だけ付ける（かな・英字だけの
    名前は端末側の正規化でそのまま照合できるため）。店舗名が無く読みだけ
    付く場合は、位置を揃えるため4要素目を空文字で埋める。
    """
    entry = [name, round(float(lat), 5), round(float(lon), 5)]
    yomi = ""
    if to_yomi is not None and any("\u4e00" <= ch <= "\u9fff" for ch in name + branch):
        yomi = to_yomi(name) + (to_yomi(branch) if branch else "")
        # 機械生成の読み違いのうち、実在の固有名詞として確定しているもの
        # だけを直す（県北病院は「けんほく」が正式。ヶは「か」と読む）。
        yomi = yomi.replace("けんぽくびょういん", "けんほくびょういん").replace("ゖ", "か")
    if branch or yomi:
        entry.append(branch)
    if yomi:
        entry.append(yomi)
    return entry


ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.osm.ch/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
USER_AGENT = "KumamotoBusDoko poi builder (https://github.com/tajumaru/kumamoto-bus-mcp)"
REQUEST_TIMEOUT = 180  # ビルド時なので長めに待つ
ATTEMPTS_PER_ENDPOINT = 3


def tiles():
    south, west, north, east = BBOX
    for row in range(TILES_LAT):
        lat_from = south + (north - south) * row / TILES_LAT
        lat_to = south + (north - south) * (row + 1) / TILES_LAT
        for col in range(TILES_LON):
            lon_from = west + (east - west) * col / TILES_LON
            lon_to = west + (east - west) * (col + 1) / TILES_LON
            yield (lat_from, lon_from, lat_to, lon_to)


def build_query(tile):
    south, west, north, east = tile
    bbox = f"{south:.5f},{west:.5f},{north:.5f},{east:.5f}"
    sets = "".join(
        f'nwr["{key}"="{value}"]({bbox});' for _, key, value in TAG_RULES
    )
    return f"[out:json][timeout:120];({sets});out center;"


def fetch_tile(tile):
    """1タイル分を Overpass から取る。エンドポイント×リトライで粘る。"""
    body = urllib.parse.urlencode({"data": build_query(tile)}).encode()
    last_error = None
    for endpoint in ENDPOINTS:
        for attempt in range(ATTEMPTS_PER_ENDPOINT):
            try:
                request = urllib.request.Request(
                    endpoint,
                    data=body,
                    headers={
                        "Content-Type": "application/x-www-form-urlencoded",
                        "User-Agent": USER_AGENT,
                    },
                )
                with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
                    payload = json.load(response)
                if "elements" not in payload:
                    raise ValueError("elements を含まない応答")
                return payload["elements"]
            except Exception as error:  # noqa: BLE001 - ビルド時は広く拾って再試行
                last_error = error
                print(f"  失敗（{endpoint} 試行{attempt + 1}）: {error}", file=sys.stderr)
                time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"Overpass から取得できませんでした: {last_error}")


def classify(elements, places):
    """要素をタグでカテゴリに振り分け、places[カテゴリ] に貯める。"""
    for element in elements:
        tags = element.get("tags") or {}
        name = tags.get("name", "").strip()
        if not name:
            continue
        name = NAME_OVERRIDES.get(name, name)
        lat = element.get("lat")
        lon = element.get("lon")
        if lat is None or lon is None:
            center = element.get("center") or {}
            lat = center.get("lat")
            lon = center.get("lon")
        if lat is None or lon is None:
            continue
        # 店舗名（branch タグ：例「熊本保田窪店」）があれば4要素目に
        # 付け、画面で「セブン-イレブン 熊本保田窪店」と区別できるように
        # する。無い施設は従来どおり3要素のまま（読みが付く場合を除く）。
        branch = (tags.get("branch") or "").strip()
        entry = tuple(make_entry(name, lat, lon, branch))
        # way / relation は bbox に一部が掛かれば中心点が範囲外でも返る。
        # 収録範囲は BBOX 内に揃える。
        south, west, north, east = BBOX
        if not (south <= entry[1] <= north and west <= entry[2] <= east):
            continue
        for category, key, value in TAG_RULES:
            if tags.get(key) == value:
                places[category][entry] = list(entry)


# 同名・近接の重複を寄せる距離（m）。同じ敷地内の建物と入口程度の
# ずれを想定し、別の店舗同士がこの距離に収まることはまずない。
DEDUP_RADIUS_M = 100


def _distance_m(a, b):
    """エントリ同士の概算距離（m）。エントリは (名前, 緯度, 経度, ...) 。"""
    lat1, lon1, lat2, lon2 = (math.radians(v) for v in (a[1], a[2], b[1], b[2]))
    x = (lon2 - lon1) * math.cos((lat1 + lat2) / 2)
    return 6371000 * math.hypot(x, lat2 - lat1)


def dedupe(entries):
    """同名で座標がごく近い（DEDUP_RADIUS_M 以内）施設を1件にまとめる。

    OSM では同じ店舗が建物の way と入口の node など複数要素で登録され、
    中心点が数m〜数十mずれて別エントリになることがある（例：サニー
    水前寺店が3件）。画面では同じ店舗が何件も並んで見えるため、生成側
    でも寄せる。branch（店舗名）が両方にあって食い違うものは別店舗と
    して残し、branch のあるエントリを優先して残す（表示が詳しい方）。
    """
    kept = []
    for entry in sorted(entries):
        branch = entry[3] if len(entry) > 3 else ""
        merged = False
        for index, other in enumerate(kept):
            if other[0] != entry[0]:
                continue
            other_branch = other[3] if len(other) > 3 else ""
            if other_branch and branch and other_branch != branch:
                continue
            if _distance_m(other, entry) <= DEDUP_RADIUS_M:
                if branch and not other_branch:
                    kept[index] = entry
                merged = True
                break
        if not merged:
            kept.append(entry)
    return kept


def main():
    default_out = Path(__file__).resolve().parent.parent / "public" / "poi.json"
    out_path = Path(sys.argv[1]) if len(sys.argv) > 1 else default_out
    places = {category: {} for category in CATEGORIES}
    tile_list = list(tiles())
    for index, tile in enumerate(tile_list, 1):
        print(f"タイル {index}/{len(tile_list)} を取得中…", file=sys.stderr)
        classify(fetch_tile(tile), places)
        time.sleep(2)  # Overpass への礼儀としてタイル間に間隔をあける
    for category, name, lat, lon in EXTRA_PLACES:
        entry = tuple(make_entry(name, lat, lon))
        places[category][entry] = list(entry)
    result = {}
    for category in CATEGORIES:
        entries = dedupe([places[category][key] for key in sorted(places[category])])
        if not entries:
            raise RuntimeError(f"{category} が0件でした（取得失敗の疑い）")
        result[category] = entries
        print(f"  {category}: {len(entries)} 件", file=sys.stderr)
    out_path.write_text(
        json.dumps(result, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    total = sum(len(entries) for entries in result.values())
    print(f"書き出し完了: {out_path}（合計 {total} 件）", file=sys.stderr)


if __name__ == "__main__":
    main()
