// 家族が用意する画面の改善（2026-12-08）のテスト。
// 1. 候補の折りたたみ：行き先検索と同じく最初の5件＋「ほかの候補を見る」
// 2. 乗るバス停：自宅のバス停が既定で入った状態として表示・送信する
// 3. 手順番号：見出しに①〜④を通しで付け、ステップ形式だと分かるように
// 4. バス停入力の補助：現在地から近いバス停を一覧から選べる
// 5. 文言：「お母さん」決め打ちを相手を限定しない言い方に
// 6. 取り消し（外す・やめる）は赤文字テキストではなく✕のアイコンボタンに
// 7. バス停探しの見た目を通常フォーム（丸いバー＋補助ピル）に統一
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// --- 1. 候補の折りたたみ ---
{
  const limitDecl = simpleJs.match(/const familyResultLimit = \d+;/);
  assert.ok(limitDecl, "家族画面の候補の初期表示の定数が無い");
  assert.ok(limitDecl[0].includes("5"), "家族画面の候補の初期表示は5件（行き先検索と揃える）");
  assert.ok(simpleJs.includes("familyResultsOpen"), "候補の開閉状態を持っていない");
  assert.ok(simpleJs.includes("index >= familyResultLimit && !familyResultsOpen"), "6件目以降を畳む判定が無い");
  assert.ok(simpleJs.includes("ほかの候補を見る（あと${foldedCount}件） ▽"), "「ほかの候補を見る」の文言が行き先検索と揃っていない");
  assert.ok(simpleJs.includes("候補を畳む △"), "「候補を畳む」の文言が無い");
  assert.ok(simpleJs.includes('more.setAttribute("aria-expanded", String(familyResultsOpen))'), "開閉ボタンの aria-expanded が無い");
  // 新しい検索では畳んだ状態に戻す。
  const searchBody = simpleJs.slice(simpleJs.indexOf("familyResults = dedupePlaces(results)"));
  assert.ok(searchBody.slice(0, 200).includes("familyResultsOpen = false"), "新しい検索で畳みが戻らない");
  assert.ok(style.includes(".family-result.family-folded"), "畳んだ候補を隠す CSS が無い");
  assert.ok(style.includes(".family-more"), "「ほかの候補を見る」ボタンの CSS が無い");
}

// --- 2. 乗るバス停の既定（自宅のバス停） ---
{
  const factory = new Function(
    "let familyHomeStop = null;\n" +
    sliceFunction("familyBoardFor") + "\n" +
    "return { familyBoardFor, setHome(stop) { familyHomeStop = stop; } };",
  );
  const { familyBoardFor, setHome } = factory();
  const home = { name: "保田窪", lat: 32.8, lon: 130.75 };
  const dest = { name: "市民体育館前", lat: 32.81, lon: 130.76 };

  // 自宅も指定も無い時は null（従来どおり検索欄を出す）。
  assert.equal(familyBoardFor(dest), null, "自宅も指定も無い時は null");
  // 自宅のバス停が決めてあれば、それが既定になる。
  setHome(home);
  assert.deepEqual(familyBoardFor(dest),
    { name: "保田窪", lat: 32.8, lon: 130.75, fromHome: true },
    "自宅のバス停が既定にならない");
  // 行き先ごとの指定があれば、そちらが優先。
  const pinned = { ...dest, boardName: "桜町バスターミナル", boardLat: 32.8, boardLon: 130.7 };
  assert.deepEqual(familyBoardFor(pinned),
    { name: "桜町バスターミナル", lat: 32.8, lon: 130.7, fromHome: false },
    "行き先ごとの指定が優先されない");

  // 表示：既定は「（自宅のバス停）」付き、変える導線がある。
  assert.ok(simpleJs.includes("乗るバス停：${board.name}（自宅のバス停）"), "既定の乗るバス停の表示が無い");
  assert.ok(simpleJs.includes("自宅のバス停にもどす"), "探し直しから既定へ戻す導線が無い");
  assert.ok(simpleJs.includes("familyBoardEditIndex"), "探し直し中の状態を持っていない");
  // リンク作成は実効値で組み立てる（画面表示と中身を揃える）。
  assert.ok(simpleJs.includes("const board = familyBoardFor(dest);"), "リンク作成が実効値を使っていない");
  assert.ok(simpleJs.includes("boardName: board.name"), "リンクに実効の乗るバス停が入っていない");
}

