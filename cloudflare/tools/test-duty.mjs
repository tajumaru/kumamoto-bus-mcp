// 休日当番医（熊本市）のテスト。
// - Worker の解析（parseMedicalDutyHtml / parseDentalDutyHtml /
//   parseMedicalScheduleHtml）は、実際の公開ページから抜いた表の
//   断片で検証する（PC用とモバイル用で同じ表が2回出ること、見出し行を
//   拾わないこと、歯科は熊本市の行と対象日だけを取ること、予定ページは
//   セレクト先頭の日付と表を取ること）
// - fetchDutyDoctors は取得を差し替えて、医科の失敗は例外、歯科の
//   失敗は医科だけで返すこと、住所→座標（国土地理院）が付くこと、
//   当番日でない日は予定ページから次の当番日分を返すことを見る
// - 詳細ページのリンクは経路で違う（本日ページ=detail.php、予定
//   ページ=detail2.php）ので、両経路で電話が付くことも見る
// - 通常モードの入口と専用画面、病院検索、かんたんモードの表示条件を検証する。
import { strictElements } from "./strict-elements.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  parseMedicalDutyHtml, parseDentalDutyHtml, fetchDutyDoctors, parseMedicalDetailHtml,
  parseMedicalScheduleHtml, dutyMedicalPhonesMissing,
  dutyFacilityRecord, dutyFacilityChanged, geocodeDutyAddress,
} from "../src/worker.js";
import worker from "../src/worker.js";

// --- 医科ページの断片（実際の schedule.php の表組みそのまま） ---
const medicalHtml = `
<h4>■ 中央区 ■</h4>
<table class="table table-hover">
  <thead class="table-light">
    <tr><th class="col-1">No</th><th class="col-3">施設名</th><th class="col-1">科目</th><th class="col-1">診療時間</th><th class="col-6">住所</th></tr>
  </thead>
  <tbody>
    <tr>
      <th>1</th>
      <td><a href="detail2.php?serialNo=2666" target="_blank"><h5>みらい小児科クリニック</h5></a></td>
      <td><h5>小</h5></td>
      <td>9:00~17:00</td>
      <td>熊本市中央区新大江1-12-16　</td>
    </tr><tr>
      <th>2</th>
      <td><a href="detail2.php?serialNo=2669" target="_blank"><h5>直海内科クリニック</h5></a></td>
      <td><h5>内</h5></td>
      <td>9:00~17:00</td>
      <td>熊本市中央区本山町78　</td>
    </tr>
  </tbody>
</table>
<h4>■ 東区 ■</h4>
<table class="table table-hover">
  <tbody>
    <tr>
      <th>1</th>
      <td><a href="detail2.php?serialNo=2665" target="_blank"><h5>いんでレディースクリニック</h5></a></td>
      <td><h5>産・婦</h5></td>
      <td>9:00~17:00</td>
      <td>熊本市東区新生2-3-6　</td>
    </tr>
  </tbody>
</table>
<div class="d-lg-none">
<h4>■ 中央区 ■</h4>
<table class="table table-hover">
  <tbody>
    <tr>
      <th>1</th>
      <td><a href="detail2.php?serialNo=2666" target="_blank"><h5>みらい小児科クリニック</h5></a></td>
      <td><h5>小</h5></td>
      <td>9:00~17:00</td>
      <td>熊本市中央区新大江1-12-16　</td>
    </tr><tr>
      <th>2</th>
      <td><a href="detail2.php?serialNo=2669" target="_blank"><h5>直海内科クリニック</h5></a></td>
      <td><h5>内</h5></td>
      <td>9:00~17:00</td>
      <td>熊本市中央区本山町78　</td>
    </tr>
  </tbody>
</table>
</div>`;

{
  const entries = parseMedicalDutyHtml(medicalHtml);
  assert.equal(entries.length, 3, "PC用とモバイル用の重複は1件に寄せる");
  assert.deepEqual(entries[0], {
    ward: "中央区", name: "みらい小児科クリニック", subject: "小",
    hours: "9:00~17:00", address: "熊本市中央区新大江1-12-16",
    serial: "2666", detailPage: "detail2.php",
  });
  assert.equal(entries[2].ward, "東区");
  assert.equal(entries[2].subject, "産・婦");
}

{
  // 当番制でない日は表が空（見出しだけ）なので0件になる。
  const empty = parseMedicalDutyHtml(
    "<p>本日は当番医制ではありません。</p><h4>■ 中央区 ■</h4><table><thead><tr><th>No</th><th>施設名</th><th>科目</th><th>診療時間</th><th>住所</th></tr></thead></table>");
  assert.deepEqual(empty, []);
  // 構造が変わって表が無くても例外にせず空を返す。
  assert.deepEqual(parseMedicalDutyHtml("<html><body>準備中</body></html>"), []);
}

// --- 予定ページの断片（実際の schedule.php の組みそのまま。
// 表は本日ページと同じものが続く） ---
const scheduleHtml = `
<h3>今後の休日当番医（予定）</h3>
<h5>2026年12月05日現在</h5>
<form method="post" action="">
<select class="form-select form-select-lg" name="search_date" onChange="submit()">
<option selected value="">
    2026/12/06&nbsp;日曜日                      </option>
<option value="12/13/2026">
    2026/12/13&nbsp;日曜日                        </option>
</select>
</form>
${medicalHtml}`;

{
  const schedule = parseMedicalScheduleHtml(scheduleHtml);
  assert.equal(schedule.date, "2026-12-06", "セレクト先頭（選択中）の日が直近の当番日");
  assert.equal(schedule.entries.length, 3, "予定ページの表も本日ページと同じに読める");
  assert.equal(schedule.entries[0].serial, "2666", "詳細ページの番号も拾う");
  assert.equal(schedule.entries[0].detailPage, "detail2.php",
    "予定ページの詳細リンクは detail2.php");
  // セレクトが無い・壊れている時は date を null にして空を返す。
  assert.deepEqual(parseMedicalScheduleHtml("<html><body>準備中</body></html>"),
    { date: null, entries: [] });
}

// --- 歯科ページの断片（実際の kuma8020.com/touban の表組みそのまま） ---
const dentalHtml = `
<table><tbody>
<tr><th colspan="5">2026年12月6日（日）の救急診療</th></tr>
<tr><td>熊本市</td><td>三隅歯科クリニック</td><td>熊本市東区長嶺南4-11-143</td><td>096-374-6480</td><td>10時〜16時</td></tr>
<tr><td>熊本市</td><td>中嶋安田歯科医院</td><td>熊本市北区高平3-11-58</td><td>096-223-5071</td><td>18時～23時</td></tr>
<tr><td>菊池郡市</td><td>中山歯科医院</td><td>菊池市泗水町豊水3514</td><td>0968-38-2401</td><td>10時〜16時</td></tr>
<tr><th colspan="5">2026年12月13日（日）の救急診療</th></tr>
<tr><td>熊本市</td><td>みやざき歯科クリニック</td><td>熊本市南区白藤3-2-100</td><td>096-288-4700</td><td>10時〜16時</td></tr>
</tbody></table>`;

{
  const entries = parseDentalDutyHtml(dentalHtml, "2026-12-06");
  assert.equal(entries.length, 2, "対象日の熊本市の行だけを取る");
  assert.deepEqual(entries[0], {
    name: "三隅歯科クリニック", subject: "歯科",
    address: "熊本市東区長嶺南4-11-143", phone: "096-374-6480", hours: "10:00~16:00",
  });
  assert.equal(entries[1].hours, "18:00~23:00", "〜と～の両方を ~ にそろえる");
  assert.deepEqual(parseDentalDutyHtml(dentalHtml, "2026-12-07"), [], "当番の無い日は0件");
}

