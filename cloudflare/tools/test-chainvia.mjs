// 実際のカード描画を切り出し、両一覧で行き先と経由の表示を検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");

function sliceSource(startMarker, endMarker, offset = 0) {
  const start = source.indexOf(startMarker, offset);
  assert.ok(start >= 0, startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, endMarker);
  return source.slice(start, end);
}

const routePartsSource = sliceSource("function routeParts(", "\n}\n") + "\n}";
const upcomingSource = sliceSource("    const card = element(\"article\", undefined, \"bus\");",
  "    if (fares.flat?.[bus.route])");
const fulldaySource = sliceSource("  const buildCard = bus => {", "\n  const appendBus",
  source.indexOf("function renderFullday("));

const data = { routes: [], heads: [] };
function element(tag, label, className) {
  return { tag, label, className, children: [], append(...nodes) { this.children.push(...nodes); } };
}
const { routeParts, upcomingCard, fulldayCard } = new Function("data", "element", `
  const timeText = String;
  const unconfirmedDeparture = () => false;
  const remaining = { has: bus => bus.predicted >= now };
  const countdownText = () => "";
  const nextDayPrefix = () => "";
  const favoriteIconButton = () => element("button");
  const appendServiceBadges = () => {};
  const cardStopDiffers = () => false;
  const clickableCard = () => {};
  const last = null, first = null, nextBus = null, midnight = 0, now = 0;
  ${routePartsSource}
  ${fulldaySource}
  function upcomingCard(bus) {
    ${upcomingSource}
    return card;
  }
  return { routeParts, upcomingCard, fulldayCard: buildCard };
`)(data, element);

const cases = [
  {
    rawRoute: "くまもと県北病院前→玉名市役所～玉名中町→玉名駅前",
    head: "玉名駅前",
    cardVia: "くまもと県北病院前→玉名市役所～玉名中町",
  },
  {
    rawRoute: "出発→中間～終点",
    head: "終点",
    cardVia: "出発→中間",
  },
  {
    rawRoute: "出発→中間～別の停留所",
    head: "終点",
    cardVia: "出発→中間～別の停留所",
  },
  { rawRoute: "→終点", head: "終点", cardVia: "" },
  { rawRoute: "終点", head: "終点", chainOnly: false, cardVia: "" },
  {
    rawRoute: "A5-1：山鹿温泉→来民バイパス～植木→田崎橋",
    head: "田崎橋",
    routeName: "A5-1",
    via: "山鹿温泉→来民バイパス～植木→田崎橋",
    chainOnly: false,
    cardVia: "山鹿温泉→来民バイパス～植木→田崎橋",
  },
];

const nodeInfo = ({ tag, label, className }) => [tag, label, className];

for (const { rawRoute, head, cardVia, routeName = rawRoute, via = "", chainOnly = true } of cases) {
  const bus = { route: 0, head: 0, scheduled: 60, predicted: 60 };
  data.routes[bus.route] = rawRoute;
  data.heads[bus.head] = head;
  assert.deepEqual(routeParts(bus), { rawRoute, routeName, via, chainOnly, cardVia }, rawRoute);

  const destination = chainOnly ? `${head}行き` : `${routeName} ／ ${head}行き`;
  const viaRows = cardVia ? [["small", `経由：${cardVia}`, "muted"]] : [];
  const [, line, ...upcomingVia] = upcomingCard(bus).children;
  assert.deepEqual(nodeInfo(line), ["p", destination, "line"]);
  assert.deepEqual(upcomingVia.map(nodeInfo), viaRows, rawRoute);

  const [row, ...fulldayVia] = fulldayCard(bus).children;
  const [, dest] = row.children;
  assert.deepEqual(nodeInfo(dest), ["span", destination, "dest"]);
  assert.deepEqual(fulldayVia.map(nodeInfo), viaRows, rawRoute);
}

console.log(`test-chainvia: OK (${cases.length} cases)`);
