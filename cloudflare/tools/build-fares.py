"""Build fares.json: data route index -> flat fare in JPY.

熊本のバス運賃は原則として対キロ区間制で、運賃は乗車・降車の停留所の
組み合わせで決まる（fare_rules は route × origin × destination）。
そのため「路線 → 金額」の対応付けは一般にはできない。

例外として、全区間均一運賃の路線だけは路線単位で金額を出せる。
ここでは次の2条件を両方満たした路線だけを「均一」と認定する
（どちらか一方でも欠けたら出さない）:

1. その路線の fare_rules の価格が全て同一である。
2. その路線の便が実際に提供する乗降ペア（stop_times の停車順から
   作る origin → destination の全組み合わせ）が、全て fare_rules に
   存在する。= 時刻表で乗れる区間の運賃が表に欠けていない。

data.json の路線（route_long_name 単位）は複数の GTFS route を
含むことがあるので、route-map.json の GTFS route が全て認定済みで
金額も一致した場合だけ、その路線に運賃を付ける。
"""
import csv
import io
import json
import re
import sys
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SLUGS = ("kumabus", "toshibus", "sankobus", "dentetsu")


def read(archive, name):
    if name + ".txt" not in archive.namelist():
        return []
    return csv.DictReader(io.StringIO(archive.read(name + ".txt").decode("utf-8-sig")))


def base_route_id(route_id):
    return re.sub(r"_\d{8}$", "", route_id)


def verified_flat_fares(directory):
    """Return {"slug:route_id": price} for provably flat GTFS routes."""
    verified = {}
    for slug in SLUGS:
        with ZipFile(directory / (slug + ".zip")) as archive:
            prices = {row["fare_id"]: int(row["price"]) for row in read(archive, "fare_attributes")}
            fare_pairs = set()
            route_prices = defaultdict(set)
            for row in read(archive, "fare_rules"):
                price = prices.get(row["fare_id"])
                if price is None:
                    continue
                route = base_route_id(row["route_id"])
                fare_pairs.add((route, row["origin_id"], row["destination_id"]))
                route_prices[route].add(price)
            candidates = {route for route, found in route_prices.items() if len(found) == 1}
            if not candidates:
                continue
            trip_route = {row["trip_id"]: base_route_id(row["route_id"]) for row in read(archive, "trips")}
            sequences = defaultdict(list)
            for row in read(archive, "stop_times"):
                sequences[row["trip_id"]].append((int(row["stop_sequence"]), row["stop_id"]))
            offered = defaultdict(set)
            for trip_id, calls in sequences.items():
                route = trip_route.get(trip_id)
                if route not in candidates:
                    continue
                stops = [stop for _, stop in sorted(calls)]
                for i in range(len(stops)):
                    for j in range(i + 1, len(stops)):
                        offered[route].add((stops[i], stops[j]))
            for route in candidates:
                pairs = offered.get(route)
                if not pairs:
                    continue
                if all((route, origin, destination) in fare_pairs for origin, destination in pairs):
                    verified[slug + ":" + route] = next(iter(route_prices[route]))
    return verified


def main(directory):
    data = json.loads((ROOT / "public/data.json").read_text())
    route_map = json.loads((ROOT / "public/route-map.json").read_text())
    verified = verified_flat_fares(directory)
    fares = {}
    for index, route_ids in enumerate(route_map):
        if not route_ids:
            continue
        if all(route_id in verified for route_id in route_ids):
            values = {verified[route_id] for route_id in route_ids}
            if len(values) == 1:
                fares[index] = values.pop()
    print(f"{len(fares)}/{len(data['routes'])} routes have a verified flat fare")
    (ROOT / "public/fares.json").write_text(
        json.dumps(fares, separators=(",", ":"), sort_keys=True) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
