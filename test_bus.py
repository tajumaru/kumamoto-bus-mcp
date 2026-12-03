import sqlite3
import unittest
from contextlib import closing
from datetime import datetime

from build_db import FEEDS, seconds
from server import JST, connect, matches, schedule


class BusTests(unittest.TestCase):
    def test_feed_counts(self):
        with closing(connect()) as db:
            for table, floor in (("stops", 100), ("trips", 1000)):
                counts = dict(db.execute(f"SELECT slug, count(*) FROM {table} GROUP BY slug"))
                self.assertEqual(set(counts), set(FEEDS))
                for slug, count in counts.items():
                    with self.subTest(table=table, slug=slug):
                        self.assertGreater(count, floor)
            self.assertTrue(matches(db, "さくらまちばすたーみなる"))

    def test_seconds(self):
        self.assertEqual(seconds("00:00:00"), 0)
        self.assertEqual(seconds("25:30:07"), 91807)

    def test_last_bus_and_midnight(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory = sqlite3.Row
            db.executescript("""
                CREATE TABLE stops (slug, stop_id);
                CREATE TABLE stop_aliases (slug, stop_id, name);
                CREATE TABLE trips (slug, trip_id, route_id, service_id, trip_headsign);
                CREATE TABLE routes (slug, route_id, route_short_name, route_long_name);
                CREATE TABLE stop_times (slug, trip_id, stop_id, departure_sec, departure_time,
                    pickup_type, stop_headsign, stop_sequence);
                CREATE TABLE calendar (slug, service_id, start_date, end_date, wednesday, thursday);
                CREATE TABLE calendar_dates (slug, service_id, date, exception_type);
                INSERT INTO stops VALUES ('kumabus','a');
                INSERT INTO routes VALUES ('kumabus','r','R','Route');
                INSERT INTO trips VALUES
                    ('kumabus','previous','r','regular','A'),
                    ('kumabus','today','r','added','A');
                INSERT INTO stop_times VALUES
                    ('kumabus','previous','a',91800,'25:30:00',0,NULL,1),
                    ('kumabus','today','a',79200,'22:00:00',0,NULL,1);
                INSERT INTO calendar VALUES ('kumabus','regular','20261202','20261203','1','1');
                INSERT INTO calendar_dates VALUES
                    ('kumabus','regular','20261203',2),
                    ('kumabus','added','20261203',1);
                INSERT INTO trips VALUES ('kumabus','removed_today','r','removed_today','A');
                INSERT INTO stop_times VALUES ('kumabus','removed_today','a',82800,'23:00:00',0,NULL,1);
                INSERT INTO calendar VALUES ('kumabus','removed_today','20261203','20261203','0','1');
                INSERT INTO calendar_dates VALUES ('kumabus','removed_today','20261203',2);
            """)
            result = schedule(db, "kumabus:a", None, datetime(2026, 12, 3, 1, tzinfo=JST), 5)
            self.assertEqual([bus["departure_time"] for bus in result["upcoming"]], ["25:30:00", "22:00:00"])
            self.assertEqual(result["upcoming"][0]["departure_at"], "2026-12-03T01:30:00+09:00")
            self.assertEqual(result["last_bus"]["departure_time"], "22:00:00")
            late = schedule(db, "kumabus:a", None, datetime(2026, 12, 3, 23, tzinfo=JST), 5)
            self.assertEqual(late["upcoming"], [])
            self.assertEqual(late["last_bus"]["departure_time"], "22:00:00")


if __name__ == "__main__":
    unittest.main()
