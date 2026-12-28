// 熊本バス4社の GTFS-RT TripUpdate に「運休の印」
// （schedule_relationship の CANCELED / SKIPPED）が現れるかを点検する。
//
// 2026-12-28 の調査で、4社の実フィード（TripUpdate 271件・
// StopTimeUpdate 10,615件）を全件走査したところ印は1件も無く、
// 現行の取り込み（worker.js の decodeFeed）もこの項目を読んでいない
// ことが分かった。つまり今は「運休が無い」のではなく「運休が
// 配信に乗ってきていない」状態で、台風・大雨の日などに印が
// 出始めるかどうかは誰も見ていない。その前提を確かめるのが
// この点検で、bus-cancellation-watch ワークフローから6時間ごとに
// 実行される。印が見つかった時だけ Issue に記録し、無ければ
// 静かに終わる。
//
// 走査は worker.js と同じ汎用 protobuf ワイヤ形式の読みで、
// 構造は GTFS-RT の定義どおり：
//   FeedMessage.entity(field 2) → FeedEntity.trip_update(field 3)
//   TripUpdate.trip(field 1) = TripDescriptor
//     schedule_relationship(field 6): 3 = CANCELED
//   TripUpdate.stop_time_update(field 2) = StopTimeUpdate
//     schedule_relationship(field 5): 1 = SKIPPED
//
// 使い方：
//   node tools/check-cancellation-marks.mjs
// 環境変数：
//   GITHUB_OUTPUT      … found=true/false を追記する（Actions 用）
//   CANCELLATION_BODY  … 印があった時に Issue 本文を書き出す先
//                          （既定 cancellation-body.md）
import { writeFileSync, appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// アプリ本体（worker.js の operators / loadFeed）と同じ4社・同じURL。
const OPERATORS = [
  { slug: "kumabus", name: "熊本バス" },
  { slug: "toshibus", name: "熊本都市バス" },
  { slug: "sankobus", name: "九州産交バス・産交バス" },
  { slug: "dentetsu", name: "熊本電鉄バス" },
];
const FEED_URL = slug =>
  `https://km.bus-vision.jp/realtime/${slug}_trip_update.bin?t=${Date.now()}`;
const MAX_EXAMPLES = 10;

// ---- 汎用 protobuf ワイヤ形式リーダー（worker.js の Reader と同じ流儀） ----
function readVarint(buf, pos) {
  let value = 0;
  let factor = 1;
  for (let i = 0; i < 10; i++, factor *= 128) {
    if (pos >= buf.length) throw new Error("protobuf のデータが途中で終わりました");
    const byte = buf[pos++];
    value += (byte & 127) * factor;
    if (byte < 128) return [value, pos];
  }
  throw new Error("protobuf の整数が不正です");
}

// バッファ内の全フィールドを {field, type, value} で列挙する。
// type 0 は数値、type 2 は部分バッファ、それ以外は生バイト列。
function* parseFields(buf) {
  let pos = 0;
  while (pos < buf.length) {
    const [tag, next] = readVarint(buf, pos);
    pos = next;
    const field = Math.floor(tag / 8);
    const type = tag % 8;
    if (type === 0) {
      const [value, after] = readVarint(buf, pos);
      pos = after;
      yield { field, type, value };
    } else if (type === 2) {
      const [length, after] = readVarint(buf, pos);
      pos = after;
      if (pos + length > buf.length) throw new Error("protobuf の長さが不正です");
      yield { field, type, value: buf.subarray(pos, pos + length) };
      pos += length;
    } else if (type === 1) {
      yield { field, type, value: buf.subarray(pos, pos + 8) };
      pos += 8;
    } else if (type === 5) {
      yield { field, type, value: buf.subarray(pos, pos + 4) };
      pos += 4;
    } else {
      throw new Error("protobuf のフィールド形式が不正です");
    }
  }
}

const text = bytes => new TextDecoder().decode(bytes);

// 1社ぶんの TripUpdate フィードを走査して印を数える。
export function scanTripUpdates(buf) {
  const result = {
    trips: 0, stopTimeUpdates: 0,
    canceledCount: 0, skippedCount: 0,
    canceled: [], skipped: [],
  };
  for (const entity of parseFields(buf)) {
    if (entity.field !== 2 || entity.type !== 2) continue;
    for (const part of parseFields(entity.value)) {
      if (part.field !== 3 || part.type !== 2) continue; // trip_update
      let tripId = "";
      let routeId = "";
      for (const tu of parseFields(part.value)) {
        if (tu.field === 1 && tu.type === 2) {
          let relationship = 0;
          for (const td of parseFields(tu.value)) {
            if (td.field === 1 && td.type === 2) tripId = text(td.value);
            if (td.field === 5 && td.type === 2) routeId = text(td.value);
            if (td.field === 6 && td.type === 0) relationship = td.value;
          }
          result.trips++;
          if (relationship === 3) { // CANCELED
            result.canceledCount++;
            if (result.canceled.length < MAX_EXAMPLES) {
              result.canceled.push({ tripId, routeId });
            }
          }
        } else if (tu.field === 2 && tu.type === 2) {
          let stopId = "";
          let relationship = 0;
          for (const stu of parseFields(tu.value)) {
            if (stu.field === 4 && stu.type === 2) stopId = text(stu.value);
            if (stu.field === 5 && stu.type === 0) relationship = stu.value;
          }
          result.stopTimeUpdates++;
          if (relationship === 1) { // SKIPPED
            result.skippedCount++;
            if (result.skipped.length < MAX_EXAMPLES) {
              result.skipped.push({ tripId, stopId });
            }
          }
        }
      }
    }
  }
  return result;
}

async function fetchFeed(slug) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(FEED_URL(slug), {
        signal: controller.signal,
        headers: {
          "Cache-Control": "no-cache",
          "User-Agent": "BusDoko/1.0 (+https://norukuma.com)",
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

function nowJst() {
  const d = new Date(Date.now() + 9 * 3600000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} JST`;
}

async function main() {
const rows = [];
let failures = 0;
for (const op of OPERATORS) {
  try {
    const buf = await fetchFeed(op.slug);
    rows.push({ ...op, ...scanTripUpdates(buf) });
  } catch (error) {
    failures++;
    rows.push({ ...op, error: error.message });
    console.log(`⚠️ ${op.name}（${op.slug}）のフィードを取得できませんでした: ${error.message}`);
  }
}

let foundTotal = 0;
for (const row of rows) {
  if (row.error) continue;
  foundTotal += row.canceledCount + row.skippedCount;
  console.log(
    `${row.name}（${row.slug}）: 便 ${row.trips} 件 / 停車更新 ${row.stopTimeUpdates} 件` +
    ` / CANCELED ${row.canceledCount} 件 / SKIPPED ${row.skippedCount} 件`);
}

if (failures === OPERATORS.length) {
  console.error("全社のフィードを取得できなかったため、点検できませんでした。");
  process.exit(1);
}

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `found=${foundTotal > 0}\n`);
}

if (foundTotal > 0) {
  const lines = [
    "## GTFS-RT に運休の印を検知しました",
    "",
    `点検時刻: ${nowJst()}`,
    "",
    "熊本バス4社の TripUpdate に、schedule_relationship の CANCELED / SKIPPED が現れました。",
    "配信側が運休の印を出し始めた可能性があるため、アプリ側の取り込み対応の判断材料として記録します。",
    "",
    "| 事業者 | 便 | 停車更新 | CANCELED | SKIPPED |",
    "| --- | ---: | ---: | ---: | ---: |",
  ];
  for (const row of rows) {
    if (row.error) {
      lines.push(`| ${row.name} | 取得失敗 | - | - | - |`);
    } else {
      lines.push(`| ${row.name} | ${row.trips} | ${row.stopTimeUpdates} | ${row.canceledCount} | ${row.skippedCount} |`);
    }
  }
  const examples = [];
  for (const row of rows) {
    if (row.error) continue;
    for (const hit of row.canceled) {
      examples.push(`- CANCELED（${row.name}）: trip_id=${hit.tripId || "?"} route_id=${hit.routeId || "?"}`);
    }
    for (const hit of row.skipped) {
      examples.push(`- SKIPPED（${row.name}）: trip_id=${hit.tripId || "?"} stop_id=${hit.stopId || "?"}`);
    }
  }
  if (examples.length) lines.push("", "### 検知した便・停車の例", "", ...examples);
  writeFileSync(process.env.CANCELLATION_BODY ?? "cancellation-body.md", lines.join("\n") + "\n");
  console.log(`運休の印を ${foundTotal} 件検知しました。Issue 本文を書き出しました。`);
} else {
  console.log("運休の印は見つかりませんでした（0件）。");
}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
