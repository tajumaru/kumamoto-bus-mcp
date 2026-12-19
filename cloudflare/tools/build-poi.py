#!/usr/bin/env python3
"""OSM から熊本県域の施設データを集め、public/poi.json を生成する。

カテゴリ検索（病院・スーパー等）は、実行時に Overpass へ問い合わせると
応答が遅く不安定で「探しています…」のまま固まることがあった。そのため
時刻表データと同じく静的データとして同梱し、検索は端末内で完結させる。

- 取得方式は Geofabrik の九州抽出ファイル（kyushu-latest.osm.pbf、
  日次更新）をダウンロードし、py-osmium で対象要素を取り出す方式
  （2026-12-07 に Overpass の全件取得から切り替え）。Overpass の公開
  インスタンスは混雑時に 502 が多発し、全件再生成が完走できない
  ことが実測で分かったため。静的ファイルなので混雑に左右されず、
  ダウンロード約1分＋抽出約1分で完走する（2026-12-07 の高速化で
  抽出は約7分→約1分）。代償として、データは抽出ファイルの時点で
  最大約1日古くなる。
- 抽出は Overpass の `out center` と同じ意味になるよう、way は全
  node から求めた bbox の中心、relation はメンバー（way / node）の
  bbox の和集合の中心で再現する。relation の外周 way は無タグの
  ことがある（熊本城・学校敷地など）ため、対象 relation の member
  way の bbox はタグの有無にかかわらず保持する。公園（leisure=park）
  の要素は classify_parks 用に bounds も併せて出す。
- 対象範囲は地名検索（Nominatim）の viewbox と同じ熊本県域
  （南 32.35 / 西 130.15 / 北 33.22 / 東 131.38）。GTFS のカバー範囲を
  十分に含む。
- カテゴリと OSM タグの対応はクライアント側のチップと 1:1：
    hospital:    amenity=hospital ＋ amenity=clinic
                 ※ amenity=doctors の診療所は未収録（2026-12-07 実測で
                 県内に名前つき約100件。小児科系もここに寄っている。
                 ただし整骨院・整体・鍼灸なども同じタグで混在するため、
                 入れるかどうかはノイズとの兼ね合いで別途判断する）
    supermarket: shop=supermarket
    convenience: shop=convenience
    pharmacy:    amenity=pharmacy
    station:     railway=station
    school:      amenity=school / kindergarten / childcare /
                 university / college
    mall:        shop=mall / department_store / shopping_centre
    salon:       shop=hairdresser（美容室）＋ shop=barber（理容店。
                 理容店は hairdresser とは別タグで付くため、両方を
                 集めないと名前検索でも引けない。チップ対象として
                 後から加えたカテゴリ）
  以下のカテゴリはチップには出さず、名前検索でのみ引ける収録分
  （端末側の searchPoiPlaces は poi.json の全キーを対象にするため、
  キーを足すだけで名前検索に載る。チップは index.html の data-poi と
  poi.js の poiCategories が決めるので、そちらに足さなければ画面の
  カテゴリボタンは増えない）：
    company:     求人のあるIT企業（EXTRA_PLACES のみ）
    hotel:       tourism=hotel / motel / hostel / guest_house /
                 apartment / chalet（旅館・民宿を含む宿泊施設）
    onsen:       amenity=public_bath（温泉・銭湯・スーパー銭湯）＋
                 leisure=sauna
    sightseeing: tourism=attraction / zoo / aquarium / theme_park ＋
                 leisure=garden（水前寺成趣園などの庭園）＋
                 historic=castle（熊本城などの城・城跡）
    airport:     aeroway=aerodrome
    public:      amenity=townhall（市役所・区役所・町役場・庁舎）＋
                 office=government（税務署など国の機関を含む）＋
                 amenity=courthouse（裁判所）
    cinema:      amenity=cinema / theatre（映画館・劇場）
    museum:      amenity=library（図書館）＋ tourism=museum
                 （美術館・博物館）
    park:        leisure=park のうち大きなものだけ。node は小さな
                 児童公園が大半のため way / relation だけを別クエリ
                 （out bb）で取り、bbox の面積が
                 PARK_MIN_BBOX_AREA_M2 以上のものに限る
    sports:      leisure=stadium / sports_centre / sports_hall
                 （スタジアム・体育館）
    worship:     amenity=place_of_worship（神社・寺院・教会）
    cemetery:    landuse=cemetery ＋ amenity=grave_yard（霊園・墓地）
    community:   amenity=community_centre（公民館・コミュニティ
                 センター）＋ amenity=social_facility のうち高齢者向け
                 と分かるもの（老人福祉センター等。介護事業所や古い
                 一括インポートの別種施設まで含むため、classify で
                 social_facility:for と名前から絞る）
    postoffice:  amenity=post_office（郵便局）
    market:      amenity=marketplace（市場。商店街は OSM に独立した
                 タグが無く単独では収録できないため対象外）
    bank:        amenity=bank（銀行・信用金庫・信用組合・労働金庫。
                 ATM 単体は amenity=atm で別タグのため含まない）
    diy:         shop=doityourself（ホームセンター）
    electronics: shop=electronics（家電量販店）
    books:       shop=books（書店）
    dentist:     amenity=dentist（歯科医院。病院カテゴリの clinic 収録分
                 とは別タグのため、歯科だけを名前検索で引けるよう独立
                 カテゴリにする。休日当番医の仕組みとは無関係）
    drugstore:   shop=chemist（ドラッグストア。調剤薬局は
                 amenity=pharmacy で pharmacy 側に収録済み）
    clothes:     shop=clothes（衣料品店。しまむら・ユニクロ等）
    variety:     shop=variety_store（100円ショップ等のバラエティ
                 ストア）
    bakery:      shop=bakery（パン屋）＋ shop=confectionery
                 （ケーキ・菓子店）
  public には amenity=fire_station（消防署・出張所）も含む。
  sightseeing には highway=rest_area（道の駅）も含む。station には
  amenity=ferry_terminal（フェリー乗り場）も含む。public の不足分
  （年金事務所・税務署・法務局・ハローワーク・警察署・保健所・
  運転免許センター）は各官公庁の公式一覧から EXTRA_PLACES で補う
  （警察署は交番と同じ amenity=police で区別できないため全件補完）。
- 例外の手当て（OSM 側のタグ付けが実態とずれている主要施設）：
    * サクラマチ熊本は shop=mall で収録できるが、name が英字表記
      （SAKURA MACHI Kumamoto）しかないため、NAME_OVERRIDES で日本語の
      通称に置き換える（利用者は「サクラマチ」で探す）。
    * アミュプラザ熊本は OSM に施設として未収録（建物は JR熊本駅ビル
      としてのみ存在）なため、EXTRA_PLACES で座標つきで補う。
    * ヘアーライフアン（大津町の理容店）も OSM 未収録で、shop=barber
      の収録自体が県域で0件のため、EXTRA_PLACES で補う。
- 名前（name タグ）のある施設だけを収録する。座標は node はそのまま、
  way / relation は中心点（out center）。小数5桁（約1m）に丸める。
- 県境フィルタ：BBOX は矩形のため福岡・佐賀・長崎・大分・宮崎の施設も
  混ざる（実測で約3割）。生成時に熊本県の境界ポリゴン（Nominatim から
  取得）を引いて県外を落とす。境界の簡略化で県内の施設を誤って落と
  さないよう、境界から PREFECTURE_BUFFER_M 以内は県内側に倒す。境界を
  取得できない時は生成を停止する。
- 汎用名の除外：名前が「体育館」「納骨堂」「Supermarket」のような汎用
  語だけの施設（固有名を欠き、OSM 側で建物の部分や種別だけが名前にな
  っているもの）は GENERIC_NAMES で生成時に落とす。完全一致だけを
  対象にする保守的な判定で、正規の施設名を巻き込まない。
- 読みの自動補完：漢字を含まない名前（カタカナ・英字のみ）は従来読み
  が付かず、英字名はひらがなで探せなかった。fallback_yomi でカタカナ
  はひらがな化、英字は単語辞書とローマ字変換で読みを作る。変換しきれ
  ない名前は無理に埋めない（誤った読みを量産しない）。
- 出力は {カテゴリ: [[名前, 緯度, 経度, 店舗名?, 読み?], ...]} の軽い
  形式。店舗名（branch タグ）があれば4要素目、漢字を含む名前には
  読み（ひらがな、add-yomi.py と同じ生成）を5要素目に付け、端末側が
  読みでも探せるようにする（店舗名が無く読みだけ付く場合は4要素目を
  空文字で埋める）。
  カテゴリ内は名前順に並べ、同名・同座標の重複は1件にまとめる
  （週次再生成の差分が安定するよう決定的な並びにする）。さらに
  同名で座標が 100m 以内の近接重複（同じ店舗が建物の way と入口の
  node など複数要素で登録され、中心点がずれて別エントリになる
  ケース）も dedupe() で1件に寄せる。さらに、正式名（法人名つき）と
  略称で二重登録された名前違いの重複は、50m 以内で名前が含み合う
  ペアを dedupe_by_name() で1件に寄せる（代表は正式名側を基本とし、
  手水舎・分校などの付属物が付いた名前では本体側を残す。含み合いの
  形と誤爆ガードは _containment_pair を参照）。
- カテゴリ間の重複除け：後から足したカテゴリ（bank 以降の追加分）に
  ついては、既存カテゴリに同じ施設が既にあるものを入れない
  （dedupe_cross_category。同名100m以内を
  同一施設とみなし、CATEGORIES の先にある側に残す）。

使い方:
    python3 build-poi.py [出力先]
    出力先の既定は ../public/poi.json
    要 py-osmium（pip install osmium）。ダウンロード済みの PBF を
    使う時は環境変数 POI_PBF_PATH にそのパスを入れる。
"""
import json
import math
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

# (南, 西, 北, 東)。index.html の Nominatim viewbox と一致させる。
BBOX = (32.35, 130.15, 33.22, 131.38)
# Geofabrik の九州抽出ファイル。熊本県単独の抽出は無いため九州分を使う。
PBF_URL = "https://download.geofabrik.de/asia/japan/kyushu-latest.osm.pbf"
# 範囲をまたぐ way の node も拾うための余白（度）。way の bbox は全
# node から求めるため、範囲外の node が欠けると中心がずれる。0.05 度
# （約5km）あれば実用上ずれない（切り替え前の検証で確認）。
PBF_NODE_MARGIN_DEG = 0.05

