#!/usr/bin/env python3
"""GTFS 4フィードから public/data.json を生成する（再構築版）。

元の生成スクリプトが失われていたため、現行 data.json と GTFS フィードの
突き合わせから仕様を逆推定して再実装した。再現している仕様は次のとおり。

- 対象フィードは km.bus-vision.jp の kumabus / toshibus / sankobus /
  dentetsu。zip を置いたディレクトリを引数で受ける。
- stops: 全フィードの stops.txt を統合。id は "slug:stop_id"。
  並びは slug 昇順 → stop_name → stop_id（いずれも文字列順）。
  yomi は add-yomi.py の to_yomi で付ける（import できなければ空文字。
  その場合は後段で add-yomi.py を実行すること）。
- routes: 全フィードの routes.txt の行そのもの（名前は route_long_name、
  空なら route_short_name）。並びは slug 昇順 → route_id 昇順。
  名前の重複はそのまま残る（route_id 違いの同名路線は別エントリ）。
- groups: calendar.txt の行が作る (slug, 曜日マスク, start, end,
  追加日, 除外日) の組。calendar_dates の exception_type 1 が追加日、
  2 が除外日。並びはフィード順（kumabus, toshibus, sankobus, dentetsu）
  × calendar.txt の出現順。
- trips: service_id が calendar.txt に無い便のうち、calendar_dates の
  追加日だけに載る便（特定日だけ走る臨時便）は、曜日マスク無し・
  追加日だけのグループを作って取り込む。追加日も無い service の便は
  除外する。残りの便が data の trips になり、並びは slug 昇順 →
  trip_id 昇順。便のパターンは stop_times を stop_sequence 順に並べた
  [stop index, 分] の列で、分は departure_time（無ければ arrival_time）
  の時×60＋分（秒は捨てる）。降車できない停車（drop_off_type が "1"、
  空港リムジン等の乗車専用区間）には3番目の要素 1 を付ける
  （[stop index, 分, 1]）。同じ停留所・同じ時刻が連続する行は、
  同じ乗車機会の二重登録として1件にまとめる。
- heads: 行き先（trip_headsign）の初出順。走査はフィード順 ×
  trips.txt の出現順で、対象は除外されなかった便のみ。
- times: stop_times.txt をフィード順 × ファイル順に走査し、乗車できる
  停車（pickup_type が "1" でないもの）だけを行にする。降車専用停留所は
  ここには現れない（便のパターンには残る）。キーの出現順は走査順、
  各 (バス停, グループ) の行は [分, route, head, trip] の昇順に並べる。

使い方:
    python3 export-data.py <zipのあるディレクトリ> [出力先]
    出力先の既定は ../public/data.json
"""
import csv
import hashlib
import io
import json
import sys
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile

from gtfs_inputs import FEEDS, check_feeds, warn_missing_dates

from seasonal_closures import apply_closures, apply_day_patterns, load_closures, load_overrides

WEEK = "monday tuesday wednesday thursday friday saturday sunday".split()
ROOT = Path(__file__).resolve().parents[1]

try:
    import importlib.util
    _spec = importlib.util.spec_from_file_location(
        "add_yomi", Path(__file__).with_name("add-yomi.py"))
    _add_yomi = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_add_yomi)
    to_yomi = _add_yomi.to_yomi
except Exception:  # pykakasi が無い環境では空文字（後段の add-yomi.py で付ける）
    def to_yomi(name):
        return ""


def read(archive, name):
    if name + ".txt" not in archive.namelist():
        return []
    return list(csv.DictReader(io.StringIO(archive.read(name + ".txt").decode("utf-8-sig"))))


def minutes(value):
    hour, minute, _ = map(int, value.split(":"))
    return hour * 60 + minute


def read_calendar(archive, patterns):
    calendar = read(archive, "calendar")
    exceptions = defaultdict(lambda: ([], []))
    for row in read(archive, "calendar_dates"):
        exceptions[row["service_id"]][int(row["exception_type"]) - 1].append(row["date"])

    for row in calendar:
        service = row["service_id"]
        mask = "".join(row[day] for day in WEEK)
        exceptions[service] = apply_day_patterns(
            mask, row["start_date"], row["end_date"], *exceptions[service], patterns)
    return calendar, exceptions


