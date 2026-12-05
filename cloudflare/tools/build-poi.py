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
    salon:       shop=hairdresser（美容室）＋ shop=barber（理容店。
                 理容店は hairdresser とは別タグで付くため、両方を
                 集めないと名前検索でも引けない。チップ対象として
                 後から加えたカテゴリ）
  以下のカテゴリはチップには出さず、名前検索でのみ引ける収録分
  （端末側の searchPoiPlaces は poi.json の全キーを対象にするため、
  キーを足すだけで名前検索に載る。チップは index.html の data-poi と
  poi.js の poiCategories が決めるので、そちらに足さなければ画面の
  カテゴリボタンは増えない）：
    hotel:       tourism=hotel / motel / hostel / guest_house /
                 apartment / chalet（旅館・民宿を含む宿泊施設）
    onsen:       amenity=public_bath（温泉・銭湯・スーパー銭湯）＋
                 leisure=sauna
    sightseeing: tourism=attraction / zoo / aquarium / theme_park ＋
                 leisure=garden（水前寺成趣園などの庭園）＋
                 historic=castle（熊本城などの城・城跡）
    airport:     aeroway=aerodrome
    public:      amenity=townhall（市役所・区役所・町役場・庁舎）＋
                 office=government（税務署など国の機関を含む）＋
                 amenity=courthouse（裁判所）
    cinema:      amenity=cinema / theatre（映画館・劇場）
    museum:      amenity=library（図書館）＋ tourism=museum
                 （美術館・博物館）
    park:        leisure=park のうち大きなものだけ。node は小さな
                 児童公園が大半のため way / relation だけを別クエリ
                 （out bb）で取り、bbox の面積が
                 PARK_MIN_BBOX_AREA_M2 以上のものに限る
    sports:      leisure=stadium / sports_centre / sports_hall
                 （スタジアム・体育館）
    worship:     amenity=place_of_worship（神社・寺院・教会）
    cemetery:    landuse=cemetery ＋ amenity=grave_yard（霊園・墓地）
    community:   amenity=community_centre（公民館・コミュニティ
                 センター）＋ amenity=social_facility のうち高齢者向け
                 と分かるもの（老人福祉センター等。介護事業所や古い
                 一括インポートの別種施設まで含むため、classify で
                 social_facility:for と名前から絞る）
    postoffice:  amenity=post_office（郵便局）
    market:      amenity=marketplace（市場。商店街は OSM に独立した
                 タグが無く単独では収録できないため対象外）
- 例外の手当て（OSM 側のタグ付けが実態とずれている主要施設）：
    * サクラマチ熊本は shop=mall で収録できるが、name が英字表記
      （SAKURA MACHI Kumamoto）しかないため、NAME_OVERRIDES で日本語の
      通称に置き換える（利用者は「サクラマチ」で探す）。
    * アミュプラザ熊本は OSM に施設として未収録（建物は JR熊本駅ビル
      としてのみ存在）なため、EXTRA_PLACES で座標つきで補う。
    * ヘアーライフアン（大津町の理容店）も OSM 未収録で、shop=barber
      の収録自体が県域で0件のため、EXTRA_PLACES で補う。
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
import re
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
    ("salon", "shop", "hairdresser"),
    ("salon", "shop", "barber"),
    # ここから先は名前検索専用の収録分（チップには出さない）。
    ("hotel", "tourism", "hotel"),
    ("hotel", "tourism", "motel"),
    ("hotel", "tourism", "hostel"),
    ("hotel", "tourism", "guest_house"),
    ("hotel", "tourism", "apartment"),
    ("hotel", "tourism", "chalet"),
    ("onsen", "amenity", "public_bath"),
    ("onsen", "leisure", "sauna"),
    ("sightseeing", "tourism", "attraction"),
    ("sightseeing", "leisure", "garden"),
    ("sightseeing", "tourism", "zoo"),
    ("sightseeing", "tourism", "aquarium"),
    ("sightseeing", "tourism", "theme_park"),
    ("sightseeing", "historic", "castle"),
    ("airport", "aeroway", "aerodrome"),
    ("public", "amenity", "townhall"),
    ("public", "office", "government"),
    ("public", "amenity", "courthouse"),
    ("cinema", "amenity", "cinema"),
    ("cinema", "amenity", "theatre"),
    ("museum", "amenity", "library"),
    ("museum", "tourism", "museum"),
    ("sports", "leisure", "stadium"),
    ("sports", "leisure", "sports_centre"),
    ("sports", "leisure", "sports_hall"),
    ("worship", "amenity", "place_of_worship"),
    ("cemetery", "landuse", "cemetery"),
    ("cemetery", "amenity", "grave_yard"),
    ("community", "amenity", "community_centre"),
    ("community", "amenity", "social_facility"),
    ("postoffice", "amenity", "post_office"),
    ("market", "amenity", "marketplace"),
]
CATEGORIES = ["hospital", "supermarket", "convenience", "pharmacy", "station", "school", "mall",
              "salon",
              "hotel", "onsen", "sightseeing", "airport", "public", "cinema", "museum", "park",
              "sports", "worship", "cemetery", "community", "postoffice", "market"]
