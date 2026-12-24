import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const src = await readFile(new URL("../public/js/realtime.js", import.meta.url), "utf8");
const fixture = {
  header: "迂回運行のお知らせ",
  description: "【熊本バス・通潤山荘線】令和8年12月18日（金）・12月21日（月）～12月25日（金）9：00～17：00の期間で、水ノ田尾神社前工事に伴う迂回運行を行います。中島小学校入口バス停のみ、工事期間中停車いたしませんのでご了承ください。",
  routes: ["kumabus:1_1313_2", "kumabus:1_1314_1", "kumabus:1_1515_2", "kumabus:1_1516_1"],
  stops: [],
};
const target = "kumabus:100054_9";
const others = ["sankobus:104789_1", "sankobus:104789_2"];
const names = new Map([
  ["中島小学校入口（上益城）", [target]], ["中島小学校入口（熊本）", others],
  ...["上島", "上島病院前", "浜町", "浜町中央"].map(name => [name, [name]]),
]);
const indexes = new Map([...names.values()].flat().map((id, i) => [id, i]));
const routes = fixture.routes.map(id => [id]);
const stopRoutes = [[0, 1, 2, 3], [4], [4], [0], [0], [0], [0]];
const [detect, update, active] = new Function("stopsByName", "stopIndexById", "stopRoutes", "routeMap",
  "const jst = 9 * 3600, data = {};\n" +
  src.slice(src.indexOf("function routesAtStops"), src.indexOf("function relatedAlerts")) +
  src.slice(src.indexOf("let stopNotices"), src.indexOf("const alertsCacheKey")) +
  "return [detectStopNotice, updateStopNotices, activeStopNotice];")(names, indexes, stopRoutes, routes);

const at = time => Date.parse("2026-12-" + time + "+09:00");
const selected = { stopId: target };
const message = "運行情報：工事のため停車しません（9:00～17:00）";
update([fixture]);
for (let day = 17; day <= 26; day++) {
  for (const time of ["08:59", "09:00", "16:59", "17:00"]) {
    const visible = [18, 21, 22, 23, 24, 25].includes(day) && time >= "09:00" && time < "17:00";
    assert.equal(active(selected, at(day + "T" + time)), visible ? message : "", day + time);
  }
}
const now = at("21T09:00");
assert.equal(active({ stopName: "中島小学校入口（上益城）" }, now), message);
assert.equal(active({ stopName: "中島小学校入口（熊本）" }, now), "");
assert.equal(active({ stopName: "中島小学校入口（上益城）" }, at("21T08:59")), "");
assert.equal(active({ stopName: "中島小学校入口（上益城）" }, at("21T09:00")), message);
assert.equal(active({ ids: [...others, target] }, now), message);
for (const stopId of others) assert.equal(active({ stopId }, now), "");
routes[4] = fixture.routes;
update([fixture]);
assert.equal(active(selected, now), "");
routes.length = 0;
update([fixture]);
assert.equal(active(selected, now), "");

const alert = clause => ({ description: "令和８年１２月２１日９:００~１７:００。" + clause });
for (const [short, long] of [["上島", "上島病院前"], ["浜町", "浜町中央"]]) {
  update([alert(short + "バス停は停車しません。")]);
  assert.equal(active({ stopId: short }, now), "運行情報により停車しません（9:00～17:00）");
  assert.equal(active({ stopId: long }, now), "");
}
const clause = "上島バス停は迂回運行のため停車しません";
for (const text of ["遅延しています", "運休します", "運行再開", clause + "でしたが、本日から通常運行です",
  clause + "でした。", clause + "。通常運行に戻ります", "天候によっては、" + clause, "雨の場合、" + clause, clause + "が中止です"]) {
  assert.equal(detect(alert(text)), null, text);
}
for (const schedule of ["", "本日9:00~17:00", "2月30日9:00~17:00", "12月21日", "12月21日9:00~25:00"]) {
  assert.equal(detect({ description: schedule + "。" + clause }, now), null);
}
assert.equal(detect({ description: "１２月２１日（月）9:00~17:00。" + clause }, at("31T23:59")).ranges[0].from, 20261221);
update([alert(clause), alert("上島バス停は停車しません")]);
assert.match(active({ stopId: "上島" }, now), /迂回運行のため/);
update([alert(clause), { description: "令和8年12月21日17:00~18:00。上島バス停は停車しません" }]);
assert.match(active({ stopId: "上島" }, at("21T17:00")), /17:00～18:00/);
update([]);
assert.equal(active({ stopId: "上島" }, now), "");
