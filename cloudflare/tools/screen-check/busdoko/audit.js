// audit.js — BusDoko 見た目・操作性検査の本体（ページ内で実行する JS）
//
// 返すもの:
//   vw / docScrollW / docClientW / docHScroll … 画面幅と document の横スクロール有無
//   overflow      … クリップを考慮しても画面幅からはみ出している表示中要素
//   smallTargets  … 44px 未満の押せる要素（高さ・幅のどちらか）
//   overlaps      … 押せる要素同士の重なり（全部）
//   severeOverlaps… 小さい方の面積の50%以上が重なり、固定表示が絡まない重なり
//   textClips     … 1行表示（nowrap）なのに文字が切れている要素
//   counts        … 各リストの件数（リストは最大100件で打ち切り、件数は実数）
//
// 寸法は getClientRects の断片ごとに測る（inline のリンクは行ごとの断片で測る
// ため、折り返したリンクの外接矩形で誤検出しない）。はみ出しと重なりは、
// 祖先の overflow で切り取られた後に実際に見える範囲で判定する。
(() => {
  const VW = window.innerWidth;
  const CAP = 100;
  const round1 = (n) => Math.round(n * 10) / 10;
  const desc = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    const cls = [...el.classList].slice(0, 2).join(".");
    if (cls) s += "." + cls;
    const t = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 24);
    if (t) s += ` "${t}"`;
    return s;
  };
  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    if (!el.checkVisibility()) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // 祖先の overflow で切り取る範囲（x1,y1)-(x2,y2) を返す
  const clipBox = (el) => {
    let x1 = -Infinity, y1 = -Infinity, x2 = Infinity, y2 = Infinity;
    let p = el.parentElement;
    while (p) {
      const cs = getComputedStyle(p);
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
        const pr = p.getBoundingClientRect();
        if (cs.overflowX !== "visible") { x1 = Math.max(x1, pr.left); x2 = Math.min(x2, pr.right); }
        if (cs.overflowY !== "visible") { y1 = Math.max(y1, pr.top); y2 = Math.min(y2, pr.bottom); }
      }
      p = p.parentElement;
    }
    return { x1, y1, x2, y2 };
  };
  const clipRect = (r, box) => {
    const left = Math.max(r.left, box.x1), right = Math.min(r.right, box.x2);
    const top = Math.max(r.top, box.y1), bottom = Math.min(r.bottom, box.y2);
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  };
  // 実際に見える断片（クリップ後）
  const visFrags = (el) => {
    const box = clipBox(el);
    return [...el.getClientRects()].map((r) => clipRect(r, box)).filter((r) => r.width > 0 && r.height > 0);
  };
  const isFixed = (el) => {
    let p = el;
    while (p) {
      if (getComputedStyle(p).position === "fixed") return true;
      p = p.parentElement;
    }
    return false;
  };

  const all = [...document.querySelectorAll("body *")].filter(visible);

  // 1. 横はみ出し
  const overflow = [];
  for (const el of all) {
    for (const r of visFrags(el)) {
      if (r.right > VW + 1 || r.left < -1) {
        overflow.push({ el: desc(el), left: round1(r.left), right: round1(r.right) });
        break;
      }
    }
  }
  const docEl = document.documentElement;
  const docHScroll = docEl.scrollWidth > docEl.clientWidth;

  // 2. 44px 未満の押せる要素（大きさは断片ごとの最大値で測る）
  const CLICKABLE = 'a[href], button, input, select, textarea, summary, label[for], [role="button"], [role="link"], [role="tab"], [onclick]';
  const clickables = [...document.querySelectorAll(CLICKABLE)].filter((el) => {
    if (el.disabled) return false;
    if (!visible(el)) return false;
    // ラベルに包まれた input は、ラベル側が実質のタップ範囲なので数えない
    if ((el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") && el.closest("label")) return false;
    return visFrags(el).length > 0;
  });
  const smallTargets = [];
  for (const el of clickables) {
    const frags = [...el.getClientRects()];
    const w = Math.max(...frags.map((r) => r.width));
    const h = Math.max(...frags.map((r) => r.height));
    if (h < 44 || w < 44) smallTargets.push({ el: desc(el), w: round1(w), h: round1(h) });
  }

  // 3. 押せる要素同士の重なり（断片同士の重なり面積で判定）
  const rects = clickables.map((el) => ({ el, frags: visFrags(el), fixed: isFixed(el) }));
  const area = (frags) => frags.reduce((s, r) => s + r.width * r.height, 0);
  const overlaps = [];
  const severeOverlaps = [];
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const A = rects[i], B = rects[j];
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      let inter = 0, maxIw = 0, maxIh = 0;
      for (const ra of A.frags) {
        for (const rb of B.frags) {
          const iw = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
          const ih = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
          if (iw > 0 && ih > 0) { inter += iw * ih; maxIw = Math.max(maxIw, iw); maxIh = Math.max(maxIh, ih); }
        }
      }
      if (maxIw <= 2 || maxIh <= 2) continue;
      const minArea = Math.min(area(A.frags), area(B.frags));
      const cover = minArea > 0 ? inter / minArea : 0;
      const item = { a: desc(A.el), b: desc(B.el), iw: round1(maxIw), ih: round1(maxIh), coverPct: Math.round(cover * 100) };
      overlaps.push(item);
      if (cover >= 0.5 && !A.fixed && !B.fixed) severeOverlaps.push(item);
    }
  }

  // 4. 文字の見切れ（nowrap で scrollWidth > clientWidth、横スクロール領域内は除く）
  const inScroller = (el) => {
    let p = el;
    while (p) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === "auto" || ox === "scroll") return true;
      p = p.parentElement;
    }
    return false;
  };
  const textClips = [];
  for (const el of all) {
    const cs = getComputedStyle(el);
    if (cs.whiteSpace !== "nowrap") continue;
    const hasOwnText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (!hasOwnText) continue;
    if (el.scrollWidth > el.clientWidth + 1 && !inScroller(el)) {
      textClips.push({ el: desc(el), scrollW: el.scrollWidth, clientW: el.clientWidth });
    }
  }

  const cap = (arr) => arr.slice(0, CAP);
  return {
    vw: VW,
    docScrollW: docEl.scrollWidth,
    docClientW: docEl.clientWidth,
    docHScroll,
    counts: {
      overflow: overflow.length,
      smallTargets: smallTargets.length,
      overlaps: overlaps.length,
      severeOverlaps: severeOverlaps.length,
      textClips: textClips.length,
    },
    overflow: cap(overflow),
    smallTargets: cap(smallTargets),
    overlaps: cap(overlaps),
    severeOverlaps: cap(severeOverlaps),
    textClips: cap(textClips),
  };
})()
