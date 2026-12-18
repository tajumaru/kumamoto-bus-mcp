# screen-check — 画面の自動テスト道具

画面を開いて、決めた手順で操作し、「見えているか」「書かれているか」を自動で確かめる道具です。手で開いて目で見る確認を、設定ファイル1本で何度でも回せる形にしました。

置き場所は、このリポジトリの `cloudflare/tools/screen-check/` です。
BusDoko 本体の画面テスト一式は `busdoko/` フォルダに入っています（そちらの README 参照）。

## 前提（この環境のものを使います）

- **playwright-core**: `~/workspace/tools/n8n/node_modules/playwright-core` を優先し、無ければこのフォルダに入れたものを使います
- **Chromium**: `~/.cache/ms-playwright/` 配下のもの（無ければ playwright の既定解決）
- **Node**: `run-worker.mjs` が `node:sqlite` を使うため Node 22 以上
- undici と playwright-core は、このフォルダで `npm install` して入れます（`node_modules/` はコミットしません。busdoko の run-all が初回だけ自動で実行します）

`cloudflare/` 以下を変更する PR ごとに、GitHub Actions が BusDoko の画面テストを自動実行します。PR の `screen-check` で合否を確認できます。

## 使い方

```sh
python3 cloudflare/tools/screen-check/screen_check.py <設定JSON>
```

- 本体は `screen_check.mjs`（Node + Playwright）、`screen_check.py` はそれを呼ぶ薄いラッパーです
- ローカルサーバーが要るページは、先に立ててからURLで指定します（`file://` でも `http://` でも開けます）
- `out_dir` は設定JSONのあるフォルダからの相対パスで解釈します（絶対パスも可）

```sh
# 例: バスダッシュをローカルで開く場合
cd ~/workspace/ts-spaces/basudatusiyu && python3 -m http.server 8931 &
python3 cloudflare/tools/screen-check/screen_check.py cloudflare/tools/screen-check/sample-busdash.json
echo $?   # 0=合格 / 1=不合格
```

## 設定JSONの形式

```json
{
  "url": "http://127.0.0.1:8931/index.html",
  "out_dir": "out",
  "viewport": {"width": 480, "height": 860},
  "steps": [ ... ]
}
```

| ステップ | 意味 |
|---|---|
| `{"action":"wait","ms":1000}` | 待つ |
| `{"action":"click","selector":"..."}` | 要素をクリック（`timeout` ミリ秒を指定可、既定5000） |
| `{"action":"key","key":"Space"}` | キーを押す |
| `{"action":"shot","name":"start"}` | スクリーンショットを `out_dir/start.png` に保存 |
| `{"action":"eval","js":"..."}` | JSを実行して戻り値を記録（検証はしない） |
| `{"action":"assert_visible","selector":"..."}` | 要素が見えているか検証 |
| `{"action":"assert_text","selector":"...","contains":"..."}` | 要素のテキストに文字列が含まれるか検証 |
| `{"action":"assert_eval","js":"...","expect":true}` | JSの戻り値が期待と一致するか検証 |

## 自動テストとしての使い方（終了コードで判定できます）

- 全ステップが成功すれば **終了コード 0**、検証（assert）が1つでも失敗すれば **終了コード 1** で終わります。シェルやCIからそのまま合否判定に使えます
- `out_dir/report.md` の先頭に必ず `結果: 合格` または `結果: 不合格（失敗N件）` と出ます。その下にステップごとの成否と、撮ったスクリーンショットの一覧が続きます
- 失敗したステップがあっても残りのステップは続けて実行するので、report.md で「どこで・なぜ落ちたか」が一度に分かります（assert_text の失敗時は実際のテキストも記録します）

## どんな確認に向くか

- ゲームや画面部品の「起動する・表示が出る・キーを押したら状態が変わる」といった基本動作の確認
- 変更を入れた後に、前と同じ確認をもう一度流す回帰確認（デグレ検出）
- スクリーンショットを残して、あとから目で見比べたい確認

向かないもの: 本番サイトへの負荷がかかる操作、ログインや実機でないと再現しない表示（実機確認が必要なものは従来どおり実機で）。

## 実証済みの見本

`sample-busdash.json` がバスダッシュのテストです。起動→スタートボタンが見える→スペースで開始→「ゴールまで あと … m」の表示が見える・文字が含まれる→距離が減り始めた→ジャンプ→スクショ、までを検証し、合格（終了コード0）で終わることを確認済みです。成果物は `sample-out/`（report.md とスクショ3枚）。