// --- 3. 手順番号（ステップ形式） ---
{
  const modal = pageHtml.slice(pageHtml.indexOf('id="family-modal"'), pageHtml.indexOf('id="family-modal"') + 4000);
  const steps = [
    "① 行き先をさがして、ボタンに入れる",
    "② 自宅のバス停（任意）",
    "③ ボタンの名前を決める",
    "④ 送るリンクを作る",
  ];
  let lastAt = -1;
  for (const step of steps) {
    const at = modal.indexOf(step);
    assert.ok(at > lastAt, `手順の見出し「${step}」が無い、または順番が違う`);
    lastAt = at;
  }
}

// --- 4. 近くのバス停から選ぶ補助 ---
{
  const factory = new Function(
    "let data = null;\n" +
    sliceFunction("distanceMeters") + "\n" +
    sliceFunction("familyNearbyStops") + "\n" +
    "return { familyNearbyStops, setData(d) { data = d; } };",
  );
  const { familyNearbyStops, setData } = factory();
  // 熊本市中心（32.8039, 130.7079）から近い順、同名は1件にまとめる。
  setData({
    stops: [
      { name: "遠いバス停", lat: 32.9, lon: 130.8 },
      { name: "近いバス停", lat: 32.8045, lon: 130.7085 },
      { name: "近いバス停", lat: 32.805, lon: 130.709 }, // 同名の別レコード
      { name: "中くらいのバス停", lat: 32.82, lon: 130.72 },
      { name: "座標なし", lat: NaN, lon: 130.7 },
    ],
  });
  const near = familyNearbyStops({ lat: 32.8039, lon: 130.7079 });
  assert.deepEqual(near.map(s => s.name), ["近いバス停", "中くらいのバス停", "遠いバス停"],
    "近い順・同名まとめ・座標なし除外が効いていない");
  assert.ok(near.every(s => Number.isFinite(s.distance)), "距離が付いていない");
  assert.deepEqual(familyNearbyStops(null), [], "位置が無ければ空");
  // 両方のバス停入力欄が、共通の検索欄部品（近くのバス停ボタン込み）で作られる。
  assert.ok(simpleJs.includes("function familyStopSearchForm"), "バス停探しの共通部品が無い");
  assert.ok(sliceFunction("renderFamilyHome").includes("familyStopSearchForm("), "自宅のバス停が共通部品で作られていない");
  assert.ok(sliceFunction("renderFamilyBoard").includes("familyStopSearchForm("), "乗るバス停が共通部品で作られていない");
  assert.ok(simpleJs.includes("familyLocateNearbyStops"), "近くのバス停を探す共通処理が無い");
  assert.ok(simpleJs.includes("現在地を使えませんでした。名前で探してください。"), "現在地が取れない時の案内が無い");
  assert.ok(style.includes(".family-board-near-btn"), "「近くのバス停」ボタンの CSS が無い");
}

// --- 5. 「お母さん」決め打ちの文言 ---
{
  assert.ok(!pageHtml.includes("お母さん"), "index.html に「お母さん」決め打ちが残っている");
  assert.ok(!simpleJs.includes("お母さん"), "simple.js に「お母さん」決め打ちが残っている");
  assert.ok(pageHtml.includes("相手のスマホのホームに、大きなボタンとして並びます。"),
    "相手を限定しない文言になっていない");
}

// --- 6. 取り消しは✕のアイコンボタン ---
{
  assert.ok(simpleJs.includes("function familyRemoveButton"), "✕ボタンの共通部品が無い");
  assert.ok(simpleJs.includes('"icon-btn family-remove-icon"'), "✕ボタンが .icon-btn（44px）の流儀でない");
  assert.ok(simpleJs.includes("familyRemoveButton(`${dest.name}を外す`"), "行き先の✕に「○○を外す」の名前が無い");
  assert.ok(simpleJs.includes('familyRemoveButton("自宅のバス停をやめる"'), "自宅のバス停の✕に名前が無い");
  assert.ok(simpleJs.includes("familyRemoveButton(`乗るバス停（${board.name}）をやめる`"), "乗るバス停の✕に名前が無い");
  assert.ok(!simpleJs.includes('element("button", "外す", "family-remove-btn")'), "「外す」のテキストボタンが残っている");
  assert.ok(!simpleJs.includes('element("button", "やめる", "family-board-clear")'), "「やめる」のテキストボタンが残っている");
  assert.ok(!simpleJs.includes('"やめる", "family-board-clear"'), "「やめる」のテキストボタンが残っている");
  assert.ok(style.includes(".family-remove-icon"), "✕ボタンの CSS が無い");
  // 「変える」「自宅のバス停にもどす」は取り消しではないのでテキストのまま。
  assert.ok(simpleJs.includes('element("button", "変える", "family-board-clear")'), "「変える」が消えている");
  assert.ok(simpleJs.includes("自宅のバス停にもどす"), "「自宅のバス停にもどす」が消えている");
}

