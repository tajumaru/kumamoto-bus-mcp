import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

from check_poi_coords import find_overlaps

spec = importlib.util.spec_from_file_location(
    "build_poi", Path(__file__).with_name("build-poi.py"))
poi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(poi)


class CoordinateOverlapTest(unittest.TestCase):
    def test_different_names_across_categories(self):
        places = {"park": [["東公園", 32.8, 130.7]],
                  "salon": [["美容室", 32.8, 130.7, "東店", "よみ", "住所"]]}
        self.assertEqual(find_overlaps(places), {
            (32.8, 130.7): [("東公園", "park"), ("美容室東店", "salon")]})

    def test_same_name_across_categories(self):
        places = {"park": [["熊本城", 32.8, 130.7]],
                  "sightseeing": [["熊本城", 32.8, 130.7, "", "くまもとじょう"]]}
        self.assertEqual(find_overlaps(places), {})

    def test_distinct_coordinates(self):
        places = {"park": [["東公園", 32.8, 130.7], ["西公園", 32.8, 130.69999],
                           ["北公園", 32.80001, 130.7]]}
        self.assertEqual(find_overlaps(places), {})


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

    @patch.object(poi, "in_prefecture", return_value=True)
    def test_osm_output_only_adds_salon_address(self, _inside):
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


class GenerationTest(unittest.TestCase):
    @patch.object(poi, "in_extra_places_area", return_value=True)
    def test_company_places(self, _inside):
        places = {category: {} for category in poi.CATEGORIES}
        poi.add_extra_places(places)
        entries = poi.dedupe_by_name(poi.dedupe(sorted(places["company"].values())))
        self.assertEqual(len(entries), 20)
        # 同じJR熊本白川ビルに入る2社もそれぞれ検索できるように残す。
        self.assertEqual({entry[0] for entry in entries if entry[1:3] == [32.7910, 130.6899]},
                         {"株式会社RKKCS", "株式会社西日本エグゼック"})


    def test_boundary_failure(self):
        with patch.object(poi.urllib.request, "urlopen", side_effect=OSError):
            with self.assertRaises(RuntimeError):
                poi.fetch_prefecture_rings()
        with patch.object(poi, "PREFECTURE_RINGS", None):
            with self.assertRaises(RuntimeError):
                poi.in_prefecture(33.3, 130.5)

    def run_generation(self, salons, remove_variety=False):
        def populate(elements, places, coord_hits=None):
            for category in places:
                if category == "company":
                    continue  # 手動追加のみ
                count = salons if category == "salon" else 1500
                places[category].update({(str(i),): [str(i), 32.8, 130.7] for i in range(count)})

        def remove_duplicates(result):
            if remove_variety:
                result["variety"].clear()
            return 0

        with (patch.object(poi, "PREFECTURE_RINGS", None),
              patch.object(poi, "fetch_prefecture_rings", return_value=[[(32, 130)]]),
              patch.object(poi, "fetch_elements", return_value=([], [])),
              patch.object(poi, "classify", side_effect=populate),
              patch.object(poi, "in_extra_places_area", return_value=True),
              patch.object(poi, "dedupe", side_effect=lambda rows: rows),
              patch.object(poi, "dedupe_by_name", side_effect=lambda rows: rows),
              patch.object(poi, "dedupe_cross_category", side_effect=remove_duplicates),
              patch.object(Path, "write_text") as write,
              patch("builtins.print")):
            expected = "重複除去後の variety" if remove_variety else "手動追加前の salon"
            with self.assertRaisesRegex(RuntimeError, expected):
                poi.main()
            write.assert_not_called()

    def test_before_manual_additions(self):
        for count in (0, 10):
            with self.subTest(count=count):
                self.run_generation(count)

    def test_after_cross_category_removal(self):
        self.run_generation(86, remove_variety=True)

    def test_salon_address_body(self):
        base = "熊本市中央区水前寺3丁目"
        for suffix in ("2F", "2階", "501号室", "第1-2ビル"):
            with self.subTest(suffix=suffix):
                self.assertEqual(poi.salon_address({"addr:full": f"〒862-0950 {base} {suffix}"}), "")
        self.assertEqual(poi.salon_address({"addr:full": base, "addr:building": "第1-2ビル"}), "")
        for suffix in ("35-20", "35-20熊本ビル2階"):
            self.assertEqual(poi.salon_address({"addr:full": base + suffix}), base + suffix)


class DuplicateTest(unittest.TestCase):
    def test_mall_and_tenant(self):
        mall = poi.make_entry("イオンタウン熊本田崎店", 32.8, 130.7)
        tenant = poi.make_entry("ダイソーイオンタウン熊本田崎店", 32.8, 130.7)
        result = {"mall": [mall], "variety": [tenant]}
        poi.dedupe_cross_category(result)
        self.assertEqual(result, {"mall": [mall], "variety": [tenant]})

    def test_different_branches(self):
        east = poi.salon_entry(poi.make_entry("あいう", 32.8, 130.7, "東店"), "")
        west = poi.salon_entry(poi.make_entry("あいう美容室", 32.8, 130.7, "西店"), "西町1-2")
        self.assertEqual(poi.dedupe_by_name([east, west]), [east, west])
        bridge = poi.make_entry("あいう美容", 32.8, 130.7)
        self.assertEqual(len(poi.dedupe_by_name([east, bridge, west])), 2)

    def test_same_shop_updates_reading(self):
        with patch.object(poi, "to_yomi", side_effect={"あいう": "あいう", "東店": "ひがしてん",
                                                       "あいう美容室": "あいうびようしつ"}.get):
            short = poi.salon_entry(poi.make_entry("あいう", 32.8, 130.7), "")
            long = poi.salon_entry(poi.make_entry("あいう美容室", 32.8, 130.7, "東店"), "東町1-2")
            self.assertEqual(poi.dedupe_by_name([short, long]),
                             [["あいう", 32.8, 130.7, "東店", "あいうひがしてん", "東町1-2"]])


if __name__ == "__main__":
    unittest.main()
