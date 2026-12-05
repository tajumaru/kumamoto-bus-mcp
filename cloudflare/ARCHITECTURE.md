# Kumamoto BusDoko 設計書（ARCHITECTURE）

この文書は、現行コードの実物に基づく設計の地図です。今後の改修（人・Codex への委譲を含む）で「どこに何があるか」「何を守らなければならないか」を素早く掴むために置きます。使い方・公開手順は [README.md](README.md) を見てください（README の一部記述は古い箇所があります。特に Worker のキャッシュ方式は本書が現行です）。

対象はこのフォルダー（`cloudflare/`）の Web アプリです。本番は https://kumamoto-bus.tajumaru.workers.dev 、プレビューは https://kumamoto-bus-dev.tajumaru.workers.dev 。

## 1. 全体像

役割分担は3層です。

| 層 | 実体 | 役割 |
|---|---|---|
| 静的配信 | Cloudflare Workers Static Assets（`public/`） | 画面（HTML/CSS/JS）と時刻表データ一式を配信する |
| Worker | `src/worker.js`（1,314行、依存パッケージなし） | GTFS-RT の取得・復号・統合、Web Push、復旧口。`/api/` で始まる経路だけを処理し、それ以外は静的配信へ渡す |
| Durable Objects | `RtStore` / `PushStore`（どちらも単一実体 `idFromName("global")`、SQLite） | 運行情報スナップショットと遅れ傾向の保持（RtStore）、プッシュ購読の保持と定期送信（PushStore） |

データの流れ:

1. **静的データ（時刻表）**: 事業者の GTFS 静的フィード（km.bus-vision.jp、4フィード）を `tools/` の生成系で `public/` の JSON 群に変換し、静的ファイルとして配信する。更新は週1回のワークフローが PR で行う（§4・§7）。
2. **リアルタイム**: 端末は30秒ごとに `/api/rt` を引く（ETag / 304 対応）。RtStore が上流の GTFS-RT（便・車両・お知らせ、各社）を必要に応じて取り込み、統合したスナップショットをメモリから返す。端末は画面に出ている便だけを `?trips=` で絞って要求する。
3. **端末内完結**: 時刻表・施設・運賃は全て端末に同梱・キャッシュされ、検索や行き方計算は端末内で完結する。外部 API は地名検索（Nominatim / Overpass）と道路経路（OSRM）、地図タイル（Leaflet は `public/vendor/leaflet/` に同梱）だけ。

時刻表データに shapes.txt（路線の形状）は含まれないため、地図の路線ラインはバス停の座標列で代用しています。

## 2. 画面側の構成（`public/`）

- `index.html`（379行）: 骨格のみ。ヘッダー（熊本城＋バスの意匠）、各画面のセクション、スプラッシュを持ち、最後に JS 14ファイルを**決まった順序**で読み込む。スタイルは持たない。
- `style.css`（487行）: 全スタイル。熊本城ブラックが唯一のテーマ。
- `sw.js`（148行）: Service Worker（§5）。
- `js/`: 通常スクリプトを元の実行順に並べた分割構成（バンドラ・モジュール化なし）。**読み込み順＝実行順**で、順序を変えると壊れる箇所がある（例: `favorites` の初期化は定義より前に実行できない）。

