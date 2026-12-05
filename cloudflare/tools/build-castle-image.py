#!/usr/bin/env python3
"""採用アイコン（くま耳の月＋熊本城）から、月＋城の部分だけを切り出して
透過画像を作る。ヘッダー帯とスプラッシュの絵はこの画像を使うことで、
アイコンと全く同じ城の形になる（SVG の描き直しはしない）。
配信は WebP（q95）が正で、出力パスが .webp なら WebP で保存する。

切り分け方:
  - 強い金の画素（月）と、暖色の暗い画素（城のシルエット）を「壁」とし、
    それ以外を外周からたどれる画素＝背景として透過にする。
  - 城は金に囲まれているので背景側からはたどり着けず、窓明かりごと残る。
  - 星（明るい点）は背景側とつながっているため消える。

使い方: python3 build-castle-image.py [アイコンPNGのパス] [出力パス]
"""
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

SRC = sys.argv[1] if len(sys.argv) > 1 else "icon-bearmoon-castle.png"
OUT = sys.argv[2] if len(sys.argv) > 2 else "castle-moon-v1.webp"

# 切り出し範囲（1600x1600 のアイコン基準）: 月の外接＋余白。
# 下端はバスの屋根（白）にかかる直前で切る。城の裾と月の下部は
# アイコンでもバスに隠れており、帯の下端で切れる見え方と揃う。
BOX = (322, 95, 1278, 850)
OUT_WIDTH = 560

im = Image.open(SRC).convert("RGB").crop(BOX)
a = np.asarray(im).astype(int)
r, g, b = a[:, :, 0], a[:, :, 1], a[:, :, 2]
lum = (r + g + b) / 3

gold = (r > 150) & (g > 100) & (b < 140) & ((r - b) > 60)
castle = (lum < 24) & ((b - r) < 3)
passable = ~(gold | castle)

labels, _ = ndimage.label(passable)
border = set(np.unique(np.concatenate([
    labels[0, :], labels[-1, :], labels[:, 0], labels[:, -1]])))
border.discard(0)
background = np.isin(labels, list(border))
fg = ~background

alpha = ndimage.gaussian_filter(fg.astype(float), sigma=1.0)
alpha = np.clip(alpha, 0, 1)

rgba = np.dstack([a, (alpha * 255).astype(np.uint8)]).astype(np.uint8)
out = Image.fromarray(rgba, "RGBA")
out = out.resize((OUT_WIDTH, round(out.height * OUT_WIDTH / out.width)),
                 Image.LANCZOS)
if OUT.lower().endswith(".webp"):
    # 配信側と同じ変換条件（q95・method 6）で保存する。
    out.save(OUT, "WEBP", quality=95, method=6)
else:
    out.save(OUT, optimize=True)
print(f"wrote {OUT}: {out.size}")
