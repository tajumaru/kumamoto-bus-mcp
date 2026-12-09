# バス案内アプリ生成キット

熊本バス案内「Kumamoto BusDoko」の基盤を切り出したものです。画面・サーバー・テスト一式をテンプレート化し、**都市ごとの設定ファイルと時刻表データ差し替え**で、別都市版のアプリを丸ごと生成できます。

## 構成

- `template/` — アプリ本体の雛形（`cloudflare/` のコピー）。都市依存の値は `__トークン__` に置き換えてある。HTML、CSS、JS 14 本、Service Worker、Worker、Leaflet、画像、データ作成ツール、テスト 29 スイートを収録する。
- `cities/kumamoto.json` — 熊本版の設定値。新しい都市版はこれをコピーして作る。
- `generate.mjs` — 生成スクリプト（Node.js 標準ライブラリのみ）。

## 生成の仕方

```sh
node kit/generate.mjs kit/cities/<city>.json <dataDir> <outDir>
```

- `<dataDir>` には、その都市の `data.json` と `trip-map.json`（必須）、`route-map.json`（あれば）を置く。
- `<outDir>` が既に存在して空でない場合は、安全のため停止する。
- 置換しきれなかったトークンが残るとエラーになる（設定ファイルの値不足）。

生成先で全スイートを実行するには、入力の 3 ファイルに加えて、同じ版の分割時刻表（`stops-lite.json`、`stops-routes.json`、`stops-geo.json`、`times-chunks/`、`trips-chunks/`）、`fares.json`、`poi.json` を `public/` に揃えます。入力の 3 ファイルだけで実行すると、`test-data` が `stops-lite.json` の読み込みで停止します。

```sh
cd <outDir>
npm test
npx wrangler deploy
```

## 設定ファイルのトークン一覧

値はすべて「テンプレートへそのまま文字列置換される生の文字列」です。

| トークン | 意味 | 使われる場所 |
|---|---|---|
| `AGENCIES_JS` | slug と事業者表示名の対応（JS オブジェクト） | 遅延ランキング |
| `AGENCY_ORDER_JSON` | 遅延ランキングの事業者表示順（JSON 配列） | 遅延ランキング |
| `APP_NAME` | 画面のアプリ名 | 起動画面、ヘッダー |
| `APP_SHORT_NAME` | インストール用の短い名前 | iOS 用メタデータ、Manifest |
| `APP_SUB` | 画面の英字サブタイトル | 起動画面、ヘッダー |
| `ATTRIBUTION_HTML` | 通常モードの出典と GTFS リンク（HTML） | 通常モードのフッター |
| `ATTRIBUTION_SIMPLE_HTML` | かんたんモードの出典とライセンス（HTML） | かんたんモードのフッター |
| `BBOX_EAST` | 施設検索・収集範囲の東端 | Nominatim 検索、POI 生成とテスト |
| `BBOX_NORTH` | 施設検索・収集範囲の北端 | Nominatim 検索、POI 生成とテスト |
| `BBOX_SOUTH` | 施設検索・収集範囲の南端 | Nominatim 検索、POI 生成とテスト |
| `BBOX_WEST` | 施設検索・収集範囲の西端 | Nominatim 検索、POI 生成とテスト |
| `EXAMPLE_ORIGIN` | 出発バス停の入力例 | 行き方検索欄 |
| `EXAMPLE_PLACE` | 地名検索の入力例 | 地名検索欄 |
| `EXAMPLE_STOP` | バス停検索の入力例 | 通常・かんたんモードの検索欄 |
| `FEEDS_JS` | RT 種別ごとのファイル名サフィックス（JS オブジェクト） | Worker |
| `GTFS_SLUGS` | 静的 GTFS ZIP の slug を並べた文字列リテラル列 | 書き出し、対応表、運賃、パイプラインテスト |
| `HEADER_ART_ID` | ヘッダーと起動画面で共有する SVG の ID | HTML |
| `MANIFEST_DESCRIPTION` | インストール用の説明 | Web App Manifest |
| `MANIFEST_NAME` | アプリの正式名 | OG、Manifest、SW、CSS、共有、通知とテスト |
| `OPERATORS_JSON` | RT 対象の slug 配列（JSON） | Worker |
| `PACKAGE_NAME` | npm パッケージ名 | package.json |
| `PAGE_TITLE` | ページの題名 | HTML の title と OG タイトル |
| `POI_EXTRA_PLACES_PY` | OSM にない施設の補完（Python リスト） | build-poi.py |
| `POI_FALLBACK_BBOX_SOUTH` | 県境取得失敗時の補完施設範囲の南端 | build-poi.py |
| `POI_FALLBACK_BBOX_WEST` | 県境取得失敗時の補完施設範囲の西端 | build-poi.py |
| `POI_NAME_OVERRIDES_PY` | 施設名の補正（Python 辞書） | build-poi.py |
| `POI_PBF_URL` | 対象地域を含む Geofabrik の PBF ダウンロード URL | build-poi.py |
| `POI_PREFECTURE_NAME` | Nominatim で県境を取得する行政区域名 | build-poi.py |
| `POI_REQUIRED_NAMES_JSON` | 収録を検証する主要施設名（JSON 配列） | データテスト |
| `POI_USER_AGENT` | 施設取得時の User-Agent | POI 生成 |
| `RT_BASE_URL` | RT ベース URL（末尾にスラッシュ）。ファイル名は <slug>_<サフィックス>.bin | Worker |
| `SIMPLE_ALIGHT_ARMED_SUFFIX` | 降車アラーム設定中の案内の語尾 | 画面 JS、文言テスト |
| `SIMPLE_ALIGHT_SOON` | 降車間近の案内 | 画面 JS、文言テスト |
| `SIMPLE_APPROACH_SUFFIX` | かんたんモードの乗車バス停までの案内の語尾 | simple.js |
| `SIMPLE_AT_STOP` | 乗車するバス停に到着した時の案内 | 画面 JS、文言テスト |
| `SIMPLE_NO_BUSES` | 当日の残り便がない時の案内 | 画面 JS、文言テスト |
| `SIMPLE_POSITION_SUFFIX` | 通過したバス停名に続く案内 | 画面 JS、文言テスト |
| `SITE_DESCRIPTION` | ページの説明 | HTML の description と OG 説明 |
| `SITE_URL` | 公開 URL（末尾のスラッシュなし） | OG のページと画像、共有、遅延ランキング |
| `SPEECH_COUNTDOWN_SUFFIX` | 発車までの残り時間の語尾 | 読み上げ、文言テスト |
| `SPEECH_DELAY_SUFFIX` | 遅れ時間に続く文言 | 画面 JS、文言テスト |
| `SPEECH_EARLY_SUFFIX` | 早着時間に続く文言 | 画面 JS、文言テスト |
| `SPEECH_NO_BUSES` | この先に便がない時の読み上げ | 画面 JS、文言テスト |
| `SPEECH_SOON` | まもなく発車する時の読み上げ | 画面 JS、文言テスト |
| `STORAGE_PREFIX` | localStorage キーの接頭辞 | HTML、画面 JS、設定保存のテスト |
| `WORKER_NAME` | Cloudflare Worker 名 | wrangler.toml |
| `YOMI_OVERRIDES_PY` | 読みの例外（Python 辞書） | add-yomi.py |

