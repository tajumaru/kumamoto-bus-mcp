// 発車一覧の方面分け（A案・2026-12-09 本人承認）のテスト。
// 両方向の便が時系列に混ざる発車一覧を、「このバス停を出たあとの
// 次の停留所」が同じ便同士で束ね、見出しを付けて分ける。デグレ防止
// として、グループ分け規則・見出し・並び順をここで固定する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const departuresJs = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// 合成データ：バス停0から、街方面（次の停留所1）と逆方向（次の
// 停留所2）へ出る便。桜町行きと水道町行きは次の停留所が同じ＝
// 同じ向きなので同じグループになる想定。
const data = {
  stops: [{ id: "bus:100" }, { id: "bus:201" }, { id: "bus:301" }],
  heads: ["桜町バスターミナル", "水道町", "長嶺団地", "小峯営業所"],
  trips: [
    [[0, 600], [1, 603]], // 0: 桜町行き（次は停留所1）
    [[0, 610], [1, 614]], // 1: 水道町行き（次は停留所1）
    [[0, 590], [2, 594]], // 2: 長嶺団地行き（次は停留所2）
    [[0, 620], [2, 625]], // 3: 小峯営業所行き（次は停留所2）
    [[0, 630]],           // 4: このバス停が終点（次の停留所なし）
  ],
};
const bus = (index, head) => ({ index, head, position: 0 });

const factory = new Function(
  "data",
  `${sliceFunction("busDirectionKey")}\n${sliceFunction("directionHeadLabel")}\n` +
  `${sliceFunction("directionHeadingText")}\n${sliceFunction("groupBusesByDirection")}\n` +
  "return { busDirectionKey, directionHeadLabel, directionHeadingText, groupBusesByDirection };",
);
const { busDirectionKey, directionHeadLabel, directionHeadingText, groupBusesByDirection } = factory(data);

// --- グループ分け規則：次の停留所が同じ便は同じグループ ---
assert.equal(busDirectionKey(bus(0, 0)), "stop:bus:201", "桜町行きは次の停留所で決まる");
assert.equal(busDirectionKey(bus(1, 1)), "stop:bus:201", "水道町行きも次の停留所が同じなら同じキー");
assert.equal(busDirectionKey(bus(2, 2)), "stop:bus:301", "逆方向は別のキー");
assert.equal(busDirectionKey(bus(4, 0)), "head:0", "次の停留所が無い便は行き先キーで独立させる");

// --- 見出しの行き先名：末尾の施設種別は見出しでは落とす ---
assert.equal(directionHeadLabel("桜町バスターミナル"), "桜町");
assert.equal(directionHeadLabel("小峯営業所"), "小峯");
assert.equal(directionHeadLabel("水道町"), "水道町", "短縮対象でない名前はそのまま");

// --- グループ化と並び順：グループは最速便が早い順、内側は時系列 ---
const nagamine = bus(2, 2);   // 17:44 全体で最速（逆方向グループ）
const sakuramachi = bus(0, 0); // 17:47（街方面グループ）
const suidocho = bus(1, 1);    // 17:58（街方面グループ）
const omine = bus(3, 3);       // 18:02（逆方向グループ）
const groups = groupBusesByDirection([nagamine, sakuramachi, suidocho, omine]);
assert.equal(groups.length, 2, "両方向で2グループに分かれる");
assert.deepEqual(groups[0].buses, [nagamine, omine], "最速便（17:44）のあるグループが先・内側は時系列");
assert.deepEqual(groups[1].buses, [sakuramachi, suidocho], "街方面グループは2便を束ねる");
assert.equal(directionHeadingText(groups[0].buses), "長嶺団地・小峯方面", "見出しは行き先を束ねて短縮する");
assert.equal(directionHeadingText(groups[1].buses), "桜町・水道町方面", "見出しは行き先を束ねて短縮する");

// --- 一方向だけのバス停：グループは1つ（見出しは出さない側の条件） ---
assert.equal(groupBusesByDirection([sakuramachi, suidocho]).length, 1, "一方向だけなら1グループ");

// --- 同じ行き先が重なっても見出しでは1回だけ ---
assert.equal(directionHeadingText([sakuramachi, bus(0, 0)]), "桜町方面", "同じ行き先は見出しで重ねない");

// --- 描画側の配線：方面分けは通常の発車一覧だけ・2グループ以上で見出し ---
assert.ok(departuresJs.includes('selection.distances ? null : groupBusesByDirection(shown)'),
  "現在地付近の一覧は方面分けの対象外になっている");