| 順 | ファイル | 行数 | 担当 |
|---|---|---|---|
| 1 | core.js | 387 | 共通基盤。`$` ヘルパー、設定の持ち運び（`#s=` リンク）、RT の表示補完 `smoothRealtime`（消えた便を150秒保持）、鮮度判定 `predictionsLive` と状態表示、スケルトン等の共通部品、文字サイズ・ローマ字の適用 |
| 2 | simple.js | 377 | かんたんモード専用画面（ホーム／次のバス／簡易詳細）。通常モードの状態と計算を流用し、表示だけ分ける |
| 3 | home.js | 593 | お気に入り（バス停・路線）、バス停名表示とローマ字変換、いつものバス停・最近見たバス停、並び替え |
| 4 | push.js | 462 | 接近通知（Web Push）の画面側。登録、毎日の再充填、ベルアイコンのトグル |
| 5 | stops.js | 340 | バス停画面。バス停の選択、共有パス、路線コード索引、検索結果の描画 |
| 6 | departures.js | 1,125 | 発車表示の中核。運行日判定（`serviceDay` / `runsOn`）、便の照合（`matchingBuses` / `currentTrip`）、予測（`estimate` / `eventPosition`）、遅れ傾向の表示文、全便表示、読み上げ文、行き先絞り込み、始発・終バスのバッジ |
| 7 | detail.js | 501 | バス詳細画面。経由タイムライン、動物シルエット帯、家族に送る（`buildShareText`）、降車アラーム、とまりますボタン、運賃表示 |
| 8 | map.js | 337 | Leaflet 地図。路線ライン（通過済み区間の分割を含む）、バス停ピン、現在地 |
| 9 | places.js | 276 | お気に入りの場所、近くのバス停、場所の地図モーダル |
| 10 | route.js | 789 | 行き先から探す。直通・乗り換え・降りて歩く案の組み立て、選んだ旅程の案内（`itineraryGuideSteps`）、着きたい時間の指定 |
| 11 | poi.js | 351 | 施設カテゴリ検索（poi.json の端末内検索と重複除去）、地名検索の補助、現在地の取得 |
| 12 | realtime.js | 166 | `/api/rt` の取得（`?trips=` 絞り込み、ETag、失敗時の再試行）と画面への反映 |
| 13 | data.js | 692 | データ読み込み基盤。lite／路線情報／緯度経度の版照合つき読み込み、分割ファイルの段階読み込み、時刻表の指紋とキャッシュ掃除、互換ヘルパー（`timeoutSignal` / `anySignal`） |
| 14 | startup.js | 204 | 起動処理。スプラッシュの終了、初回の使い方カードとインストール案内、30秒ポーリングの開始（`start()`） |

状態の置き場: お気に入り・設定・指紋などは localStorage（キーは `kumamoto-bus-` 接頭辞）。バス停やお気に入りを開いた状態は URL に同期され、共有リンクで再現できる。

### 絵素材（月＋城）の正本ルール

くま耳の月＋熊本城の絵には**正本が1つ**ある。採用アイコンの元絵（`icon-bearmoon-castle`）が正本で、他の場所の月＋城はすべてこの正本から作る。生成物は `public/icon-*-v4.png`。v4 では下部のバスだけをヘッダー帯の新しい正面バス（`#bus-front`）の画風に差し替えた（元絵は `icon-busfix-1600.png`、作業素材は `~/workspace/your_files/busdoko-icon-busfix/` に保管）。月＋城のピクセルは v3 から無変更（機械検証で差分0）。旧 v3 のファイルは削除済みで、もう正本ではない。

- **手描きで描き直して寄せてはならない**。SVG 等で描き直すと形が必ずずれ、場所ごとに別の城になる（実際に2回起きた）。ヘッダー帯・スプラッシュ・OGP の月＋城は、正本から切り出すか、そのまま流用して作ること。
- 各表示場所が使う素材:

| 場所 | 素材 |
|---|---|
| ホーム画面アイコン | `icon-180-v4.png`（apple-touch-icon）。追加し直さないと端末側に反映されない |
| favicon / PWA アイコン | `icon-192-v4.png` / `icon-512-v4.png`（manifest.webmanifest） |
| 通知のアイコン・バッジ | `icon-192-v4.png`（sw.js の通知指定） |
| OGP（共有プレビュー） | `og.png`（1200×630）。絵の部分は正本の流用（アイコン512版を400×400に縮小し (90, 115) に配置）、文字入りレイアウトは従来どおり。v4 化にあわせて絵だけ差し替えて再生成済み |
| ヘッダー帯・スプラッシュ | `index.html` 内の月＋城の意匠。正本と同一の絵になるよう、正本から作る |

- アイコンを差し替える時は、ファイル名の版を上げる（現行 v4。iOS のアイコンキャッシュ対策で、§5・§8 の既存ルールどおり）。`_headers` の immutable 指定も新しいファイル名に追随させる。
- 画面側の版数3点同期（`sw.js` の `CACHE_NAME` ＝ `js/core.js` の `APP_VERSION` ＝ `index.html` の meta `busdoko-app-version`）は §5 の手順どおり。絵だけの差し替えでも画面側の変更として版数を上げる。
- **絵を差し替えたら、本番に出す前に正本と並べたスクリーンショットで形が一致していることを目で確認する**。確認なしに「差し替わった」と言わない。