# 0件＝取得失敗として生成を止めるカテゴリ（チップ分）。名前検索
# 専用の追加分は、種類によっては正当に0件になりうるため止めない
# （build-poi.py の main 側の扱いと、test-data.mjs の下限を揃える）。
STRICT_CATEGORIES = ["hospital", "supermarket", "convenience", "pharmacy",
                     "station", "school", "mall", "salon"]

# 大きな公園だけを収録するための bbox 面積の下限（m2）。leisure=park は
# 小さな児童公園まで含めると数千件になり、名前検索の候補を埋めて
# しまうため、way / relation の bbox が 1ha 以上のものに限る。
PARK_MIN_BBOX_AREA_M2 = 10000

# OSM の name が英字表記しかない主要施設の表示名の置き換え（キー=OSM の
# name、値=利用者が探す日本語の通称）。
NAME_OVERRIDES = {
    "SAKURA MACHI Kumamoto": "サクラマチ熊本",
    # 正式名称は「阿蘇くまもと空港」。OSM の name は旧称の「熊本空港」の
    # ままなので置き換える（「熊本空港」での検索は部分一致で当たる）。
    "熊本空港": "阿蘇くまもと空港",
}

# OSM に施設として収録されていない主要施設の補完（カテゴリ, 名前, 緯度,
# 経度）。座標は施設が入る建物の重心。
EXTRA_PLACES = [
    # JR熊本駅ビル内の商業施設。OSM では建物名（JR熊本駅ビル）しかない。
    ("mall", "アミュプラザ熊本", 32.78881, 130.68857),
    # 熊本市中央区本荘町722の温浴施設（サウナの聖地として全国区）。
    # OSM には施設として未収録（2026-12-05 に name / name:ja で確認）。
    # 座標は NAVITIME 等の公開情報による。
    ("onsen", "湯らっくす", 32.78526, 130.70221),
    # 菊池郡大津町室587-1の理容店。OSM には施設として未収録
    # （2026-12-05 に確認。shop=barber 自体が県域で0件のため、
    # タグ収集だけでは拾えない）。住所・座標はホットペッパーや
    # 理容組合などの公開情報による。
    ("salon", "ヘアーライフアン", 32.87827, 130.86050),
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
        # だけを直す（県北病院は「けんほく」が正式。ヶは「か」と読む。
        # 水前寺成趣園は「じょうしゅえん」が正式で「その」ではない）。
        yomi = (yomi.replace("けんぽくびょういん", "けんほくびょういん")
                    .replace("すいぜんじじょうしゅその", "すいぜんじじょうしゅえん")
                    .replace("ゖ", "か"))
    if branch or yomi:
        entry.append(branch)
    if yomi:
        entry.append(yomi)
    return entry


ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
# overpass.osm.ch（スイス向け）は日本をカバーしておらず、熊本の範囲でも
# HTTP 200 で0件を返すため候補から外した（0件を成功と確定すると、
# 施設が欠けたまま生成が通ってしまう。Codex レビュー 2026-12-05）。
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


def build_park_query(tile):
    """大きな公園専用クエリ。面積で絞るため out bb で bounds を取る。

    中心点は Overpass の out center（bbox の中心）と一致するよう、
    bounds の中心を classify_parks で使う。
    """
    south, west, north, east = tile
    bbox = f"{south:.5f},{west:.5f},{north:.5f},{east:.5f}"
    return (f'[out:json][timeout:120];'
            f'(way["leisure"="park"]({bbox});relation["leisure"="park"]({bbox}););'
            f'out bb;')


def fetch_query(query):
    """Overpass へ1クエリを投げる。エンドポイント×リトライで粘る。"""
    body = urllib.parse.urlencode({"data": query}).encode()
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
                if not isinstance(payload.get("elements"), list):
                    raise ValueError("elements を含まない応答")
                # Overpass はタイムアウト等を実行時エラーでも HTTP 200 と
                # remark で返し、要素が空・途中までのことがある。部分失敗を
                # 成功として確定しないよう、remark のエラーはタイル失敗
                # として再試行する（Codex レビュー 2026-12-05）。
                remark = str(payload.get("remark") or "")
                if "error" in remark.lower():
                    raise ValueError(f"Overpass の実行時エラー: {remark}")
                return payload["elements"]
            except Exception as error:  # noqa: BLE001 - ビルド時は広く拾って再試行
                last_error = error
                print(f"  失敗（{endpoint} 試行{attempt + 1}）: {error}", file=sys.stderr)
                time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"Overpass から取得できませんでした: {last_error}")