// --- 7. LINE 内ブラウザで開いた時の開き直し案内（受け取り側） ---
assert.ok(simpleJs.includes("simpleLineNotice"), "LINE 案内の材料を simple.js が受け取る");
assert.ok(simpleJs.includes("simple-dest-line-note"), "案内はお知らせの中に1行で足す");
assert.ok(simpleJs.includes("ブラウザで開く") && simpleJs.includes("開き直してください"),
  "案内文に開き直しの手順が入っている");
assert.ok(html.includes("function isLineInAppBrowser()"), "LINE 内ブラウザの検知がある");
assert.ok(html.includes("?openExternalBrowser=1"),
  "作るリンクに LINE の標準ブラウザ起動パラメータが付く");

// --- 8. 「つぎへ」ボタンは短く（次の作業は番号付き見出しで伝わる） ---
assert.ok(pageHtml.includes('id="family-to-names" class="family-primary">つぎへ</button>'),
  "進むボタンは「つぎへ」だけ");
assert.ok(!pageHtml.includes("つぎへ："), "ボタンに次の画面の説明を付けない");

// --- 9. バス停探しの見た目を通常フォームに統一 ---
{
  // ①の行き先検索：通常フォームと同じ丸いバー＋虫眼鏡＋バー内の「検索」。
  const formAt = pageHtml.indexOf('id="family-form"');
  const form = pageHtml.slice(formAt, formAt + 700);
  assert.ok(form.includes('<div class="bar">'), "①の行き先検索が丸いバーになっていない");
  assert.ok(form.includes('class="bar-icon"'), "①のバーに虫眼鏡アイコンが無い");
  assert.ok(form.includes('<button type="submit" class="bar-go">検索</button>'), "①の検索ボタンがバー内の形になっていない");
  assert.ok(!pageHtml.includes("family-search-btn"), "旧い四角い検索ボタンが残っている");
  // バス停探しの共通部品：バー→補助ピルの順で組み、検索ボタンは「検索」。
  const builder = sliceFunction("familyStopSearchForm");
  assert.ok(builder.includes('element("div", undefined, "bar")'), "バス停探しが丸いバーで組まれていない");
  assert.ok(builder.includes('element("button", "検索", "bar-go")'), "バス停探しの検索ボタンが通常側と揃っていない");
  assert.ok(builder.indexOf("wrap.append(bar)") < builder.indexOf("wrap.append(nearBtn)"), "「近くのバス停」がバーの下に置かれていない");
  assert.ok(builder.includes("familyNearPinSvg"), "補助ピルにピンのアイコンが無い");
  // ピンのパスは通常フォーム「地図から選ぶ」（index.html）と完全一致。
  // 第2円弧の終端の誤記でピンが潰れて見えた（2026-12-08 実機指摘）。
  const pinPathOf = text => (text.match(/<svg width="18" height="18" viewBox="0 0 24 24" fill="var\(--accent\)"[^>]*><path d="([^"]+)"/) || [])[1];
  assert.ok(pinPathOf(simpleJs), "家族画面にピンのパスが無い");
  assert.equal(pinPathOf(simpleJs), pinPathOf(pageHtml), "家族画面のピンが通常フォーム「地図から選ぶ」と一致しない");
  assert.ok(!simpleJs.includes("0 1 12 6.5z"), "ピンの穴の円弧に誤記が残っている");
  assert.ok(!simpleJs.includes('"探す", "family-board-search-btn"'), "旧い「探す」ボタンが残っている");
  assert.ok(!style.includes(".family-board-search-btn"), "旧い検索ボタンの CSS が残っている");
  assert.ok(!style.includes(".family-search-btn"), "旧い①検索ボタンの CSS が残っている");
  assert.ok(style.includes(".family-board-near-btn { display: flex;"), "補助ピルが全幅ピルの形になっていない");
}

console.log("test-familyfix: OK（候補の畳み・乗るバス停の既定・手順番号・近くのバス停・文言・✕ボタン・バー統一）");