// --- 医科の詳細ページの断片（実際の detail2.php の表組みそのまま） ---
const detailHtml = `
<table>
  <thead class="table-light"><tr><th colspan="2">電話番号</th></tr></thead>
  <tbody><tr><td colspan="2">096-361-3939</td></tr></tbody>
  <thead class="table-light"><tr><th colspan="2">施設から受診者へのお知らせ</th></tr></thead>
  <tbody><tr><td colspan="2"><p>予約診療をおこなっています</p>
<p>当院のホームページで予約方法をご確認ください</p>
<p><a title="みらい小児科クリニック" href="https://miraiclinic.jp/" target="_blank" rel="noopener">ホームページはこちら</a></p></td></tr></tbody>
</table>`;

{
  const detail = parseMedicalDetailHtml(detailHtml);
  assert.equal(detail.phone, "096-361-3939");
  assert.equal(detail.notice,
    "予約診療をおこなっています 当院のホームページで予約方法をご確認ください",
    "お知らせ末尾のリンク文字は落とす");
  assert.deepEqual(parseMedicalDetailHtml("<html><body>詳細なし</body></html>"),
    { phone: "", notice: "" }, "読めない詳細は空で返す");
  // 元データの空欄表現はお知らせなしとして扱う（実データで確認）。
  for (const blank of ["施設からのお知らせはありません。", "default_info"]) {
    const html = `<table><thead><tr><th colspan="2">施設から受診者へのお知らせ</th></tr></thead>` +
      `<tbody><tr><td colspan="2">${blank}</td></tr></tbody></table>`;
    assert.equal(parseMedicalDetailHtml(html).notice, "", `空欄表現「${blank}」は出さない`);
  }
}

// --- fetchDutyDoctors（取得を差し替え） ---
const sundayMs = Date.UTC(2026, 11, 6, 1, 0, 0); // JST 2026-12-06 10:00
function mockFetcher({ medicalOk = true, dentalOk = true } = {}) {
  return async url => {
    const target = String(url);
    if (target.includes("detail2.php")) {
      // serialNo=2666 の施設だけ詳細（電話・お知らせ）がある体にする。
      return target.includes("serialNo=2666")
        ? { ok: true, text: async () => detailHtml }
        : { ok: true, text: async () => "<html><body>詳細なし</body></html>" };
    }
    if (target.includes("kumamoto-city-medical")) {
      return medicalOk
        ? { ok: true, text: async () => medicalHtml }
        : { ok: false, status: 503, text: async () => "" };
    }
    if (target.includes("kuma8020")) {
      if (!dentalOk) throw new Error("network");
      return { ok: true, text: async () => dentalHtml };
    }
    if (target.includes("msearch.gsi.go.jp")) {
      return { ok: true, json: async () => [{ geometry: { coordinates: [130.73, 32.79] } }] };
    }
    throw new Error(`想定外の取得: ${target}`);
  };
}

{
  const result = await fetchDutyDoctors(mockFetcher(), sundayMs);
  assert.equal(result.date, "2026-12-06");
  assert.equal(result.medical.length, 3);
  assert.equal(result.dental.length, 2);
  assert.equal(result.dentalOk, true);
  assert.equal(result.medical[0].lat, 32.79, "住所から座標が付く");
  assert.equal(result.medical[0].lon, 130.73);
  assert.equal(result.dental[1].lat, 32.79);
  assert.equal(result.medical[0].phone, "096-361-3939", "詳細ページから電話番号が付く");
  assert.ok(result.medical[0].notice.includes("予約診療"), "詳細ページからお知らせが付く");
  assert.ok(!("serial" in result.medical[0]), "詳細の番号は返すデータに残さない");
  assert.equal(result.medical[1].phone, undefined, "詳細が読めない施設は電話なしのまま");
}

{
  const result = await fetchDutyDoctors(mockFetcher({ dentalOk: false }), sundayMs);
  assert.equal(result.dentalOk, false, "歯科の失敗は dentalOk で知らせる");
  assert.deepEqual(result.dental, []);
  assert.equal(result.medical.length, 3, "歯科が失敗しても医科は返す");
}

await assert.rejects(
  () => fetchDutyDoctors(mockFetcher({ medicalOk: false }), sundayMs),
  "医科が取れなければ例外にする",
);

{
  // 当番日当日は本日ページだけで返し、予定ページは引かない。
  const fetcher = async url => {
    if (String(url).includes("schedule.php")) {
      throw new Error("当日は予定ページを引かない");
    }
    return mockFetcher()(url);
  };
  const result = await fetchDutyDoctors(fetcher, sundayMs);
  assert.equal(result.date, "2026-12-06", "当日は当日が対象日");
  assert.equal(result.medical.length, 3);
}

// --- 前日（土曜）は予定ページから翌日分を返す ---
const saturdayMs = Date.UTC(2026, 11, 5, 1, 0, 0); // JST 2026-12-05 10:00（土）
function mockSaturdayFetcher() {
  const requested = [];
  const fetcher = async url => {
    const target = String(url);
    requested.push(target);
    if (target.includes("detail2.php")) {
      return target.includes("serialNo=2666")
        ? { ok: true, text: async () => detailHtml }
        : { ok: true, text: async () => "<html><body>詳細なし</body></html>" };
    }
    if (target.includes("schedule.php")) {
      return { ok: true, text: async () => scheduleHtml };
    }
    if (target.includes("kumamoto-city-medical")) {
      // 土曜の本日ページは当番の表が無い。
      return { ok: true, text: async () => "<html><body><p>本日は当番医制ではありません。</p></body></html>" };
    }
    if (target.includes("kuma8020")) {
      return { ok: true, text: async () => dentalHtml };
    }
    if (target.includes("msearch.gsi.go.jp")) {
      return { ok: true, json: async () => [{ geometry: { coordinates: [130.73, 32.79] } }] };
    }
    throw new Error(`想定外の取得: ${target}`);
  };
  fetcher.requested = requested;
  return fetcher;
}

{
  const fetcher = mockSaturdayFetcher();
  const result = await fetchDutyDoctors(fetcher, saturdayMs);
  assert.equal(result.date, "2026-12-06", "土曜は翌日の当番日が対象日になる");
  assert.equal(result.medical.length, 3, "予定ページから翌日分の医科が取れる");
  assert.equal(result.dental.length, 2, "歯科も翌日分を取る");
  assert.equal(result.medical[0].phone, "096-361-3939",
    "予定分でも詳細ページから電話番号が付く");
  assert.equal(result.medical[0].lat, 32.79, "予定分でも住所から座標が付く");
  assert.ok(fetcher.requested.some(url => url.includes("schedule.php")),
    "本日ページが空の時は予定ページを取得する");
}

{
  const mondayMs = Date.UTC(2026, 10, 30, 0);
  const result = await fetchDutyDoctors(mockSaturdayFetcher(), mondayMs);
  assert.equal(result.date, "2026-12-06", "月曜から6日先の当番医が取れる");
  assert.equal(result.medical.length, 3);
  assert.equal(result.dental.length, 2);
}

