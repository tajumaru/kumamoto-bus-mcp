"""Match the unchanged timetable to IDs in the four original GTFS ZIP files."""
import csv
import io
import json
import re
import sys
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile

from gtfs_inputs import FEEDS, check_feeds

from seasonal_closures import apply_closures, apply_day_patterns, load_closures, load_overrides

ROOT = Path(__file__).resolve().parents[1]
WEEK = "monday tuesday wednesday thursday friday saturday sunday".split()


def read(archive, name):
    if name + ".txt" not in archive.namelist():
        return []
    return csv.DictReader(io.StringIO(archive.read(name + ".txt").decode("utf-8-sig")))


def minutes(value):
    hour, minute, _ = map(int, value.split(":"))
    return hour * 60 + minute


def calendar_key(slug, mask, start, end, add, remove):
    return slug, mask, start, end, tuple(sorted(add)), tuple(sorted(remove))


def write_radar_trips(data, entries):
    # 行き先と系統番号の組を共有し、便ごとには番号だけを持つ。
    labels = {}
    trips = {}
    for groups in data["times"].values():
        for rows in groups.values():
            for _, route, head, index in rows:
                prefix, sep, _ = data["routes"][route].partition("：")
                number = prefix if sep and re.search(r"\d", prefix) else ""
                label = (data["heads"][head], number)
                for trip_id, *_ in entries[index] or ():
                    trips[trip_id] = labels.setdefault(label, len(labels))
    (ROOT / "public/trips-lite.json").write_text(
        json.dumps({"labels": list(labels), "trips": trips}, ensure_ascii=False, separators=(",", ":")) + "\n")


def main(directory):
    check_feeds(directory)
    closures = load_closures()
    overrides = load_overrides()
    data = json.loads((ROOT / "public/data.json").read_text())
    stop_indices = {stop["id"]: index for index, stop in enumerate(data["stops"])}
    group_indices = {
        calendar_key(g["slug"], g["mask"], g["start"], g["end"], g["add"], g["rem"]): i
        for i, g in enumerate(data["groups"])
    }
    signatures = {}
    for groups in data["times"].values():
        for group, rows in groups.items():
            for _, route, head, index in rows:
                signatures[index] = (int(group), data["routes"][route], data["heads"][head])
    by_pattern = defaultdict(list)
    for index, calls in enumerate(data["trips"]):
        # 停車の3番目の要素（降車可否）は突き合わせに使わない。
        by_pattern[tuple((call[0], call[1]) for call in calls)].append(index)
    matches = defaultdict(list)
    # data.routes（GTFS の route_long_name）の index ごとに、対応する
    # GTFS route_id（末尾の日付を落とし slug を前置した形）を集める。
    # アラートの informed_entity の route_id と突き合わせるための対応表。
    name_to_indices = defaultdict(list)
    for index, name in enumerate(data["routes"]):
        name_to_indices[name].append(index)
    route_ids = defaultdict(set)
    for slug in FEEDS:
        with ZipFile(directory / (slug + ".zip")) as archive:
            routes = {r["route_id"]: r["route_long_name"] or r["route_short_name"]
                      for r in read(archive, "routes")}
            for route_id, long_name in routes.items():
                base = re.sub(r"_\d{8}$", "", route_id)
                for index in name_to_indices.get(long_name, ()):
                    route_ids[index].add(slug + ":" + base)
            exceptions = defaultdict(lambda: ([], []))
            for row in read(archive, "calendar_dates"):
                exceptions[row["service_id"]][int(row["exception_type"]) - 1].append(row["date"])
            service_keys = {}
            patterns = overrides["dayPatterns"].get(slug, {})
            for row in read(archive, "calendar"):
                service = row["service_id"]
                mask = "".join(row[day] for day in WEEK)
                start, end = row["start_date"], row["end_date"]
                add, rem = apply_day_patterns(mask, start, end, *exceptions[service], patterns)
                service_keys[service] = calendar_key(slug, mask, start, end, add, rem)
            # calendar.txt に無く calendar_dates の追加日だけに載る
            # service（臨時便）も、export-data.py と同じ形のグループで
            # 引けるようにする（レビュー第4弾・中7）。
            for service_id, (add, rem) in exceptions.items():
                if service_id in service_keys or not add:
                    continue
                dates = sorted(add + rem)
                key = calendar_key(slug, "0000000", dates[0], dates[-1], add, rem)
                service_keys[service_id] = key
            calls = defaultdict(list)
            for row in read(archive, "stop_times"):
                stop = stop_indices.get(slug + ":" + row["stop_id"])
                time = row["departure_time"] or row["arrival_time"]
                if stop is not None and time:
                    calls[row["trip_id"]].append((int(row["stop_sequence"]), stop, minutes(time)))
            for trip in read(archive, "trips"):
                trip_id = trip["trip_id"]
                ordered = sorted(calls[trip_id])
                # export-data.py と同じ規則で、同じ停留所・同じ時刻が
                # 連続する行を1件にまとめてから突き合わせる。停車順の
                # 対応リストも、残した行のものだけを並べる（中6）。
                kept = []
                for seq, stop, minute in ordered:
                    if kept and kept[-1][1] == stop and kept[-1][2] == minute:
                        continue
                    kept.append((seq, stop, minute))
                pattern = tuple((stop, minute) for _, stop, minute in kept)
                key = service_keys.get(trip["service_id"])
                if key is None:
                    continue
                route = routes[trip["route_id"]]
                stop_names = (data["stops"][stop]["name"] for stop, _ in pattern)
                group = group_indices.get(apply_closures(
                    key, route, closures, overrides["suspensions"], stop_names))
                signature = (group, route, trip["trip_headsign"])
                for index in by_pattern.get(pattern, ()):
                    if signatures[index] == signature:
                        sequences = [seq for seq, _, _ in kept]
                        entry = [slug + ":" + trip_id]
                        if sequences != list(range(1, len(kept) + 1)):
                            entry.append(sequences)
                        matches[index].append(entry)
    # 対応表は時刻表の配列番号で引くため、ダイヤ改正で並びが変わると
    # 旧版の表が別の便・路線を指してしまう。時刻表の版番号を一緒に
    # 入れ、画面側は版が一致する表だけを使う。
    output = [matches.get(i) or None for i in range(len(data["trips"]))]
    print(f"{len(matches)}/{len(output)} trips matched")
    (ROOT / "public/trip-map.json").write_text(
        json.dumps({"version": data["version"], "entries": output}, separators=(",", ":")) + "\n")
    write_radar_trips(data, output)
    route_output = [sorted(route_ids.get(i) or ()) or None for i in range(len(data["routes"]))]
    print(f"{len(route_ids)}/{len(route_output)} routes matched")
    (ROOT / "public/route-map.json").write_text(
        json.dumps({"version": data["version"], "entries": route_output}, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
