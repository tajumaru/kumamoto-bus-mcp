import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "build_poi", Path(__file__).with_name("build-poi.py"))
poi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(poi)


class SalonAddressTest(unittest.TestCase):
    def test_full_address_takes_precedence(self):
        self.assertEqual(poi.salon_address({
            "addr:full": "熊本市中央区水前寺３丁目３５−２０",
            "addr:city": "別の市",
            "addr:housenumber": "99",
            "addr:building": "ビル",
            "addr:unit": "501号室",
        }), "熊本市中央区水前寺３丁目３５−２０ ビル 501号室")
        self.assertEqual(poi.salon_address({"addr:full": "菊池郡大津町室587-1"}),
                         "菊池郡大津町室587-1")

    def test_address_requires_house_number(self):
        for tags in (
            {"addr:city": "熊本市", "addr:quarter": "水前寺3丁目"},
            {"addr:full": "〒862-0950 熊本市中央区水前寺3丁目 501号室"},
            {"addr:full": "熊本市中央区水前寺3丁目 501", "addr:unit": "501号室"},
        ):
            with self.subTest(tags=tags):
                self.assertEqual(poi.salon_address(tags), "")

    def test_floor_only_number_is_not_an_address(self):
        # 実データの回帰：階数（2F）が番地として合成され「熊本県熊本市
        # 植木町2F」という住所になっていた（2026-12-13 の再生成で発見）。
        self.assertEqual(poi.salon_address({
            "addr:province": "熊本県", "addr:city": "熊本市",
            "addr:street": "植木町", "addr:housenumber": "2F",
        }), "")

    def test_osm_output_only_adds_salon_address(self):
        places = {category: {} for category in poi.CATEGORIES}
        tags = {
            "name": "テスト店", "shop": "hairdresser", "amenity": "pharmacy",
            "addr:province": "熊本県", "addr:city": "熊本市", "addr:quarter": "水前寺",
            "addr:street": "3丁目", "addr:block": "35-", "addr:housenumber": "20",
        }
        poi.classify([{"tags": tags, "lat": 32.8, "lon": 130.7}], places)
        salon, = places["salon"].values()
        pharmacy, = places["pharmacy"].values()
        self.assertEqual(salon[5], "熊本県熊本市水前寺3丁目35-20")
        self.assertEqual(pharmacy, poi.make_entry("テスト店", 32.8, 130.7))
        del tags["addr:housenumber"]
        places["salon"].clear()
        poi.classify([{"tags": tags, "lat": 32.8, "lon": 130.7}], places)
        no_address, = places["salon"].values()
        self.assertEqual(no_address, salon[:5])

    def test_extra_places_output(self):
        places = {category: {} for category in poi.CATEGORIES}
        with patch.object(poi, "in_extra_places_area", return_value=True):
            poi.add_extra_places(places)
        self.assertEqual({entry[0]: entry[5] for entry in places["salon"].values()}, {
            "脱毛サロン N_coco": "熊本市中央区水前寺3丁目35-20 グランパーク水前寺II 501号室",
            "ヘアーライフアン": "菊池郡大津町室587-1",
        })


if __name__ == "__main__":
    unittest.main()