assert.ok(departuresJs.includes("dirGroups.length >= 2"), "見出しは2グループ以上の時だけ出す");
assert.ok(departuresJs.includes('"dir-heading"'), "方面見出しの要素を描いている");
assert.ok(style.includes(".dir-heading"), "方面見出しのスタイルがある");
assert.ok(style.includes(".dir-heading::before"), "方面見出しに金のダイヤ印がある");

const fulldaySource = sliceFunction("renderFullday(");
assert.ok(fulldaySource.includes("groupBusesByDirection(rows)"));
assert.ok(fulldaySource.includes('element("h3", directionHeading, "dir-heading")'));

function renderDay(buses, now, { allowedHead, nearby = false } = {}) {
  const frames = [];
  const selection = nearby ? { distances: {} } : {};
  const list = makeNode();
  let current = true;
  function makeNode(tag, label, classes = "") {
    return {
      tag, label, children: [],
      classList: new Set(classes.split(" ")),
      get firstChild() { return this.children[0]; },
      append(...nodes) {
        this.children.push(...nodes.flatMap(node => node.tag === "fragment" ? node.children : [node]));
      },
      prepend(node) { this.children.unshift(node); },
      contains(node) { return this.children.includes(node); },
      insertBefore(fragment, anchor) {
        const index = this.children.indexOf(anchor);
        assert.ok(index >= 0);
        this.children.splice(index, 0, ...fragment.children);
      },
    };
  }
  const render = new Function("deps", `
    const { $, data, selection, stopsById, expressOnly, platformFilter,
      busMatchesHeadFilter, groupBusesByDirection, directionHeadingText, element,
      timeText, routeParts, appendServiceBadges, countdownText, cardStopDiffers,
      clickableCard, document, requestAnimationFrame, departureRenderGuard } = deps;
    ${fulldaySource}
    return renderFullday;
  `)({
    $: () => list, data, selection, stopsById: new Map(), expressOnly: false,
    platformFilter: null, busMatchesHeadFilter: bus => allowedHead === undefined || bus.head === allowedHead,
    groupBusesByDirection, directionHeadingText, element: makeNode,
    timeText: String, routeParts: () => ({ chainOnly: true }), appendServiceBadges: () => {},
    countdownText: String, cardStopDiffers: () => false, clickableCard: () => {},
    document: { createDocumentFragment: () => makeNode("fragment") },
    requestAnimationFrame: cb => frames.push(cb),
    departureRenderGuard: { isCurrent: () => current },
  });
  render({ buses }, null, null, now, 1, selection);
  return {
    order: () => list.children.slice(1).map(node =>
      node.tag === "h3" ? node.label : Number(node.firstChild.firstChild.label)),
    next: () => list.children.filter(node => node.classList.has("fd-next"))
      .map(node => Number(node.firstChild.firstChild.label)),
    finish() { while (frames.length) frames.shift()(); },
    cancel() { current = false; },
  };
}

const scheduledBus = (template, scheduled, predicted = scheduled) =>
  ({ ...template, scheduled, predicted });
const day = [scheduledBus(sakuramachi, 4), scheduledBus(nagamine, 2, 3),
  scheduledBus(suidocho, 3), scheduledBus(omine, 1)];
const synced = renderDay(day, 3);
assert.deepEqual(synced.order(), ["小峯・長嶺団地方面", 1, 2, "水道町・桜町方面", 3, 4]);
assert.deepEqual(synced.next(), [2]);
const filtered = renderDay(day, 3, { allowedHead: 0 });
assert.deepEqual(filtered.order(), [4]);
assert.deepEqual(filtered.next(), [4]);
assert.deepEqual(renderDay(day, 3, { nearby: true }).order(), [1, 2, 3, 4]);

// 表示順で次の便は250番目（0始まり）。初期範囲の先頭が方面見出しになる。
const evenTimes = Array.from({ length: 230 }, (_, i) => 2 * i);
const oddTimes = evenTimes.map(time => time + 1);
const longDay = evenTimes.flatMap((time, i) => [
  scheduledBus(sakuramachi, time, time === 40 ? 39 : time),
  scheduledBus(nagamine, oddTimes[i]),
]);
const split = renderDay(longDay, 40);
assert.deepEqual(split.next(), [41]);
assert.deepEqual(split.order(), ["長嶺団地方面", ...oddTimes.slice(0, 60)]);
split.finish();
assert.deepEqual(split.order(), ["桜町方面", ...evenTimes, "長嶺団地方面", ...oddTimes]);
assert.deepEqual(split.next(), [41]);

const cancelled = renderDay(longDay, 40);
const initialOrder = cancelled.order();
cancelled.cancel();
cancelled.finish();
assert.deepEqual(cancelled.order(), initialOrder);

console.log("test-dirgroups: OK");