def fetch_tile(tile):
    """1タイル分（公園以外）を Overpass から取る。"""
    return fetch_query(build_query(tile))


def classify_parks(elements, places):
    """公園専用の振り分け。bbox の面積が下限以上の way / relation だけ。

    out bb の bounds から中心点（out center と同じ bbox 中心）と
    概算面積を求める。小さな児童公園はここで落とす。
    """
    south_b, west_b, north_b, east_b = BBOX
    for element in elements:
        tags = element.get("tags") or {}
        if tags.get("leisure") != "park":
            continue
        name = (tags.get("name") or "").strip()
        bounds = element.get("bounds") or {}
        if not name or "minlat" not in bounds:
            continue
        lat = (bounds["minlat"] + bounds["maxlat"]) / 2
        lon = (bounds["minlon"] + bounds["maxlon"]) / 2
        if not (south_b <= lat <= north_b and west_b <= lon <= east_b):
            continue
        height_m = (bounds["maxlat"] - bounds["minlat"]) * 111320
        width_m = (bounds["maxlon"] - bounds["minlon"]) * 111320 * math.cos(math.radians(lat))
        if height_m * width_m < PARK_MIN_BBOX_AREA_M2:
            continue
        name = re.split(r"[;；]", name)[0].strip()
        if not name:
            continue
        name = NAME_OVERRIDES.get(name, name)
        branch = (tags.get("branch") or "").strip()
        entry = tuple(make_entry(name, lat, lon, branch))
        places["park"][entry] = list(entry)


def _senior_welfare(tags, name):
    """amenity=social_facility が高齢者向けの福祉施設かどうか。

    老人福祉センター・老人憩の家などを拾うための目安。
    social_facility は介護事業所の事務所や、国土数値情報（KSJ2）の
    古い一括インポートで別種の施設（児童遊園など）まで含むため、
    そのまま全件を入れると名前検索の候補がノイズだらけになる。
    """
    if "senior" in (tags.get("social_facility:for") or ""):
        return True
    return any(word in name for word in ("老人", "福祉センター", "憩の家", "高齢者"))


def classify(elements, places):
    """要素をタグでカテゴリに振り分け、places[カテゴリ] に貯める。"""
    for element in elements:
        tags = element.get("tags") or {}
        name = tags.get("name", "").strip()
        if not name:
            continue
        # name に「;」で複数の名前が詰め込まれたタグ付けが散見される
        # （例「さかもと温泉;いこいの家」）。表示と照合を素直にするため
        # 先頭の名前だけを採用する。
        name = re.split(r"[;；]", name)[0].strip()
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
        # social_facility は高齢者向けと分かるものだけ community に
        # 入れる（_senior_welfare）。他のルールには影響させない。
        skip_rules = set()
        if tags.get("amenity") == "social_facility" and not _senior_welfare(tags, name):
            skip_rules.add(("amenity", "social_facility"))
        for category, key, value in TAG_RULES:
            if (key, value) in skip_rules:
                continue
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
        classify_parks(fetch_query(build_park_query(tile)), places)
        time.sleep(2)  # Overpass への礼儀としてタイル間に間隔をあける
    for category, name, lat, lon in EXTRA_PLACES:
        entry = tuple(make_entry(name, lat, lon))
        places[category][entry] = list(entry)
    result = {}
    for category in CATEGORIES:
        entries = dedupe([places[category][key] for key in sorted(places[category])])
        if not entries and category in STRICT_CATEGORIES:
            raise RuntimeError(f"{category} が0件でした（取得失敗の疑い）")
        if not entries:
            # 名前検索専用のカテゴリは、タグ付けの少ない種類が正当に
            # 0件になりうる。生成全体は止めず、警告だけ出す（空のまま
            # 混ざっていないかは test-data.mjs の下限チェックが見る）。
            print(f"  警告: {category} が0件でした", file=sys.stderr)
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
