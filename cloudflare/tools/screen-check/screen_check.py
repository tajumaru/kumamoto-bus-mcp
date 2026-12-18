#!/usr/bin/env python3
"""screen_check.py — 本体（screen_check.mjs）を node で呼ぶ薄いラッパー。

使い方: python3 screen_check.py <設定JSON>
終了コードはそのまま返す（合格 0 / 不合格 1）。
"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main() -> int:
    if len(sys.argv) != 2:
        print("使い方: python3 screen_check.py <設定JSON>", file=sys.stderr)
        return 2
    proc = subprocess.run(
        ["node", str(HERE / "screen_check.mjs"), sys.argv[1]],
    )
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
