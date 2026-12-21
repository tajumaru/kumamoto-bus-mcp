// 避難所（熊本県防災ポータル「防災情報くまもと」）のテスト。
// - Worker の parsePrefShelters は、県ポータルの公開JSON
//   （/data/shelter/shelter.json）の 2026-12-07 実データから抜いた
//   断片で検証する（熊本市だけを抜くこと、開設判定＝開始あり・
//   終了なし、閉鎖済み・未開設の除外、公開対象外の除外）
// - 重複行の合成も見る（同じ施設が複数行あっても1件にまとめ、
//   指定の種別・災害種別・混雑を落とさない）
// - /api/shelters の経路は、取得を差し替えて「成功は整形済み
//   JSON、失敗は 200 で fetchedAt=null（データ無し）」を見る
// - 画面側は home.js から鮮度ルール・出し分け・並び替えを切り
//   出して検証し、index.html・各JS・CSS の配線も見る
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parsePrefShelters, fetchShelters } from "../src/worker.js";
import worker from "../src/worker.js";

// --- 県ポータル実データの断片（2026-12-07 06:15 取得） ---
// 開設中：サンライフ熊本（2026-12-06 21:20 開始、終了なし）。
const openItem = { facilityId: "00000017", name: "サンライフ熊本", capacity: 0, address: "熊本県熊本市中央区黒髪3丁目3-12", latitude: "32.819851", longitude: "130.720212", availableFlg: "1", publicFlg: "1", floodShFlg: "1", sedimentDisasterShFlg: "1", stormSurgeShFlg: "1", earthquakeShFlg: "1", tsunamiShFlg: "1", landsideWaterShFlg: "1", edesignatedEvacShFlg: "1", designatedEvacShFlg: "1", welfareEvacShFlg: "0", temporaryEvacShFlg: "0", municipalityCd: "431001", municipalityName: "熊本市", shelterStartTimestamp: "2026-12-06 21:20:00", shelterEndTimestamp: "", crowdedStatus: "9" };
// 閉鎖済み：春竹小学校（2026-07-28 開始、2026-08-05 終了）。
const closedItem = { facilityId: "00000035", name: "春竹小学校", capacity: 0, address: "熊本県熊本市中央区琴平1丁目9-43", latitude: "32.788124", longitude: "130.707608", availableFlg: "1", publicFlg: "1", floodShFlg: "1", sedimentDisasterShFlg: "1", stormSurgeShFlg: "1", earthquakeShFlg: "1", tsunamiShFlg: "1", landsideWaterShFlg: "1", edesignatedEvacShFlg: "1", designatedEvacShFlg: "1", welfareEvacShFlg: "0", temporaryEvacShFlg: "0", municipalityCd: "431001", municipalityName: "熊本市", shelterStartTimestamp: "2026-07-28 19:00:00", shelterEndTimestamp: "2026-08-05 18:08:00", crowdedStatus: null };
// 未開設：託麻東小学校（開始・終了とも無し）。
const neverItem = { facilityId: "00000058", name: "託麻東小学校", capacity: 0, address: "熊本県熊本市東区戸島3丁目15-1", latitude: "32.824335", longitude: "130.793897", availableFlg: "1", publicFlg: "1", floodShFlg: "1", sedimentDisasterShFlg: "1", stormSurgeShFlg: "1", earthquakeShFlg: "1", tsunamiShFlg: "1", landsideWaterShFlg: "1", edesignatedEvacShFlg: "1", designatedEvacShFlg: "1", welfareEvacShFlg: "0", temporaryEvacShFlg: "0", municipalityCd: "431001", municipalityName: "熊本市", shelterStartTimestamp: "", shelterEndTimestamp: "", crowdedStatus: null };
// 他市：八代市の施設は熊本市分に混ぜない。
const otherCityItem = { facilityId: "00002168", name: "中九州短期大学（Nakagawaふれ愛アリーナ）", capacity: 0, address: "熊本県八代市平山新町４４２８－１", latitude: "32.47678099839266", longitude: "130.60967324569106", availableFlg: "1", publicFlg: "1", floodShFlg: "0", sedimentDisasterShFlg: "0", stormSurgeShFlg: "0", earthquakeShFlg: "0", tsunamiShFlg: "0", landsideWaterShFlg: "0", edesignatedEvacShFlg: "0", designatedEvacShFlg: "0", welfareEvacShFlg: "0", temporaryEvacShFlg: "1", municipalityCd: "432024", municipalityName: "八代市", shelterStartTimestamp: "", shelterEndTimestamp: "", crowdedStatus: null };
// 公開対象外：芳野コミュニティセンター（availableFlg=0）。
const unavailableItem = { facilityId: "00000100", name: "芳野コミュニティセンター", capacity: 0, address: "熊本県熊本市西区河内町野出1410", latitude: "32.84340184", longitude: "130.6430633", availableFlg: "0", publicFlg: "1", floodShFlg: "1", sedimentDisasterShFlg: "1", stormSurgeShFlg: "1", earthquakeShFlg: "1", tsunamiShFlg: "1", landsideWaterShFlg: "1", edesignatedEvacShFlg: "1", designatedEvacShFlg: "1", welfareEvacShFlg: "0", temporaryEvacShFlg: "0", municipalityCd: "431001", municipalityName: "熊本市", shelterStartTimestamp: "", shelterEndTimestamp: "", crowdedStatus: null };

