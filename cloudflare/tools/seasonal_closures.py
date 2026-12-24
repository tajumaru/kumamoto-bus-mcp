"""Recurring route closures shared by the timetable and GTFS ID exports."""

import json
import sys
from datetime import date, timedelta
from pathlib import Path


def load_closures():
    return json.loads(Path(__file__).with_name("seasonal-periods.json").read_text(encoding="utf-8"))["closures"]


def load_overrides():
    path = Path(__file__).with_name("service-overrides.json")
    if not path.exists():
        print(f"::warning::{path} がないため運行日の上書きを省略します", file=sys.stderr)
        return {"dayPatterns": {}, "suspensions": []}
    return json.loads(path.read_text(encoding="utf-8"))


def runs_on(mask, start, end, add, rem, day):
    regular = start <= day <= end and mask[date.fromisoformat(day).weekday()] == "1"
    return day not in rem and (day in add or regular)


def apply_day_patterns(mask, start, end, add, rem, patterns):
    # 参照日も上書き対象になり得るため、判定には元の例外だけを使う。
    new_add = [day for day in add if day not in patterns]
    new_rem = [day for day in rem if day not in patterns]
    for target, rule in patterns.items():
        runs = runs_on(mask, start, end, add, rem, rule["reference"])
        (new_add if runs else new_rem).append(target)
    return new_add, new_rem


def apply_closures(key, route, closures, suspensions=(), stop_names=()):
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
    for rule in suspensions:
        if slug != rule["slug"] or not route.startswith(rule["routePrefix"]):
            continue
        stop_names = set(stop_names)
        if rule["stopName"] in stop_names and any(
            runs_on(mask, start, end, add, rem, day)
            for day in rule["dates"]
        ):
            dates.update(rule["dates"])
    return slug, mask, start, end, add, tuple(sorted(dates))
