#!/usr/bin/env python3
"""BusDoko 画面テスト一式を順に実行する。

引数にファイル名を並べると、その画面だけ実行する（例: python3 run-all.py 11-settings-tiles.json）。

やること:
  1. このリポジトリ自身のコードで predcheck データを生成する
     （アプリ本体は同じリポジトリの cloudflare/ を使う。外部 clone は使わない）
  2. ローカル Worker（ポート8787）が無ければ ../run-worker.mjs で起動し、
     /api/diag が trips>0・lastError=null になるまで待つ
     （自分で起動した時だけ最後に止める）
  3. このフォルダの設定JSONを番号順に screen_check.py で実行する
  4. 合格・不合格の一覧を出す。本体テストが1つでも落ちたら終了コード 1

13-duty-entry は「参考」扱い。当番医ラベルの表示は外部データ（/api/duty）の取得に
左右され、CI では「読み込み中」のままになることがあるため、全体の合否には数えない。
14-weather-line は「参考」扱い: このVMのテスト用ブラウザからは外部サイト
（api.open-meteo.com）へ直接届かないため、ここでは不合格でも全体の合否には
数えない（理由は README 参照）。
"""
import glob
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS_DIR = os.path.dirname(HERE)  # cloudflare/tools/screen-check
SCREEN_CHECK = os.path.join(TOOLS_DIR, "screen_check.py")
REPO = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
HARNESS = os.path.join(TOOLS_DIR, "run-worker.mjs")
PORT = 8787
REFERENCE = {"13-duty-entry.json", "14-weather-line.json"}


def diag():
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/api/diag", timeout=8) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception:
        return None


def diag_ready():
    d = diag()
    return bool(d) and d.get("trips", 0) > 0 and d.get("lastError") is None


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def main():
    selected = sys.argv[1:]
    files = sorted(os.path.basename(p) for p in glob.glob(os.path.join(HERE, "[0-9]*.json")))
    if selected:
        if not set(selected) <= set(files):
            sys.exit("対象の JSON ファイル名を指定してください")
        files = sorted(set(selected))
    # 1. このリポジトリのコードで predcheck データを生成
    r = run(["node", os.path.join(REPO, "cloudflare/tools/build-predcheck.mjs")])
    if r.returncode != 0:
        print("build-predcheck に失敗しました")
        return 1
    print("predcheck データを生成しました")

    # run-worker.mjs の依存（undici）が無ければ入れる（初回だけ）
    if not os.path.isdir(os.path.join(TOOLS_DIR, "node_modules", "undici")):
        r = run(["npm", "install", "--prefix", TOOLS_DIR])
        if r.returncode != 0:
            print("run-worker.mjs の依存（undici）の npm install に失敗しました")
            return 1
        print("run-worker.mjs の依存を入れました")

    # 2. Worker
    worker = None
    if diag_ready():
        print("起動中のローカル Worker を使います")
    else:
        os.makedirs(os.path.join(HERE, "out"), exist_ok=True)
        log = open(os.path.join(HERE, "out", "worker.log"), "wb")
        worker = subprocess.Popen(
            ["node", HARNESS],
            env={**os.environ, "CAPTURE_WORKER_PORT": str(PORT)},
            stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        deadline = time.time() + 150
        while time.time() < deadline and not diag_ready():
            if worker.poll() is not None:
                print("ローカル Worker が起動できませんでした（out/worker.log 参照）")
                return 1
            time.sleep(2)
        if not diag_ready():
            print("リアルタイムの準備が時間内に終わりませんでした")
            worker.terminate()
            return 1
        print("ローカル Worker を起動しました")

    # 当番医データは Worker の初回取得が遅い（実測17秒超）ため、先に温める
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/api/duty", timeout=90) as r:
            r.read()
        print("当番医データを準備しました")
    except Exception:
        print("当番医データの事前取得に失敗（テスト側の待ちで吸収します）")

    # 3. テスト実行
    gate = [f for f in files if f not in REFERENCE]
    reference = [f for f in files if f in REFERENCE]
    results = []
    try:
        for name in gate + reference:
            path = os.path.join(HERE, name)
            cfg = json.load(open(path))
            out_dir = cfg["out_dir"]
            if not os.path.isabs(out_dir):
                out_dir = os.path.join(HERE, out_dir)
            proc = run([sys.executable, SCREEN_CHECK, path])
            first = ""
            report = os.path.join(out_dir, "report.md")
            if os.path.exists(report):
                first = open(report).readline().strip()
            ok = proc.returncode == 0
            results.append((name, ok, first, name in REFERENCE))
            print(f"{'合格' if ok else '不合格'}  {name}  （{first}）")
    finally:
        if worker is not None:
            worker.terminate()
            try:
                worker.wait(timeout=10)
            except subprocess.TimeoutExpired:
                worker.kill()

    # 4. まとめ
    print()
    print("=== 結果一覧 ===")
    failed = 0
    for name, ok, _first, is_ref in results:
        mark = "参考・" if is_ref else ""
        print(f"{mark}{'合格' if ok else '不合格'}  {name}")
        if not ok and not is_ref:
            failed += 1
    print(f"本体テスト: {len(gate)}本中 {len(gate) - failed}本合格")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