### かんたんモードの趣旨と設計原則

かんたんモード（`js/simple.js`）は、文字入力や画面の行き来がつらい人――お年寄りや、家族にそのまま渡す相手――のための画面である。目的は、迷わず・少ない手数で「次のバス」だけが分かればよい、に尽きる。通常モードの簡略版ではなく、対象読者に合わせて大きさと手順を作り直した別画面として扱う。

- **操作部品は大きくする**。大きな文字・大きなタップ領域が前提。通常モードの流儀（アイコンのバッチ化など）で小さくしない。小さくする改修は、かんたんモードでは改悪になる。
- **同じ文言を重ねない**。見出しとボタンのように同じ言葉を2回出さない。1画面に1つのことだけを置く。
- **機能は絞る**。新機能を足す時は「この層の人が、声や大きなボタンで完結できるか」で判断する。音声はかんたんモードの第一の入口になりうるものなので、通常モードだけに入れて済ませない。
- **硬い操作ラベルは標準語のまま**。熊本弁は読み上げと一部の言い回しだけに使う（PR #189 の線引きどおり）。
- **通常モードにあるからという理由で、そのままの形で持ち込まない**。持ってくる場合も、かんたんモード用に大きさと手順を作り直す。

## 3. サーバー側（`src/worker.js`）

### 経路一覧

| 経路 | 実体 | 備考 |
|---|---|---|
| `GET /api/rt` | RtStore | 運行情報スナップショット。`?trips=id,…`（最大300件）で便を絞る、`?alerts=1` でお知らせのみ。ETag / 304 対応。古い場合は `X-RT-Stale` |
| `GET /api/diag` | RtStore | 診断専用（画面には出さない）。`{generatedAt, feedAt, trips, lastSuccessAt, lastError, lastErrorAt, usage, visits}` |
| `POST /api/visit` | RtStore | 利用カウントのビーコン。流入元のホスト名を受けて大区分に丸めて数えるだけ（204、書き込みなし） |
| `GET /api/push/key` | Worker 本体 | VAPID 公開鍵の有無（`enabled`） |
| `POST/DELETE /api/push/subscribe` | PushStore | 購読の登録・解除 |
| `GET /api/timetable-recovery` | Worker 本体 | 時刻表本体（`/data.json`）を SW キャッシュを通さず `no-store` で返す復旧口 |
| `GET /api/duty` | Worker 本体 | 休日当番医（熊本市）。熊本市医師会の本日ページと熊本県歯科医師会の当月ページを読み解き、住所→座標（国土地理院の住所検索）を付けて返す。今日が当番日でない時は医師会の予定ページ（schedule.php）から直近の当番日分を返し、`date` が対象日になる（前日から翌当番日が見られる）。応答は Cache API に3時間（キャッシュキーは JST 日付で分ける）。医科が取れない時は 502。県の救急医療情報システムはリンクに県の承諾が要るため使わない |
| Cron（毎分） | PushStore | Worker の `scheduled` が PushStore の内部経路 `/api/push/run` を叩き、発車◯分前に入った購読へ送信 |
| 上記以外 | Static Assets | 静的配信 |

GTFS-RT の復号は手書きの protobuf リーダー（`Reader` / `decodeFeed`）で、外部依存はありません。対象は4事業者（kumabus・toshibus・sankobus・dentetsu。九州産交は sankobus フィードに含まれる）× 3種（trip_update・vpos_update・alrt_update）。

### RtStore の設計