const nowMs = Date.parse("2026-12-07T06:15:00+09:00");

// --- 開設判定と振り分け ---
{
  const { open, shelters } = parsePrefShelters(
    { items: [openItem, closedItem, neverItem, otherCityItem, unavailableItem] }, nowMs);
  assert.equal(open.length, 1, "開設中はサンライフ熊本だけのはず");
  assert.equal(open[0].name, "サンライフ熊本");
  assert.equal(open[0].startedAt, Date.parse("2026-12-06T21:20:00+09:00"), "開設時刻は日本時間で読むはず");
  assert.equal(open[0].crowded, null, "混雑コード9（不明）は出さないはず");
  assert.deepEqual(
    shelters.map(s => s.name).sort(),
    ["サンライフ熊本", "春竹小学校", "託麻東小学校"].sort(),
    "指定の一覧は熊本市の公開対象だけのはず（他市・公開対象外は混ぜない）");
  const sunlife = shelters.find(s => s.name === "サンライフ熊本");
  assert.equal(sunlife.designated, true);
  assert.equal(sunlife.emergency, true);
  assert.ok(sunlife.hazards.includes("洪水") && sunlife.hazards.includes("内水氾濫"),
    "災害種別が落ちている");
  assert.deepEqual(parsePrefShelters(null, nowMs), { open: [], shelters: [] }, "壊れたデータは空にする");
  assert.deepEqual(parsePrefShelters({ items: "x" }, nowMs), { open: [], shelters: [] });
}

// 終了時刻が未来の開設は開設中、開始が未来のものは開設中でない。
{
  const future = { ...openItem, facilityId: "x1", name: "未来開始", shelterStartTimestamp: "2026-12-08 09:00:00" };
  const ending = { ...openItem, facilityId: "x2", name: "終了予定あり", shelterEndTimestamp: "2026-12-07 12:00:00", crowdedStatus: "2" };
  const { open } = parsePrefShelters({ items: [future, ending] }, nowMs);
  assert.deepEqual(open.map(s => s.name), ["終了予定あり"], "開始が未来の施設を開設中と言ってはいけない");
  assert.equal(open[0].crowded, "やや混雑", "混雑コード2は表示名に直すはず");
}

// --- 重複行の合成（種別・災害種別・混雑を落とさない） ---
{
  const rowA = {
    ...neverItem, facilityId: "d1", name: "重複テスト公民館",
    designatedEvacShFlg: "1", edesignatedEvacShFlg: "0",
    floodShFlg: "1", sedimentDisasterShFlg: "0", stormSurgeShFlg: "0",
    earthquakeShFlg: "0", tsunamiShFlg: "0", landsideWaterShFlg: "0",
  };
  const rowB = {
    ...neverItem, facilityId: "d2", name: "重複テスト公民館",
    designatedEvacShFlg: "0", edesignatedEvacShFlg: "1",
    floodShFlg: "0", sedimentDisasterShFlg: "0", stormSurgeShFlg: "0",
    earthquakeShFlg: "1", tsunamiShFlg: "0", landsideWaterShFlg: "0",
    shelterStartTimestamp: "2026-12-06 20:00:00", crowdedStatus: "1",
  };
  const { open, shelters } = parsePrefShelters({ items: [rowA, rowB] }, nowMs);
  assert.equal(shelters.length, 1, "同じ施設の複数行は1件にまとめるはず");
  assert.equal(shelters[0].designated, true, "指定避難所の種別が合成で落ちた");
  assert.equal(shelters[0].emergency, true, "指定緊急避難場所の種別が合成で落ちた");
  assert.deepEqual([...shelters[0].hazards].sort(), ["地震", "洪水"].sort(), "災害種別は両方の行から寄せるはず");
  assert.equal(open.length, 1, "片方の行が開設なら開設中のはず");
  assert.equal(open[0].crowded, "平常", "混雑は分かる方の行から残すはず");
}

