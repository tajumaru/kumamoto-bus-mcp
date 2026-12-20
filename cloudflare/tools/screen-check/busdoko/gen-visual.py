#!/usr/bin/env python3
"""見た目・操作性テスト（17〜22）の設定JSONを生成する。

画面への行き方は既存テスト（01/02/04/08/11）のステップをそのまま再利用し、
最後に audit.js の検査と、はみ出し・重なりの合否ゲートを足す。
audit.js を直したら、このスクリプトを再実行すれば6本とも揃う。

使い方: python3 gen-visual.py
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
AUDIT = open(os.path.join(HERE, "audit.js"), encoding="utf-8").read().strip()


def load(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as f:
        return json.load(f)


def audit_steps():
    return [
        # 描画が落ち着いてから測る
        {"action": "wait", "ms": 800},
        {"action": "eval",
         "js": f"(()=>{{const a={AUDIT}; window.__audit=a; return a;}})()"},
        # 横はみ出しは不合格（fail）
        {"action": "assert_eval", "expect": True,
         "js": "(()=>{const a=window.__audit;return !!a && a.counts.overflow===0 && !a.docHScroll;})()"},
        # 明らかに押せない重なり（小さい方の50%以上・固定表示が絡まない）は不合格
        {"action": "assert_eval", "expect": True,
         "js": "(()=>{const a=window.__audit;return !!a && a.counts.severeOverlaps===0;})()"},
    ]


def build(name, steps):
    cfg = {
        "url": "http://127.0.0.1:8787/",
        "out_dir": os.path.join("out", name),
        "viewport": {"width": 375, "height": 812},  # iPhone 13 Mini 相当
        "steps": steps,
    }
    if name == "19-visual-favorites":
        cfg["disable_bus_ads"] = True
    path = os.path.join(HERE, f"{name}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=1)
    print("生成:", path)


def without_shots(steps):
    return [s for s in steps if s.get("action") != "shot"]


def main():
    t01 = load("01-home-search.json")["steps"]
    t02 = load("02-detail-map.json")["steps"]
    t04 = load("04-simple-mode.json")["steps"]
    t08 = load("08-favorite-card.json")["steps"]
    t11 = load("11-settings-tiles.json")["steps"]

    # 17 ホーム（通常）: 準備完了＋ポップアップ閉じまで
    build("17-visual-home",
          t01[0:2] + [{"action": "shot", "name": "home"}] + audit_steps())

    # 18 検索結果: 水道町と打って候補が出た状態
    build("18-visual-search-results",
          t01[0:2] + [t01[3], t01[4]] + [{"action": "shot", "name": "results"}] + audit_steps())

    # 19 お気に入り: 登録完了後のお気に入り画面（08 の保存直後まで）
    build("19-visual-favorites",
          without_shots(t08[0:24]) + [{"action": "shot", "name": "favorites"}] + audit_steps())

    # 20 設定: 設定画面を開いた状態
    build("20-visual-settings",
          t11[0:4] + [{"action": "shot", "name": "settings"}] + audit_steps())

    # 21 かんたんホーム: かんたんモードに入った状態
    build("21-visual-simple-home",
          [t04[0], t04[1], t04[2], t04[3], t04[5], t04[6], t04[7]]
          + [{"action": "shot", "name": "simple-home"}] + audit_steps())

    # 22 便の詳細: 詳細が開いた状態（地図は開かない）
    build("22-visual-detail",
          t02[0:8] + [{"action": "shot", "name": "detail"}] + audit_steps())


if __name__ == "__main__":
    main()