# (カテゴリ, タグキー, タグ値)。1つの施設が複数カテゴリに当てはまる
# 場合はそれぞれに収録する。
TAG_RULES = [
    ("hospital", "amenity", "hospital"),
    ("hospital", "amenity", "clinic"),
    ("supermarket", "shop", "supermarket"),
    ("convenience", "shop", "convenience"),
    ("pharmacy", "amenity", "pharmacy"),
    ("station", "railway", "station"),
    ("station", "amenity", "ferry_terminal"),
    ("school", "amenity", "school"),
    ("school", "amenity", "kindergarten"),
    ("school", "amenity", "childcare"),
    ("school", "amenity", "university"),
    ("school", "amenity", "college"),
    ("mall", "shop", "mall"),
    ("mall", "shop", "department_store"),
    ("mall", "shop", "shopping_centre"),
    ("salon", "shop", "hairdresser"),
    ("salon", "shop", "barber"),
    # ここから先は名前検索専用の収録分（チップには出さない）。
    ("hotel", "tourism", "hotel"),
    ("hotel", "tourism", "motel"),
    ("hotel", "tourism", "hostel"),
    ("hotel", "tourism", "guest_house"),
    ("hotel", "tourism", "apartment"),
    ("hotel", "tourism", "chalet"),
    ("onsen", "amenity", "public_bath"),
    ("onsen", "leisure", "sauna"),
    ("sightseeing", "tourism", "attraction"),
    ("sightseeing", "leisure", "garden"),
    ("sightseeing", "tourism", "zoo"),
    ("sightseeing", "tourism", "aquarium"),
    ("sightseeing", "tourism", "theme_park"),
    ("sightseeing", "historic", "castle"),
    ("sightseeing", "highway", "rest_area"),
    ("airport", "aeroway", "aerodrome"),
    ("public", "amenity", "townhall"),
    ("public", "office", "government"),
    ("public", "amenity", "courthouse"),
    ("public", "amenity", "fire_station"),
    ("cinema", "amenity", "cinema"),
    ("cinema", "amenity", "theatre"),
    ("museum", "amenity", "library"),
    ("museum", "tourism", "museum"),
    ("sports", "leisure", "stadium"),
    ("sports", "leisure", "sports_centre"),
    ("sports", "leisure", "sports_hall"),
    ("worship", "amenity", "place_of_worship"),
    ("cemetery", "landuse", "cemetery"),
    ("cemetery", "amenity", "grave_yard"),
    ("community", "amenity", "community_centre"),
    ("community", "amenity", "social_facility"),
    ("postoffice", "amenity", "post_office"),
    ("market", "amenity", "marketplace"),
    ("bank", "amenity", "bank"),
    ("diy", "shop", "doityourself"),
    ("electronics", "shop", "electronics"),
    ("books", "shop", "books"),
    ("dentist", "amenity", "dentist"),
    ("drugstore", "shop", "chemist"),
    ("clothes", "shop", "clothes"),
    ("variety", "shop", "variety_store"),
    ("bakery", "shop", "bakery"),
    ("bakery", "shop", "confectionery"),
]
CATEGORIES = ["hospital", "supermarket", "convenience", "pharmacy", "station", "school", "mall",
              "salon",
              "hotel", "onsen", "sightseeing", "airport", "public", "cinema", "museum", "park",
              "sports", "worship", "cemetery", "community", "postoffice", "market",
              "bank", "diy", "electronics", "books",
              "dentist", "drugstore", "clothes", "variety", "bakery", "company"]
# 現行の収録数と手動追加数。通常の増減を許しつつ、約2割を超える減少を検出する。
STRICT_CATEGORIES = {
    "hospital": (240, 12), "supermarket": (144, 0), "convenience": (460, 0),
    "pharmacy": (61, 0), "station": (101, 0), "school": (1321, 0),
    "mall": (21, 1), "salon": (88, 2),
}

# 大きな公園だけを収録するための bbox 面積の下限（m2）。leisure=park は
# 小さな児童公園まで含めると数千件になり、名前検索の候補を埋めて
# しまうため、way / relation の bbox が 1ha 以上のものに限る。
PARK_MIN_BBOX_AREA_M2 = 10000

# OSM の name が英字表記しかない主要施設の表示名の置き換え（キー=OSM の
# name、値=利用者が探す日本語の通称）。
NAME_OVERRIDES = {
    "SAKURA MACHI Kumamoto": "サクラマチ熊本",
    # 正式名称は「阿蘇くまもと空港」。OSM の name は旧称の「熊本空港」の
    # ままなので置き換える（「熊本空港」での検索は部分一致で当たる）。
    "熊本空港": "阿蘇くまもと空港",
    # 税務署は OSM の name に国税局名が重なって付く（例「熊本国税局
    # 菊池税務署菊池税務署」）ため、「○○税務署」の形にそろえる。
    "熊本国税局 天草税務署": "天草税務署",
    "熊本国税局宇土税務署": "宇土税務署",
    "熊本国税局玉名税務署": "玉名税務署",
    "熊本国税局菊池税務署菊池税務署": "菊池税務署",
    # ハローワーク熊本の OSM 名は旧称のまま。
    "熊本公共職業安定所": "ハローワーク熊本",
}

# 旧一括インポートで複数施設が同じ位置に重なるため、施設名で座標を補正する。
# 熊本市公式の所在地一覧にある住所から国土地理院の住所検索で座標を取得（芳野は下記参照）。
COORD_OVERRIDES = {
    # 老人憩の家
    "うぐいす原老人憩の家": (32.77920, 130.77629),  # 熊本市東区花立2丁目19番1号
    "上代北浦老人憩の家": (32.78409, 130.66255),  # 熊本市西区上代8丁目17番27号
    "上代老人憩の家": (32.78110, 130.66682),  # 熊本市西区上代3丁目17番52号
    "上立田老人憩の家": (32.82810, 130.75987),  # 熊本市北区龍田1丁目12番1号
    "中平野山老人憩の家": (32.83154, 130.76677),  # 熊本市東区上南部2丁目10番19号
    "亀継老人憩の家": (32.78115, 130.71835),  # 熊本市中央区出水6丁目7番23号
    "健軍上ノ原老人憩の家": (32.78396, 130.75705),  # 熊本市東区健軍本町35番16号
    "健軍本町老人憩の家": (32.78708, 130.75707),  # 熊本市東区健軍本町20番14号
    "出仲間老人憩の家": (32.77094, 130.71185),  # 熊本市南区出仲間3丁目7番62号
    "古町老人憩の家": (32.78385, 130.69132),  # 熊本市西区二本木3丁目3番5号
    "小島上町老人憩の家": (32.77689, 130.63847),  # 熊本市西区小島3丁目40番5号
    "山の下老人憩の家": (32.79203, 130.74277),  # 熊本市中央区水前寺6丁目47番6号
    "岩倉台老人憩の家": (32.84322, 130.74245),  # 熊本市北区清水岩倉2丁目7番58号
    "川尻横町老人憩の家": (32.73607, 130.68416),  # 熊本市南区川尻5丁目6番68号
    "帯山三郎老人憩の家": (32.80035, 130.75659),  # 熊本市中央区三郎1丁目5番2号
    "御幸笛田野田前公園老人憩の家": (32.76130, 130.70917),  # 熊本市南区御幸笛田3丁目14番25号
    "春日五反老人憩の家": (32.79348, 130.68559),  # 熊本市西区春日4丁目29番25号
    "椿庵老人憩の家": (32.79061, 130.72768),  # 熊本市中央区国府1丁目8番36号
    "池亀老人憩の家": (32.82452, 130.69516),  # 熊本市西区池亀町18番38号
    "池田三老人憩の家": (32.83246, 130.70624),  # 熊本市北区池田3丁目22番1号
    "池田八幡老人憩の家": (32.82122, 130.70372),  # 熊本市西区池田1丁目10番31号
    "池田老人憩の家": (32.83429, 130.69516),  # 熊本市西区池田4丁目30番31号
    "津浦前田老人憩の家": (32.82626, 130.71227),  # 熊本市北区津浦町23番44号
    "津浦老人憩の家": (32.82975, 130.71335),  # 熊本市北区津浦町36番2号
    "熊本市芳野老人憩の家": (32.81566, 130.65094),  # 熊本市西区河内町岳1844番地（座標はマピオン電話帳の施設ピン。国土地理院の住所検索は町名止まりだったため）
    "田迎町良町老人憩の家": (32.75686, 130.72449),  # 熊本市南区良町5丁目20番3号
    "良町下原東老人憩の家": (32.75593, 130.71881),  # 熊本市南区良町5丁目11番55号
    "若葉老人憩の家": (32.77581, 130.76245),  # 熊本市東区若葉1丁目43番11号
    "蓮台寺老人憩の家": (32.77755, 130.68997),  # 熊本市西区蓮台寺1丁目3番43号
    "蓮台寺西老人憩の家": (32.77576, 130.68335),  # 熊本市西区蓮台寺4丁目14番55号
    "西原老人憩の家": (32.81652, 130.75661),  # 熊本市東区西原2丁目11番41号
    "親愛老人憩の家": (32.80890, 130.78397),  # 熊本市東区戸島西1丁目15番18号
    "近見老人憩の家": (32.76457, 130.68874),  # 熊本市南区近見2丁目4番25号
    "龍田老人憩の家": (32.83096, 130.75374),  # 熊本市北区龍田2丁目15番20号
    "出水南７町内老人憩の家": (32.78055, 130.72417),  # 熊本市中央区出水6丁目43番26号
    "島崎１丁目公園老人憩の家": (32.80333, 130.69360),  # 熊本市中央区島崎1丁目24番22号
    "松ケ花老人憩の家": (32.82192, 130.70253),  # 熊本市西区池田1丁目19番24号（地理院は番まで。号は代表点で近似）
    "託麻西７町内老人憩の家": (32.81905, 130.75986),  # 熊本市東区御領1丁目1番128号
    "清水ケ丘老人憩の家": (32.84210, 130.73988),  # 熊本市北区清水岩倉2丁目5番1号（公式名は清水が丘。OSM名の表記ゆれ）
    # 児童館
    "南部児童館": (32.74860, 130.68698),  # 熊本市南区南高江6丁目7番35号
    "熊本市幸田児童館": (32.76599, 130.71256),  # 熊本市南区幸田2丁目4番1号
    "熊本市託麻児童館": (32.82735, 130.77934),  # 熊本市東区長嶺東7丁目11番15号
    "熊本市龍田児童館": (32.84427, 130.76408),  # 熊本市北区龍田弓削1丁目1番10号
    "秋津児童館": (32.77131, 130.77269),  # 熊本市東区秋津3丁目15番1号
    "花園児童館": (32.81730, 130.69501),  # 熊本市西区花園5丁目8番3号
    "西部児童館": (32.77692, 130.64813),  # 熊本市西区小島2丁目7番1号
    # 老人福祉センター
    "熊本市天明老人福祉センター": (32.73209, 130.63875),  # 熊本市南区銭塘町2172番地
    "熊本市川上老人福祉センター": (32.87215, 130.72765),  # 熊本市北区梶尾町1279番地1
    "熊本市西里老人福祉センター": (32.84077, 130.70377),  # 熊本市北区徳王町870番地
}