def export_tram(feed, output):
    # 試作と同じ GTFS の停車順・運行日を、バスの索引とは独立して保存する。
    # 停車行は [電停番号, 到着秒, 別の発車秒または0, 乗降制限]。
    import runpy
    tram_flat_fare = runpy.run_path(str(Path(__file__).with_name("build-fares.py")))["tram_flat_fare"]

    def seconds(value):
        hour, minute, second = map(int, value.split(":"))
        return hour * 3600 + minute * 60 + second

    with ZipFile(feed) as archive:
        warn_missing_dates(archive)
        has_dates = "calendar_dates.txt" in archive.namelist()
        info, = read(archive, "feed_info")
        calendar, exceptions = read_calendar(archive, load_overrides()["dayPatterns"].get("shiden", {}))
        groups = {}
        for row in calendar:
            groups[row["service_id"]] = dict(start=row["start_date"], end=row["end_date"],
                                             mask="".join(row[day] for day in WEEK), add=[], rem=[])
        for service_id, (add, rem) in exceptions.items():
            group = groups.setdefault(service_id, dict(start="", end="", mask="0000000"))
            group.update(add=add, rem=rem)
        group_indices = {key: idx for idx, key in enumerate(groups)}
        stops = [dict(id="shiden:" + row["stop_id"], name=row["stop_name"],
                      lat=float(row["stop_lat"]), lon=float(row["stop_lon"]))
                 for row in read(archive, "stops") if row.get("location_type", "") in ("", "0")]
        stop_indices = {stop["id"][7:]: idx for idx, stop in enumerate(stops)}
        routes = {}
        for row in read(archive, "routes"):
            routes[row["route_id"]] = [row["route_long_name"] or row["route_short_name"], "#" + row["route_color"]]
        route_indices = {key: idx for idx, key in enumerate(routes)}
        calls = defaultdict(list)
        for row in read(archive, "stop_times"):
            arr = seconds(row["arrival_time"])
            dep = seconds(row["departure_time"])
            flags = (row.get("pickup_type") == "1") | ((row.get("drop_off_type") == "1") << 1)
            call = [stop_indices[row["stop_id"]], arr, dep if dep != arr else 0, flags]
            while len(call) > 2 and call[-1] == 0:
                call.pop()
            calls[row["trip_id"]].append((int(row["stop_sequence"]), call))
        trips = [[group_indices[row["service_id"]], route_indices[row["route_id"]], row["trip_headsign"],
                  [call for _, call in sorted(calls[row["trip_id"]])]]
                 for row in read(archive, "trips")
                 # 例外表がなければ、追加日だけで走る市電の便には運行日がない。
                 if row["service_id"] in group_indices or has_dates]
        # 年末年始の特別ダイヤは GTFS にサービス自体が無いため、公式時刻表から
        # 起こした固定データ (tram-special.json) を専用グループとして足す。
        # 対象日は他の全グループの rem に入れ、専用グループだけが走るようにする。
        special_file = Path(__file__).with_name("tram-special.json")
        if special_file.exists():
            special = json.loads(special_file.read_text(encoding="utf-8"))
            special_dates = set(special["dates"])
            for group in groups.values():
                group["rem"] = sorted(set(group["rem"]) | special_dates)
            special_group = len(groups)
            groups["__special__"] = dict(start=info["feed_start_date"], end=info["feed_end_date"],
                                         mask="0000000", add=sorted(special_dates), rem=[])
            for trip in special["trips"]:
                encoded = []
                last = len(trip["calls"]) - 1
                for pos, (stop_idx, sec) in enumerate(trip["calls"]):
                    flags = (2 if pos == 0 else 0) | (1 if pos == last else 0)
                    call = [stop_idx, sec, 0, flags]
                    while len(call) > 2 and call[-1] == 0:
                        call.pop()
                    encoded.append(call)
                trips.append([special_group, route_indices[trip["route"]], trip["headsign"], encoded])
        payload = dict(start=info["feed_start_date"], end=info["feed_end_date"],
                       fare=tram_flat_fare(archive), stops=stops, routes=list(routes.values()),
                       groups=list(groups.values()), trips=trips)
    output.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"市電 {len(stops)} 電停レコード / {len(trips)} 便 -> {output}")