- **単一実体**に全社の統合スナップショットを持つ（配信拠点ごとのキャッシュだと実体が割れて便が点滅したため）。応答はメモリ上の `this.data` から返す。
- **取り込み**: スナップショットが20秒より古い時だけ再取得する。フィード単位で取り込み、1つの失敗で全体を止めない。失敗したフィードは前回成功分を150秒まで差し戻す（`FEED_CARRY_MS`）。上流は古い複製を返すことがあるため、取得はヘッダー時刻を見て最大3回まで取り直し、最も新しい複製を採る。
- **引き継ぎ**: 新しい統合から消えた便は、前回分から `lastSeen` が150秒以内のものだけ引き継ぐ（`mergeWithPrevious`）。運行を終えた便は自然に消える。
- **保存の絞り（無料枠対策）**: Durable Objects 無料枠は書き込み10万行/日。保存は**最大5分に1回・変わった便だけ**（`persist()`）。キーは `meta`（お知らせ・generatedAt・feedAt・usage 確定値）、`t:<便ID>`（便ごと。スナップショット一括では値の上限を超えるため）、`d:<便ID>`（遅れ傾向）、`trendmeta`（傾向の総数）。保存が失敗しても応答は続け、`lastError` に残して `/api/diag` で見えるようにする。
- **利用量カウンター**: `usageBase`（persist の `meta` に相乗り保存した確定値）＋ `usagePending`（メモリ上の増分）の二層。利用量のためだけの書き込みは作らない。日付は UTC（無料枠のリセット境界＝09:00 JST に一致）。
- **利用カウント（visits）**: 「1日に何人くらい・どこから来たか」だけを見る集計。個人は追わない（IP・UA・Cookie・指紋類は扱わず、クライアントが送るのも流入元のホスト名だけで、サーバーは `classifyReferrerHost` で大区分に丸めてから数え、生のホスト名は保存しない）。usage と同じ二層（`visitsBase`＋`visitsPending`、persist の `meta` 相乗り）で、ビーコンのためだけの書き込みは作らない。日付は JST、保持は直近90暦日（`VISITS_KEEP_DAYS`）。読み出しは `/api/diag` の `visits` のみ（管理画面は作らない）。

### 鮮度の判定

「いま何分前か」を間違えないための分離が要点です。

- `generatedAt`: スナップショットを組み立てた時刻。**データ自体の新しさではない**。
- `feedAt`: 予測を持つフィード（便・車両）のヘッダー時刻の最大。お知らせは予測ではないので進めない。全フィードの feedAt が120秒より古ければ stale（`isFeedStale` → `X-RT-Stale`）。
- 便ごと: `trip.feedAt`（その予測を出したフィードの時刻）、`trip.delayAt`（遅れ予測自体の更新時刻＝TripUpdate の時刻、無ければ便フィードのヘッダー時刻）。**遅れの鮮度は delayAt で測り、車両位置の時刻で延命しない**。時刻の取れない遅れ予測は delayAt が付かず、画面・通知とも定刻に倒れる。
- 端末側: `predictionsLive` は便ごとの feedAt（無ければ generatedAt）で判定する。

### 遅れ傾向（学習）

- 取り込みのたびに便ごとの遅れサンプル（便全体の delay、無ければ停留所ごとの中央値）を日別バケットに蓄積する。記録は `d:<便ID>` に `{ days: { "YYYYMMDD": { sum, n } } }`、キーは RT の便ID（`slug:tripId`、日付を含まないため毎日同じ便が同じキーに貯まる）。
- 保持は直近14日分、キー総数は最大20,000件。保存は persist への相乗りで、蓄積のためだけの書き込みはしない。
- 表示条件: **観測5日以上 かつ 平均遅れ180秒以上**。満たした便だけ `/api/rt?trips=` の応答に `trends: {days, avg}` が付き、観測1〜4日の便は `trendProgress: {days}`（日数だけ）が付く。時刻表の時刻そのものは書き換えない。

### PushStore の設計

- 購読はキー `s:<endpoint の SHA-256>` に保存。購読はワンショットが基本で、登録時に「次のバス」（発車予定・行き先ラベル・RT 照合キー・通知タイミング 5/10/15分、既定10分）を一緒に持つ。
- 「毎日」購読は今後7日分の発車エポック（`upcoming`）を一緒に保存し、Cron が先頭から消費する。尽きたら休眠し、次にアプリを開いた時の再充填（`silent`）で再開する。
- VAPID 鍵は secret（`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`）。未設定なら `/api/push/key` が `enabled:false` を返し、画面は通知ボタンを出さない。

## 4. データファイルの形と生成元（`public/`）

全ファイルに `version`（data.json 内容の SHA-256）が入り、端末側は版の一致を照合してから使う。生成は `tools/` のスクリプトで、手順の順序が決まっているものがある（§7 のデータ更新ワークフローがこの順で実行する）。