# OSM に施設として収録されていない主要施設の補完（カテゴリ, 名前, 緯度,
# 経度）。座標は施設が入る建物の重心。
EXTRA_PLACES = [
    # JR熊本駅ビル内の商業施設。OSM では建物名（JR熊本駅ビル）しかない。
    ("mall", "アミュプラザ熊本", 32.78881, 130.68857),
    # 熊本市中央区本荘町722の温浴施設（サウナの聖地として全国区）。
    # OSM には施設として未収録（2026-12-05 に name / name:ja で確認）。
    # 座標は NAVITIME 等の公開情報による。
    ("onsen", "湯らっくす", 32.78526, 130.70221),
    # 菊池郡大津町室587-1の理容店。OSM には施設として未収録
    # （2026-12-05 に確認。shop=barber 自体が県域で0件のため、
    # タグ収集だけでは拾えない）。住所・座標はホットペッパーや
    # 理容組合などの公開情報による。
    ("salon", "ヘアーライフアン", 32.87827, 130.86050, "菊池郡大津町室587-1"),
    # 日本政策金融公庫は OSM 未収録（2026-12-07 に確認）。住所は
    # 公式サイト（jfc.go.jp）の店舗案内、座標は国土地理院の住所検索。
    ("bank", "日本政策金融公庫 熊本支店", 32.80126, 130.71281),
    ("bank", "日本政策金融公庫 八代支店", 32.50832, 130.60884),
    # らくのうマザーズ阿蘇ミルク牧場（公式名。阿蘇郡西原村河原
    # 3944-1）は OSM に way としてあるが tourism タグが無く収録
    # できないため補う。座標はその way の中心点。
    ("sightseeing", "らくのうマザーズ 阿蘇ミルク牧場", 32.80033, 130.90783),
    # 年金事務所は OSM 未収録。住所は日本年金機構（nenkin.go.jp）の
    # 年金事務所一覧、座標は国土地理院の住所検索。街角の年金相談
    # センター熊本は年金事務所と同格の公式相談窓口のため併せて収録。
    ("public", "熊本西年金事務所", 32.80748, 130.70938),
    ("public", "熊本東年金事務所", 32.78482, 130.76393),
    ("public", "八代年金事務所", 32.50545, 130.61668),
    ("public", "玉名年金事務所", 32.92367, 130.55507),
    ("public", "本渡年金事務所", 32.45307, 130.19994),
    ("public", "街角の年金相談センター熊本", 32.80172, 130.70570),
    # 税務署の不足分（国税庁の公式一覧で県内10署のうち OSM に無い
    # 6署。水俣は八代税務署の管轄で単独の署は無い）。座標は
    # 国土地理院の住所検索。既存の4署は NAME_OVERRIDES で名前を整える。
    ("public", "熊本西税務署", 32.78692, 130.68927),
    ("public", "熊本東税務署", 32.78592, 130.76559),
    ("public", "阿蘇税務署", 32.94686, 131.11723),
    ("public", "八代税務署", 32.50437, 130.60887),
    ("public", "人吉税務署", 32.20894, 130.76140),
    ("public", "山鹿税務署", 33.01662, 130.69438),
    # 法務局の不足分（法務省の管内法務局一覧。既存は本局・宇土・
    # 玉名・八代の4件）。御船は証明サービスセンター（証明書交付のみ）。
    ("public", "熊本地方法務局山鹿支局", 33.01662, 130.69438),
    ("public", "熊本地方法務局阿蘇大津支局", 32.87950, 130.88434),
    ("public", "熊本地方法務局人吉支局", 32.20786, 130.76129),
    ("public", "熊本地方法務局天草支局", 32.45314, 130.18736),
    ("public", "御船法務局証明サービスセンター", 32.70785, 130.79927),
    # ハローワークの不足分（熊本労働局の公式一覧で県内10所のうち
    # OSM に無い9所。熊本は NAME_OVERRIDES で改名）。
    ("public", "ハローワーク上益城", 32.70736, 130.80481),
    ("public", "ハローワーク八代", 32.50631, 130.61301),
    ("public", "ハローワーク菊池", 32.98085, 130.80835),
    ("public", "ハローワーク玉名", 32.92778, 130.54282),
    ("public", "ハローワーク天草", 32.47079, 130.18587),
    ("public", "ハローワーク球磨", 32.21263, 130.73451),
    ("public", "ハローワーク宇城", 32.64877, 130.67673),
    ("public", "ハローワーク阿蘇", 32.93872, 131.11620),
    ("public", "ハローワーク水俣", 32.21621, 130.40157),
    # 警察署は amenity=police が交番と同じタグで区別できないため
    # タグ収集せず、熊本県警察の公式一覧（23署）から全件を補う。
    ("public", "熊本中央警察署", 32.80583, 130.71452),
    ("public", "熊本南警察署", 32.77687, 130.69775),
    ("public", "熊本東警察署", 32.78582, 130.76538),
    ("public", "熊本北合志警察署", 32.85435, 130.72400),
    ("public", "玉名警察署", 32.93148, 130.56099),
    ("public", "荒尾警察署", 32.96313, 130.44869),
    ("public", "山鹿警察署", 33.01588, 130.68532),
    ("public", "菊池警察署", 32.97912, 130.81021),
    ("public", "大津警察署", 32.88272, 130.86028),
    ("public", "小国警察署", 33.12387, 131.06496),
    ("public", "阿蘇警察署", 32.93628, 131.07253),
    ("public", "高森警察署", 32.82068, 131.13083),
    ("public", "御船警察署", 32.70859, 130.80237),
    ("public", "山都警察署", 32.68666, 130.98433),
    ("public", "宇城警察署", 32.64864, 130.68938),
    ("public", "八代警察署", 32.50894, 130.59518),
    ("public", "芦北警察署", 32.29993, 130.49324),
    ("public", "水俣警察署", 32.20969, 130.42127),
    ("public", "人吉警察署", 32.19945, 130.75694),
    ("public", "多良木警察署", 32.30357, 130.91289),
    ("public", "天草警察署", 32.46072, 130.19524),
    ("public", "上天草警察署", 32.56620, 130.42914),
    ("public", "牛深警察署", 32.23134, 130.04668),
    # 熊本県運転免許センター（菊池郡菊陽町。熊本県警察の公式情報）。
    ("public", "熊本県運転免許センター", 32.84329, 130.80833),
    # 保健所の不足分（熊本県・熊本市の公式一覧で県内11所のうち
    # OSM に無い10所。有明保健所は収録済み）。
    ("public", "熊本市保健所", 32.79899, 130.71876),
    ("public", "山鹿保健所", 33.01719, 130.68933),
    ("public", "菊池保健所", 32.98489, 130.81277),
    ("public", "阿蘇保健所", 32.93955, 131.11423),
    ("public", "御船保健所", 32.70789, 130.80337),
    ("public", "宇城保健所", 32.64781, 130.69076),
    ("public", "八代保健所", 32.51190, 130.63464),
    ("public", "水俣保健所", 32.21660, 130.40117),
    ("public", "人吉保健所", 32.20672, 130.76000),
    ("public", "天草保健所", 32.46072, 130.19524),
    # さくらんぼこどもクリニック（熊本市中央区の小児科）は OSM に
    # 施設として未収録（2026-12-07 に九州PBFを name / amenity /
    # healthcare の各タグで確認）。住所は厚生労働省の医療情報ネット・
    # 熊本市医師会の公式情報（中央区帯山1-25-1、電話 096-340-0415。
    # Google 上の新大江3丁目13-50 は同じ建物の別表記で、国土地理院の
    # 住所検索では両者が約40m差の同位置に出る）。座標は帯山1-25-1を
    # 国土地理院の住所検索で引き、地理院地図で建物位置を目視確認した。
    ("hospital", "さくらんぼこどもクリニック", 32.80172, 130.73984),
    # 小児科の名称・住所は厚生労働省の医療情報ネット、座標は国土地理院の
    # 住所検索。菊池市大琳寺276-3の検索結果は276番地まで。
    ("hospital", "はらぐちこどもクリニック", 32.84815, 130.74229),
    ("hospital", "おがた小児科内科医院", 32.85347, 130.71919),
    ("hospital", "菊池こどもクリニック", 32.97656, 130.80853),
    # NAOSEL（ナオセル）の整骨院は、熊本の店舗が OSM に施設として
    # 未収録（2026-12-07 に九州PBFを name タグで確認。福岡の長浜店
    # だけ amenity=doctors で存在したが、doctors は未収録の方針）。
    # 住所は公式サイト（naosel.co.jp）の店舗一覧、座標は国土地理院
    # の住所検索で引き、周辺の既存施設との位置関係で確認した。
    # 菊陽店は熊本市外だが収録範囲（BBOX）内のため併せて収録する。
    #   水前寺：中央区水前寺1-4-1 JR水前寺駅ビル2F（096-283-6655）
    #   さくら通り：東区健軍3-43-31 宮坂Mビル1F（096-365-8686）
    #   大江：中央区大江2-14-15（096-288-2883）
    #   西熊本：南区上ノ郷2-16-1 イオンタウン西熊本（096-274-8191）
    #   長嶺：東区長嶺西1-5-1 シュロアモール長嶺内
    #   田崎：西区田崎2-5-1 ゆめマート田崎内
    #   菊陽：菊池郡菊陽町津久礼2422-4 サンリーカリーノ菊陽1F
    ("hospital", "NAOSEL水前寺整骨院", 32.79675, 130.73029),
    ("hospital", "NAOSELさくら通り整骨院", 32.78081, 130.76096),
    ("hospital", "NAOSEL大江整骨院", 32.80496, 130.73259),
    ("hospital", "NAOSEL西熊本整骨院", 32.76421, 130.68527),
    ("hospital", "NAOSEL長嶺整骨院", 32.81055, 130.76314),
    ("hospital", "NAOSEL田崎整骨院", 32.78382, 130.68050),
    ("hospital", "NAOSEL菊陽整骨院", 32.85978, 130.80223),
    # グラフ美容外科熊本（熊本市中央区の美容外科）は OSM 由来の
    # 現行 poi.json に未収録のため、EXTRA_PLACES で補う。正式名称と
    # 住所は公式サイト（graph-clinic.jp）のアクセス情報（中央区
    # 安政町1-2 カリーノ下通 3F）と、カリーノ下通の公式店舗情報で
    # 確認。座標は安政町1-2を国土地理院の住所検索で引き、周辺の
    # 既存施設（メロンブックス熊本店・TSUTAYA 等）との位置関係で
    # カリーノ下通の建物位置と合うことを確認した。
    ("hospital", "グラフ美容外科熊本", 32.80236, 130.70967),
    # 脱毛サロン N_coco（エヌココ。熊本市中央区水前寺のメンズ脱毛
    # 特化サロン）は OSM に未収録のため、EXTRA_PLACES で補う。住所は
    # 公式サイト（n-coco.jimdofree.com）のアクセス情報（中央区
    # 水前寺3-35-20 グランパーク水前寺II 501）と、ホットペッパー
    # ビューティー・LINE公式アカウントの掲載で一致を確認。座標は
    # 水前寺3丁目35-20を国土地理院の住所検索で引き、周辺の既存施設
    # （鶴屋フーディーワン新大江店・熊本新大江郵便局・市立託麻原
    # 小学校）との位置関係で確認した。カテゴリは美容系の既存
    # カテゴリ salon（美容室・理容店）に寄せる（医療機関ではない
    # ため、美容外科の前例の hospital には入れない）。
    ("salon", "脱毛サロン N_coco", 32.80085, 130.73467,
     "熊本市中央区水前寺3丁目35-20 グランパーク水前寺II 501号室"),
    # 子どもリハビリセンターIllumination（重症心身障がい児・医療的
    # ケア児のための児童発達支援・放課後等デイサービス）は OSM に
    # 未収録のため、EXTRA_PLACES で補う。2事業所とも、名称と住所は
    # 公式サイト（kodomo-illumination.com）と WAM NET の公表情報で
    # 一致を確認（下南部：東区下南部3丁目6-60、健軍：東区健軍3丁目
    # 50-1 レスポワールMIWA 1階。健軍は2026年10月開所）。座標は
    # 各住所を国土地理院の住所検索で引き、健軍は Google の施設
    # 情報（32.778971, 130.759467）と約11mで一致することを確認
    # した。福祉系の既存カテゴリが無いため community に寄せる。
    ("community", "子どもリハビリセンターIllumination 下南部", 32.824081, 130.758926),
    ("community", "子どもリハビリセンターIllumination 健軍", 32.778984, 130.759354),
    # 熊本市の無料開放施設（2026年12月19・20日）。
    # 名称・所在地は熊本市ニュースリリース。桜の馬場 城彩苑の敷地ピン（Google マップ・arealog）。
    ("museum", "熊本城ミュージアムわくわく座", 32.80345, 130.70362),
    # 熊本市観光ガイドと Wikipedia の座標が約5m差。
    ("museum", "夏目漱石内坪井旧居", 32.81044, 130.70911),
    # 2023年に水前寺江津湖公園へ移設復元後の位置（OSM Nominatim・熊本市観光ガイド）。
    ("museum", "熊本洋学校教師ジェーンズ邸", 32.78935, 130.73465),
    # プレイス情報と国土地理院の住所検索（北区四方寄町1274）が約10m差。
    ("museum", "御馬下の角小屋", 32.86345, 130.70870),
    # 熊本市観光ガイドと MapFan の座標が約24m差。
    ("museum", "後藤是山記念館", 32.79368, 130.73298),
    # 熊本市公式の中央区水前寺公園21-16を採用。座標は3資料で約15m以内。
    ("museum", "夏目漱石大江旧居", 32.79050, 130.73683),
    # プレイス情報と Wikipedia「川尻の御蔵」の座標が約10m差。
    ("museum", "熊本藩川尻米蔵", 32.73839, 130.67862),
    # 熊本市観光ガイドの入口側のピンを採用。MapFan とは約77m差。
    ("park", "立田自然公園", 32.82048, 130.73097),
    # MapFan とプレイス情報が約3m差。熊本市地図情報サービスとも約22m差。
    ("museum", "熊本市塚原歴史民俗資料館", 32.69215, 130.73761),
    # 麦わらの一味像（places.js の pirateStatueNames と同期）。
    # ルフィ像は巡礼ガイドの確定座標。他は国土地理院の住所検索と
    # 公開されている像の座標が150m以内で一致したものを採用。
    ("sightseeing", "ルフィ像", 32.7898, 130.7417),
    ("sightseeing", "サンジ像", 32.78696, 130.82347),
    ("sightseeing", "ゾロ像", 32.87709, 130.87116),
    # 以下は熊本復興プロジェクト由来の公開座標を別の公開座標と照合。
    ("sightseeing", "ウソップ像", 32.937182, 131.080296),
    ("sightseeing", "チョッパー像", 32.776325, 130.750388),
    ("sightseeing", "ブルック像", 32.71419, 130.805124),
    ("sightseeing", "フランキー像", 32.819387, 131.122587),
    ("sightseeing", "ナミ像", 32.843123, 130.939097),
    ("sightseeing", "ロビン像", 32.891401, 130.995879),
    ("sightseeing", "ジンベエ像", 32.704281, 130.581369),
    # くまモンの拠点3か所。住所と座標はくまモンランド・施設公式の
    # 地図を Yahoo!マップ、OpenStreetMap、マピオンの掲載と照合。
    ("sightseeing", "くまモンスクエア", 32.8018121, 130.712455),
    ("sightseeing", "くまモンビレッジ", 32.800516, 130.7038347),
    ("sightseeing", "くまモンポート八代", 32.5276359, 130.5388809),
    # 求人のある熊本のIT企業20社。出典: candidates.md（2026-12-17調査）
    ("company", "株式会社RKKCS", 32.7910, 130.6899),
    ("company", "株式会社熊本計算センター", 32.7946, 130.7301),
    ("company", "株式会社KIS", 32.7665, 130.7166),
    ("company", "株式会社システムフォレスト", 32.7822, 130.7063),
    ("company", "株式会社九州ソフタス", 32.7895, 130.6903),
    ("company", "株式会社ソフトウエアビジョン", 32.7916, 130.6912),
    ("company", "株式会社S・T・K", 32.7880, 130.7549),
    ("company", "株式会社アクセント", 32.7805, 130.6588),
    ("company", "株式会社ナトーコンピュータ", 32.7912, 130.7557),
    ("company", "株式会社アドバンティブ", 32.8211, 130.8406),
    ("company", "アワーズ・インフォメーション・システム株式会社", 32.7432, 130.7381),
    ("company", "株式会社Lbose（エルボーズ）", 32.8010, 130.7131),
    ("company", "ソーイ株式会社", 32.7998, 130.7082),
    ("company", "株式会社サイバーレコード", 32.7777, 130.7048),
    ("company", "株式会社電盛社", 32.7844, 130.6975),
    ("company", "アルサーガパートナーズ株式会社", 32.7987, 130.7062),
    ("company", "株式会社西日本エグゼック", 32.7910, 130.6899),
    ("company", "株式会社NEXUS", 32.7631, 130.6947),
    ("company", "株式会社MICHIRU", 32.8014, 130.7130),
    ("company", "株式会社ベアールートシステム", 32.7946, 130.6952),
]

