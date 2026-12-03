# BRIEF: 熊本バス MCP サーバー（個人用）

## 目的
熊本県内のバス事業者の公開 GTFS / GTFS-RT データを使い、AI クライアント（Muse）から言葉でバスを調べられる MCP サーバーを、このディレクトリ（~/workspace/kumamoto-bus/）に新規構築する。個人利用専用。課金・アカウント機能は作らない。

## データ源（検証済み）
静的 GTFS（zip、標準ファイル構成＋JP拡張）:
- 熊本バス: https://km.bus-vision.jp/gtfs/kumabus/gtfsFeed （CC-BY-4.0、出典表示が必要）
- 熊本都市バス: https://km.bus-vision.jp/gtfs/toshibus/gtfsFeed
- 産交バス: https://km.bus-vision.jp/gtfs/sankobus/gtfsFeed
- 熊本電鉄バス: https://km.bus-vision.jp/gtfs/dentetsu/gtfsFeed
- data/ に4本の zip をダウンロード済み（kumabus.zip 等）。九州産交バスは同パターンで 404。https://github.com/tshimada291/gtfs-jp-list の一覧で正しい URL が見つかれば5本目として加え、見つからなければ4本で進める（判断と結果を最終報告に書く）。

GTFS-RT（事業者ごとに3種、産交バスで疎通確認済み。他事業者も同じ URL パターンで slug を差し替える）:
- https://km.bus-vision.jp/realtime/<slug>_vpos_update.bin （VehiclePosition）
- https://km.bus-vision.jp/realtime/<slug>_trip_update.bin （TripUpdate）
- https://km.bus-vision.jp/realtime/<slug>_alrt_update.bin （ServiceAlert）

## 作るもの
Python 3 製。依存は最小限に：標準ライブラリ＋ GTFS-RT 解析用の `gtfs-realtime-bindings`（pip）。MCP は公式 `mcp` SDK が pip で入ればそれを使い、入らなければ Streamable HTTP の JSON-RPC を最小実装する（どちらにしたか報告に明記）。

1. **DB 構築** `build_db.py`：4（〜5）フィードの zip を読み、全事業者を1つの SQLite DB（data/bus.sqlite）に統合する。最低限のテーブル：agency, stops, routes, trips, stop_times, calendar, calendar_dates, feed_info。事業者をまたぐ stop_id の衝突を避けるため、各レコードに事業者 slug を前置した複合キーを使う。検索・時刻照会に必要なインデックスを張る。再実行で作り直せること（冪等）。
2. **MCP サーバー** `server.py`：127.0.0.1:8765 で Streamable HTTP の MCP を提供する。ツールは次の6つ：
   - `search_stops`：バス停名・読み（translations / stop_name の部分一致）でバス停を検索。引数 query。返り値：stop_id、名前、事業者、緯度経度。
   - `next_buses`：バス停（stop_id または名前）から、指定時刻（省略時は現在 JST）以降の出発便を直近 N 件（既定5）と、その日の最終便を返す。路線名・行き先・事業者つき。
   - `direct_route`：出発バス停と到着バス停の名前/IDを受け、乗り換えなしで行ける便を直近数件＋最終便で返す（発時刻・着時刻・所要分・路線・事業者）。
   - `nearby_stops`：緯度経度から近いバス停を距離つきで返す（既定10件、半径は結果が空なら広げる）。
   - `service_alerts`：全事業者の GTFS-RT ServiceAlert を集めて返す（有効なもののみ、事業者・見出し・本文）。
   - `approaching`：バス停を指定し、その停留所にこれから来るバスの GTFS-RT TripUpdate（遅延・運休・通過済み）＋可能なら VehiclePosition の位置を返す。
3. **更新スクリプト** `refresh.sh`：GTFS zip を再ダウンロードして DB を再構築する。
4. **起動スクリプト** `start.sh`：サーバーをバックグラウンド起動する（ログは logs/server.log、PID は server.pid）。
5. **README.md**：起動方法、ツール一覧、データ出典とライセンス表示（各事業者名と「バスきたくまさん（熊本県バス協会）」の GTFS データを使用、熊本バスは CC-BY-4.0）を明記。

## 時刻処理の要点（GTFS の作法どおり）
- 時刻は 24:00 を超える表記（25:30 等）がありうる。サービス日は JST の暦日＋ calendar（曜日）と calendar_dates（例外）で判定する。「今日の最終便」は当該サービス日の最後の出発。
- 深夜帯（0〜3時）は前サービス日の便が走っている可能性を考慮する（next_buses は前サービス日の残便も拾う）。
- stop_times の到着/出発は文字列のまま保持し、比較は秒換算で行う。

## 検証（必須、結果を最終報告に含める）
- 単体テスト：DB 構築後の件数サニティ（事業者ごとの stops/trips 件数）、時刻換算、最終便の抽出ロジック（固定した小さなフィクスチャでよい）。
- 実データスモーク：構築した DB とサーバーに対して MCP クライアント経由（curl の JSON-RPC で可）で次を実際に呼び、返り値を報告に貼る：
  1. `search_stops` で「桜町バスターミナル」を検索
  2. `direct_route` で 桜町バスターミナル → 熊本大学前 の最終便（busmcp.com の公開例では 22:59 発 → 23:14 着。日付や事業者で多少違ってよいが、大きく食い違う場合は理由を調べる）
  3. `service_alerts` を1回呼ぶ（0件でもよい、エラーなく返ること）

## 制約
- このディレクトリの外は変更しない。pip インストールはこのプロジェクト用の venv（~/workspace/kumamoto-bus/.venv）の中だけ。
- 秘密情報は扱わない。外部への送信は GTFS / GTFS-RT の取得（GET）だけ。
- 未指定の細部（細かいパラメータ等）は保守的で妥当な値を選び、最終報告に明記する。
- 最終報告は日本語で、結論を先に。何を作ったか、検証結果（スモークの実返り値を含む）、九州産交バスの扱い、起動方法を書く。