// --- 当日（本日ページ経由）は詳細リンクが detail.php になる ---
// 実際の on_duty.php の表組みそのまま（末尾に待ち時間の列が付き、
// 施設名のリンクは detail2.php でなく detail.php を指す）。
const todayHtml = `
<h4>■ 中央区 ■</h4>
<table class="table table-hover">
  <thead class="table-light">
    <tr><th class="col-1">No</th><th class="col-3">施設名</th><th class="col-1">科目</th><th class="col-1">診療時間</th><th class="col-3">住所</th><th class="col-3">待ち時間（あくまで目安です）</th></tr>
  </thead>
  <tbody>
    <tr>
      <th>1</th>
      <td><a href="detail.php?serialNo=2666" target="_blank"><h5>みらい小児科クリニック</h5></a></td>
      <td><h5>小</h5></td>
      <td>9:00~17:00</td>
      <td>熊本市中央区新大江1-12-16　</td>
      <td>&nbsp;当院のホームページよりご予約ください</td>
    </tr><tr>
      <th>2</th>
      <td><a href="detail.php?serialNo=2669" target="_blank"><h5>直海内科クリニック</h5></a></td>
      <td><h5>内</h5></td>
      <td>9:00~17:00</td>
      <td>熊本市中央区本山町78　</td>
      <td>&nbsp;現在待ち時間は表示しておりません</td>
    </tr>
  </tbody>
</table>`;

{
  const entries = parseMedicalDutyHtml(todayHtml);
  assert.equal(entries.length, 2, "本日ページの表（待ち時間の列つき）も読める");
  assert.equal(entries[0].serial, "2666", "本日ページでも詳細の番号を拾う");
  assert.equal(entries[0].detailPage, "detail.php",
    "本日ページの詳細リンクは detail.php");
}

function mockTodayFetcher() {
  const requested = [];
  const fetcher = async url => {
    const target = String(url);
    requested.push(target);
    if (/detail2?\.php/.test(target)) {
      return target.includes("serialNo=2666")
        ? { ok: true, text: async () => detailHtml }
        : { ok: true, text: async () => "<html><body>詳細なし</body></html>" };
    }
    if (target.includes("on_duty.php")) {
      return { ok: true, text: async () => todayHtml };
    }
    if (target.includes("kuma8020")) {
      return { ok: true, text: async () => dentalHtml };
    }
    if (target.includes("msearch.gsi.go.jp")) {
      return { ok: true, json: async () => [{ geometry: { coordinates: [130.73, 32.79] } }] };
    }
    throw new Error(`想定外の取得: ${target}`);
  };
  fetcher.requested = requested;
  return fetcher;
}

{
  const fetcher = mockTodayFetcher();
  const result = await fetchDutyDoctors(fetcher, sundayMs);
  assert.equal(result.date, "2026-12-06");
  assert.equal(result.medical.length, 2);
  assert.equal(result.medical[0].phone, "096-361-3939",
    "当日分でも詳細ページ（detail.php）から電話番号が付く");
  assert.ok(result.medical[0].notice.includes("予約診療"),
    "当日分でも詳細ページからお知らせが付く");
  assert.equal(result.medical[1].phone, undefined,
    "詳細が読めない施設は電話なしのまま（応答全体は落とさない）");
  assert.ok(fetcher.requested.some(url => url.includes("detail.php?serialNo=2666")),
    "詳細は本日ページのリンク先（detail.php）を取りに行く");
  assert.ok(!fetcher.requested.some(url => url.includes("detail2.php")),
    "当日分で detail2.php は取りに行かない");
  assert.ok(!("serial" in result.medical[0]) && !("detailPage" in result.medical[0]),
    "詳細の番号とリンク先は返すデータに残さない");
}

// --- 施設の記憶（名前・住所・電話・座標の差分判定） ---
{
  const base = { name: "A医院", address: "熊本市中央区1-1", phone: "096-111-1111", lat: 32.8, lon: 130.7 };
  assert.equal(dutyFacilityChanged(null, base), true, "覚えていない施設は新しい");
  assert.equal(dutyFacilityChanged(base, { ...base }), false, "全項目同じなら変わっていない");
  // 本人の指示：差分は全項目のいずれかで判定する。1項目だけの
  // 違いでも「変わった」として新しい方で上書きする。
  for (const [field, value] of [
    ["name", "B医院"], ["address", "熊本市中央区2-2"], ["phone", "096-222-2222"],
    ["lat", 32.9], ["lon", 130.8],
  ]) {
    assert.equal(dutyFacilityChanged(base, { ...base, [field]: value }), true,
      `${field} だけの差分でも変わったことにする`);
  }
  assert.equal(dutyFacilityChanged(base,
    { name: base.name, address: base.address, lat: 32.8, lon: 130.7 }), true,
    "電話が消えたのも差分として扱う");
  assert.equal(dutyFacilityRecord({ name: "A医院", address: "熊本市中央区1-1" }), null,
    "電話も座標も無い施設は覚えない");
  assert.deepEqual(
    dutyFacilityRecord({ name: "A医院", address: "熊本市中央区1-1", phone: "096-111-1111" }),
    { name: "A医院", address: "熊本市中央区1-1", phone: "096-111-1111" });
}

// --- fetchDutyDoctors と施設の記憶の連携 ---
function mockRecordingFetcher() {
  const requested = [];
  const fetcher = async url => {
    const target = String(url);
    requested.push(target);
    if (target.includes("detail2.php")) {
      return target.includes("serialNo=2666")
        ? { ok: true, text: async () => detailHtml }
        : { ok: true, text: async () => "<html><body>詳細なし</body></html>" };
    }
    if (target.includes("kumamoto-city-medical")) {
      return { ok: true, text: async () => medicalHtml };
    }
    if (target.includes("kuma8020")) {
      return { ok: true, text: async () => dentalHtml };
    }
    if (target.includes("msearch.gsi.go.jp")) {
      return { ok: true, json: async () => [{ geometry: { coordinates: [130.73, 32.79] } }] };
    }
    throw new Error(`想定外の取得: ${target}`);
  };
  fetcher.requested = requested;
  fetcher.geocodedAddresses = () => requested
    .filter(url => url.includes("msearch.gsi.go.jp"))
    .map(url => decodeURIComponent(url.split("?q=")[1]));
  return fetcher;
}

function fakeMemory(initial = {}) {
  const map = new Map(Object.entries(initial));
  const savedCalls = [];
  return {
    map, savedCalls,
    async load() { return new Map(map); },
    async save(records) {
      savedCalls.push(records);
      for (const record of records) map.set(record.name, record);
    },
  };
}

const miraiKnown = {
  name: "みらい小児科クリニック", address: "熊本市中央区新大江1-12-16",
  phone: "096-361-3939", lat: 32.8, lon: 130.75,
};

{
  // 記憶からの補完：住所が一致する施設は電話・座標を記憶から補い、
  // 詳細ページも住所検索も取りに行かない。変わっていない施設は
  // 書き戻さない。
  const fetcher = mockRecordingFetcher();
  const memory = fakeMemory({ "みらい小児科クリニック": miraiKnown });
  const result = await fetchDutyDoctors(fetcher, sundayMs, memory);
  assert.equal(result.medical[0].phone, "096-361-3939", "電話は記憶から補う");
  assert.equal(result.medical[0].lat, 32.8, "座標は記憶から補う（住所検索の値と区別できる値）");
  assert.equal(result.medical[0].lon, 130.75);
  assert.equal(result.medical[0].notice, undefined,
    "詳細を取りに行かない施設はお知らせが付かない");
  assert.ok(!fetcher.requested.some(url => url.includes("serialNo=2666")),
    "電話が記憶にある施設は詳細ページを取りに行かない");
  assert.ok(!fetcher.geocodedAddresses().includes("熊本市中央区新大江1-12-16"),
    "座標が記憶にある施設は住所検索をしない");
  assert.ok(fetcher.requested.some(url => url.includes("serialNo=2669")),
    "記憶に無い施設は従来どおり詳細を取りに行く");
  assert.equal(memory.savedCalls.length, 1, "書き戻しは1回");
  const savedNames = memory.savedCalls[0].map(record => record.name);
  assert.ok(!savedNames.includes("みらい小児科クリニック"),
    "変わっていない施設は書き戻さない");
  assert.deepEqual(new Set(savedNames), new Set([
    "直海内科クリニック", "いんでレディースクリニック", "三隅歯科クリニック", "中嶋安田歯科医院",
  ]), "新しく知った施設だけを覚える");
}