# 読みの生成はバス停と同じ add-yomi.py の to_yomi を使う（上書き辞書も
# 共有する）。pykakasi が無い環境では読みを付けずに従来形式で出す
# （端末側は読みが無いエントリもそのまま検索できる）。
try:
    import importlib.util as _importlib_util

    _yomi_spec = _importlib_util.spec_from_file_location(
        "add_yomi", Path(__file__).with_name("add-yomi.py"))
    _yomi_module = _importlib_util.module_from_spec(_yomi_spec)
    _yomi_spec.loader.exec_module(_yomi_module)
    to_yomi = _yomi_module.to_yomi
except Exception:  # noqa: BLE001 - 読みは任意要素なので失敗しても続行
    to_yomi = None


def make_entry(name, lat, lon, branch=""):
    """poi.json の1エントリを作る。[名前, 緯度, 経度, 店舗名?, 読み?]。

    読みは「名前＋店舗名」に漢字が含まれる時だけ付ける（かな・英字だけの
    名前は端末側の正規化でそのまま照合できるため）。店舗名が無く読みだけ
    付く場合は、位置を揃えるため4要素目を空文字で埋める。
    """
    entry = [name, round(float(lat), 5), round(float(lon), 5)]
    yomi = ""
    if to_yomi is not None and any("\u4e00" <= ch <= "\u9fff" for ch in name + branch):
        name_yomi = NAME_YOMI_OVERRIDES.get(name) or to_yomi(name)
        yomi = name_yomi + (to_yomi(branch) if branch else "")
        # 機械生成の読み違いのうち、実在の固有名詞として確定しているもの
        # だけを直す（県北病院は「けんほく」が正式。ヶは「か」と読む。
        # 水前寺成趣園は「じょうしゅえん」が正式で「その」ではない）。
        yomi = (yomi.replace("けんぽくびょういん", "けんほくびょういん")
                    .replace("すいぜんじじょうしゅその", "すいぜんじじょうしゅえん")
                    .replace("ゖ", "か"))
        # pykakasi は英字部分をそのまま残す（「Aこーぷ」等）。英字の
        # 読みも補って、ひらがなで探せるようにする。
        yomi = _fill_latin_in_yomi(yomi)
        # 英字の読みを補った後の直し。N_coco は「エヌココ」が正式で、
        # アンダースコアが読みに残ると端末側の照合キーで繋がらず、
        # かなで探せなくなるため取り除く。
        yomi = yomi.replace("えぬ_ここ", "えぬここ")
    if not yomi:
        # 漢字を含まない名前（カタカナ・英字のみ）は pykakasi の対象外で
        # 読みが付かなかった。機械変換で補う（名前・店舗名とも変換し
        # きれた場合だけ付ける）。
        name_yomi = fallback_yomi(name)
        branch_yomi = fallback_yomi(branch) if branch else ""
        if name_yomi and (not branch or branch_yomi):
            yomi = name_yomi + branch_yomi
    if branch or yomi:
        entry.append(branch)
    if yomi:
        entry.append(yomi)
    return entry