// --- fetchShelters と /api/shelters の経路 ---
{
  const okFetcher = async () => ({ ok: true, json: async () => ({ items: [openItem, neverItem] }) });
  const payload = await fetchShelters(okFetcher, nowMs);
  assert.equal(payload.fetchedAt, nowMs);
  assert.equal(payload.open.length, 1);
  assert.ok(payload.portalUrl.includes("portal.bousai.pref.kumamoto.jp"), "ポータルのURLが無い");
  await assert.rejects(() => fetchShelters(async () => ({ ok: false }), nowMs), "取得失敗は例外にするはず");

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = okFetcher;
    const res = await worker.fetch(new Request("https://example.invalid/api/shelters"), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.open.length, 1, "/api/shelters が開設中を返していない");
    globalThis.fetch = async () => { throw new Error("network"); };
    const failRes = await worker.fetch(new Request("https://example.invalid/api/shelters"), {});
    assert.equal(failRes.status, 200, "取得失敗でも 200 で返すはず（帯と同じ沈黙の流儀）");
    const failBody = await failRes.json();
    assert.equal(failBody.fetchedAt, null, "取得失敗時は「データ無し」を正直に返すはず");
    assert.deepEqual(failBody.open, []);
    assert.deepEqual(failBody.shelters, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- 画面側の純関数（home.js・places.js から切り出し） ---
function sliceBetween(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, `${startMark} が無い`);
  const end = source.indexOf(endMark, start);
  assert.ok(end >= 0, `${endMark} が無い`);
  return source.slice(start, end + endMark.length);
}
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const placesSource = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");
const NL = String.fromCharCode(10);
const FEND = NL + "}" + NL;
const clientFactory = new Function(
  [
    sliceBetween(placesSource, "function distanceMeters", FEND),
    sliceBetween(homeSource, "const bousaiStaleMs", ";"),
    sliceBetween(homeSource, "function bousaiTimeLabel", FEND),
    sliceBetween(homeSource, "const shelterStaleMs", ";"),
    sliceBetween(homeSource, "function shelterVisibleData", FEND),
    sliceBetween(homeSource, "function shelterEntryModel", FEND),
    sliceBetween(homeSource, "function shelterSorted", FEND),
    sliceBetween(homeSource, "function shelterEntryLabel", FEND),
    sliceBetween(homeSource, "function shelterDistanceLabel", FEND),
    sliceBetween(homeSource, "function shelterStartedLabel", FEND),
    "return { shelterVisibleData, shelterEntryModel, shelterSorted, shelterEntryLabel, shelterDistanceLabel, shelterStartedLabel };",
  ].join(NL),
);
const { shelterVisibleData, shelterEntryModel, shelterSorted, shelterEntryLabel, shelterDistanceLabel, shelterStartedLabel } = clientFactory();

// 鮮度ルールと出し分け：開設中が1件以上ある時だけ入口を出す。
// 開設中が無ければ、指定の一覧があっても入口を出さない（開いて
// いると誤解されるため。2026-12-07 本人の指摘で変更）。
// 古い・壊れたデータでも入口を出さない。
{
  const t0 = Date.parse("2026-12-07T06:00:00+09:00");
  const withOpen = { fetchedAt: t0, open: [{ name: "開設中A" }], shelters: [{ name: "指定B" }] };
  assert.equal(shelterEntryModel(withOpen, t0).mode, "open", "開設中がある時は開設中を出すはず");
  const designatedOnly = { fetchedAt: t0, open: [], shelters: [{ name: "指定B" }] };
  assert.equal(shelterEntryModel(designatedOnly, t0), null,
    "開設中が無ければ、指定の一覧があっても入口を出してはいけない");
  assert.equal(shelterEntryModel({ fetchedAt: t0, open: [], shelters: [] }, t0), null, "どちらも無ければ入口なし");
  assert.equal(shelterEntryModel(withOpen, t0 + 30 * 60 * 1000 + 1), null, "30分を超えたデータで入口を出してはいけない");
  assert.equal(shelterEntryModel({ fetchedAt: null, open: [{ name: "x" }], shelters: [] }, t0), null,
    "取得失敗（fetchedAt=null）で入口を出してはいけない");
  assert.equal(shelterVisibleData(null, t0), null);
}

// 並び替えと距離・時刻の表示。
{
  const position = { lat: 32.819851, lon: 130.720212 }; // サンライフ熊本の位置
  const list = [
    { name: "遠い", lat: 32.788124, lon: 130.707608 },
    { name: "同じ場所", lat: 32.819851, lon: 130.720212 },
  ];
  const sorted = shelterSorted(list, position);
  assert.equal(sorted[0].name, "同じ場所", "現在地が分かれば近い順のはず");
  assert.equal(sorted[0].distance, 0);
  assert.equal(shelterEntryLabel(sorted[0]), "近いところ：同じ場所（約10m）");
  assert.equal(shelterEntryLabel(shelterSorted(list, null)[0]), "遠い");
  assert.equal(shelterSorted(list, null)[0].name, "遠い", "現在地が無ければ元の順を保つはず");
  assert.equal(shelterDistanceLabel(0), "約10m");
  assert.equal(shelterDistanceLabel(850), "約850m");
  assert.equal(shelterDistanceLabel(2400), "約2.4km");
  assert.equal(shelterDistanceLabel(null), "");
  const now = Date.parse("2026-12-07T06:15:00+09:00");
  assert.equal(shelterStartedLabel(Date.parse("2026-12-06T21:20:00+09:00"), now), "12月6日 21:20");
  assert.equal(shelterStartedLabel(Date.parse("2026-12-07T05:40:00+09:00"), now), "05:40");
  assert.equal(shelterStartedLabel(null, now), "");
}

// --- 配線（index.html・各JS・CSS） ---
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const workerSource = await readFile(new URL("../src/worker.js", import.meta.url), "utf8");
assert.ok(html.includes('id="shelter-entry"'), "通常モードの入口（#shelter-entry）が index.html にない");
assert.ok(html.indexOf('id="bousai-banner"') < html.indexOf('id="shelter-entry"')
  && html.indexOf('id="shelter-entry"') < html.indexOf('id="alerts"'),
  "避難所の入口は防災の帯の直下に置くはず");
assert.ok(html.includes('id="shelter-panel"'), "通常モードの一覧（#shelter-panel）が index.html にない");
assert.ok(html.includes('id="simple-shelter"'), "かんたんモードの入口（#simple-shelter）が index.html にない");
assert.ok(html.indexOf('id="simple-bousai"') < html.indexOf('id="simple-shelter"')
  && html.indexOf('id="simple-shelter"') < html.indexOf('id="simple-dests"'),
  "かんたんモードの入口は帯の下・行き先ボタンより上に置くはず");
assert.ok(homeSource.includes('getJson("/api/shelters")'), "home.js が /api/shelters を取っていない");
assert.ok(!homeSource.includes("指定避難所・指定緊急避難場所の一覧です"),
  "指定の一覧への入口文言が残っている（開設中が無い時は入口自体を出さないはず）");
assert.ok(!homeSource.includes('"designated"'),
  "画面側に指定モードの出し分けが残っている");
assert.ok(homeSource.includes("出典：熊本県防災ポータル"), "出典表示が無い");
assert.ok(placesSource.includes("async function openShelterMap"), "避難所の地図（openShelterMap）が places.js にない");
// 各カードの地図バッチ：押すと、その避難所を中心に地図が開く。
assert.ok(homeSource.includes("shelter-map-icon-btn"), "避難所カードに地図バッチがない");
assert.ok(homeSource.includes("を地図で見る"), "地図バッチの aria-label（○○を地図で見る）がない");
assert.ok(homeSource.includes("openShelterMap(shelterMapItems(sorted), item)"),
  "地図バッチが対象の避難所を渡して地図を開いていない");
assert.ok(placesSource.includes("focusItem = null"), "openShelterMap が中心の避難所を受け取っていない");
assert.ok(placesSource.includes("placeMap.setView([focus.lat, focus.lon], 16)"),
  "地図が対象の避難所を中心に開いていない");
assert.ok(placesSource.includes("focusMarker.openPopup()"),
  "中心の避難所のポップアップが開いていない");
assert.ok(placesSource.includes("ensurePlaceMap();"), "地図の初期化が ensurePlaceMap に寄っていない");
assert.ok(simpleSource.includes("paintSimpleShelter()"), "かんたんホームが避難所の入口を描いていない");
assert.ok(workerSource.includes('"/api/shelters"'), "Worker に /api/shelters の経路が無い");
for (const cls of ["shelter-entry-card", "shelter-card", "simple-shelter-card", "map-pin-shelter", "shelter-map-icon-btn"]) {
  assert.ok(css.includes(`.${cls}`), `.${cls} が CSS にない`);
}

console.log("test-shelters: ok");