| ファイル | 形 | 生成元 |
|---|---|---|
| data.json（約19MB） | 時刻表本体。`stops[6621]`（`{id:"slug:stop_id", name, lat, lon, agency, pf, yomi}`）/ `routes[1073]`（路線名の文字列）/ `heads[211]`（行き先名）/ `groups[25]`（運行日グループ `{slug, mask, start, end, add, rem}`）/ `trips[17025]`（**便そのものが経由の配列** `[[stopIdx, 分], …]`。降車できない停車（GTFS の drop_off_type=1、乗車専用区間）は `[stopIdx, 分, 1]` と3番目の要素が付く）/ `times{stopId: {groupIdx: [[発車分, routeIdx, headIdx, tripIdx], …]}}`（乗車できる発車だけ） | `tools/export-data.py`（GTFS 4フィードから）＋ `tools/add-yomi.py`（読み付与） |
| stops-lite.json | 起動時に先読みする検索コア。`{version, tripCount, chunkCount:32, tripChunkCount:256, stops[6621]{id, name, agency, yomi, pf（のりば番号、ある場合のみ）}}` | `tools/build-lite.mjs`（data.json から分割一式を生成し、版番号を確定させる） |
| stops-routes.json | 路線情報。`{version, stopRoutes[6621], routes, heads, groups}`。lite の後に裏で読み、版照合して本体に合流 | 同上 |
| stops-geo.json | 緯度経度。`{version, geo[6621]}`（stops と同じ並びの `[lat, lon]`） | 同上 |
| times-chunks/times-N.json（32本） | `times` の分割。`{version, times{…}}`。バス停を開く時に必要な分だけ読む | 同上 |
| trips-chunks/trips-N.json（256本） | `trips` の分割。`{version, trips{idx: calls}}`。段階読み込み（次の2時間＋次の10本＋終バスを先、残りは後） | 同上 |
| trip-map.json | 時刻表の便 index → RT 便ID の対応。`{version, entries[17025]}`、各要素は `[rtTripId]` の配列（照合は便IDのみ） | `tools/build-trip-map.py`（**版番号が必須なので build-lite の後**） |
| route-map.json | 時刻表の路線 index → RT 路線ID。`{version, entries[1073]}` | 同上 |
| fares.json（約3.4MB） | 運賃。`{dataVersion, flat{路線index: 金額}, base/over（ゾーン間の区間運賃）, zones[6621]}`。金額が1つに確定する乗降ペアだけを収録 | `tools/build-fares.py`（GTFS の fare 情報から） |
| poi.json | 施設データ。カテゴリ別（チップ対象の hospital / supermarket / convenience / pharmacy / station / school / mall / salon と、名前検索専用の hotel / onsen / sightseeing / airport / public / cinema / museum / park / sports / worship / cemetery / community / postoffice / market、計7,083件）の `[name, lat, lon, branch?, yomi?]` 配列（yomi は漢字名の読み。branch が無く yomi だけ付く時は branch 位置を空文字で埋める）。端末内で検索が完結する。名前検索（`searchPoiPlaces`）は全キーを対象にするため、チップに無いカテゴリも名前で引ける（チップの対象は poi.js の `poiCategories` と index.html の `data-poi` が決め、poi.json のキーとは独立） | `tools/build-poi.py`（OSM / Overpass から。生成時に同名・近接の重複を統合し、読みを付ける。公園は大きなものだけ、空港名の置き換えと OSM 未収録施設の補完あり） |

時刻表の読み込み経路（端末側）: lite で検索を有効化 → 路線情報を裏で合流 → バス停を開く時に times 分割、便の詳細で trips 分割を段階読み込み。本体 data.json は分割が欠けた時のフォールバックと復旧用。

## 5. キャッシュと版数

Service Worker（`public/sw.js`）は stale-while-revalidate で、キャッシュを2つに分ける。

- 画面側 `busdoko-vNN`（現在 **v96**）: HTML・style.css・js 14ファイル。install 時に style.css と js 一式を先読みする。
- データ側 `busdoko-data`（版なし）: DATA_PATHS（data.json・lite・routes・geo・poi・fares・trip-map・route-map）と times/trips の分割ファイル。画面の版が上がっても時刻表を取り直さないため分離している。activate 時は旧画面キャッシュからデータファイルを引き継いでから旧版を消す。
- `/api/` は絶対にキャッシュしない。