## 新しい都市版の作り方

1. **GTFS 静的データを入手し、都市設定を作る**
   GTFS / GTFS-JP のライセンスと帰属表示を確認し、`cities/kumamoto.json` をコピーして設定を書き換えます。`GTFS_SLUGS` は静的 GTFS ZIP のファイル名、`OPERATORS_JSON` は RT の取得対象、`AGENCIES_JS` と `AGENCY_ORDER_JSON` は遅延ランキングに対応します。帰属表示は通常モードとかんたんモードの両方を設定します。

2. **生成して、出力先のツールを使う**
   まず既存の入力セットで都市設定を適用したツールを展開します。出力先では Python 3 と、読み付与用の `pykakasi` と POI 抽出用の py-osmium 4 系（`osmium`）を用意します。対象都市の静的 GTFS ZIP を `<slug>.zip` として同じフォルダーに置き、次の順に処理します。

   ```sh
   python3 tools/export-data.py <gtfsDir> public/data.json
   python3 tools/add-yomi.py public/data.json
   node tools/build-lite.mjs
   python3 tools/build-trip-map.py <gtfsDir>
   python3 tools/build-fares.py <gtfsDir>
   python3 tools/build-poi.py
   ```

   `build-lite.mjs` が版番号と分割時刻表を確定し、その後に便・路線対応表と運賃を作ります。静的フィードの配布形式に応じて変換を調整し、POI は検索範囲と施設補正を都市設定に合わせて生成します。配布向けに作り直す場合は、生成した `data.json`、`trip-map.json`、`route-map.json` をキットの入力に使えます。

3. **都市固有のテスト前提を確認する**
   全テストは熊本版から同期しています。別都市版では、実データの検索・始発・施設などの期待値と、RT ストアのテストで使うフィード名・事業者の前提を確認します。

4. **リアルタイム（GTFS-RT）の有無を決める**
   - RT フィードが公開されている都市：`OPERATORS_JSON` に slug を並べ、`RT_BASE_URL` と `FEEDS_JS` をその都市のフィード仕様に合わせます（bus-vision 形式以外は `src/worker.js` の `loadFeed` の URL 組み立て自体の調整が要る場合があります）。
   - RT が無い都市：`OPERATORS_JSON` を空配列 `[]` にします。アプリは時刻表のみで動き、遅延・現在位置の表示は出ません。

5. **見た目の差し替え**
   `template/public/icon-*.png`（アイコン）、`template/public/og.png`（共有画像）、`index.html` 内の SVG イラスト（熊本城）には熊本版の絵柄が入っています。必要に応じて各都市の絵柄を用意してください。

6. **検証して公開する**
   `npm test` が通ることを確認してから、出力先フォルダーで `npx wrangler deploy` します。熊本版とは**別の Worker** として公開されます（`WORKER_NAME` がそのまま Worker 名になります）。Cloudflare のアカウントや独自ドメインの設定は Worker ごとに通常どおり行います。

## 注意

- `template/` は熊本版（`cloudflare/`）のスナップショットです。本体側の機能を更新したら、テンプレート側にも同じ更新を反映してください（トークン箇所は `__トークン__` の形を保つこと）。
- 同期の検証では、熊本版設定で生成し、生成データと熊本版専用文書を除いて `cloudflare/` と照合します。