# --- 読みの自動補完（漢字を含まない名前用） ---
# 英字の単語→読みの辞書。チェーン名や施設種別など、読みが確定できる
# 単語だけを載せる。ここに無い単語はローマ字として解釈を試み、それも
# できなければ読み自体を付けない。
LATIN_WORD_YOMI = {
    # 単独で立つ英字1文字はアルファベットの読みで読む（Aコープ等）。
    "a": "えー", "b": "びー", "c": "しー", "d": "でぃー", "e": "いー",
    "f": "えふ", "g": "じー", "h": "えいち", "i": "あい", "j": "じぇー",
    "k": "けー", "l": "える", "m": "えむ", "n": "えぬ", "o": "おー",
    "p": "ぴー", "q": "きゅー", "r": "あーる", "s": "えす", "t": "てぃー",
    "u": "ゆー", "v": "ぶい", "w": "だぶりゅー", "x": "えっくす",
    "y": "わい", "z": "ぜっと",
    "ace": "えーす", "asia": "あじあ", "barber": "ばーばー",
    "bath": "ばす", "beauty": "びゅーてぃ", "bell": "べる",
    "bird": "ばーど", "coffee": "こーひー", "cracker": "くらっかー",
    "direx": "だいれっくす", "dormy": "どーみー", "field": "ふぃーるど",
    "former": "ふぉーまー", "gym": "じむ", "hope": "ほーぷ",
    "hostel": "ほすてる", "hot": "ほっと", "leon": "れおん",
    "little": "りとる", "lookout": "るっくあうと", "lukka": "るっか",
    "naosel": "なおせる",
    "natural": "なちゅらる", "office": "おふぃす", "one": "わん",
    "park": "ぱーく",
    "playing": "ぷれいんぐ", "post": "ぽすと", "premium": "ぷれみあむ",
    "spa": "すぱ", "the": "ざ", "yen": "えん",
    "bloom": "ぶるーむ", "bridge": "ぶりっじ", "center": "せんたー",
    "centre": "せんたー", "city": "してぃ", "clinic": "くりにっく",
    "coco": "ここ", "core": "こあ", "cosmos": "こすもす", "cut": "かっと",
    "daily": "でいりー", "design": "でざいん", "doll": "どーる",
    "elementary": "えれめんたりー", "eleven": "いれぶん",
    "family": "ふぁみりー", "foodway": "ふーどうぇい", "foot": "ふっと",
    "gal": "ぎゃる", "garden": "がーでん", "general": "じぇねらる",
    "goodday": "ぐっでい", "grand": "ぐらんど", "grocery": "ぐろっさりー",
    "guest": "げすと", "hair": "へあ", "hall": "ほーる",
    "hospital": "ほすぴたる", "hotel": "ほてる", "house": "はうす",
    "inn": "いん", "la": "ら", "ladies": "れでぃーす",
    "lawson": "ろーそん", "make": "めいく", "mall": "もーる",
    "mart": "まーと", "maxvalu": "まっくすばりゅ", "merci": "めるしー",
    "new": "にゅー", "pension": "ぺんしょん", "plaza": "ぷらざ",
    "price": "ぷらいす", "promart": "ぷろまーと", "reganet": "れがねっと",
    "resort": "りぞーと", "room": "るーむ", "royal": "ろいやる",
    "salon": "さろん", "sauna": "さうな", "school": "すくーる",
    "seria": "せりあ", "seven": "せぶん", "shop": "しょっぷ",
    "shopping": "しょっぴんぐ", "spring": "すぷりんぐ",
    "station": "すてーしょん", "store": "すとあ", "street": "すとりーと",
    "supermarket": "すーぱーまーけっと", "tourist": "つーりすと",
    "tower": "たわー", "you": "ゆー", "ymca": "わいえむしーえー",
}
# 名前全体がチェーン名など決まった読みになるもの（小文字・空白正規化
# した名前で引く）。
NAME_YOMI_OVERRIDES = {
    "7-eleven": "せぶんいれぶん",
    "7 eleven": "せぶんいれぶん",
    "7/11": "せぶんいれぶん",
    "familymart": "ふぁみりーまーと",
    "family mart": "ふぁみりーまーと",
    "y shop": "わいしょっぷ",
    "a-price": "えーぷらいす",
    # 熊本市市政だより「心の復興事業」の振り仮名（内坪井・御馬下の角小屋・是山・塚原）。
    "夏目漱石内坪井旧居": "なつめそうせきうちつぼいきゅうきょ",
    "熊本洋学校教師ジェーンズ邸": "くまもとようがっこうきょうしじぇーんずてい",
    "御馬下の角小屋": "みまげのかどごや",
    "後藤是山記念館": "ごとうぜざんきねんかん",
    "熊本藩川尻米蔵": "くまもとはんかわしりこめぐら",
    "立田自然公園": "たつだしぜんこうえん",
    "熊本市塚原歴史民俗資料館": "くまもとしつかわられきしみんぞくしりょうかん",
}
_DIGIT_YOMI = {"0": "ぜろ", "1": "いち", "2": "に", "3": "さん",
               "4": "よん", "5": "ご", "6": "ろく", "7": "なな",
               "8": "はち", "9": "きゅう"}
# ローマ字（ヘボン式＋訓令式の代表形）の3文字・2文字音節。
_ROMAJI_LONG = {
    "sha": "しゃ", "shu": "しゅ", "sho": "しょ", "sya": "しゃ",
    "syu": "しゅ", "syo": "しょ", "cha": "ちゃ", "chu": "ちゅ",
    "cho": "ちょ", "tya": "ちゃ", "tyu": "ちゅ", "tyo": "ちょ",
    "ja": "じゃ", "ju": "じゅ", "jo": "じょ", "jya": "じゃ",
    "jyu": "じゅ", "jyo": "じょ", "zya": "じゃ", "zyu": "じゅ",
    "zyo": "じょ", "kya": "きゃ", "kyu": "きゅ", "kyo": "きょ",
    "gya": "ぎゃ", "gyu": "ぎゅ", "gyo": "ぎょ", "nya": "にゃ",
    "nyu": "にゅ", "nyo": "にょ", "hya": "ひゃ", "hyu": "ひゅ",
    "hyo": "ひょ", "bya": "びゃ", "byu": "びゅ", "byo": "びょ",
    "pya": "ぴゃ", "pyu": "ぴゅ", "pyo": "ぴょ", "mya": "みゃ",
    "myu": "みゅ", "myo": "みょ", "rya": "りゃ", "ryu": "りゅ",
    "ryo": "りょ", "shi": "し", "chi": "ち", "tsu": "つ",
}
_ROMAJI_TWO = {
    "ka": "か", "ki": "き", "ku": "く", "ke": "け", "ko": "こ",
    "sa": "さ", "si": "し", "su": "す", "se": "せ", "so": "そ",
    "ta": "た", "ti": "ち", "tu": "つ", "te": "て", "to": "と",
    "na": "な", "ni": "に", "nu": "ぬ", "ne": "ね", "no": "の",
    "ha": "は", "hi": "ひ", "hu": "ふ", "he": "へ", "ho": "ほ",
    "ma": "ま", "mi": "み", "mu": "む", "me": "め", "mo": "も",
    "ya": "や", "yu": "ゆ", "yo": "よ",
    "ra": "ら", "ri": "り", "ru": "る", "re": "れ", "ro": "ろ",
    "wa": "わ", "wi": "ゐ", "we": "ゑ", "wo": "を",
    "ga": "が", "gi": "ぎ", "gu": "ぐ", "ge": "げ", "go": "ご",
    "za": "ざ", "zi": "じ", "zu": "ず", "ze": "ぜ", "zo": "ぞ",
    "da": "だ", "di": "ぢ", "du": "づ", "de": "で", "do": "ど",
    "ba": "ば", "bi": "び", "bu": "ぶ", "be": "べ", "bo": "ぼ",
    "pa": "ぱ", "pi": "ぴ", "pu": "ぷ", "pe": "ぺ", "po": "ぽ",
    "ji": "じ", "fu": "ふ",
}
_ROMAJI_ONE = {"a": "あ", "i": "い", "u": "う", "e": "え", "o": "お"}


def _romaji_yomi(token):
    """ローマ字1単語をかなに変換する。解釈できなければ None。"""
    out = []
    i = 0
    while i < len(token):
        ch = token[i]
        # 促音（同じ子音の重なり、または tch）
        if ch not in "aiueon" and i + 1 < len(token) and token[i + 1] == ch:
            out.append("っ")
            i += 1
            continue
        if token[i:i + 3] == "tch":
            out.append("っ")
            i += 1
            continue
        three = token[i:i + 3]
        if three in _ROMAJI_LONG:
            out.append(_ROMAJI_LONG[three])
            i += 3
            continue
        two = token[i:i + 2]
        if two in _ROMAJI_LONG:  # ja / ju / jo など2文字の拗音
            out.append(_ROMAJI_LONG[two])
            i += 2
            continue
        if ch == "n" or ch == "m":
            # 次が母音・y の時は na 行として下で処理する。それ以外は撥音。
            nxt = token[i + 1] if i + 1 < len(token) else ""
            if ch == "m" and nxt in "bmp":
                out.append("ん")
                i += 1
                continue
            if ch == "n" and nxt and nxt not in "aiueoy":
                out.append("ん")
                i += 1
                continue
            if ch == "n" and not nxt:
                out.append("ん")
                i += 1
                continue
        if two in _ROMAJI_TWO:
            out.append(_ROMAJI_TWO[two])
            i += 2
            continue
        if ch in _ROMAJI_ONE:
            out.append(_ROMAJI_ONE[ch])
            i += 1
            continue
        return None
    return "".join(out)


def _latin_token_yomi(token, depth=0):
    """英字1単語の読み。辞書→ローマ字→複合語の分割の順に試す。"""
    if token in LATIN_WORD_YOMI:
        return LATIN_WORD_YOMI[token]
    if len(token) == 1:
        return None  # 辞書に無い1文字の英字は読みを決めない
    yomi = _romaji_yomi(token)
    if yomi is not None:
        return yomi
    if depth < 2:
        # Nomurahair（のむら＋hair）のような複合語は分割して試す。
        for cut in range(2, len(token) - 1):
            head = _latin_token_yomi(token[:cut], depth + 1)
            if head is None:
                continue
            tail = _latin_token_yomi(token[cut:], depth + 1)
            if tail is not None:
                return head + tail
    return None


def _fill_latin_in_yomi(yomi):
    """読みの中に英字が残っている部分に、英字の読みを補う。

    pykakasi は英字を変換せずそのまま返すため、「Aコープ」の読みが
    「Aこーぷ」になり、ひらがなで探せなかった。変換できる英字列だけ
    を置き換え、できないもの（SRED 等）はそのまま残す。
    """
    def repl(match):
        token = unicodedata.normalize("NFKC", match.group(0)).lower()
        converted = _latin_token_yomi(token)
        return converted if converted is not None else match.group(0)
    return re.sub(r"[A-Za-zＡ-Ｚａ-ｚ]+", repl, yomi)


def fallback_yomi(text):
    """漢字を含まない名前・店舗名の読みを機械生成する。

    カタカナはひらがなに、英字は LATIN_WORD_YOMI とローマ字変換で、
    数字は1桁の場合だけ読む。空白・記号は落とす（端末側の照合キーでも
    落とされる）。変換しきれない英字単語が1つでもあれば読み自体を
    付けない（空文字を返す）。漢字を含む文字列は対象外（空文字）。
    """
    if not text:
        return ""
    if any("\u4e00" <= ch <= "\u9fff" for ch in text):
        return ""
    # 全角英数字・半角カタカナを正規化してから変換する。
    text = unicodedata.normalize("NFKC", text)
    override = NAME_YOMI_OVERRIDES.get(
        re.sub(r"[\s　]+", " ", text.strip().lower()))
    if override:
        return override
    parts = []
    segment_re = r"[A-Za-z]+|\d+|[ぁ-ゖァ-ヶー]+|[^A-Za-z0-9ぁ-ゖァ-ヶー]+"
    for match in re.finditer(segment_re, text):
        segment = match.group(0)
        first = segment[0]
        if first.isascii() and first.isalpha():
            yomi = _latin_token_yomi(segment.lower())
            if yomi is None:
                return ""
            parts.append(yomi)
        elif first.isdigit():
            # 数字は1桁だけ読む。多桁は「200円」のような価格や型番で、
            # 桁読みすると明らかに誤った読みになるため埋めない。
            if len(segment) > 1:
                return ""
            parts.append(_DIGIT_YOMI[segment])
        elif any("\u30a1" <= c <= "\u30f6" or "\u3041" <= c <= "\u3096"
                 for c in segment):
            parts.append("".join(
                chr(ord(c) - 0x60) if "\u30a1" <= c <= "\u30f6" else c
                for c in segment))
        # それ以外（空白・記号）は落とす
    return "".join(parts)