{
  // 記憶が空なら従来どおり全部取りに行き、取れた施設を全部覚える。
  const fetcher = mockRecordingFetcher();
  const memory = fakeMemory();
  const result = await fetchDutyDoctors(fetcher, sundayMs, memory);
  assert.equal(result.medical[0].phone, "096-361-3939", "記憶が無くても電話は従来どおり付く");
  assert.equal(memory.savedCalls.length, 1);
  assert.equal(memory.savedCalls[0].length, 5, "医科3件＋歯科2件を覚える");
  assert.deepEqual(memory.map.get("みらい小児科クリニック"), {
    name: "みらい小児科クリニック", address: "熊本市中央区新大江1-12-16",
    phone: "096-361-3939", lat: 32.79, lon: 130.73,
  }, "詳細の電話と住所検索の座標で覚える");
}

{
  // 覚えている内容と新しい内容が全項目一致すれば、書き戻しは
  // 一切しない（詳細も住所検索も記憶で省ける）。
  const fetcher = mockRecordingFetcher();
  const memory = fakeMemory({
    "みらい小児科クリニック": {
      name: "みらい小児科クリニック", address: "熊本市中央区新大江1-12-16",
      phone: "096-361-3939", lat: 32.79, lon: 130.73,
    },
    "直海内科クリニック": {
      name: "直海内科クリニック", address: "熊本市中央区本山町78", lat: 32.79, lon: 130.73,
    },
    "いんでレディースクリニック": {
      name: "いんでレディースクリニック", address: "熊本市東区新生2-3-6", lat: 32.79, lon: 130.73,
    },
    "三隅歯科クリニック": {
      name: "三隅歯科クリニック", address: "熊本市東区長嶺南4-11-143",
      phone: "096-374-6480", lat: 32.79, lon: 130.73,
    },
    "中嶋安田歯科医院": {
      name: "中嶋安田歯科医院", address: "熊本市北区高平3-11-58",
      phone: "096-223-5071", lat: 32.79, lon: 130.73,
    },
  });
  const result = await fetchDutyDoctors(fetcher, sundayMs, memory);
  assert.equal(result.medical.length, 3);
  assert.equal(memory.savedCalls.length, 0, "変わっていなければ書き戻さない");
  assert.equal(fetcher.geocodedAddresses().length, 0, "全施設の座標が記憶でまかなえる");
  assert.ok(!fetcher.requested.some(url => url.includes("serialNo=2666")),
    "電話まで記憶にある施設は詳細を取りに行かない");
  assert.ok(fetcher.requested.some(url => url.includes("serialNo=2669")),
    "電話が未記憶の施設は詳細を取りに行く（結果が同じなら書き戻さない）");
}

{
  // 住所が変わっていたら記憶で補わず、取り直して新しい方で上書き。
  const fetcher = mockRecordingFetcher();
  const memory = fakeMemory({
    "みらい小児科クリニック": {
      name: "みらい小児科クリニック", address: "熊本市中央区大江1-1-1",
      phone: "096-000-0000", lat: 32.1, lon: 130.1,
    },
  });
  const result = await fetchDutyDoctors(fetcher, sundayMs, memory);
  assert.equal(result.medical[0].phone, "096-361-3939",
    "住所が違う記憶の電話は使わず、詳細から取り直す");
  assert.equal(result.medical[0].lat, 32.79, "座標も住所検索で取り直す");
  const saved = memory.savedCalls.flat().find(record => record.name === "みらい小児科クリニック");
  assert.deepEqual(saved, {
    name: "みらい小児科クリニック", address: "熊本市中央区新大江1-12-16",
    phone: "096-361-3939", lat: 32.79, lon: 130.73,
  }, "新しい住所・電話・座標で上書きする");
}

{
  // 電話だけが未記憶（座標は記憶あり）なら詳細を取りに行き、
  // 電話の差分だけで上書き対象になる。
  const fetcher = mockRecordingFetcher();
  const memory = fakeMemory({
    "みらい小児科クリニック": {
      name: "みらい小児科クリニック", address: "熊本市中央区新大江1-12-16",
      lat: 32.79, lon: 130.73,
    },
  });
  const result = await fetchDutyDoctors(fetcher, sundayMs, memory);
  assert.equal(result.medical[0].phone, "096-361-3939");
  assert.ok(fetcher.requested.some(url => url.includes("serialNo=2666")),
    "電話が記憶に無ければ詳細を取りに行く");
  assert.ok(!fetcher.geocodedAddresses().includes("熊本市中央区新大江1-12-16"),
    "座標は記憶でまかなう");
  const saved = memory.savedCalls.flat().find(record => record.name === "みらい小児科クリニック");
  assert.equal(saved?.phone, "096-361-3939", "電話の差分だけで上書きする");
}

{
  // 記憶が壊れていても（読み書きが例外）、従来の取得で応答する。
  const broken = {
    async load() { throw new Error("memory read failed"); },
    async save() { throw new Error("memory write failed"); },
  };
  const result = await fetchDutyDoctors(mockRecordingFetcher(), sundayMs, broken);
  assert.equal(result.medical[0].phone, "096-361-3939",
    "記憶が壊れていても詳細から電話が付く");
  assert.equal(result.medical[0].lat, 32.79, "記憶が壊れていても座標が付く");
}

// --- 画面側の関数（poi.js / places.js / departures.js / core.js から切り出し） ---
const poiSource = await readFile(new URL("../public/js/poi.js", import.meta.url), "utf8");
const placesSource = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");
const departuresSource = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const coreSource = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");

function sliceBetween(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, `${startMark} が無い`);
  const end = source.indexOf(endMark, start);
  assert.ok(end >= 0, `${endMark} が無い`);
  return source.slice(start, end + endMark.length);
}

// 当番医の取得が終わらなくても時刻表の読み込みは始まる。
{
  const startup = await readFile(new URL("../public/js/startup.js", import.meta.url), "utf8");
  const start = new Function("loadDutyData", "getJson",
    sliceBetween(startup, "async function start()", "\n}\n") + "return start;");
  const calls = [];
  const pending = new Promise(() => {});
  const getJson = path => { calls.push(path); return pending; };
  void start(() => getJson("/api/duty"), getJson)();
  assert.deepEqual(calls, ["/api/duty", "./stops-lite.json"]);
  calls.length = 0;
  void start(undefined, getJson)();
  assert.deepEqual(calls, ["./stops-lite.json"]);
}

const clientFactory = new Function(
  "jst", "daySeconds",
  `${sliceBetween(coreSource, "const dakutenFold", "dakutenFold[ch]);")}\n` +
  `${sliceBetween(departuresSource, "function serviceDay", "\n}\n")}\n` +
  `${sliceBetween(departuresSource, "const jpHolidays", "]);")}\n` +
  `${sliceBetween(departuresSource, "const dowChars", ";")}\n` +
  `${sliceBetween(departuresSource, "function dowColorClass", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function poiMatchKey", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function isDutyDay", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyDayKeys", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyDateRelation", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyDateParts", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyDateLabel", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyDowColorClass", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyInShowWindow", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyReceptionEnded", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutySubjectMatches", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyMappable", "\n}\n")}\n` +
  `${sliceBetween(poiSource, "function dutyPlaceFor", "\n}\n")}\n` +
  "return { isDutyDay, dutyDateRelation, dutyDateParts, dutyDateLabel, dutyDowColorClass, dutyInShowWindow, dutyReceptionEnded, dutySubjectMatches, dutyMappable, dutyPlaceFor };",
);
const {
  isDutyDay, dutyDateRelation, dutyDateParts, dutyDateLabel, dutyDowColorClass, dutyInShowWindow, dutyReceptionEnded, dutySubjectMatches, dutyMappable, dutyPlaceFor,
} = clientFactory(9 * 3600, 86400);