def main(directory, output):
    check_feeds(directory)
    closures = load_closures()
    overrides = load_overrides()
    archives = {slug: ZipFile(directory / (slug + ".zip")) for slug in FEEDS}
    try:
        feeds = {}
        for slug in FEEDS:
            archive = archives[slug]
            calendar, exceptions = read_calendar(archive, overrides["dayPatterns"].get(slug, {}))
            feeds[slug] = {
                "stops": read(archive, "stops"),
                "routes": read(archive, "routes"),
                "trips": read(archive, "trips"),
                "calendar": calendar,
                "stop_times": read(archive, "stop_times"),
                "exceptions": exceptions,
            }
    finally:
        for archive in archives.values():
            archive.close()

    # --- groups（フィード順 × calendar.txt 出現順） ---
    groups = []
    group_indices = {}
    service_group = {}  # (slug, service_id) -> calendar key

    def register_group(key):
        if key not in group_indices:
            group_indices[key] = len(groups)
            groups.append(dict(slug=key[0], mask=key[1], start=key[2], end=key[3],
                               add=list(key[4]), rem=list(key[5])))
        return group_indices[key]

    def group_key(slug, row, exceptions):
        add, rem = exceptions[row["service_id"]]
        return (slug, "".join(row[day] for day in WEEK), row["start_date"], row["end_date"],
                tuple(sorted(add)), tuple(sorted(rem)))

    for slug in FEEDS:
        for row in feeds[slug]["calendar"]:
            key = group_key(slug, row, feeds[slug]["exceptions"])
            service_group[(slug, row["service_id"])] = key
            register_group(key)

    # --- calendar_dates の追加日だけに載る service（臨時便） ---
    # calendar.txt に無い service は通常の曜日パターンを持たない。
    # 追加日（exception_type 1）があるものは、曜日マスク無しで追加日
    # だけを add に持つグループを作る。画面の runsOn は add の日付で
    # 運行すると判定するので、通常のグループと同じに扱える。追加日が
    # 無い service（除外日だけ）は走る日が無いので取り込まない
    # （レビュー第4弾・中7）。
    for slug in FEEDS:
        known = {row["service_id"] for row in feeds[slug]["calendar"]}
        for service_id in sorted(feeds[slug]["exceptions"]):
            if service_id in known:
                continue
            add, rem = feeds[slug]["exceptions"][service_id]
            if not add:
                continue
            dates = sorted(add + rem)
            key = (slug, "0000000", dates[0], dates[-1],
                   tuple(sorted(add)), tuple(sorted(rem)))
            service_group[(slug, service_id)] = key
            register_group(key)

    # --- stops（slug 昇順 → 名前 → stop_id） ---
    stops = []
    for slug in sorted(FEEDS):
        for row in feeds[slug]["stops"]:
            stops.append({
                "id": slug + ":" + row["stop_id"],
                "name": row["stop_name"],
                "lat": float(row["stop_lat"]),
                "lon": float(row["stop_lon"]),
                "agency": slug,
                "pf": row.get("platform_code") or "",
            })
    stops.sort(key=lambda stop: (stop["agency"], stop["name"], stop["id"]))
    stop_indices = {}
    for index, stop in enumerate(stops):
        stop["yomi"] = to_yomi(stop["name"])
        stop_indices[stop["id"]] = index

    # --- routes（slug 昇順 → route_id 昇順） ---
    routes = []
    route_indices = {}  # (slug, route_id) -> route index
    for slug in sorted(FEEDS):
        for row in sorted(feeds[slug]["routes"], key=lambda r: r["route_id"]):
            route_indices[(slug, row["route_id"])] = len(routes)
            routes.append(row["route_long_name"] or row["route_short_name"])

    # --- 対象便の確定（calendar に無い service の便は除外） ---
    included = {}  # slug -> [trip rows]
    for slug in FEEDS:
        included[slug] = [trip for trip in feeds[slug]["trips"]
                          if (slug, trip["service_id"]) in service_group]

    # --- heads（フィード順 × trips.txt 出現順の初出） ---
    heads = []
    head_indices = {}
    for slug in FEEDS:
        for trip in included[slug]:
            head = trip["trip_headsign"]
            if head not in head_indices:
                head_indices[head] = len(heads)
                heads.append(head)

    # --- trips（slug 昇順 → trip_id 昇順） ---
    calls = defaultdict(list)  # (slug, trip_id) -> [(sequence, stop_id, minutes, pickup, drop)]
    for slug in FEEDS:
        for row in feeds[slug]["stop_times"]:
            time = row["departure_time"] or row["arrival_time"]
            if time:
                calls[(slug, row["trip_id"])].append(
                    (int(row["stop_sequence"]), row["stop_id"], minutes(time),
                     row.get("pickup_type") or "0", row.get("drop_off_type") or "0"))
    trips = []
    trip_indices = {}  # (slug, trip_id) -> trip index
    trip_meta = {}     # trip index -> (group index, route index, head index)
    for slug in sorted(FEEDS):
        for trip in sorted(included[slug], key=lambda t: t["trip_id"]):
            ordered = sorted(calls[(slug, trip["trip_id"])])
            pattern = []
            for _, stop_id, minute, _, drop in ordered:
                entry = [stop_indices[slug + ":" + stop_id], minute]
                # 降車できない停車（乗車専用区間）は3番目の要素で示す。
                if drop == "1":
                    entry.append(1)
                # 同じ停留所・同じ時刻が連続する行は、同じ乗車機会の
                # 二重登録なので1件にまとめる。別の時刻に同じ停留所へ
                # 戻る便（周回など）は残す（レビュー第4弾・中6）。
                if pattern and pattern[-1] == entry:
                    continue
                pattern.append(entry)
            trip_indices[(slug, trip["trip_id"])] = len(trips)
            route = route_indices[(slug, trip["route_id"])]
            key = service_group[(slug, trip["service_id"])]
            # 共有グループは保持し、運休対象の便だけ別グループに割り当てる。
            trip_meta[len(trips)] = (
                register_group(apply_closures(key, routes[route], closures, overrides["suspensions"],
                                              (stops[call[0]]["name"] for call in pattern))),
                route,
                head_indices[trip["trip_headsign"]],
            )
            trips.append(pattern)

    # --- times（フィード順 × stop_times.txt ファイル順に走査） ---
    times = {}
    for slug in FEEDS:
        trip_by_id = {trip["trip_id"]: trip for trip in included[slug]}
        for row in feeds[slug]["stop_times"]:
            trip = trip_by_id.get(row["trip_id"])
            time = row["departure_time"] or row["arrival_time"]
            if trip is None or not time or (row.get("pickup_type") or "0") == "1":
                continue
            trip_index = trip_indices[(slug, row["trip_id"])]
            group, route, head = trip_meta[trip_index]
            stop_id = slug + ":" + row["stop_id"]
            by_group = times.setdefault(stop_id, {})
            by_group.setdefault(group, []).append(
                [minutes(time), route, head, trip_index])
    for by_group in times.values():
        for group, rows in by_group.items():
            rows.sort()  # [分, route, head, trip] の昇順
            # 停車順の重複と同じ根で、同じ行が二重に入っていたら落とす。
            by_group[group] = [row for i, row in enumerate(rows)
                               if i == 0 or row != rows[i - 1]]
    # 発車のないバス停も空の一覧として収録する。項目の有無で
    # 「発車が無い」と「データが欠けている」を区別できるようにする
    # ため（画面側は分割ファイルの項目がそろっているかを確認し、
    # 欠けていれば時刻表本体へ切り替える。レビュー第5弾・中2）。
    for stop in stops:
        times.setdefault(stop["id"], {})

    data = {
        "stops": stops,
        "routes": routes,
        "heads": heads,
        "groups": groups,
        "trips": trips,
        "times": times,
    }
    content = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    output.write_text(content, encoding="utf-8")
    write_chunks(output, data, hashlib.sha256(content.encode("utf-8")).hexdigest())
    rows = sum(len(rows) for by_group in times.values() for rows in by_group.values())
    print(f"stops {len(stops)} / routes {len(routes)} / heads {len(heads)} / "
          f"groups {len(groups)} / trips {len(trips)} / times {rows} 行 -> {output}")


