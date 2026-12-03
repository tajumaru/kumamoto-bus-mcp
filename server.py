"""Local Streamable HTTP MCP server for Kumamoto buses."""
import math
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date, datetime, time, timedelta
from urllib.request import urlopen
from zoneinfo import ZoneInfo

from google.transit import gtfs_realtime_pb2 as rt
from mcp.server.mcpserver import MCPServer

from build_db import BASE, DB, FEEDS, WEEKDAYS, normalize

JST = ZoneInfo("Asia/Tokyo")
ATTRIBUTION = "バスきたくまさん（熊本県バス協会）・各事業者のGTFSデータを使用。熊本バス CC BY 4.0"
mcp = MCPServer("熊本バス")


def connect():
    db = sqlite3.connect(f"{DB.as_uri()}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    return db


def stop_dict(row):
    return dict(stop_id=f"{row['slug']}:{row['stop_id']}", name=row["stop_name"],
                agency=FEEDS[row["slug"]], latitude=row["stop_lat"], longitude=row["stop_lon"],
                platform=row["platform_code"])


def matches(db, query, prefer_exact=False):
    if not query.strip():
        raise ValueError("停留所名またはIDを指定してください")
    slug, sep, stop_id = query.partition(":")
    if sep and slug in FEEDS:
        return list(db.execute("SELECT * FROM stops WHERE slug=? AND stop_id=?", (slug, stop_id)))
    if prefer_exact:
        exact = list(db.execute("""SELECT s.* FROM stops s
            WHERE s.stop_id=? OR EXISTS (SELECT 1 FROM stop_aliases a
                WHERE a.slug=s.slug AND a.stop_id=s.stop_id AND a.name=?)
            ORDER BY s.slug, s.stop_id""", (query, normalize(query))))
        if exact:
            return exact
    return list(db.execute("""SELECT s.* FROM stops s
        WHERE s.stop_id=? OR EXISTS (SELECT 1 FROM stop_aliases a
            WHERE a.slug=s.slug AND a.stop_id=s.stop_id AND instr(a.name, ?) > 0)
        ORDER BY s.slug, s.stop_id""", (query, normalize(query))))


@mcp.tool()
def search_stops(query: str) -> dict[str, object]:
    """Search for bus stops by partial name or reading."""
    with closing(connect()) as db:
        rows = matches(db, query)
    return {"stops": [stop_dict(row) for row in rows[:50]], "total": len(rows),
            "attribution": ATTRIBUTION}


def limit_count(limit):
    if not 1 <= limit <= 50:
        raise ValueError("limit は1〜50で指定してください")
    return limit


def requested_time(at, service_date):
    now = datetime.now(JST)
    day = date.fromisoformat(service_date) if service_date else now.date()
    if at is None:
        return datetime.combine(day, time.min, JST) if day != now.date() else now
    clock = time.fromisoformat(at)
    if clock.tzinfo:
        raise ValueError("時刻は JST の HH:MM[:SS] で指定してください")
    return datetime.combine(day, clock, JST)


def schedule(db, origin, destination, start, limit):
    origins = matches(db, origin, prefer_exact=True)
    targets = matches(db, destination, prefer_exact=True) if destination is not None else []
    target_ids = {(r["slug"], r["stop_id"]) for r in targets}
    rows = []
    if destination is None or targets:
        for stop in origins:
            sql = """SELECT a.*, t.service_id, t.trip_headsign, r.route_short_name, r.route_long_name"""
            if destination is not None:
                sql += ", b.stop_id AS arrival_stop, b.arrival_time AS target_time, b.arrival_sec AS target_sec"
            sql += """ FROM stop_times a JOIN trips t USING (slug, trip_id)
                      JOIN routes r ON r.slug=t.slug AND r.route_id=t.route_id"""
            if destination is not None:
                sql += """ JOIN stop_times b ON b.slug=a.slug AND b.trip_id=a.trip_id
                    AND b.stop_sequence>a.stop_sequence AND b.arrival_sec>=a.departure_sec
                    AND coalesce(b.drop_off_type,0)<>1"""
            sql += """ WHERE a.slug=? AND a.stop_id=? AND a.departure_sec IS NOT NULL
                     AND coalesce(a.pickup_type,0)<>1"""
            for row in db.execute(sql, (stop["slug"], stop["stop_id"])):
                if destination is None or (row["slug"], row["arrival_stop"]) in target_ids:
                    rows.append(row)
    today = start.date()
    days = [today]
    if start.hour < 3:
        days.insert(0, today - timedelta(days=1))
    upcoming = []
    last = None
    for day in days:
        key = day.strftime("%Y%m%d")
        weekday = WEEKDAYS[day.weekday()]
        active = set(map(tuple, db.execute(f"""
            SELECT slug, service_id FROM calendar WHERE {weekday}='1' AND ? BETWEEN start_date AND end_date
            UNION SELECT slug, service_id FROM calendar_dates WHERE date=? AND exception_type=1
            EXCEPT SELECT slug, service_id FROM calendar_dates WHERE date=? AND exception_type=2
        """, (key, key, key))))
        midnight = datetime.combine(day, time.min, JST)
        seen = set()
        for row in sorted(rows, key=lambda r: (r["departure_sec"], r["slug"], r["trip_id"],
                                                r["target_sec"] if destination is not None else 0,
                                                r["stop_sequence"])):
            if (row["slug"], row["service_id"]) not in active:
                continue
            identity = (row["slug"], row["trip_id"], row["stop_sequence"])
            if identity in seen:
                continue
            seen.add(identity)
            slug = row["slug"]
            departure = midnight + timedelta(seconds=row["departure_sec"])
            bus = dict(trip_id=f"{slug}:{row['trip_id']}", stop_id=f"{slug}:{row['stop_id']}",
                       service_date=day.isoformat(), departure_time=row["departure_time"],
                       departure_at=departure.isoformat(), route=row["route_long_name"] or row["route_short_name"],
                       headsign=row["stop_headsign"] or row["trip_headsign"], agency=FEEDS[slug])
            if destination is not None:
                bus.update(arrival_stop_id=f"{slug}:{row['arrival_stop']}", arrival_time=row["target_time"],
                           arrival_at=(midnight + timedelta(seconds=row["target_sec"])).isoformat(),
                           duration_minutes=round((row["target_sec"] - row["departure_sec"]) / 60, 2))
            if day == today:
                last = bus
            if departure >= start:
                upcoming.append(bus)
    upcoming.sort(key=lambda bus: bus["departure_at"])
    return dict(service_date=today.isoformat(), from_time=start.isoformat(),
                upcoming=upcoming[:limit], last_bus=last, attribution=ATTRIBUTION)


@mcp.tool()
def next_buses(stop: str, at: str | None = None, service_date: str | None = None,
               limit: int = 5) -> dict[str, object]:
    """Find scheduled departures and the last bus. at is JST HH:MM; service_date is YYYY-MM-DD."""
    with closing(connect()) as db:
        return schedule(db, stop, None, requested_time(at, service_date), limit_count(limit))


@mcp.tool()
def direct_route(origin: str, destination: str, at: str | None = None,
                 service_date: str | None = None, limit: int = 5) -> dict[str, object]:
    """Find direct buses and the last direct bus. at is JST HH:MM; service_date is YYYY-MM-DD."""
    with closing(connect()) as db:
        return schedule(db, origin, destination, requested_time(at, service_date), limit_count(limit))


@mcp.tool()
def nearby_stops(latitude: float, longitude: float, limit: int = 10) -> dict[str, object]:
    """Find the nearest stops by great-circle distance in meters."""
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        raise ValueError("緯度または経度が範囲外です")
    limit_count(limit)
    lat = math.radians(latitude)

    def distance(row):
        other_lat = math.radians(row["stop_lat"])
        delta_lon = math.radians(row["stop_lon"] - longitude)
        a = math.sin((other_lat - lat) / 2)**2 + math.cos(lat) * math.cos(other_lat) * math.sin(delta_lon / 2)**2
        return 12_742_000 * math.asin(math.sqrt(min(1, a)))

    with closing(connect()) as db:
        candidates = sorted((distance(row), i, row) for i, row in enumerate(db.execute(
            "SELECT * FROM stops WHERE stop_lat IS NOT NULL AND stop_lon IS NOT NULL")))
    radius = 500
    while candidates and candidates[0][0] > radius:
        radius *= 2
    return dict(stops=[dict(stop_dict(row), distance_m=round(meters))
                       for meters, _, row in candidates[:limit] if meters <= radius],
                radius_m=radius, attribution=ATTRIBUTION)


def realtime(slugs, kinds):
    def fetch(job):
        slug, kind = job
        try:
            with urlopen(f"{BASE}/realtime/{slug}_{kind}_update.bin", timeout=8) as response:
                feed = rt.FeedMessage.FromString(response.read())
            if not feed.IsInitialized():
                raise ValueError("GTFS-RT の必須フィールドがありません")
            return job, feed, None
        except Exception as error:
            return job, None, dict(agency=FEEDS[slug], feed=kind, error=str(error))

    feeds, errors = {}, []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for job, feed, error in pool.map(fetch, [(s, k) for s in slugs for k in kinds]):
            if error:
                errors.append(error)
            else:
                feeds[job] = feed
    return feeds, errors


def translated(value):
    return next((item.text for item in value.translation if item.language.startswith("ja")),
                next((item.text for item in value.translation), ""))


@mcp.tool()
def service_alerts() -> dict[str, object]:
    """Return currently active GTFS-RT alerts, preferring Japanese text."""
    feeds, errors = realtime(FEEDS, ("alrt",))
    now = datetime.now(JST).timestamp()
    alerts = []
    for (slug, _), feed in feeds.items():
        for entity in feed.entity:
            if entity.is_deleted or not entity.HasField("alert"):
                continue
            alert = entity.alert
            if alert.active_period and not any(
                (not period.HasField("start") or period.start <= now)
                and (not period.HasField("end") or now < period.end)
                for period in alert.active_period
            ):
                continue
            alerts.append(dict(agency=FEEDS[slug], headline=translated(alert.header_text),
                               description=translated(alert.description_text)))
    return dict(alerts=alerts, errors=errors, attribution=ATTRIBUTION)


def trip_key(trip):
    return trip.trip_id, trip.start_date, trip.start_time


def timestamp_text(value):
    return datetime.fromtimestamp(value, JST).isoformat() if value is not None else None


def stop_update(update, stop_id, sequence):
    for item in update.stop_time_update:
        if item.HasField("stop_sequence"):
            if item.stop_sequence == sequence:
                return item
        elif item.stop_id and item.stop_id == stop_id:
            return item
    return None


def event_prediction(item, scheduled, trip_delay):
    if item is not None:
        for field in ("departure", "arrival"):
            if not item.HasField(field):
                continue
            event = getattr(item, field)
            if event.HasField("time"):
                delay = event.delay if event.HasField("delay") else (
                    event.time - int(scheduled) if scheduled is not None else None)
                return event.time, delay
            if event.HasField("delay"):
                return (scheduled + event.delay if scheduled is not None else None), event.delay
    return (scheduled + trip_delay if scheduled is not None and trip_delay is not None else None), trip_delay


@mcp.tool()
def approaching(stop: str) -> dict[str, object]:
    """Find GTFS-RT updates for a stop, with predictions and vehicle status when available."""
    with closing(connect()) as db:
        stops = matches(db, stop, prefer_exact=True)
        static = {}
        requested_ids = set()
        for row in stops:
            slug, stop_id = row["slug"], row["stop_id"]
            requested_ids.add((slug, stop_id))
            for call in db.execute("""SELECT trip_id, stop_sequence, coalesce(departure_sec, arrival_sec) AS sec
                                       FROM stop_times WHERE slug=? AND stop_id=?""", (slug, stop_id)):
                static.setdefault((slug, call["trip_id"]), []).append((stop_id, call["stop_sequence"], call["sec"]))
    feeds, errors = realtime(sorted({row["slug"] for row in stops}), ("trip", "vpos"))
    now = datetime.now(JST)
    results = []
    for slug in sorted({row["slug"] for row in stops}):
        vehicles = {}
        if (slug, "vpos") in feeds:
            for entity in feeds[slug, "vpos"].entity:
                if not entity.is_deleted and entity.HasField("vehicle") and entity.vehicle.HasField("trip"):
                    vehicles[trip_key(entity.vehicle.trip)] = entity.vehicle
        if (slug, "trip") not in feeds:
            continue
        for entity in feeds[slug, "trip"].entity:
            if entity.is_deleted or not entity.HasField("trip_update"):
                continue
            update = entity.trip_update
            trip = update.trip
            trip_id, start_date, _ = trip_key(trip)
            vehicle = vehicles.get(trip_key(trip))
            if vehicle is None:
                compatible = [v for (tid, day, clock), v in vehicles.items()
                              if tid == trip_id and tid and (not day or not start_date or day == start_date)
                              and (not clock or not trip.start_time or clock == trip.start_time)]
                if len(compatible) == 1:
                    vehicle = compatible[0]
            if start_date:
                day = datetime.strptime(start_date, "%Y%m%d").date()
            else:
                day = now.date()
            midnight = datetime.combine(day, time.min, JST).timestamp()
            calls = list(static.get((slug, trip_id), ()))
            known = {stop_id for stop_id, _, _ in calls}
            calls.extend((item.stop_id, item.stop_sequence if item.HasField("stop_sequence") else None, None)
                         for item in update.stop_time_update if (slug, item.stop_id) in requested_ids
                         and item.stop_id not in known)
            for stop_id, sequence, sec in calls:
                item = stop_update(update, stop_id, sequence)
                scheduled = midnight + sec if sec is not None and start_date else None
                if item is None and (scheduled is None or scheduled < now.timestamp()):
                    continue
                canceled = trip.schedule_relationship in (rt.TripDescriptor.CANCELED, rt.TripDescriptor.DELETED)
                skipped = item is not None and item.schedule_relationship == rt.TripUpdate.StopTimeUpdate.SKIPPED
                no_data = item is not None and item.schedule_relationship == rt.TripUpdate.StopTimeUpdate.NO_DATA
                prior_delays = [previous for previous in update.stop_time_update
                                if sequence is not None and previous.HasField("stop_sequence")
                                and previous.stop_sequence < sequence]
                trip_delay = update.delay if update.HasField("delay") else None
                if prior_delays:
                    previous = max(prior_delays, key=lambda record: record.stop_sequence)
                    if previous.schedule_relationship != rt.TripUpdate.StopTimeUpdate.SKIPPED:
                        _, trip_delay = event_prediction(previous, None, None)
                predicted, delay = event_prediction(item, scheduled, trip_delay)
                if canceled or skipped or no_data:
                    predicted, delay = None, None
                position = None
                passed = predicted is not None and predicted < now.timestamp()
                if vehicle is not None:
                    if sequence is not None and vehicle.HasField("current_stop_sequence"):
                        passed = vehicle.current_stop_sequence > sequence
                    if vehicle.HasField("position"):
                        position = dict(latitude=vehicle.position.latitude, longitude=vehicle.position.longitude,
                                        timestamp=timestamp_text(vehicle.timestamp if vehicle.HasField("timestamp") else None))
                if not (canceled or skipped or passed or predicted is not None or vehicle is not None):
                    continue
                results.append(dict(agency=FEEDS[slug], trip_id=f"{slug}:{trip_id}",
                                    stop_id=f"{slug}:{stop_id}", stop_sequence=sequence,
                                    service_date=day.isoformat() if start_date else None,
                                    scheduled_at=timestamp_text(scheduled), predicted_at=timestamp_text(predicted),
                                    delay_seconds=delay, canceled=canceled, skipped=skipped, passed=passed,
                                    vehicle_position=position))
    results.sort(key=lambda row: (row["passed"], row["predicted_at"] or row["scheduled_at"] or ""))
    return dict(updates=results, errors=errors, attribution=ATTRIBUTION)


if __name__ == "__main__":
    mcp.run(transport="streamable-http", host="127.0.0.1", port=8765,
            stateless_http=True, json_response=True)
