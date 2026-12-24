"""Build fares-index.json and fares-buckets: 均一運賃（flat）と区間運賃（ゾーン間）の2部構成。

熊本のバス運賃は原則として対キロ区間制で、運賃は乗車・降車の停留所の
組み合わせで決まる（fare_rules は route × origin zone × destination zone）。
そこで分割前の運賃表は次の形にする:

{
  "dataVersion": data.json の version（内容の SHA-256）,
      どの版の時刻表（停留所・路線の並び順）に合わせて作ったかの記録。
      時刻表だけが差し替わって並び順がずれると別の運賃を出すため、
      テストとクライアントがこの値で照合する。
  "flat":  {data路線index: 金額},
      全区間均一が証明できた路線だけ（従来どおり）。
  "zones": [dataバス停index -> ゾーンindex],
      GTFS stops.txt の zone_id を通し番号にしたもの。
  "base":  {乗車ゾーンindex: {降車ゾーンindex: 金額}},
      その OD をカバーする全 data 路線で金額が一致したペア。
  "over":  {data路線index: {乗車ゾーン: {降車ゾーン: 金額}}},
      路線固有の金額が base と違うペアの上書き。
      金額 0 は「この路線では金額が確定できない」マスク
      （base には金額があるが、この路線の運賃表には無い/割れるペア）。

クライアントは over → base の順に引く。どの段でも金額が確定しない
ペアには何も表示しない（推測で出さない）。

金額が確定する条件（路線単位・ペア単位とも）:
- その路線を構成する GTFS route の運賃表にペアが載っていて、
  価格が1つに定まること。GTFS route 内で価格が割れるペア、
  構成 route 間で価格が割れるペアは確定しない。
- 便が実際に提供する乗降ペア（stop_times の停車順）だけを対象にする。
  運賃表にあっても乗れないペアは収録しない。

flat の認定条件（従来どおり）:
1. その路線の fare_rules の価格が全て同一である。
2. その路線の便が提供する乗降ペアが、全て fare_rules に存在する。

data.json の路線（route_long_name 単位）は複数の GTFS route を
含むことがあるので、route-map.json の GTFS route が全て認定済みで
金額も一致した場合だけ、その路線に flat を付ける。
"""
import csv
import io
import json
import re
import sys
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile

from gtfs_inputs import FEEDS, check_feeds

ROOT = Path(__file__).resolve().parents[1]
CONFLICT = -1


def read(archive, name):
    if name + ".txt" not in archive.namelist():
        return []
    return csv.DictReader(io.StringIO(archive.read(name + ".txt").decode("utf-8-sig")))


def tram_flat_fare(archive):
    """市電全区間に適用される日本円の均一運賃を読む。"""
    prices = {row["fare_id"]: int(row["price"]) for row in read(archive, "fare_attributes")
              if row["currency_type"] == "JPY"}
    rules = list(read(archive, "fare_rules"))
    if any(any(rule.get(field) for field in ("route_id", "origin_id", "destination_id", "contains_id"))
           for rule in rules):
        raise ValueError("市電の運賃ルールが均一運賃ではありません")
    global_prices = {prices.get(rule["fare_id"]) for rule in rules}
    if len(global_prices) != 1 or None in global_prices:
        raise ValueError("市電の均一運賃が確認できません")
    return global_prices.pop()


def base_route_id(route_id):
    return re.sub(r"_\d{8}$", "", route_id)