{
  const realNow = Date.now;
  try {
    Date.now = () => Date.UTC(2026, 11, 5, 15, 0, 0); // JST 2026-12-06（日）
    assert.equal(isDutyDay(), true, "日曜は当番日");
    Date.now = () => Date.UTC(2026, 11, 4, 15, 0, 0); // JST 2026-12-05（土・祝日でない）
    assert.equal(isDutyDay(), false, "土曜は当番日でない");
    Date.now = () => Date.UTC(2026, 10, 22, 15, 0, 0); // JST 2026-11-23（月・勤労感謝の日）
    assert.equal(isDutyDay(), true, "平日の祝日も当番日");
    Date.now = () => Date.UTC(2026, 11, 6, 15, 0, 0); // JST 2026-12-07（月）
    assert.equal(isDutyDay(), false, "月曜は当番日でない");
  } finally {
    Date.now = realNow;
  }
}

{
  // 対象日と今日の関係と、見出しの切り替え（前日から見られる形）。
  const realNow = Date.now;
  try {
    Date.now = () => Date.UTC(2026, 11, 5, 1, 0, 0); // JST 2026-12-05（土）10:00
    assert.equal(dutyDateRelation("2026-12-05"), "today");
    assert.equal(dutyDateRelation("2026-12-06"), "tomorrow", "土曜から見た日曜は明日");
    assert.equal(dutyDateRelation("2026-12-13"), "later");
    assert.equal(dutyDateRelation("2026-12-04"), "past", "過去日は古いデータとして扱う");
    assert.equal(dutyDateRelation(undefined), "past");
    assert.equal(dutyDateLabel("2026-12-06"), "12月6日（日）");
    Date.now = () => Date.UTC(2026, 11, 5, 15);
    assert.equal(dutyDateRelation("2026-12-06"), "today", "当日は当日");
  } finally {
    Date.now = realNow;
  }
}

{
  // 当番医を出す対象日のゲート（今日か明日だけ出す。月曜に次の
  // 日曜分＝6日先が出てしまった 2026-12-07 の実機報告の固定）。
  const realNow = Date.now;
  try {
    Date.now = () => Date.UTC(2026, 11, 6, 15, 0, 0); // JST 2026-12-07（月）
    assert.equal(dutyInShowWindow("2026-12-07"), true, "今日の当番医は出す");
    assert.equal(dutyInShowWindow("2026-12-08"), true, "明日の当番医は出す（前日表示）");
    assert.equal(dutyInShowWindow("2026-12-09"), false, "明後日の当番医はまだ出さない");
    assert.equal(dutyInShowWindow("2026-12-13"), false,
      "次の日曜（6日先）の当番医はまだ出さない");
    assert.equal(dutyInShowWindow("2026-12-06"), false, "過去のデータは出さない");
    assert.equal(dutyInShowWindow(undefined), false, "日付が無ければ出さない");
    Date.now = () => Date.UTC(2026, 11, 5, 1, 0, 0); // JST 2026-12-05（土）10:00
    assert.equal(dutyInShowWindow("2026-12-06"), true,
      "土曜から見た日曜（明日）は出す");
    Date.now = () => Date.UTC(2026, 11, 6, 1, 0, 0); // JST 2026-12-06（日）10:00
    assert.equal(dutyInShowWindow("2026-12-06"), true, "当日は出す");
  } finally {
    Date.now = realNow;
  }
}

const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
{
  // 当日の当番医は、全部の受付が終わったら入口を出さない。判定は
  // 受付時間の後ろの時刻（終了時刻）で、その日いちばん遅い終了を使う。
  const realNow = Date.now;
  const jst = (h, m = 0) => Date.UTC(2026, 11, 5, 15, 0, 0) + (h * 60 + m) * 60000; // JST 2026-12-06（日）
  try {
    Date.now = () => jst(12);
    const medicalOnly = { date: "2026-12-06", medical: [{ hours: "9:00~17:00" }], dental: [] };
    assert.equal(dutyReceptionEnded(medicalOnly, jst(16, 59)), false, "終了前は出す");
    assert.equal(dutyReceptionEnded(medicalOnly, jst(17, 0)), true, "終了時刻で隠す");
    assert.equal(dutyReceptionEnded(medicalOnly, jst(21, 8)), true, "夜は隠す");
    const withDental = { date: "2026-12-06", medical: [{ hours: "9:00~17:00" }], dental: [{ hours: "10:00~16:00" }, { hours: "18:00~23:00" }] };
    assert.equal(dutyReceptionEnded(withDental, jst(21, 8)), false, "歯科の夜間が残っていれば出す");
    assert.equal(dutyReceptionEnded(withDental, jst(23, 0)), true, "いちばん遅い終了を過ぎたら隠す");
    assert.equal(dutyReceptionEnded({ date: "2026-12-07", medical: [{ hours: "9:00~17:00" }], dental: [] }, jst(21, 8)), false, "明日分は隠さない");
    assert.equal(dutyReceptionEnded({ date: "2026-12-06", medical: [{ hours: "時間未定" }], dental: [] }, jst(21, 8)), false, "時刻が読めない施設があれば隠さない");
    assert.equal(dutyReceptionEnded({ date: "2026-12-06", medical: [], dental: [] }, jst(21, 8)), false, "施設が無ければ隠さない");

    const box = { hidden: true };
    const button = {};
    const $ = strictElements({ "simple-duty": box, "simple-duty-open": button });
    assert.throws(() => $("unknown"), /未知のID: unknown/);
    const paint = new Function("$", "loadDutyData", "isDutyDay", "dutyInShowWindow",
      "dutyReceptionEnded", "dutyDateRelation",
      sliceBetween(simpleSource, "async function paintSimpleDutyButton", "\n}\n") +
      "return paintSimpleDutyButton;",
    )($, async () => medicalOnly,
      isDutyDay, dutyInShowWindow, dutyReceptionEnded, dutyDateRelation);
    Date.now = () => jst(16, 59);
    await paint();
    assert.equal(box.hidden, false, "受付中はかんたんホームに出す");
    assert.equal(button.textContent, "今日あいてる病院");
    Date.now = () => jst(17);
    await paint();
    assert.equal(box.hidden, true, "受付終了後はかんたんホームでも隠す");
  } finally {
    Date.now = realNow;
  }
}

{
  // 見出しの曜日の色分けは、帯・曜日ラベルと同じ対応にする
  // （日曜=赤系、祝日=赤系、土曜=青系、平日=無色。祝日は土曜より優先）。
  assert.equal(dutyDowColorClass("2026-12-06"), "dow-sun", "日曜は赤系");
  assert.equal(dutyDowColorClass("2026-11-23"), "dow-holiday", "平日の祝日も赤系");
  assert.equal(dutyDowColorClass("2025-05-03"), "dow-holiday", "土曜の祝日は赤系が優先");
  assert.equal(dutyDowColorClass("2026-12-05"), "dow-sat", "土曜は青系");
  assert.equal(dutyDowColorClass("2026-12-07"), "", "平日は無色");
}

