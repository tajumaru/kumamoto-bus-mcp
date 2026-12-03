# 熊本バス MCP サーバー

熊本県内のバス停、時刻表、運行情報を Muse などの MCP クライアントから照会する個人用サーバーです。Python 3.12、公式 MCP SDK 2.x、SQLite、GTFS-RT の Protocol Buffers バインディングを使用します。

## 起動と更新

プロジェクトのディレクトリで実行します。起動・更新スクリプトは Linux の Bash、curl、flock を使用します。

```sh
cd ~/workspace/kumamoto-bus
python3 -m venv .venv
.venv/bin/python -m pip install --no-cache-dir -r requirements.txt
.venv/bin/python build_db.py
./start.sh
```

Muse の Streamable HTTP 接続先に `http://127.0.0.1:8765/mcp` を指定します。ログは `logs/server.log`、PID は `server.pid` に記録します。停止するには、このディレクトリで実行中の PID を確認し、`kill "$(cat server.pid)"` を実行します。

`./refresh.sh` は静的 GTFS を4本取得し、取込完了後に `data/bus.sqlite` をアトミックに置き換えます。静的データの更新後は、次回のツール呼び出しから新しい DB を読みます。`build_db.py` は手元の ZIP から何度でも DB を再構築できます。

```sh
.venv/bin/python -m unittest -v
```

## MCP ツール

| ツール | 引数と結果 |
| --- | --- |
| `search_stops` | `query` で名前・読みを部分検索し、停留所 ID、名前、事業者、座標、のりばを最大50件返します。 |
| `next_buses` | `stop` の出発便を `limit` 件（既定5件）と、そのサービス日の最終便を返します。 |
| `direct_route` | `origin` から `destination` までの直通便を `limit` 件（既定5件）と、最終便を返します。 |
| `nearby_stops` | `latitude` と `longitude` から距離順に最大 `limit` 件（既定10件）返します。半径500 mに停留所がなければ、見つかるまで半径を倍にします。 |
| `service_alerts` | 現在有効な運行情報を全フィードから取得し、日本語の見出しと本文を優先して返します。 |
| `approaching` | `stop` の TripUpdate を照合し、取得できた予測時刻、遅延、運休、停車取りやめ、通過と車両位置を返します。 |

停留所引数には名前か、検索結果の `sankobus:100002_16` のような ID を指定できます。名前の完全一致が複数あるときは、該当する全事業者・のりばを照会します。件数を指定できるツールの `limit` は1〜50です。

時刻表ツールは `service_date`（YYYY-MM-DD）と `at`（JST の HH:MM[:SS]）を指定できます。省略時は現在の JST を使い、今日以外の日付だけを指定したときはその日の0時から照会します。0時台から2時台の照会では前サービス日の残便も含めます。最終便は指定サービス日全体から求めます。GTFS の24時超表記と、実際の暦日時刻を併記します。

リアルタイムデータは呼び出しごとに並列取得し、通信タイムアウトは8秒です。取得に失敗したフィードは `errors` に表示します。配信に含まれない予測や位置は取得できないため、`approaching` が空でも時刻表上の便はある場合があります。

## データ出典とライセンス

バスきたくまさん（熊本県バス協会）および各事業者の GTFS / GTFS-RT データを使用し、SQLite への統合、停留所 ID の修飾、時刻換算を行っています。[配信元のオープンデータ案内](https://km.bus-vision.jp/kumamoto/view/opendataKuma.html)

| 事業者 | 静的 GTFS |
| --- | --- |
| 熊本バス | [kumabus](https://km.bus-vision.jp/gtfs/kumabus/gtfsFeed) |
| 熊本都市バス | [toshibus](https://km.bus-vision.jp/gtfs/toshibus/gtfsFeed) |
| 九州産交バス・産交バス | [sankobus](https://km.bus-vision.jp/gtfs/sankobus/gtfsFeed) |
| 熊本電鉄バス | [dentetsu](https://km.bus-vision.jp/gtfs/dentetsu/gtfsFeed) |

熊本バスの GTFS は [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja) です。九州産交バスと産交バスは公開一覧で同じ `sankobus` として掲載されています。[GTFS-JP 公開一覧](https://github.com/tshimada291/gtfs-jp-list/blob/main/gtfs-jp-list.csv)