# --- 汎用名の除外 ---
# 名前が汎用語だけの施設（建物の部分や種別だけが名前になっているもの）。
# 空白を除いた完全一致だけで判定する保守的なリストで、正規の施設名
# （「元湯」「足湯」のような短い固有名を含む）を巻き込まない。
GENERIC_NAMES = {
    "病院", "庁舎", "大ホール", "小ホール", "体育館",
    "バッティングセンター", "プール", "神社", "納骨堂", "公民館",
    "supermarket", "grocerystore",
}


def is_generic_name(name):
    """名前が汎用語だけなら True（生成から落とす）。"""
    stripped = re.sub(r"[\s　]+", "", name)
    if len(stripped) == 1 and stripped.isascii() and stripped.isalpha():
        return True  # 「Y」のような1文字だけの名前は固有名ではない
    return stripped.lower() in GENERIC_NAMES


# --- 熊本県境フィルタ ---
# 境界からこの距離（m）以内なら県内側に倒す。Nominatim のポリゴンは
# 簡略化されているため、境界近くの県内施設を誤って落とさないための余裕。
PREFECTURE_BUFFER_M = 300
# main が取得して入れる [(lat, lon), ...] のリング列。未取得なら生成しない。
PREFECTURE_RINGS = None
# 生成時に落とした件数の集計（main が表示する）。
DROP_COUNTS = {"outside": 0, "generic": 0}