{
  const medical = { kind: "medical", subject: "内・小" };
  const dental = { kind: "dental", subject: "歯科" };
  assert.equal(dutySubjectMatches(medical, ""), true);
  assert.equal(dutySubjectMatches(medical, "内科"), true);
  assert.equal(dutySubjectMatches(medical, "小児科"), true);
  assert.equal(dutySubjectMatches(medical, "外科"), false);
  assert.equal(dutySubjectMatches(medical, "歯科"), false);
  assert.equal(dutySubjectMatches(dental, "歯科"), true);
  assert.equal(dutySubjectMatches(dental, "内科"), false);
  assert.equal(dutySubjectMatches({ kind: "medical", subject: "整" }, "外科"), false,
    "整形外科の略号「整」は外科に含めない");
}

{
  const poiData = {
    hospital: [
      ["みらい小児科クリニック", 32.798, 130.730, undefined, undefined],
      ["城間クリニック", 32.8, 130.7, undefined, undefined],
    ],
  };
  assert.deepEqual(
    dutyPlaceFor({ name: "みらい小児科クリニック" }, poiData),
    { name: "みらい小児科クリニック", lat: 32.798, lon: 130.730 },
    "完全一致で座標が得られる",
  );
  assert.equal(dutyPlaceFor({ name: "無いクリニック" }, poiData), null);
  assert.equal(dutyPlaceFor({ name: "みらい小児科クリニック" }, null), null);
}

{
  // 地図に出せる施設か（カードの地図バッチの出し分け）：座標がある
  // 施設だけ。座標が無い・壊れた座標の施設にはバッチを出さない
  // （一覧のみ）。
  assert.equal(dutyMappable({ name: "A医院", lat: 32.8, lon: 130.7 }), true,
    "座標があれば地図に出せる");
  assert.equal(dutyMappable(null), false, "座標が無ければ地図に出ない");
  assert.equal(dutyMappable(undefined), false);
  assert.equal(dutyMappable({ name: "E医院", lat: NaN, lon: 130.7 }), false,
    "壊れた座標は地図に出ない");
  assert.equal(dutyMappable({ name: "F医院", lat: 32.8 }), false,
    "経度が欠けていれば地図に出ない");
}