def feed_tables(directory, slug):
    """1フィード分の運賃表と提供ペアをゾーン単位で返す。

    Returns (price_tables, offered, stop_zone):
      price_tables: {base_route_id: {(ozone, dzone): price or CONFLICT}}
      offered:      {base_route_id: {(ozone, dzone)}}
      stop_zone:    {stop_id: zone_id}
    """
    with ZipFile(directory / (slug + ".zip")) as archive:
        prices = {row["fare_id"]: int(row["price"]) for row in read(archive, "fare_attributes")}
        stop_zone = {row["stop_id"]: row["zone_id"] for row in read(archive, "stops")
                     if row.get("zone_id")}
        tables = defaultdict(dict)
        for row in read(archive, "fare_rules"):
            price = prices.get(row["fare_id"])
            origin, destination = row["origin_id"], row["destination_id"]
            if price is None or not origin or not destination:
                continue
            table = tables[base_route_id(row["route_id"])]
            key = (origin, destination)
            if key not in table:
                table[key] = price
            elif table[key] != price:
                table[key] = CONFLICT
        trip_route = {row["trip_id"]: base_route_id(row["route_id"]) for row in read(archive, "trips")}
        sequences = defaultdict(list)
        for row in read(archive, "stop_times"):
            sequences[row["trip_id"]].append((int(row["stop_sequence"]), row["stop_id"]))
        offered = defaultdict(set)
        for trip_id, calls in sequences.items():
            route = trip_route.get(trip_id)
            if route is None:
                continue
            # 同じ停留所が連続する行は、同じ乗車機会の二重登録として
            # 1件に数える（export-data.py と同じ規則）。そのまま数えると
            # 同一ゾーン間のペアが「提供ペア」に混ざり、運賃表に無い
            # ペアとして均一運賃の認定まで落ちてしまう（中6）。
            stops_in_order = [stop for _, stop in sorted(calls)]
            zones = [stop_zone.get(stop) for i, stop in enumerate(stops_in_order)
                     if i == 0 or stop != stops_in_order[i - 1]]
            for i in range(len(zones)):
                for j in range(i + 1, len(zones)):
                    if zones[i] and zones[j]:
                        offered[route].add((zones[i], zones[j]))
    return tables, offered, stop_zone


def verified_flat_fares(feeds):
    """Return {"slug:route_id": price} for provably flat GTFS routes."""
    verified = {}
    for slug, (tables, offered, _stop_zone) in feeds.items():
        route_prices = defaultdict(set)
        for route, table in tables.items():
            for price in table.values():
                if price != CONFLICT:
                    route_prices[route].add(price)
        candidates = {route for route, found in route_prices.items() if len(found) == 1}
        for route in candidates:
            pairs = offered.get(route)
            if not pairs:
                continue
            table = tables[route]
            if all(table.get(pair) == next(iter(route_prices[route])) for pair in pairs):
                verified[slug + ":" + route] = next(iter(route_prices[route]))
    return verified


BUCKET_COUNT = 32


def write_fares(public, fares):
    """乗車ゾーン番号の剰余で base と路線別の差分を同じファイルに置く。"""
    def write(path, value):
        path.write_text(json.dumps(value, separators=(",", ":"), sort_keys=True) + "\n")

    version = fares["dataVersion"]
    buckets = [{"dataVersion": version, "base": {}, "over": {}} for _ in range(BUCKET_COUNT)]
    for origin, row in fares["base"].items():
        buckets[origin % BUCKET_COUNT]["base"][origin] = row
    for route, rows in fares["over"].items():
        for origin, row in rows.items():
            bucket = buckets[origin % BUCKET_COUNT]
            bucket["over"].setdefault(route, {})[origin] = row

    directory = public / "fares-buckets"
    directory.mkdir(exist_ok=True)
    for number, bucket in enumerate(buckets):
        write(directory / f"fares-{number}.json", bucket)
    write(public / "fares-index.json", {"dataVersion": version, "flat": fares["flat"],
                                        "zones": fares["zones"], "bucketCount": BUCKET_COUNT})


