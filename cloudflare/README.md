# Kumamoto BusDoko（くまもとバスどこ？）

このフォルダーから、時刻表とリアルタイム運行情報を見られるKumamoto BusDokoを Cloudflare Workers に公開できます。

## 手元で試す

Node.js 22 以降を用意し、このフォルダーで実行します。アプリ本体の追加パッケージは不要です。

```sh
npm test
npx wrangler dev
```

最初のコマンドは自動テスト一式です。合成データによる運行情報デコーダーの検証、時刻表データ（`public/data.json` と `public/trip-map.json`）の参照整合性、画面（`public/index.html`）の構文と必須要素の確認を行います。ネットワークには接続しません。次のコマンドを実行したら、画面に表示されるローカルのアドレスをブラウザーで開きます。

## 公開する

Cloudflare のアカウントを用意し、次の順に実行します。

```sh
npx wrangler login
npx wrangler deploy
```

公開後に表示される URL を家族と共有できます。バス停やお気に入りの路線を開いた状態でアドレスをコピーすると、その選択も共有できます。お気に入りの一覧は端末ごとのブラウザーに保存されます。

## 変更の流れ（ブランチと自動テスト）

本番へ直接デプロイせず、次の流れで変更します。

1. `main` から作業ブランチを切り、変更してプルリクエスト（PR）を作る。
2. PR では GitHub Actions の `bus-ci` が自動テスト（`npm test` と同じ内容）を実行する。
3. あわせて `bus-preview` がプレビュー用 Worker「kumamoto-bus-dev」へデプロイし、PR にプレビュー URL（https://kumamoto-bus-dev.tajumaru.workers.dev）がコメントされる。実物はそこで確認する。
4. 問題なければ PR をマージする。`main` への反映で `bus-deploy` がテストを再実行し、本番 Worker「kumamoto-bus」へ自動デプロイする。

プレビューと本番の自動デプロイには、リポジトリの Settings → Secrets and variables → Actions に `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` の登録が必要です。未登録の間はデプロイだけがスキップされ（ワークフローのログに警告が出ます）、自動テストは通常どおり動きます。

## ファイルの構成

- `wrangler.toml` は公開名と、画面や時刻表を配信するフォルダーを指定します。
- `src/worker.js` は `/api/rt` で各社の運行情報を取得し、画面で読める形にまとめます。変換結果は Cloudflare の配信拠点ごとに30秒間再利用します。取得に失敗したときは、保存済みの結果があれば最長24時間前までのものを返します。
- `public/index.html` は検索、次のバス、お気に入り、経由バス停、地図を表示します。地図、道路経路、地名検索には OpenStreetMap、OSRM、Nominatim を利用します。道路経路が取得できない場合はバス停を直線で結びます。
- `public/data.json` は既存の時刻表のコピーです。`public/trip-map.json` は時刻表内の便の番号と運行情報の便IDを対応付けます。
- `public/stops-lite.json` は `data.json` からバス停索引・路線名・行き先・運行日グループだけを抜き出した軽量版です。画面は起動時に lite を先に読んで検索を使えるようにし、`data.json` は裏で読み込みます。`node tools/build-lite.mjs` で生成します。

時刻表を入れ替えるときは、元の GTFS ZIP も同じ版を用意してください。4社分を `kumabus.zip`、`toshibus.zip`、`sankobus.zip`、`dentetsu.zip` として同じフォルダーに置き、まず `node tools/build-lite.mjs` を実行して時刻表の版番号を確定させ、`stops-lite.json` も作り直してください（作り直し忘れは自動テストが検出します）。そのあと `python3 tools/build-trip-map.py ZIPのフォルダー` を実行して対応表を作り直します（対応表は版番号が必須なので、build-lite.mjs より先には実行できません）。運賃表示用の `public/fares-index.json` と `public/fares-buckets/` も同じ ZIP から `python3 tools/build-fares.py ZIPのフォルダー` で作り直します。運賃は原則区間制のため、運賃表は「全区間均一が運賃表で確認できた路線（flat）」と「乗車ゾーン→降車ゾーンの区間運賃（base/over）」の2部構成です。区間運賃は、便が実際に提供する乗降ペアについて運賃表で金額が1つに確定するものだけを収録し、確定しないペアは表示しません。

公開設定と配信ファイルの確認には `npx wrangler deploy --dry-run` を使えます。設定の詳細は [Cloudflare の静的ファイル配信の説明](https://developers.cloudflare.com/workers/static-assets/binding/) を参照してください。

## 出典

バスきたくまさん（熊本県バス協会）と各事業者の GTFS データを使用しています。時刻表の表示用に加工しています。[熊本バスの GTFS](https://km.bus-vision.jp/gtfs/kumabus/gtfsFeed) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)