// --- 通常ホームの当番医入口と専用画面 ---
{
  function node() {
    return {
      hidden: false, children: [], attributes: {}, listeners: {},
      classList: { add() {}, remove() {} },
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(type, handler) { this.listeners[type] = handler; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      get firstChild() { return this.children[0]; },
      focus() { this.focused = true; },
      scrollIntoView() { this.scrolled = true; },
    };
  }
  const ids = [
    "duty-view", "duty-title", "duty-view-list",
    "create-view", "create-title", "delay-record-view",
    "home-view", "settings-view", "settings-title", "bottom-bar", "bottom-home",
    "my-route-view", "my-route-title", "favorites-view", "favorites-title", "home-place-favs", "place-favs", "bottom-favorites",
    "bottom-settings-button", "place-query", "place-status", "places",
    "nearby", "nearby-heading", "place-actions", "route-panel", "route-time",
  ];
  const nodes = Object.fromEntries(ids.map(id => [id, node()]));
  const id = name => nodes[name];
  id("bottom-bar").querySelectorAll = () =>
    [id("bottom-home"), id("bottom-settings-button")].filter(tab => tab.attributes["aria-current"]);
  id("duty-view").hidden = true;
  id("create-view").hidden = true;
  id("delay-record-view").hidden = true;
  id("settings-view").hidden = true;
  id("my-route-view").hidden = true;
  id("favorites-view").hidden = true;
  const window = { scrollY: 240, scrollTo({ top }) { this.scrollY = top; } };
  const hospital = {
    name: "A医院", subject: "内", address: "熊本市", hours: "9:00~17:00",
    phone: "096-111-1111", lat: 32.8, lon: 130.7,
  };
  let payload = { date: "2026-12-06", medical: [hospital] };
  let selected;
  let finishPoiLoad;
  const factory = new Function(
    "$", "window", "document", "element", "loadDutyData", "loadPoiData", "showNearby",
    "isDutyDay", "dutyDateRelation", "dutyDateParts", "dutyDateLabel", "dutyDowColorClass",
    "dutySubjectMatches", "dutyMappable", "dutyReceptionEnded",
    `let simpleMode = false, dutySubjectFilter = "", lastPosition = null;
    let routeDestination, routeOrigin, selection;
    const data = {}, poiCategories = { hospital: { label: "病院" } };
    const poiCategoryCenter = async () => ({ center: {}, centerNote: "現在地" });
    const poiCategoryResults = async () => [{ name: "通常の病院" }];
    const appendPoiCategoryItems = (list, items) => list.append(...items);
    const beginPlaceSearch = () => new AbortController();
    const clearStatusError = () => {};
    const paintHomeSettings = () => {};
    ${sliceBetween(coreSource, "function button(", "\n}\n")}
    ${coreSource.slice(coreSource.indexOf("function selectBottomTab"))}
    ${sliceBetween(poiSource, "const dutySources", "];")}
    ${sliceBetween(poiSource, "const dutySubjectFilters", "];")}
    ${sliceBetween(poiSource, "function dutyHeadingChildren", "\n}\n")}
    ${sliceBetween(poiSource, "async function dutyItems", "\n}\n")}
    ${sliceBetween(poiSource, "function dutySourceLine", "\n}\n")}
    ${sliceBetween(poiSource, "async function availableDutyData", "function paintDutyList").slice(0, -"function paintDutyList".length)}
    ${sliceBetween(poiSource, "function paintDutyList", "\n}\n")}
    ${sliceBetween(poiSource, "function dutyEntryNode", "\n}\n")}
    ${sliceBetween(poiSource, "async function hasDutyToday", "\n}\n")}
    ${sliceBetween(poiSource, "function showDutySearchNotice", "\n}\n")}
    ${sliceBetween(poiSource, "async function categoryWordPlaces", "\n}\n")}
    ${sliceBetween(placesSource, "function updateRouteOptionsVisibility", "\n}\n")}
    ${sliceBetween(poiSource, "async function searchPoiCategory", "\n}\n")}
    const dowChars = [..."月火水木金土日"];
    return { dutyEntryNode, openDutyEntry, searchPoiCategory, categoryWordPlaces, enableSimpleMode: () => { simpleMode = true; } };`,
  );
  const { dutyEntryNode, openDutyEntry, searchPoiCategory, categoryWordPlaces, enableSimpleMode } = factory(
    id, window, { body: { classList: { contains: () => false } }, addEventListener() {} }, (tag, text, className) => Object.assign(node(), { tag, text, className }),
    async () => {
      if (!payload) throw new Error("取得失敗");
      return payload;
    },
    () => new Promise(resolve => { finishPoiLoad = () => resolve(null); }),
    place => {
      assert.equal(id("home-view").hidden, false, "行き先確定はホーム表示後");
      selected = place;
    },
    isDutyDay, dutyDateRelation, dutyDateParts, dutyDateLabel, dutyDowColorClass,
    dutySubjectMatches, dutyMappable, dutyReceptionEnded,
  );
  const realNow = Date.now;
  try {
    Date.now = () => Date.UTC(2026, 10, 30, 0); // 月曜、日曜まで6日
    const originalResult = { name: "検索結果" };
    id("place-query").value = "検索入力";
    id("places").append(originalResult);
    id("route-panel").hidden = false;

    const open = openDutyEntry();
    await new Promise(setImmediate);
    assert.equal(id("home-view").hidden, true);
    assert.equal(id("duty-view").hidden, false);
    assert.equal(id("bottom-home").attributes["aria-current"], "true");
    assert.equal(id("duty-title").focused, true);
    assert.equal(window.scrollY, 0);
    finishPoiLoad();
    await open;
    const list = id("duty-view-list").children.find(child => child.className === "duty-list");
    const card = list.children[0];
    assert.equal(list.children.length, 1);
    assert.equal(card.children[0].children[0].children[0].text, hospital.name);
    for (const address of ["", undefined, "熊本市"]) {
      const simpleCard = dutyEntryNode({ ...hospital, address }, null, null, true);
      assert.equal(simpleCard.children[1].text, address ? "内・9:00~17:00・熊本市" : "内・9:00~17:00");
    }
    const home = () => id("bottom-home").listeners.click({ currentTarget: id("bottom-home") });
    home();
    assert.equal(id("duty-view").hidden, true);
    assert.equal(window.scrollY, 240);

    const openForSettings = openDutyEntry();
    await new Promise(setImmediate);
    finishPoiLoad();
    await openForSettings;
    id("bottom-settings-button").listeners.click();
    assert.equal(id("duty-view").hidden, true);
    assert.equal(id("settings-view").hidden, false);
    home();
    assert.equal(id("home-view").hidden, false);
    assert.equal(window.scrollY, 240);
    assert.equal(id("place-query").value, "検索入力");
    assert.equal(id("places").firstChild, originalResult);
    assert.equal(id("route-panel").hidden, false);

    const reopen = openDutyEntry();
    await new Promise(setImmediate);
    finishPoiLoad();
    await reopen;
    const currentList = id("duty-view-list").children.find(child => child.className === "duty-list");
    currentList.firstChild.firstChild.firstChild.listeners.click();
    assert.equal(id("duty-view").hidden, true);
    assert.equal(selected.name, hospital.name);
    assert.equal(id("route-panel").scrolled, true);

    id("route-time").hidden = id("nearby").hidden = true;
    await searchPoiCategory("hospital");
    assert.equal(id("route-time").hidden, false, "カテゴリ検索で時間指定を戻す");
    assert.equal(id("nearby").hidden, false);
    assert.equal(id("nearby-heading").hidden, true);
    assert.equal(id("places").firstChild.name, "通常の病院");
    assert.equal((await categoryWordPlaces("hospital", new AbortController())).kind, "list");
    assert.equal(id("duty-view").hidden, true);

    Date.now = () => Date.UTC(2026, 11, 6, 0);
    await searchPoiCategory("hospital");
    assert.equal(id("places").children.length, 0, "当日分がある日は通常一覧を省く");
    assert.equal((await categoryWordPlaces("hospital", new AbortController())).kind, "dutyOnly");
    const noticeOpen = id("place-status").children[1].listeners.click();
    await new Promise(setImmediate);
    assert.equal(id("duty-view").hidden, false);
    home();
    finishPoiLoad();
    await noticeOpen;

    payload = { date: "2026-12-07", medical: [] };
    await openDutyEntry();
    assert.equal(id("duty-view").hidden, true, "空の一覧は案内しない");
    payload = { date: "2026-12-05", medical: [hospital] };
    await openDutyEntry();
    assert.equal(id("duty-view").hidden, true, "過去の一覧は案内しない");
    payload = null;
    await openDutyEntry();
    assert.equal(id("duty-view").hidden, true, "取得に失敗したら表示しない");
    payload = { date: "2026-12-07", medical: [hospital] };
    enableSimpleMode();
    await openDutyEntry();
    assert.equal(id("duty-view").hidden, true, "かんたんモードには通常の当番医画面を出さない");
  } finally {
    Date.now = realNow;
  }
}

// --- 配線（index.html / worker の経路） ---
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
assert.doesNotMatch(pageHtml, /id="duty-entry"/);
for (const id of [
  "duty-view", "duty-title", "duty-view-list", "simple-duty", "simple-duty-open", "simple-duty-view",
  "simple-duty-back", "simple-duty-title", "simple-duty-message", "simple-duty-list",
]) {
  assert.ok(pageHtml.includes(`id="${id}"`), `index.html に #${id} が無い`);
}
const workerSource = await readFile(new URL("../src/worker.js", import.meta.url), "utf8");
assert.ok(workerSource.includes('"/api/duty"'), "Worker に /api/duty の経路が無い");
assert.ok(workerSource.includes('"/internal/duty-memory"'),
  "RtStore に施設の記憶の内部エンドポイントが無い");
assert.ok(workerSource.includes("dutyFacilities"),
  "diag に施設の記憶の件数（観測用）が出ていない");
assert.ok(poiSource.includes("dutyHeadingChildren"), "見出しの組み立てが無い");
assert.ok(poiSource.includes("dutyDowColorClass(dateKey)"),
  "見出しの曜日の字に色クラスが付いていない");
assert.ok(!pageHtml.includes('id="duty-block"'), "検索結果から当番医ブロックを撤去する");
assert.ok(simpleSource.includes("明日あいてる病院"),
  "かんたんモードに前日のボタン文言が無い");
assert.ok(simpleSource.includes("paintSimpleDutyButton"),
  "かんたんモードの当番医ボタンの出し分けが無い");
assert.ok(simpleSource.includes("dutyInShowWindow(duty?.date)"),
  "かんたんモードの当番医表示で今日・明日のゲートを使う");

// --- 地図バッチ（通常モードのカードごと） ---
assert.ok(!poiSource.includes("地図で見る"),
  "ブロック一括の「地図で見る」ボタンは置かない");
assert.ok(!poiSource.includes("duty-map-open"),
  "一括ボタンの名残（duty-map-open）が残っている");
assert.ok(poiSource.includes("duty-map-btn"),
  "当番医カードに地図バッチが無い");
assert.ok(poiSource.includes("の地図を見る"),
  "地図バッチの aria-label が無い");
assert.ok(poiSource.includes("openDutyMap([{ entry, place }])"),
  "地図バッチがその施設だけを開いていない");
assert.ok(poiSource.includes("event.stopPropagation()"),
  "地図バッチのタップがカード側へ伝播してしまう");
assert.ok(placesSource.includes("function openDutyMap"),
  "places.js に当番医の地図を開く関数が無い");
assert.ok(placesSource.includes("行き方を見る"),
  "地図のポップアップに「行き方を見る」ボタンが無い");
assert.ok(placesSource.includes("selectDutyDestination({"),
  "地図からもホームの行き方へ進む");
assert.ok(placesSource.includes("当番医の地図"),
  "地図の見出しが当番医用になっていない");
assert.ok(!simpleSource.includes("openDutyMap"),
  "かんたんモードに当番医の地図は持ち込まない（設計原則）");

// --- かんたんモードの当番医カード（通常モードのカードと同じ形） ---
// 電話は両モードとも「電話する ○○」のボタン文言で、カードの中に
// 入る。かんたん側のカードと電話ボタンの形は style.css で固定する。
assert.ok(poiSource.includes("\"電話する \"") && poiSource.includes("\"tel-num\""),
  "電話ボタンが「電話する＋番号（折り返しなし）」の組み立てになっていない");
assert.ok(!poiSource.includes("`電話 ${entry.phone}`"),
  "かんたんモードだけ下線リンク時代の「電話 ○○」文言が残っている");
const styleSource = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.match(styleSource,
  /\.simple-duty-entry \{[^}]*background: white;[^}]*border-radius: 14px;/,
  "かんたんモードの当番医が通常モードと同じ白カードになっていない");
assert.match(styleSource,
  /\.simple-duty-tel \{[^}]*background: var\(--primary\);[^}]*color: var\(--primary-ink\);/,
  "かんたんモードの電話がカード内の黒いボタンになっていない");