版数の上げ方（画面側を変更する PR の必須手順）:

1. `public/sw.js` の `CACHE_NAME` を `busdoko-vNN` の +1 にする。
2. `tools/test-sw.mjs` の期待値（現行版数の文字列）も同じ PR で一致させる。ずれているとテストが落ちる。
3. **マージ直前に origin/main の最新版数を必ず確認する**。並行 PR が先に版数を消費していることが多く、衝突の定番箇所。

`_headers`: `/sw.js`・`/style.css`・`/js/*` は `no-cache`、`/data.json`・`/trip-map.json`・manifest は `max-age=86400`、アイコン（`icon-*-v4.png`）は immutable 30日。アイコンのファイル名に版（v4）が付いているのは、iOS Safari のアイコンキャッシュが強いための対策。絵素材の正本ルールは §2 の「絵素材（月＋城）の正本ルール」を見ること。

## 6. テストの地図（`tools/test-*.mjs`、`npm test` で全29スイート）

ネットワークに接続しない決定的なテストのみ。対象関数の切り出し＋合成データが基本形です。

| スイート | 守っているもの |
|---|---|
| test-decode | GTFS-RT デコーダー（decodeFeed / combineFeeds）を合成 protobuf で検証 |
| test-data | data.json と trip-map.json の参照整合性（範囲外 index・参照切れ） |
| test-pipeline | 小さな GTFS から生成パイプライン全体（export → build-lite → trip-map）を通す |
| test-chunks | 分割読み込み（連結した JS 全文を検査対象にする） |
| test-page | index.html の構文と必須 id の存在、script の読み込み順 |
| test-sw | sw.js の構文とキャッシュ名（期待版数の固定を含む）・Push 受け口 |
| test-rtstore | RtStore の取り込みと永続化（5分に1回の絞り、失敗時の継続） |
| test-trend | 遅れ傾向の蓄積・集計・表示条件 |
| test-trendnote | 遅れ傾向の表示文（カード短文／詳細の根拠つき文／記録中） |
| test-push / test-push-send | Web Push の暗号・VAPID 署名／定期送信の判定（◯分前・遅れ推定） |
| test-recovery | 復旧口 `/api/timetable-recovery`（キャッシュを通さず no-store で返る） |
| test-realtime | 端末側の予測の鮮度（feedAt 基準の有効期限） |
| test-rtpaint | paintRtStatus と renderDepartures の相互再入（鮮度切替時の無限再帰の回帰） |
| test-datanotice | 時刻表更新のお知らせと期限日表示（groups 未着時の誤判定の回帰） |
| test-capacity | 時刻表キャッシュの掃除（版に紐づく大きなファイルの一本化） |
| test-search | バス停検索（ローマ字→かな変換と並び） |
| test-route | 行き先検索（徒歩で間に合わない乗り換えを出さない、出発時刻の起点） |
| test-itinerary | 旅程案内（直通・乗り換え・降りて歩くの手順組み立て） |
| test-stopview | バス停画面（共有リンクで空になる・昨日の便の混入・絞り込みチップの回帰） |
| test-firstbadge | 始発バッジ（途中駅で誤って付かない） |
| test-alight | 降車アラームの設定まわり（運行情報が無い時も設定できる） |
| test-share | 家族に送る共有文章（材料の組み合わせで崩れない、時刻表のみは正直に書く） |
| test-simpleurl | かんたんモードでも URL が選んだバス停に同期される |
| test-poidedupe | 施設検索の重複除去（同名・同距離表示の別店舗を落とさない） |
| test-compat | 機種・ブラウザ互換（新しい JS API のガードなし呼び出しの検出） |
| test-hogen | 熊本弁の文言（読み上げとかんたんモードの案内文） |
| test-review3-mid / test-review4-mid | Codex レビュー第3・4弾の指摘の回帰 |
| test-voiceplace / test-voiceroute | 音声入力の言い回し除去（「〜まで行きたいんですけど」等）と、声で行き方まで一気の流れ・マイクの停止対策 |
| test-placesearch | 地名検索（オンライン）全体の制限時間（15秒）と時間切れの案内 |

## 7. 運用フロー

変更は必ずブランチ → PR の流れで、本番へ直接デプロイしない。

