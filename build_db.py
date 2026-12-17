"""Import the four Bus Vision GTFS-JP feeds into one SQLite snapshot."""
import argparse
import csv
import io
import os
import sqlite3
import sys
import tempfile
import warnings
import unicodedata
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
DB = ROOT / "data/bus.sqlite"
BASE = "https://km.bus-vision.jp"
FEEDS = {
    "kumabus": "熊本バス",
    "toshibus": "熊本都市バス",
    "sankobus": "九州産交バス・産交バス",
    "dentetsu": "熊本電鉄バス",
}
WEEKDAYS = "monday tuesday wednesday thursday friday saturday sunday".split()


def seconds(value):
    hours, minutes, seconds = map(int, value.split(":"))
    return hours * 3600 + minutes * 60 + seconds


def normalize(value):
    value = unicodedata.normalize("NFKC", value).casefold().strip()
    return "".join(chr(ord(c) + 96) if "ぁ" <= c <= "ゖ" else c for c in value)


# Keep identifiers intact within each feed and prefix API IDs at the boundary.
TABLES = {
    "agency": ("agency_id agency_name agency_url agency_timezone", "agency_id"),
    "stops": ("stop_id stop_name stop_lat:REAL stop_lon:REAL platform_code", "stop_id"),
    "routes": ("route_id agency_id route_short_name route_long_name", "route_id"),
    "trips": ("trip_id route_id service_id trip_headsign", "trip_id"),
    "stop_times": (
        "trip_id stop_sequence:INTEGER stop_id arrival_time departure_time "
        "pickup_type:INTEGER drop_off_type:INTEGER stop_headsign arrival_sec:INTEGER departure_sec:INTEGER",
        "trip_id, stop_sequence",
    ),
    "calendar": ("service_id " + " ".join(WEEKDAYS) + " start_date end_date", "service_id"),
    "calendar_dates": ("service_id date exception_type:INTEGER", "service_id, date"),
    "feed_info": ("feed_publisher_name feed_publisher_url feed_lang feed_start_date feed_end_date feed_version", ""),
}


def records(archive, table):
    try:
        source = archive.open(f"{table}.txt")
    except KeyError:
        if table == "calendar_dates":
            print(f"::warning::【警告】{archive.filename}: calendar_dates.txt がありません。"
                  "例外日なしで生成を続行します。", file=sys.stderr)
            return
        if table in {"calendar", "feed_info", "translations"}:
            return
        raise
    with io.TextIOWrapper(source, encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream)


def values(archive, table, slug, columns):
    for row in records(archive, table):
        if table == "stop_times":
            for field in ("arrival", "departure"):
                time = row.get(f"{field}_time")
                row[f"{field}_sec"] = seconds(time) if time else None
        yield (slug, *(row.get(column) or None for column in columns))


def import_feed(db, directory, slug):
    with ZipFile(directory / f"{slug}.zip") as archive:
        for table, (spec, _) in TABLES.items():
            columns = [column.split(":")[0] for column in spec.split()]
            placeholders = ",".join("?" for _ in range(len(columns) + 1))
            db.executemany(f"INSERT INTO {table} VALUES ({placeholders})",
                           values(archive, table, slug, columns))
        by_name = {}
        for stop_id, name in db.execute("SELECT stop_id, stop_name FROM stops WHERE slug=?", (slug,)):
            by_name.setdefault(name, []).append(stop_id)
        aliases = {(slug, stop_id, normalize(name))
                   for name, ids in by_name.items() for stop_id in ids}
        for row in records(archive, "translations"):
            translation = row.get("translation")
            if not translation:
                continue
            if row.get("table_name"):
                if row["table_name"] != "stops" or row.get("field_name") != "stop_name":
                    continue
                ids = [row["record_id"]] if row.get("record_id") else by_name.get(row.get("field_value"), [])
            else:
                ids = by_name.get(row.get("trans_id"), [])
            aliases.update((slug, stop_id, normalize(translation)) for stop_id in ids)
        db.executemany("INSERT INTO stop_aliases VALUES (?,?,?)", aliases)


def build(directory, output):
    for path in sorted(directory.glob("*.zip")):
        if path.stem not in FEEDS and path.stem != "shiden":
            warnings.warn(f"未登録の事業者の可能性があります。対象外: {path}")
    fd, temporary = tempfile.mkstemp(dir=output.parent, prefix=".bus-", suffix=".sqlite")
    os.close(fd)
    try:
        db = sqlite3.connect(temporary)
        try:
            with db:
                for table, (spec, key) in TABLES.items():
                    fields = ", ".join(column.replace(":", " ") if ":" in column else f"{column} TEXT"
                                       for column in spec.split())
                    primary = f", PRIMARY KEY (slug, {key})" if key else ""
                    db.execute(f"CREATE TABLE {table} (slug TEXT NOT NULL, {fields}{primary})")
                db.execute("CREATE TABLE stop_aliases (slug TEXT, stop_id TEXT, name TEXT, PRIMARY KEY (slug, stop_id, name))")
                for slug in FEEDS:
                    import_feed(db, directory, slug)
                db.execute("CREATE INDEX stop_times_stop ON stop_times (slug, stop_id, departure_sec)")
                db.execute("CREATE INDEX trips_service ON trips (slug, service_id)")
                db.execute("CREATE INDEX calendar_dates_day ON calendar_dates (date, slug, service_id)")
        finally:
            db.close()
        os.replace(temporary, output)
    finally:
        Path(temporary).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=ROOT / "data")
    args = parser.parse_args()
    build(args.input, DB)
