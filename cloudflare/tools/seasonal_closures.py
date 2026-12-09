"""Recurring route closures shared by the timetable and GTFS ID exports."""

import json
from datetime import date, timedelta
from pathlib import Path


def load_closures():
    return json.loads(Path(__file__).with_name("seasonal-periods.json").read_text(encoding="utf-8"))["closures"]


def apply_closures(key, route, closures):
    slug, mask, start, end, add, rem = key
    dates = set(rem)
    for closure in closures:
        if closure["slug"] != slug or closure["routeContains"] not in route:
            continue
        first, last = min((start, *add)), max((end, *add))
        crosses_year = closure["to"] < closure["from"]
        for year in range(int(first[:4]) - crosses_year, int(last[:4]) + 1):
            begin = date.fromisoformat(f'{year:04d}{closure["from"]}')
            finish = date.fromisoformat(f'{year + crosses_year:04d}{closure["to"]}')
            for offset in range((finish - begin).days + 1):
                day = (begin + timedelta(days=offset)).strftime("%Y%m%d")
                if start <= day <= end or day in add:
                    dates.add(day)
    return slug, mask, start, end, add, tuple(sorted(dates))