assert.match(styleSource, /\.tel-num \{ white-space: nowrap; \}/,
  "電話番号の途中折り返しを防ぐ指定が無い");

// --- /api/duty のキャッシュ保存条件（2026-12-06 の事故の再発防止） ---
// 電話の付け方を直す #284 の前に作られた「医科の電話なし」応答が、
// 日付だけのキャッシュキーで残り続け、本番の一部拠点で TTL（3時間）
// の間ずっと配信された。対策は2つ：キャッシュキーに版を入れる／
// 劣化応答（医科が取れているのに電話が1件も無い）は保存しない。
{
  assert.equal(dutyMedicalPhonesMissing({ medical: [] }), false,
    "医科0件は劣化ではない");
  assert.equal(dutyMedicalPhonesMissing({ medical: [{ name: "A医院" }] }), true,
    "医科が取れているのに電話が全滅なら劣化");
  assert.equal(dutyMedicalPhonesMissing({
    medical: [{ name: "A医院" }, { name: "B医院", phone: "096-000-0000" }],
  }), false, "1件でも電話があれば劣化ではない");
}

// Worker の経路（/api/duty）を、取得と Cache API を差し替えて通す。
function fakeCacheApi() {
  const store = new Map();
  return {
    store,
    default: {
      async match(request) {
        const hit = store.get(request.url);
        return hit ? hit.clone() : undefined;
      },
      async put(request, response) {
        store.set(request.url, response);
      },
    },
  };
}
function routeFetcher({ detailPhone = true } = {}) {
  const requested = [];
  const fetcher = async url => {
    const target = String(url);
    requested.push(target);
    if (/detail2?\.php/.test(target)) {
      return new Response(
        detailPhone && target.includes("serialNo=2666")
          ? detailHtml
          : "<html><body>詳細なし</body></html>",
        { status: 200 });
    }
    if (target.includes("on_duty.php")) return new Response(todayHtml, { status: 200 });
    if (target.includes("kuma8020")) return new Response(dentalHtml, { status: 200 });
    if (target.includes("msearch.gsi.go.jp")) {
      return Response.json([{ geometry: { coordinates: [130.73, 32.79] } }]);
    }
    throw new Error(`想定外の取得: ${target}`);
  };
  fetcher.requested = requested;
  return fetcher;
}

const originalFetch = globalThis.fetch;
const originalCaches = globalThis.caches;
try {
  {
    // 正常な応答は版つきキーでキャッシュに入り、2回目は取り直さない。
    const cache = fakeCacheApi();
    globalThis.caches = cache;
    const fetcher = routeFetcher();
    globalThis.fetch = fetcher;
    const first = await worker.fetch(new Request("https://busdoko.test/api/duty"), {});
    const body1 = await first.json();
    assert.ok(body1.medical.some(entry => entry.phone), "正常時は電話が付く");
    assert.match(first.headers.get("Cache-Control"), /max-age=10800/,
      "正常時は長い TTL で返す");
    assert.equal(cache.store.size, 1, "正常な応答はキャッシュに保存される");
    const key = [...cache.store.keys()][0];
    assert.match(key, /\/api\/duty\/v\d+\/\d{8}$/, "キャッシュキーに版が入る");
    const callsAfterFirst = fetcher.requested.length;
    const second = await worker.fetch(new Request("https://busdoko.test/api/duty"), {});
    const body2 = await second.json();
    assert.equal(fetcher.requested.length, callsAfterFirst,
      "2回目はキャッシュから返し、元サイトを取り直さない");
    assert.deepEqual(body2.medical, body1.medical, "2回目も同じ内容が返る");
  }
  {
    // 劣化応答はキャッシュに入らず、短い TTL で返り、次の
    // リクエストでは取り直す（電話なしが残り続けない）。
    const cache = fakeCacheApi();
    globalThis.caches = cache;
    const fetcher = routeFetcher({ detailPhone: false });
    globalThis.fetch = fetcher;
    const first = await worker.fetch(new Request("https://busdoko.test/api/duty"), {});
    const body1 = await first.json();
    assert.ok(body1.medical.length > 0 && body1.medical.every(entry => !entry.phone),
      "劣化時は医科が取れていても電話が付かない");
    assert.equal(cache.store.size, 0, "劣化応答はキャッシュに保存しない");
    assert.match(first.headers.get("Cache-Control"), /max-age=300/,
      "劣化時は短い TTL で返す");
    const callsAfterFirst = fetcher.requested.length;
    await worker.fetch(new Request("https://busdoko.test/api/duty"), {});
    assert.ok(fetcher.requested.length > callsAfterFirst,
      "劣化時は次のリクエストで取り直す");
  }
  {
    // 旧形式のキー（版なし）に古い電話なし応答が残っていても引かない。
    const cache = fakeCacheApi();
    globalThis.caches = cache;
    const todayKey = new Date(Date.now() + 9 * 3600 * 1000)
      .toISOString().slice(0, 10).replaceAll("-", "");
    cache.store.set(
      `https://duty.internal/api/duty/${todayKey}`,
      Response.json({
        date: "2026-12-06", fetchedAt: 0,
        medical: [{ name: "古い応答", subject: "内", hours: "9:00~17:00", address: "熊本市中央区" }],
        dental: [], dentalOk: true,
      }));
    const fetcher = routeFetcher();
    globalThis.fetch = fetcher;
    const res = await worker.fetch(new Request("https://busdoko.test/api/duty"), {});
    const body = await res.json();
    assert.ok(body.medical.some(entry => entry.phone),
      "旧キーの電話なし応答は使わず、取り直して電話が付く");
  }
} finally {
  globalThis.fetch = originalFetch;
  if (originalCaches === undefined) delete globalThis.caches;
  else globalThis.caches = originalCaches;
}

{
  const fetcher = async () => Response.json([
    { properties: { title: "熊本市中央区新大江1-12-160" }, geometry: { coordinates: [130.71, 32.71] } },
    { properties: { title: "熊本市　中央区新大江１-12-16" }, geometry: { coordinates: [130.72, 32.72] } },
  ]);
  assert.deepEqual(await geocodeDutyAddress(fetcher, "熊本市中央区新大江1-12-16"),
    { lat: 32.72, lon: 130.72 });
  assert.deepEqual(await geocodeDutyAddress(fetcher, "熊本市中央区新大江1-12"),
    { lat: 32.71, lon: 130.71 });
}

{
  const dataSource = await readFile(new URL("../public/js/data.js", import.meta.url), "utf8");
  const extract = (source, start) => source.slice(source.indexOf(start), source.indexOf("\n}", source.indexOf(start)) + 2);
  let now = Date.parse("2026-12-05T23:50:00+09:00");
  let calls = 0;
  const load = new Function("Date", "fetch", `
    const jst = 32400, daySeconds = 86400;
    const serviceDay = t => ({ key: String(t) });
    let dutyDataPromise;
    ${extract(dataSource, "async function getJson(")}
    ${extract(poiSource, "function dutyDayKeys()")}
    ${extract(poiSource, "let dutyExpiresAt")}
    return loadDutyData;
  `)({ now: () => now }, async (url, options) => {
    assert.equal(url, "/api/duty");
    assert.equal(options.cache, "no-store");
    calls++;
    return Response.json(calls, { headers: {
      "Cache-Control": "public, max-age=" + (calls === 1 ? 300 : 10800), Age: "10",
    } });
  });
  const first = load();
  assert.equal(load(), first);
  assert.equal(await first, 1);
  now += 289999;
  assert.equal(await load(), 1);
  now++;
  assert.equal(await load(), 2);
  now += 309999;
  assert.equal(await load(), 2);
  now++;
  assert.equal(await load(), 3);
}

console.log("test-duty: ok");
