#!/usr/bin/env python3
"""OSM から__POI_PREFECTURE_NAME__域の施設データを集め、public/poi.json を生成する。

- Geofabrik の日次更新 PBF をダウンロードし、py-osmium 4 系で
  施設を抽出する。生成した静的データを使い、検索は端末内で完結させる。
- way は node の bbox の中心、relation はメンバー（way / node）の
  bbox の和集合の中心を使う。対象 relation の member way はタグの
  有無にかかわらず bbox を保持する。公園（leisure=park）の要素は
  classify_parks 用に bounds も併せて出す。
- 対象範囲は地名検索（Nominatim）の viewbox と同じ矩形
  （南 __BBOX_SOUTH__ / 西 __BBOX_WEST__ / 北 __BBOX_NORTH__ / 東 __BBOX_EAST__）。
- カテゴリと OSM タグの対応はクライアント側のチップと 1:1：
    hospital:    amenity=hospital ＋ amenity=clinic
                 ※ amenity=doctors には整骨院・整体・鍼灸なども
                 混在するため、このタグでの自動収集は行わない。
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
    hotel:       tourism=hotel / motel / hostel / guest_house /
                 apartment / chalet（旅館・民宿を含む宿泊施設）
    onsen:       amenity=public_bath（温泉・銭湯・スーパー銭湯）＋
                 leisure=sauna
    sightseeing: tourism=attraction / zoo / aquarium / theme_park ＋
                 leisure=garden（庭園）＋
                 historic=castle（城・城跡）
    airport:     aeroway=aerodrome
    public:      amenity=townhall（市役所・区役所・町役場・庁舎）＋
                 office=government（税務署など国の機関を含む）＋
                 amenity=courthouse（裁判所）
    cinema:      amenity=cinema / theatre（映画館・劇場）
    museum:      amenity=library（図書館）＋ tourism=museum
                 （美術館・博物館）
    park:        leisure=park のうち大きなものだけ。node は小さな
                 児童公園が大半のため way / relation だけを対象にし、
                 bbox の面積が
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
- 主要施設の表記は NAME_OVERRIDES で補正し、OSM に未収録の施設は
  EXTRA_PLACES で補う。
- 名前（name タグ）のある施設だけを収録する。座標は node はそのまま、
  way / relation は bbox の中心点。小数5桁（約1m）に丸める。
- 県境フィルタ：Nominatim で「__POI_PREFECTURE_NAME__」の境界ポリゴンを取得し、
  矩形範囲内の県外施設を除く。境界の簡略化で県内施設を誤って落とさない
  よう、境界から PREFECTURE_BUFFER_M 以内は県内側に倒す。境界を取得
  できない時は矩形範囲で生成を続ける。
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
  （dedupe_cross_category。同名100m以内、または含み合い50m以内を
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
BBOX = (__BBOX_SOUTH__, __BBOX_WEST__, __BBOX_NORTH__, __BBOX_EAST__)
# 対象範囲を含む Geofabrik の抽出ファイル。
PBF_URL = "__POI_PBF_URL__"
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
              "dentist", "drugstore", "clothes", "variety", "bakery"]
# 0件＝取得失敗として生成を止めるカテゴリ（チップ分）。名前検索
# 専用の追加分は、種類によっては正当に0件になりうるため止めない
# （build-poi.py の main 側の扱いと、test-data.mjs の下限を揃える）。
STRICT_CATEGORIES = ["hospital", "supermarket", "convenience", "pharmacy",
                     "station", "school", "mall", "salon"]

# 大きな公園だけを収録するための bbox 面積の下限（m2）。leisure=park は
# 小さな児童公園まで含めると数千件になり、名前検索の候補を埋めて
# しまうため、way / relation の bbox が 1ha 以上のものに限る。
PARK_MIN_BBOX_AREA_M2 = 10000

# OSM の name が英字表記しかない主要施設の表示名の置き換え（キー=OSM の
# name、値=利用者が探す日本語の通称）。
NAME_OVERRIDES = __POI_NAME_OVERRIDES_PY__

# OSM に施設として収録されていない主要施設の補完（カテゴリ, 名前, 緯度,
# 経度）。座標は施設が入る建物の重心。
EXTRA_PLACES = __POI_EXTRA_PLACES_PY__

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
        yomi = to_yomi(name) + (to_yomi(branch) if branch else "")
        # 熊本固有: 県北病院と水前寺成趣園の読みを補正する。
        # 機械生成の読み違いのうち、実在の固有名詞として確定しているもの
        # だけを直す（県北病院は「けんほく」が正式。ヶは「か」と読む。
        # 水前寺成趣園は「じょうしゅえん」が正式で「その」ではない）。
        yomi = (yomi.replace("けんぽくびょういん", "けんほくびょういん")
                    .replace("すいぜんじじょうしゅその", "すいぜんじじょうしゅえん")
                    .replace("ゖ", "か"))
        # pykakasi は英字部分をそのまま残す（「Aこーぷ」等）。英字の
        # 読みも補って、ひらがなで探せるようにする。
        yomi = _fill_latin_in_yomi(yomi)
        # 熊本固有: 英字の読みを補った後の直し。N_coco は「エヌココ」が正式で、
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
    "naosel": "なおせる",  # 熊本固有: 補完施設 NAOSEL の読み。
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


# --- __POI_PREFECTURE_NAME__境フィルタ ---
# 境界からこの距離（m）以内なら県内側に倒す。Nominatim のポリゴンは
# 簡略化されているため、境界近くの県内施設を誤って落とさないための余裕。
PREFECTURE_BUFFER_M = 300
# main が取得して入れる [(lat, lon), ...] のリング列。None はフィルタなし。
PREFECTURE_RINGS = None
# 県境の取得に失敗した場合の補完施設の範囲。北端と東端は OSM 用 BBOX と同じ。
EXTRA_PLACES_FALLBACK_BBOX = (__POI_FALLBACK_BBOX_SOUTH__, __POI_FALLBACK_BBOX_WEST__, BBOX[2], BBOX[3])
# 生成時に落とした件数の集計（main が表示する）。
DROP_COUNTS = {"outside": 0, "generic": 0}


def fetch_prefecture_rings():
    """__POI_PREFECTURE_NAME__の境界ポリゴン（外周リング列）を Nominatim から取得する。

    取得できない・形が想定外の時は None を返し、県境フィルタなしで
    生成を続ける（週次再生成を止めないため）。穴（内側の除外域）は
    無視し、残す側に倒す。
    """
    query = urllib.parse.urlencode({
        "q": "__POI_PREFECTURE_NAME__", "format": "jsonv2", "polygon_geojson": 1,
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
        return [[(lat, lon) for lon, lat in polygon[0]]
                for polygon in polygons]
    except Exception as error:  # noqa: BLE001 - フィルタは任意なので続行
        print(f"  警告: __POI_PREFECTURE_NAME__の境界を取得できず、県境フィルタなしで"
              f"生成します: {error}", file=sys.stderr)
        return None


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
    """__POI_PREFECTURE_NAME__内（境界から PREFECTURE_BUFFER_M 以内を含む）なら True。

    境界が未取得（PREFECTURE_RINGS が None）の時は常に True。
    """
    if PREFECTURE_RINGS is None:
        return True
    for ring in PREFECTURE_RINGS:
        if _point_in_ring(lat, lon, ring):
            return True
    return any(_distance_to_ring_m(lat, lon, ring) <= PREFECTURE_BUFFER_M
               for ring in PREFECTURE_RINGS)


def in_extra_places_area(lat, lon):
    """補完施設は県境で判定し、県境が未取得の時は固定範囲を使う。"""
    if PREFECTURE_RINGS is not None:
        return in_prefecture(lat, lon)
    south, west, north, east = EXTRA_PLACES_FALLBACK_BBOX
    return south <= lat <= north and west <= lon <= east


USER_AGENT = "__POI_USER_AGENT__"


def download_pbf():
    """Geofabrik の抽出ファイル（PBF）をダウンロードし、保存先のパスを返す。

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
    fd, name = tempfile.mkstemp(prefix="poi-", suffix=".osm.pbf")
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
    """PBF から対象要素を取り出し、tags や center を持つ dict で返す。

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


def classify(elements, places):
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
        # 店舗名（branch タグ）があれば4要素目に
        # 付け、画面で同じチェーンの店舗を区別できるように
        # する。無い施設は従来どおり3要素のまま（読みが付く場合を除く）。
        branch = (tags.get("branch") or "").strip()
        entry = tuple(make_entry(name, lat, lon, branch))
        # way / relation は bbox に一部が掛かれば中心点が範囲外でも返る。
        # 収録範囲は BBOX 内に揃える。
        south, west, north, east = BBOX
        if not (south <= entry[1] <= north and west <= entry[2] <= east):
            continue
        # 矩形の BBOX には県外も入るため、県境ポリゴンでも判定する。
        if not in_prefecture(entry[1], entry[2]):
            DROP_COUNTS["outside"] += 1
            continue
        # social_facility は高齢者向けと分かるものだけ community に
        # 入れる（_senior_welfare）。他のルールには影響させない。
        skip_rules = set()
        if tags.get("amenity") == "social_facility" and not _senior_welfare(tags, name):
            skip_rules.add(("amenity", "social_facility"))
        for category, key, value in TAG_RULES:
            if (key, value) in skip_rules:
                continue
            if tags.get(key) == value:
                places[category][entry] = list(entry)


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
      前置（法人名や「市立」が付いた施設名）や、境内施設・分校
      などの後置はこの形になる。
    - 短い名前を取り除いた残りに「店」が含まれない。複合施設の名前を
      含む別店舗を、施設そのものと取り違えないため。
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
    ことがある。同名しか見ない dedupe() では寄せられないため、
    同一カテゴリ内で座標が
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
                parent[root_j] = root_i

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
        entry = list(result[head])
        head_branch = entry[3] if len(entry) > 3 else ""
        if not head_branch:
            for i in members:
                if i == head:
                    continue
                branch = entries[i][3] if len(entries[i]) > 3 else ""
                if branch:
                    while len(entry) <= 3:
                        entry.append("")
                    entry[3] = branch
                    break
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
    両方にあって食い違うものは別店舗として残す）、または名前が
    含み合うペア（_containment_pair）で 50m 以内。優先は CATEGORIES の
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
                    if distance <= NAME_DEDUPE_RADIUS_M and \
                            _containment_pair(other[0], entry[0]) is not None:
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


def main():
    global PREFECTURE_RINGS
    main_started = time.time()
    default_out = Path(__file__).resolve().parent.parent / "public" / "poi.json"
    out_path = Path(sys.argv[1]) if len(sys.argv) > 1 else default_out
    PREFECTURE_RINGS = fetch_prefecture_rings()
    if PREFECTURE_RINGS is not None:
        vertices = sum(len(ring) for ring in PREFECTURE_RINGS)
        print(f"__POI_PREFECTURE_NAME__の境界を取得（リング {len(PREFECTURE_RINGS)} 本、"
              f"頂点 {vertices} 点）", file=sys.stderr)
    places = {category: {} for category in CATEGORIES}
    elements, park_elements = fetch_elements()
    classify(elements, places)
    # 公園要素も本流の振り分けに通す。leisure=park ＋ historic=castle の
    # 二重タグを持つ要素は城として sightseeing にも入る。leisure=park
    # 自体は TAG_RULES に無いので park の二重計上にはならない。
    classify(park_elements, places)
    classify_parks(park_elements, places)
    for category, name, lat, lon in EXTRA_PLACES:
        if not in_extra_places_area(lat, lon):
            print(f"  警告: EXTRA_PLACES の {name} は対象範囲の外のため除く",
                  file=sys.stderr)
            continue
        entry = tuple(make_entry(name, lat, lon))
        places[category][entry] = list(entry)
    result = {}
    for category in CATEGORIES:
        raw = [places[category][key] for key in sorted(places[category])]
        entries = dedupe_by_name(dedupe(raw))
        if len(entries) < len(raw):
            print(f"  {category}: 重複除けで {len(raw) - len(entries)} 件寄せた",
                  file=sys.stderr)
        if not entries and category in STRICT_CATEGORIES:
            raise RuntimeError(f"{category} が0件でした（取得失敗の疑い）")
        if not entries:
            # 名前検索専用のカテゴリは、タグ付けの少ない種類が正当に
            # 0件になりうる。生成全体は止めず、警告だけ出す（空のまま
            # 混ざっていないかは test-data.mjs の下限チェックが見る）。
            print(f"  警告: {category} が0件でした", file=sys.stderr)
        result[category] = entries
        print(f"  {category}: {len(entries)} 件", file=sys.stderr)
    cross_dropped = dedupe_cross_category(result)
    if cross_dropped:
        print(f"  カテゴリ間の重複除けで {cross_dropped} 件落とした",
              file=sys.stderr)
    out_path.write_text(
        json.dumps(result, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    total = sum(len(entries) for entries in result.values())
    print(f"書き出し完了: {out_path}（合計 {total} 件、"
          f"所要 {time.time() - main_started:.0f} 秒）", file=sys.stderr)
    print(f"  除外: 県外 {DROP_COUNTS['outside']} 件、"
          f"汎用名 {DROP_COUNTS['generic']} 件", file=sys.stderr)


if __name__ == "__main__":
    main()