def write_chunks(output, data, version):
    # 分割数は種類ごとに持つ。trips は1バス停分でも複数ファイルに
    # 散らばり、初回表示の転送を押し上げていたため細かくする
    # （画面側は lite の chunkCount / tripChunkCount と対応させる）。
    for kind, keys, values, count in (
        ("times", [stop["id"] for stop in data["stops"]], data["times"], 32),
        ("trips", list(range(len(data["trips"]))), data["trips"], 256),
    ):
        directory = output.parent / f"{kind}-chunks"
        directory.mkdir(exist_ok=True)
        buckets = [{} for _ in range(count)]
        for index, key in enumerate(keys):
            # times は発車のないバス停も空の一覧で必ず収録する
            # （項目の有無で欠けを判定するため。レビュー第5弾・中2）。
            buckets[index * count // len(keys)][key] = values.get(key, {}) if kind == "times" else values[key]
        for index, bucket in enumerate(buckets):
            payload = {"version": version, kind: bucket}
            (directory / f"{kind}-{index}.json").write_text(
                json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
            )


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--tram":
        export_tram(Path(sys.argv[2]), Path(sys.argv[3]))
        sys.exit(0)
    if sys.argv[1:2] == ["--chunks-only"]:
        output = Path(sys.argv[2])
        data = json.loads(output.read_text(encoding="utf-8"))
        write_chunks(output, data, data["version"])
        sys.exit(0)
    directory = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")
    output = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / "public/data.json"
    main(directory, output)