1. PR を作ると `bus-ci`（`npm test`）と `bus-preview`（プレビュー Worker へデプロイし、PR に URL がコメントされる）が走る。
2. CI 緑でマージすると `bus-deploy` がテスト再実行のうえ本番へデプロイする。
3. **マージ＝本番反映ではない**。bus-deploy の成功と、本番の sw.js の版数・対象コードの配信まで確認して初めて「入った」と言える。

定期ワークフロー:

| 名前 | 間隔 | 役割 |
|---|---|---|
| bus-health | 30分ごと | 本番 `/api/rt` の走行中便数を見張る（JST 06:00–23:00 の評価時間帯に30便未満、または API 自体の異常で Issue を立て、回復で閉じる）。異常時は `/api/diag` の内容も Issue に載せる |
| bus-data-refresh | 週1回（月曜 12:00 JST）＋手動 | GTFS を取り直して時刻表・分割・運賃・施設を再生成し、差分があれば PR を開く（直接デプロイはしない） |
| bus-delay-ranking | 週1回（火曜 12:00 JST）＋手動 | 本番の trends を全便分集計し、`cloudflare/analysis/delay-ranking.md` の更新 PR を開く（`tools/delay-ranking.mjs`） |
| bus-vapid | 手動のみ | VAPID 鍵まわりの補助（secret の登録はオーナー側） |

GitHub Actions が PR を作るには、リポジトリ設定「GitHub Actions にプルリクエストの作成と承認を許可する」の有効化が必要（2026-12-04 に有効化済み）。

## 8. 既知の落とし穴

- **診断カウンターの数え直し**: `/api/diag` の usage は確定値（usageBase）＋増分（usagePending）。DO の実体が入れ替わると、最後の persist 以降の増分は失われる（誤差は最大で persist 1区間＝5分分の応答回数。rowsWritten は確定した put まで正確）。また diag は load() で保存済み状態を復元して答えるため、実体の状態によっては古い generatedAt が返ることがある。「1件」などの小さな値はそのまま日次合計と読まないこと。実利用量の正は Cloudflare 管理画面の集計。
- **DO 書き込み上限**: 無料枠は書き込み10万行/日・読み取り500万行/日・リクエスト10万/日（リセットは 00:00 UTC＝09:00 JST）。新しい永続化を足す時は、必ず「間引き＋差分のみ」（persist 相乗り）の形にすること。全件を短周期で書き直す設計は上限を即日使い切る。
- **時刻表の指紋とキャッシュ掃除**: 端末側の時刻表の同一性は data.json の `version`（内容の SHA-256）と、表示用に別途計算する指紋（groups の期間＋停留所数＋便数、localStorage に保存）で判定する。指紋の変化を検知したら版に紐づく大きなキャッシュ（分割・本体・運賃・対応表）は片方だけ残すよう掃除する。**groups は stops-routes.json 側にある**ため、lite 起動直後（groups 未着）で指紋判定をしてはいけない（空の期間で誤判定し、壊れた期限日が出た前例あり）。判定は groups 到着後に行い、到着時にも呼び直す。
- **データの形の約束**: `data.trips[i]` は便オブジェクトではなく**経由の配列そのもの**。`trip-map.json` の対応は全て長さ1（`[rtTripId]` のみ）で、照合は便IDだけ。GTFS-RT の entry の便IDは `entry.trip.id` にある（`entry.id` ではない）。`data.times` は乗車できる発車だけを含む。
- **SW 版数の衝突**: 並行作業が多いと版数が競合する。着手時とマージ直前の両方で最新版数を確認すること（§5）。
- **テストの検査対象**: 画面側 JS の検査は「index.html ＋ 読み込み順に連結した JS 全文」が対象。ファイルを分割・追加したら、sw.js の先読み一覧と test-page の並び順検証も追随させる。
- **iOS の更新ラグ**: PWA の更新は次回の完全な再起動で効くことがある。「直っていない」という報告が来たら、まず端末側の古さ（完全終了→開き直し）を疑う。ホーム画面アイコンは Safari が強くキャッシュするため、差し替えはファイル名の版上げで行う。
- **スケジュール登録の遅延**: 新しいワークフローの定期実行は、登録から初回発火まで時間がかかることがある。初回発火を確認するまでは「定期実行が効いている」と言わない。
