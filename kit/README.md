# バス案内アプリ生成キット

熊本バス案内「Kumamoto BusDoko」の基盤を切り出したものです。画面・サーバー・テスト一式をテンプレート化し、**都市ごとの設定ファイルと時刻表データ差し替え**で、別都市版のアプリを丸ごと生成できます。

## 構成

- `template/` — アプリ本体の雛形（`cloudflare/` のコピー）。都市依存の値は `__トークン__` に置き換えてある。時刻表データ（`public/data.json`、`public/trip-map.json`、`public/route-map.json`）は含まない。
- `cities/kumamoto.json` — 熊本版の設定値。新しい都市版はこれをコピーして作る。
- `generate.mjs` — 生成スクリプト（Node.js 標準ライブラリのみ）。

## 生成の仕方

```sh
node kit/generate.mjs kit/cities/<city>.json <dataDir> <outDir>
```

- `<dataDir>` には、その都市の `data.json` と `trip-map.json`（必須）、`route-map.json`（あれば）を置く。
- `<outDir>` が既に存在して空でない場合は、安全のため停止する。
- 置換しきれなかったトークンが残るとエラーになる（設定ファイルの値不足）。

生成物はそのまま Cloudflare Workers へデプロイできるフォルダーになります。

```sh
cd <outDir>
npm test          # デコーダー・データ整合性・画面の自動テスト
npx wrangler deploy
```

## 設定ファイルのトークン一覧

値はすべて「テンプレートへそのまま文字列置換される生の文字列」です。

| トークン | 意味 | 使われる場所 |
|---|---|---|
| `PAGE_TITLE` | ブラウザーのタブに出る題名 | `public/index.html` の `<title>` |
| `MANIFEST_NAME` | アプリの正式名 | `public/manifest.webmanifest`、`public/sw.js` |
| `APP_SHORT_NAME` | ホーム画面に出る短い名前 | manifest、`apple-mobile-web-app-title` |
| `APP_NAME` | 画面の大見出し | `public/index.html` の `<h1>` |
| `APP_SUB` | 見出し下の英字サブタイトル | `public/index.html` |
| `HEADER_NOTE` | ヘッダーの一言説明 | `public/index.html` |
| `MANIFEST_DESCRIPTION` | アプリの説明文 | manifest |
| `EXAMPLE_STOP` | バス停検索の入力例 | `public/index.html` の placeholder |
| `EXAMPLE_PLACE` | 地名検索の入力例 | `public/index.html` の placeholder |
| `THEME_A_NAME` / `THEME_B_NAME` / `THEME_C_NAME` | 配色テーマの表示名 | `public/index.html` のテーマボタン |
| `ATTRIBUTION_HTML` | フッターの出典・帰属表示（HTML、そのまま埋め込まれる） | `public/index.html` のフッター |
| `AGENCIES_JS` | 事業者 slug → 表示名の対応（JS オブジェクトリテラル） | `public/index.html` の `agencies` |
| `OPERATORS_JSON` | リアルタイム取得対象の事業者 slug 配列（JSON） | `src/worker.js` の `operators` |
| `FEEDS_JS` | GTFS-RT フィード種別ごとのファイル名サフィックス（JS オブジェクトリテラル） | `src/worker.js` の `feeds` |
| `RT_BASE_URL` | GTFS-RT ファイルのベース URL（末尾 `/` 込み）。ファイル名は `<slug>_<サフィックス>.bin` の形を想定 | `src/worker.js` の `loadFeed` |
| `STORAGE_PREFIX` | 端末内保存（お気に入り等）のキー接頭辞 | `public/index.html` の localStorage キー |
| `WORKER_NAME` | Cloudflare Worker の名前 | `wrangler.toml` の `name` |
| `PACKAGE_NAME` | npm パッケージ名 | `package.json` の `name` |

## 新しい都市版の作り方

1. **GTFS 静的データを入手する**
   自治体や事業者のオープンデータ（GTFS / GTFS-JP）を使います。ライセンス（CC BY など）と帰属表示の条件を確認し、`ATTRIBUTION_HTML` に出典を書きます。

2. **アプリ用データへ変換する**（このキット外の工程）
   GTFS をアプリの `data.json` 形式（`stops` / `routes` / `heads` / `groups` / `trips` / `times`）へ変換する工程が別途必要です。熊本版（bus-vision 配布の GTFS-JP 4フィード）については、変換の実装として `cloudflare/tools/export-data.py` が本体リポジトリにあります（形式仕様はその docstring が正本）。他の都市では、フィードの配布形式に合わせて同等の変換を用意してください。あわせて次を用意します。
   - `trip-map.json`：便と GTFS-RT の trip_id の対応表。`template/tools/build-trip-map.py` で GTFS から生成できます。
   - `route-map.json`：路線 ID の対応表（運行情報の関連表示用）。無くても動きますが、その表示は無効になります。
   - バス停の `yomi`（ひらがな検索用）：`template/tools/add-yomi.py` で付与します。ただし同ファイルの `OVERRIDES`（読みの例外表）は熊本の地名用なので、都市ごとに書き換えてください。

3. **設定ファイルを作る**
   `cities/kumamoto.json` を `cities/<city>.json` にコピーし、全トークンをその都市の値に書き換えます。事業者は `AGENCIES_JS`（画面の表示名）と `OPERATORS_JSON`（RT の slug）で対応させます。

4. **リアルタイム（GTFS-RT）の有無を決める**
   - RT フィードが公開されている都市：`OPERATORS_JSON` に slug を並べ、`RT_BASE_URL` と `FEEDS_JS` をその都市のフィード仕様に合わせます（bus-vision 形式以外は `src/worker.js` の `loadFeed` の URL 組み立て自体の調整が要る場合があります）。
   - RT が無い都市：`OPERATORS_JSON` を空配列 `[]` にします。アプリは時刻表のみで動き、遅延・現在位置の表示は出ません。

5. **見た目の差し替え**（任意）
   `template/public/icon-*.png`（アイコン）と、`index.html` ヘッダー内の SVG イラスト（熊本城）は熊本向けの絵柄です。各都市のものに差し替えてください。

6. **生成して公開する**
   上記の生成コマンドで出力し、`npm test` が通ることを確認してから、出力先フォルダーで `npx wrangler deploy` します。熊本版とは**別の Worker** として公開されます（`WORKER_NAME` がそのまま Worker 名になります）。Cloudflare のアカウントや独自ドメインの設定は Worker ごとに通常どおり行います。

## 注意

- `template/` は熊本版（`cloudflare/`）のスナップショットです。本体側の機能を更新したら、テンプレート側にも同じ更新を反映してください（トークン箇所は `__トークン__` の形を保つこと）。
- 生成物の検証として、熊本版の設定で生成した結果が現在の `cloudflare/` と（データファイルを含め）一致することを確認済みです。テンプレートや設定を触ったら、同じ確認をすると安心です。