def main(directory):
    check_feeds(directory)
    data = json.loads((ROOT / "public/data.json").read_text())
    # route-map.json は {"version": ..., "entries": [...]} の形。
    # 一覧は entries から取り出し、版が時刻表と一致する時だけ使う
    # （版の違う対応表で作ると、並び順のずれで別路線の運賃になる）。
    route_map_file = json.loads((ROOT / "public/route-map.json").read_text())
    if route_map_file.get("version") != data.get("version"):
        raise SystemExit("route-map.json の版が data.json と一致しません"
                         "（build-trip-map.py を先に実行してください）")
    route_map = route_map_file["entries"]
    feeds = {slug: feed_tables(directory, slug) for slug in FEEDS}

    # ゾーン通し番号（slug:zone_id のソート順で固定する）
    zone_keys = sorted({slug + ":" + zone
                        for slug, (_t, _o, stop_zone) in feeds.items()
                        for zone in stop_zone.values()})
    zone_index = {key: i for i, key in enumerate(zone_keys)}
    zone_slug = [key.split(":", 1)[0] for key in zone_keys]
    zone_name = [key.split(":", 1)[1] for key in zone_keys]
    zones = []
    for stop in data["stops"]:
        slug, _, stop_id = stop["id"].partition(":")
        zone = feeds[slug][2].get(stop_id)
        zones.append(zone_index[slug + ":" + zone] if zone else -1)

    # data 路線ごとに、提供ペアと確定金額を作る
    route_pairs = {}   # route index -> {(oz, dz): price or None}
    for index, route_ids in enumerate(route_map):
        offered = set()
        for route_id in route_ids or ():
            slug, _, base_id = route_id.partition(":")
            for origin, destination in feeds[slug][1].get(base_id, ()):
                offered.add((zone_index[slug + ":" + origin], zone_index[slug + ":" + destination]))
        if not offered:
            continue
        prices = {}
        for pair in offered:
            slug = zone_slug[pair[0]]
            key = (zone_name[pair[0]], zone_name[pair[1]])
            values = set()
            conflict = False
            for route_id in route_ids:
                route_slug, _, base_id = route_id.partition(":")
                if route_slug != slug:
                    continue
                value = feeds[slug][0].get(base_id, {}).get(key)
                if value == CONFLICT:
                    conflict = True
                elif value is not None:
                    values.add(value)
            prices[pair] = values.pop() if not conflict and len(values) == 1 else None
        route_pairs[index] = prices

    # base: そのペアに金額を持つ全 data 路線で一致した金額
    base_values = defaultdict(set)
    for prices in route_pairs.values():
        for pair, price in prices.items():
            if price is not None:
                base_values[pair].add(price)
    base = {}
    for (oz, dz), values in base_values.items():
        if len(values) == 1:
            base.setdefault(oz, {})[dz] = values.pop()

    # over: base と違う路線だけ差分を持つ（確定できないペアは 0 でマスク）
    over = {}
    covered = 0
    total = 0
    for index, prices in route_pairs.items():
        diff = {}
        for (oz, dz), price in prices.items():
            total += 1
            base_price = base.get(oz, {}).get(dz)
            if price is not None:
                covered += 1
                if price != base_price:
                    diff.setdefault(oz, {})[dz] = price
            elif base_price is not None:
                diff.setdefault(oz, {})[dz] = 0
        if diff:
            over[index] = diff

    verified = verified_flat_fares(feeds)
    flat = {}
    for index, route_ids in enumerate(route_map):
        if not route_ids:
            continue
        if all(route_id in verified for route_id in route_ids):
            values = {verified[route_id] for route_id in route_ids}
            if len(values) == 1:
                flat[index] = values.pop()

    result = {"dataVersion": data.get("version", ""), "flat": flat,
              "zones": zones, "base": base, "over": over}
    write_fares(ROOT / "public", result)
    print(f"flat: {len(flat)}/{len(data['routes'])} routes")
    if total:
        priced_routes = sum(1 for p in route_pairs.values()
                            if any(v is not None for v in p.values()))
        print(f"zone pairs: {covered}/{total} offered pairs priced "
              f"({covered / total:.1%}) on {priced_routes} routes")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