def fetch_prefecture_rings():
    """熊本県の境界ポリゴン（外周リング列）を Nominatim から取得する。

    取得失敗や不正な外周はエラーにする。
    """
    query = urllib.parse.urlencode({
        "q": "熊本県", "format": "jsonv2", "polygon_geojson": 1,
        "polygon_threshold": 0.002, "limit": 1,
    })
    request = urllib.request.Request(
        f"https://nominatim.openstreetmap.org/search?{query}",
        headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            results = json.load(response)
        geojson = results[0]["geojson"]
        if geojson["type"] == "Polygon":
            polygons = [geojson["coordinates"]]
        elif geojson["type"] == "MultiPolygon":
            polygons = geojson["coordinates"]
        else:
            raise ValueError(f"想定外の geojson 型: {geojson['type']}")
        rings = [[(lat, lon) for lon, lat in polygon[0]] for polygon in polygons]
        if not rings or any(len(ring) < 4 or ring[0] != ring[-1] for ring in rings):
            raise ValueError("県境の外周が空または閉じていません")
        return rings
    except Exception as error:
        raise RuntimeError("熊本県の境界を取得できませんでした") from error


def _point_in_ring(lat, lon, ring):
    inside = False
    j = len(ring) - 1
    for i, (y1, x1) in enumerate(ring):
        y2, x2 = ring[j]
        if (y1 > lat) != (y2 > lat) and \
                lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
        j = i
    return inside


def _distance_to_ring_m(lat, lon, ring):
    """点とリング各辺の最短距離（m）。等距円筒近似。"""
    kx = 111320 * math.cos(math.radians(lat))
    ky = 111320
    px, py = lon * kx, lat * ky
    best = math.inf
    j = len(ring) - 1
    for i, (y1, x1) in enumerate(ring):
        y2, x2 = ring[j]
        ax, ay = x1 * kx, y1 * ky
        bx, by = x2 * kx, y2 * ky
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        t = 0 if length2 == 0 else max(0, min(1,
            ((px - ax) * dx + (py - ay) * dy) / length2))
        cx, cy = ax + t * dx, ay + t * dy
        best = min(best, math.hypot(px - cx, py - cy))
        j = i
    return best


def in_prefecture(lat, lon):
    """熊本県内（境界から PREFECTURE_BUFFER_M 以内を含む）なら True。"""
    if not PREFECTURE_RINGS:
        raise RuntimeError("熊本県の境界が未取得です")
    for ring in PREFECTURE_RINGS:
        if _point_in_ring(lat, lon, ring):
            return True
    return any(_distance_to_ring_m(lat, lon, ring) <= PREFECTURE_BUFFER_M
               for ring in PREFECTURE_RINGS)


def in_extra_places_area(lat, lon):
    return in_prefecture(lat, lon)


USER_AGENT = "KumamotoBusDoko poi builder (https://github.com/tajumaru/kumamoto-bus-mcp)"


def download_pbf():
    """九州抽出ファイル（PBF）をダウンロードし、保存先のパスを返す。

    環境変数 POI_PBF_PATH に既存ファイルのパスがあれば、ダウンロード
    せずにそれを使う（手元での繰り返し実行・検証用）。
    """
    import os
    import tempfile

    preset = os.environ.get("POI_PBF_PATH")
    if preset:
        path = Path(preset)
        if not path.is_file():
            raise RuntimeError(f"POI_PBF_PATH のファイルがありません: {preset}")
        print(f"PBF は既存ファイルを使います: {path}", file=sys.stderr)
        return path
    fd, name = tempfile.mkstemp(prefix="kyushu-", suffix=".osm.pbf")
    path = Path(name)
    print(f"PBF をダウンロード中: {PBF_URL}", file=sys.stderr)
    request = urllib.request.Request(PBF_URL, headers={"User-Agent": USER_AGENT})
    downloaded = 0
    with os.fdopen(fd, "wb") as out, \
            urllib.request.urlopen(request, timeout=300) as response:
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            out.write(chunk)
            downloaded += len(chunk)
    print(f"  {downloaded / 1e6:.0f} MB を取得", file=sys.stderr)
    return path


def extract_elements(pbf_path):
    """PBF から対象要素を取り出し、Overpass 応答と同じ形の dict で返す。

    戻り値は (通常要素, 公園要素)。公園要素は bounds を持ち、classify
    （城＋公園の二重タグ用）と classify_parks の両方に通す。

    高速化（2026-12-07、出力は従来方式と同一になることを同一 PBF での
    バイト一致で検証済み）:
    - 従来は「範囲内の node 座標を集める第1パス」と「要素を集める
      第2パス」で PBF を2周し、約1,000万件の座標 dict を作っていた
      （抽出だけで約390秒）。node 座標は libosmium の位置インデックス
      （locations=True）に任せ、座標 dict は作らない。
    - way の bbox を使うのは、対象タグ付き way 本人と、対象 relation
      の member way だけ。relation だけを先に走査（node / way の
      コールバックが無いので数秒で終わる）して member の id 集合を
      作り、本走査では該当する way だけ node 列をたどる。全 way の
      bbox 保持もしない。
    - node 要素は FileProcessor + TagFilter で C++ 側に対象タグ付き
      だけへ絞ってから受け取る（Python 側でも従来どおり照合する）。
      relation の member node の座標も IdFilter で個別に取る。
    py-osmium 4 系の FileProcessor / filter を使う。
    """
    try:
        import osmium
        import osmium.filter
    except ImportError as error:
        raise RuntimeError(
            "py-osmium が必要です（pip install osmium）") from error

    wanted = {(key, value) for _, key, value in TAG_RULES}
    wanted.add(("leisure", "park"))
    south, west, north, east = BBOX
    margin = PBF_NODE_MARGIN_DEG
    lo_lat, hi_lat = south - margin, north + margin
    lo_lon, hi_lon = west - margin, east + margin

    def tags_match(tags):
        return any(tags.get(key) == value for key, value in wanted)

    def in_margin(lat, lon):
        return lo_lat <= lat <= hi_lat and lo_lon <= lon <= hi_lon

    class RelationMembers(osmium.SimpleHandler):
        """対象 relation の member（way / node）の id だけを集める。"""

        def __init__(self):
            super().__init__()
            self.way_ids = set()
            self.node_ids = set()

        def relation(self, r):
            if r.tags.get("name") and tags_match(r.tags):
                for member in r.members:
                    if member.type == "w":
                        self.way_ids.add(member.ref)
                    elif member.type == "n":
                        self.node_ids.add(member.ref)

    members = RelationMembers()
    members.apply_file(str(pbf_path), locations=False)
    print(f"  事前走査: 対象 relation の member way "
          f"{len(members.way_ids)} 件", file=sys.stderr)

    # node 要素。対象タグ付き node だけが C++ 側のフィルタを通る。
    tag_filter = osmium.filter.TagFilter(
        *[(key, value) for key, value in sorted(wanted)])
    node_elements = []
    node_processor = osmium.FileProcessor(
        str(pbf_path), osmium.osm.NODE).with_filter(tag_filter)
    for obj in node_processor:
        if obj.tags.get("name") and tags_match(obj.tags):
            node_elements.append(
                {"tags": dict(obj.tags),
                 "lat": obj.location.lat, "lon": obj.location.lon})
    print(f"  node 要素: {len(node_elements)} 件", file=sys.stderr)

    # relation の member node の座標。従来の座標 dict は範囲内
    # （BBOX＋余白）の node だけを持っていたので、ここでも範囲内の
    # ものだけを残す（範囲外の member は従来どおり bbox に入らない）。
    member_node_coords = {}
    if members.node_ids:
        id_filter = osmium.filter.IdFilter(sorted(members.node_ids))
        id_filter.enable_for(osmium.osm.NODE)
        id_processor = osmium.FileProcessor(
            str(pbf_path), osmium.osm.NODE).with_filter(id_filter)
        for obj in id_processor:
            lat, lon = obj.location.lat, obj.location.lon
            if in_margin(lat, lon):
                member_node_coords[obj.id] = (lat, lon)

    class ElementCollector(osmium.SimpleHandler):
        """対象 way と relation を集める本走査。

        node の座標は位置インデックスから得る。way の bbox は従来
        どおり範囲内（BBOX＋余白）の node だけで求める（範囲をまたぐ
        way の中心がずれないようにするため）。
        """

        def __init__(self):
            super().__init__()
            self.elements = []
            self.way_bbox = {}

        def _emit(self, tags, bbox):
            minlat, minlon, maxlat, maxlon = bbox
            element = {"tags": dict(tags),
                       "center": {"lat": (minlat + maxlat) / 2,
                                  "lon": (minlon + maxlon) / 2}}
            if tags.get("leisure") == "park":
                element["bounds"] = {"minlat": minlat, "maxlat": maxlat,
                                     "minlon": minlon, "maxlon": maxlon}
            self.elements.append(element)

        def way(self, w):
            is_member = w.id in members.way_ids
            tagged = bool(w.tags.get("name")) and tags_match(w.tags)
            if not is_member and not tagged:
                return
            lats = []
            lons = []
            for node in w.nodes:
                location = node.location
                if not location.valid():
                    continue
                lat, lon = location.lat, location.lon
                if in_margin(lat, lon):
                    lats.append(lat)
                    lons.append(lon)
            if not lats:
                return
            bbox = (min(lats), min(lons), max(lats), max(lons))
            if is_member:
                self.way_bbox[w.id] = bbox
            if tagged:
                self._emit(w.tags, bbox)

        def relation(self, r):
            if not r.tags.get("name") or not tags_match(r.tags):
                return
            boxes = []
            for member in r.members:
                if member.type == "w" and member.ref in self.way_bbox:
                    boxes.append(self.way_bbox[member.ref])
                elif member.type == "n" and member.ref in member_node_coords:
                    lat, lon = member_node_coords[member.ref]
                    boxes.append((lat, lon, lat, lon))
            if not boxes:
                return
            bbox = (min(b[0] for b in boxes), min(b[1] for b in boxes),
                    max(b[2] for b in boxes), max(b[3] for b in boxes))
            self._emit(r.tags, bbox)

    collector = ElementCollector()
    collector.apply_file(str(pbf_path), locations=True, idx="flex_mem")
    elements = node_elements + collector.elements
    print(f"  要素: {len(elements)} 件", file=sys.stderr)
    normal = [e for e in elements if "bounds" not in e]
    parks = [e for e in elements if "bounds" in e]
    return normal, parks


def fetch_elements():
    """PBF を取得・抽出し、(通常要素, 公園要素) を返す。"""
    return extract_elements(download_pbf())


def classify_parks(elements, places):
    """公園専用の振り分け。bbox の面積が下限以上の way / relation だけ。

    out bb の bounds から中心点（out center と同じ bbox 中心）と
    概算面積を求める。小さな児童公園はここで落とす。
    """
    south_b, west_b, north_b, east_b = BBOX
    for element in elements:
        tags = element.get("tags") or {}
        if tags.get("leisure") != "park":
            continue
        name = (tags.get("name") or "").strip()
        bounds = element.get("bounds") or {}
        if not name or "minlat" not in bounds:
            continue
        lat = (bounds["minlat"] + bounds["maxlat"]) / 2
        lon = (bounds["minlon"] + bounds["maxlon"]) / 2
        if not (south_b <= lat <= north_b and west_b <= lon <= east_b):
            continue
        height_m = (bounds["maxlat"] - bounds["minlat"]) * 111320
        width_m = (bounds["maxlon"] - bounds["minlon"]) * 111320 * math.cos(math.radians(lat))
        if height_m * width_m < PARK_MIN_BBOX_AREA_M2:
            continue
        name = re.split(r"[;；]", name)[0].strip()
        if not name:
            continue
        if is_generic_name(name):
            DROP_COUNTS["generic"] += 1
            continue
        name = NAME_OVERRIDES.get(name, name)
        if not in_prefecture(lat, lon):
            DROP_COUNTS["outside"] += 1
            continue
        branch = (tags.get("branch") or "").strip()
        entry = tuple(make_entry(name, lat, lon, branch))
        places["park"][entry] = list(entry)


def _senior_welfare(tags, name):
    """amenity=social_facility が高齢者向けの福祉施設かどうか。

    老人福祉センター・老人憩の家などを拾うための目安。
    social_facility は介護事業所の事務所や、国土数値情報（KSJ2）の
    古い一括インポートで別種の施設（児童遊園など）まで含むため、
    そのまま全件を入れると名前検索の候補がノイズだらけになる。
    """
    if "senior" in (tags.get("social_facility:for") or ""):
        return True
    return any(word in name for word in ("老人", "福祉センター", "憩の家", "高齢者"))


def salon_address(tags):
    """番地が確認できる住所だけを返す。"""
    full = tags.get("addr:full", "").strip()
    number = tags.get("addr:housenumber", "").strip()
    building = tags.get("addr:building", "").strip()
    unit = tags.get("addr:unit", "").strip()
    # 部屋番号の単独表記と「号室」つきの表記を同じものとして扱う。
    unit_suffix = rf"(?:^|\s){re.escape(unit.removesuffix('号室'))}(?:号室)?$"
    if full:
        address = full
    else:
        if not number:
            return ""
        province = tags.get("addr:province", "").strip() or tags.get("addr:state", "").strip()
        address = province + "".join(tags.get(f"addr:{key}", "").strip()
                                     for key in ("city", "quarter", "street", "block"))
        address += number
    # 表示用の住所とは別に、番地の判定には住所本体だけを使う。
    body = address.split(building, 1)[0] if building else address
    body = re.sub(r"〒\s*\d{3}[-－−]?\d{4}|^\d{3}[-－−]\d{4}(?!\d)", "", body).strip()
    if unit:
        body = re.sub(unit_suffix, "", body)
    body = re.sub(r"\d+\s*(?:号室|階|[FfＦｆ])", " ", body)
    body = re.sub(r"\s+\S*(?:ビル|マンション|ハイツ|アパート)\S*", "", body)
    # 丁目に続く場合は、建物名の途中の数字を拾わない。
    house = r"\d+\s*(?:[-－−]\s*\d+|番)"
    if "丁目" in body:
        if not re.match(house, body.rsplit("丁目", 1)[1].lstrip()):
            return ""
    elif not re.search(house, body):
        return ""
    if building and building not in address:
        address += f" {building}"
    if unit and (not full or not re.search(unit_suffix, full)):
        address += f" {unit}"
    return address


def salon_entry(entry, address):
    """店舗名・読みの空欄を埋め、住所の位置を6番目に揃える。"""
    fields = list(entry) + [""] * (5 - len(entry))
    if address:
        fields.append(address)
    return fields


def add_extra_places(places):
    for category, name, lat, lon, *address in EXTRA_PLACES:
        if not in_extra_places_area(lat, lon):
            print(f"  警告: EXTRA_PLACES の {name} は対象範囲の外のため除く",
                  file=sys.stderr)
            continue
        entry = make_entry(name, lat, lon)
        if category == "salon":
            entry = salon_entry(entry, address[0] if address else "")
        places[category][tuple(entry)] = entry


def duplicate_coord_names():
    """辞書にすると消える重複を、元の定義から拾う。"""
    import ast
    from collections import Counter

    tree = ast.parse(Path(__file__).read_text(encoding="utf-8"))
    for node in tree.body:
        if (isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
                and node.targets[0].id == "COORD_OVERRIDES"):
            counts = Counter(ast.literal_eval(key) for key in node.value.keys)
            return [name for name, count in counts.items() if count > 1]
    raise ValueError("座標補正の定義が見つかりません")


def report_coord_overrides(hits):
    try:
        duplicates = duplicate_coord_names()
    except (OSError, SyntaxError, ValueError, TypeError, AttributeError) as exc:
        duplicates = None
        print(f"座標補正の重複を確認できませんでした（{exc}）", file=sys.stderr)

    unused = [name for name, coords in hits.items() if not coords]
    multiple = [name for name, coords in hits.items() if len(set(coords)) > 1]
    if unused or multiple or duplicates:
        print("座標補正に確認が必要な施設名があります。", file=sys.stderr)
    elif duplicates is not None:
        print("座標補正の施設名に問題は見つかりませんでした。", file=sys.stderr)
    for name in unused:
        print(f"  一度も一致しなかった施設名：{name}", file=sys.stderr)
    for name in multiple:
        print(f"  元の位置が異なる施設に同じ補正：{name}（{len(hits[name])}件）",
              file=sys.stderr)
    for name in duplicates or []:
        print(f"  補正表に複数回書かれた施設名：{name}", file=sys.stderr)


def classify(elements, places, coord_hits=None):
    """要素をタグでカテゴリに振り分け、places[カテゴリ] に貯める。"""
    for element in elements:
        tags = element.get("tags") or {}
        name = tags.get("name", "").strip()
        if not name:
            continue
        # name に「;」で複数の名前が詰め込まれたタグ付けが散見される
        # （例「さかもと温泉;いこいの家」）。表示と照合を素直にするため
        # 先頭の名前だけを採用する。
        name = re.split(r"[;；]", name)[0].strip()
        if not name:
            continue
        if is_generic_name(name):
            DROP_COUNTS["generic"] += 1
            continue
        name = NAME_OVERRIDES.get(name, name)
        lat = element.get("lat")
        lon = element.get("lon")
        if lat is None or lon is None:
            center = element.get("center") or {}
            lat = center.get("lat")
            lon = center.get("lon")
        if lat is None or lon is None:
            continue
        if coord_hits is not None and name in coord_hits:
            coord_hits[name].append((lat, lon))
        lat, lon = COORD_OVERRIDES.get(name, (lat, lon))
        # 店舗名（branch タグ：例「熊本保田窪店」）があれば4要素目に
        # 付け、画面で「セブン-イレブン 熊本保田窪店」と区別できるように
        # する。無い施設は従来どおり3要素のまま（読みが付く場合を除く）。
        branch = (tags.get("branch") or "").strip()
        entry = tuple(make_entry(name, lat, lon, branch))
        # way / relation は bbox に一部が掛かれば中心点が範囲外でも返る。
        # 収録範囲は BBOX 内に揃える。
        south, west, north, east = BBOX
        if not (south <= entry[1] <= north and west <= entry[2] <= east):
            continue
        # 矩形の BBOX では県外（福岡・佐賀・長崎・大分・宮崎）も入る
        # ため、熊本県の境界ポリゴンでも落とす。
        if not in_prefecture(entry[1], entry[2]):
            DROP_COUNTS["outside"] += 1
            continue
        # social_facility は高齢者向けと分かるものだけ community に
        # 入れる（_senior_welfare）。他のルールには影響させない。
        skip_rules = set()
        if tags.get("amenity") == "social_facility" and not _senior_welfare(tags, name):
            skip_rules.add(("amenity", "social_facility"))
        for category, key, value in TAG_RULES:
            # 観光として公式補完する同じ施設をスーパーに重複収録しない。
            if category == "supermarket" and name == "くまモンスクエア":
                continue
            if (key, value) in skip_rules:
                continue
            if tags.get(key) == value:
                fields = list(entry)
                if category == "salon":
                    fields = salon_entry(entry, salon_address(tags))
                places[category][tuple(fields)] = fields


# 同名・近接の重複を寄せる距離（m）。同じ敷地内の建物と入口程度の
# ずれを想定し、別の店舗同士がこの距離に収まることはまずない。
DEDUP_RADIUS_M = 100


def _distance_m(a, b):
    """エントリ同士の概算距離（m）。エントリは (名前, 緯度, 経度, ...) 。"""
    lat1, lon1, lat2, lon2 = (math.radians(v) for v in (a[1], a[2], b[1], b[2]))
    x = (lon2 - lon1) * math.cos((lat1 + lat2) / 2)
    return 6371000 * math.hypot(x, lat2 - lat1)


def dedupe(entries):
    """同名で座標がごく近い（DEDUP_RADIUS_M 以内）施設を1件にまとめる。

    OSM では同じ店舗が建物の way と入口の node など複数要素で登録され、
    中心点が数m〜数十mずれて別エントリになることがある（例：サニー
    水前寺店が3件）。画面では同じ店舗が何件も並んで見えるため、生成側
    でも寄せる。branch（店舗名）が両方にあって食い違うものは別店舗と
    して残し、branch のあるエントリを優先して残す（表示が詳しい方）。
    """
    kept = []
    for entry in sorted(entries):
        branch = entry[3] if len(entry) > 3 else ""
        merged = False
        for index, other in enumerate(kept):
            if other[0] != entry[0]:
                continue
            other_branch = other[3] if len(other) > 3 else ""
            if other_branch and branch and other_branch != branch:
                continue
            if _distance_m(other, entry) <= DEDUP_RADIUS_M:
                if branch and not other_branch:
                    kept[index] = entry
                if len(kept[index]) == 5:
                    addressed = entry if len(entry) == 6 else other
                    if len(addressed) == 6:
                        kept[index] = salon_entry(kept[index], addressed[5])
                merged = True
                break
        if not merged:
            kept.append(entry)
    return kept


# 名前違いの重複を寄せる距離（m）。同名の dedupe（100m）より狭く取る。
# 名前が違う以上は別施設の紛れ込みを避けるため、同じ敷地内と言い切れる
# 範囲に限る。
NAME_DEDUPE_RADIUS_M = 50
# 含み判定にかける短い名前の最小長。短すぎる名前は無関係な施設名にも
# 埋まってしまうため対象にしない。
NAME_DEDUPE_MIN_NAME = 3


def _containment_pair(name_a, name_b):
    """名前違いの含み合いを判定し、(短い名前, 長い名前) を返す。

    含み合いとみなさなければ None。誤爆を避けるため、素朴な部分一致
    ではなく次の形だけを同一施設の表記ゆれとみなす：
    - 短い名前が長い名前の先頭か末尾に一致する。法人名・自治体名の
      前置（高野会高野病院、市立の付いた学校名）や、境内施設・分校
      などの後置はこの形になる。
    - 短い名前を取り除いた残りに「店」が含まれない。複合施設の名前を
      含む別店舗（例：「イオンタウン熊本田崎店」を含む「ダイソー
      イオンタウン熊本田崎店」）を、施設そのものと取り違えないため。
    中間に埋まっているだけの名前（例：複合施設内のテナント名に現れる
    施設名そのもの）は、別施設として残す。
    """
    if name_a == name_b or len(name_a) == len(name_b):
        return None
    short, long = ((name_a, name_b) if len(name_a) < len(name_b)
                   else (name_b, name_a))
    if len(short) < NAME_DEDUPE_MIN_NAME:
        return None
    if long.startswith(short):
        rest = long[len(short):]
    elif long.endswith(short):
        rest = long[:-len(short)]
    else:
        return None
    if "店" in rest:
        return None
    return short, long


def dedupe_by_name(entries):
    """名前は違うが同一施設とみられる近接エントリを1件に寄せる。

    OSM では同じ施設が正式名（法人名つき）と略称で二重に登録される
    ことがある（例：高野会高野病院と高野病院が 33m）。同名しか見ない
    dedupe() では寄せられないため、同一カテゴリ内で座標が
    NAME_DEDUPE_RADIUS_M 以内かつ名前が含み合う（_containment_pair）
    エントリ同士をグループにし、代表を1件残す。代表は、最も短い名前
    （本体）を起点に、その名前を末尾に含む長い名前（法人名・自治体名
    の前置つき＝正式名側）があればそちらにする。後置の付属物（手水舎・
    分校・境内の建物など）の方向には伸ばさない（本体が代表になる）。
    branch はグループ内のものがあれば引き継ぐ（表示が詳しい方を残す
    dedupe() の流儀に合わせる）。代表の決定は決定的にし、並びは入力順
    を保つ。
    """
    parent = list(range(len(entries)))
    branches = [entry[3] if len(entry) > 3 else "" for entry in entries]

    def find(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for i in range(len(entries)):
        for j in range(i + 1, len(entries)):
            if _distance_m(entries[i], entries[j]) > NAME_DEDUPE_RADIUS_M:
                continue
            if _containment_pair(entries[i][0], entries[j][0]) is None:
                continue
            root_i, root_j = find(i), find(j)
            if root_i != root_j:
                # 支店名のない施設を介して別支店がつながるのも防ぐ。
                if branches[root_i] and branches[root_j] and branches[root_i] != branches[root_j]:
                    continue
                parent[root_j] = root_i
                branches[root_i] = branches[root_i] or branches[root_j]

    groups = {}
    for i in range(len(entries)):
        groups.setdefault(find(i), []).append(i)

    dropped = set()
    result = list(entries)
    for members in groups.values():
        if len(members) < 2:
            continue
        shortest = min(members, key=lambda i: (len(entries[i][0]),
                                               entries[i][0], entries[i][1],
                                               entries[i][2]))
        base_name = entries[shortest][0]
        head = max((i for i in members if entries[i][0].endswith(base_name)),
                   key=lambda i: (len(entries[i][0]), entries[i][0],
                                  entries[i][1], entries[i][2]))
        original = entries[head]
        entry = make_entry(*original[:3], branches[find(head)])
        address = original[5] if len(original) == 6 else ""
        if not address:
            address = next((entries[i][5] for i in members if len(entries[i]) == 6), "")
        if address or len(original) >= 5:
            entry = salon_entry(entry, address)
        result[head] = entry
        dropped.update(i for i in members if i != head)
    return [entry for i, entry in enumerate(result) if i not in dropped]


# カテゴリをまたいだ重複除けの対象（後から足したカテゴリだけ）。
# 既存カテゴリ同士の複合収録（例：観光と公園）は従来どおり許すが、
# 後から足したカテゴリについては、既存カテゴリに同じ施設が既にある
# ものまで二重に並べない（例：amenity=pharmacy と shop=chemist の
# 両タグが付いたドラッグストアは pharmacy 側が既に持っている）。
CROSS_DEDUPE_CATEGORIES = ["bank", "diy", "electronics", "books",
                           "dentist", "drugstore", "clothes", "variety",
                           "bakery"]


def dedupe_cross_category(result):
    """後から足したカテゴリから、既存カテゴリと同一施設のものを落とす。

    同一施設の判定は、同名で 100m 以内（dedupe と同じ物差し。店舗名が
    両方にあって食い違うものは別店舗として残す）。優先は CATEGORIES の
    並び順（先にあるカテゴリに残す）。落とした件数を返す。
    """
    dropped_total = 0
    order = {category: index for index, category in enumerate(CATEGORIES)}
    for category in CROSS_DEDUPE_CATEGORIES:
        if category not in result:
            continue
        earlier = [other for other in result
                   if order[other] < order[category]]
        kept = []
        for entry in result[category]:
            branch = entry[3] if len(entry) > 3 else ""
            duplicate = False
            for other_category in earlier:
                for other in result[other_category]:
                    other_branch = other[3] if len(other) > 3 else ""
                    if other_branch and branch and other_branch != branch:
                        continue
                    distance = _distance_m(other, entry)
                    if other[0] == entry[0] and distance <= DEDUP_RADIUS_M:
                        duplicate = True
                        break
                if duplicate:
                    break
            if duplicate:
                dropped_total += 1
            else:
                kept.append(entry)
        result[category] = kept
    return dropped_total


def check_counts(places, *, final):
    stage = "重複除去後" if final else "手動追加前"
    for category in CATEGORIES:
        minimum = 1 if final else 0
        if category in STRICT_CATEGORIES:
            total, extra = STRICT_CATEGORIES[category]
            baseline = total if final else total - extra
            minimum = max(1, baseline * 4 // 5)
        count = len(places[category])
        if count < minimum:
            raise RuntimeError(f"{stage}の {category} が{count}件です（下限{minimum}件）")


def main():
    global PREFECTURE_RINGS
    main_started = time.time()
    default_out = Path(__file__).resolve().parent.parent / "public" / "poi.json"
    out_path = Path(sys.argv[1]) if len(sys.argv) > 1 else default_out
    PREFECTURE_RINGS = fetch_prefecture_rings()
    if not PREFECTURE_RINGS:
        raise RuntimeError("熊本県の境界が未取得です")
    vertices = sum(len(ring) for ring in PREFECTURE_RINGS)
    print(f"熊本県の境界を取得（リング {len(PREFECTURE_RINGS)} 本、"
          f"頂点 {vertices} 点）", file=sys.stderr)
    places = {category: {} for category in CATEGORIES}
    elements, park_elements = fetch_elements()
    coord_hits = {name: [] for name in COORD_OVERRIDES}
    classify(elements, places, coord_hits)
    # 公園要素も本流の振り分けに通す。leisure=park ＋ historic=castle の
    # 二重タグ（熊本城・八代城）は城として sightseeing にも入るためで、
    # Overpass 方式では本流クエリ側で返っていた分にあたる。leisure=park
    # 自体は TAG_RULES に無いので park の二重計上にはならない。
    classify(park_elements, places, coord_hits)
    classify_parks(park_elements, places)
    check_counts(places, final=False)
    add_extra_places(places)
    result = {}
    for category in CATEGORIES:
        raw = [places[category][key] for key in sorted(places[category])]
        entries = dedupe_by_name(dedupe(raw))
        if len(entries) < len(raw):
            print(f"  {category}: 重複除けで {len(raw) - len(entries)} 件寄せた",
                  file=sys.stderr)
        result[category] = entries
        print(f"  {category}: {len(entries)} 件", file=sys.stderr)
    cross_dropped = dedupe_cross_category(result)
    if cross_dropped:
        print(f"  カテゴリ間の重複除けで {cross_dropped} 件落とした",
              file=sys.stderr)
    check_counts(result, final=True)
    out_path.write_text(
        json.dumps(result, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    total = sum(len(entries) for entries in result.values())
    print(f"書き出し完了: {out_path}（合計 {total} 件、"
          f"所要 {time.time() - main_started:.0f} 秒）", file=sys.stderr)
    print(f"  除外: 県外 {DROP_COUNTS['outside']} 件、"
          f"汎用名 {DROP_COUNTS['generic']} 件", file=sys.stderr)
    report_coord_overrides(coord_hits)


if __name__ == "__main__":
    main()
