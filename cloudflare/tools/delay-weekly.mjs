import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import { hasCityStop } from "./kumamoto-city.mjs";

const publicDir = new URL("../public/", import.meta.url);
const json = async path => JSON.parse(await readFile(path, "utf8"));

async function weekly({ input, from, to }) {
  if (input) return json(input);
  const url = new URL("/api/delay-record/weekly", process.env.BUSDOKO_BASE_URL ?? "https://kumamoto-bus.tajumaru.workers.dev");
  url.search = new URLSearchParams({ from, to });
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`weekly HTTP ${res.status}`);
  return res.json();
}

function excluded(route, head) {
  // 天草・高森・空港リムジン、特急・産交、指定の広域路線を除外。
  // K4-2 は熊本駅〜阿蘇くまもと空港の空港行き特急便なので、向きを問わず
  // 除外する（空港発・熊本駅行きも同じ便の復路で、市内の便ではない）。
  const label = route.split("：")[0];
  return ["AM", "TM", "あまぽ", "AP-1", "AP-2", "AP-3"].includes(label)
    || /^(特急|産交)/.test(label)
    || /福岡|西鉄天神|高速道路|大分|別府|由布院|天草産交|空港直行便/.test(route)
    || label === "K4-2";
}

async function select(candidates) {
  const data = await json(new URL("data.json", publicDir));
  const map = await json(new URL("trip-map.json", publicDir));
  const indices = new Map();
  map.entries.forEach((pairs, index) => {
    for (const [id] of pairs ?? []) if (!indices.has(id)) indices.set(id, index);
  });
  const routes = new Map();
  for (const groups of Object.values(data.times)) {
    for (const entries of Object.values(groups)) {
      for (const [, route, head, index] of entries) {
        if (!routes.has(index)) routes.set(index, { route: data.routes[route], head: data.heads[head] });
      }
    }
  }
  const stops = new Map(data.stops.map(stop => [stop.id, stop.name]));
  let winner, removed = 0, outside = 0, unresolved = 0;
  for (const { tripId, stopId, date, maxDelaySec } of candidates) {
    const index = indices.get(tripId);
    const info = routes.get(index);
    if (info?.route && excluded(info.route, info.head)) {
      removed++;
      continue;
    }
    const trip = data.trips[index];
    const [origin, minutes] = trip?.[0] ?? [];
    const from = data.stops[origin]?.name, to = stops.get(stopId);
    if (!info?.route || !from || !to || !Number.isInteger(minutes)) {
      unresolved++;
      continue;
    }
    if (!hasCityStop(trip, data.stops)) {
      outside++;
      continue;
    }
    const time = Math.floor(minutes / 60) + "時" + String(minutes % 60).padStart(2, "0") + "分 発";
    winner ??= { date, from, to, time, seconds: maxDelaySec };
  }
  console.log(`候補 ${candidates.length}件、長距離等の除外 ${removed}件、市内に停留所が無い便 ${outside}件、時刻表で解決できない便 ${unresolved}件`);
  return winner;
}

function dayLabel(date) {
  const year = Number(date.slice(0, 4)), month = Number(date.slice(4, 6)), day = Number(date.slice(6));
  const weekday = "日月火水木金土"[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  return `${year}年${month}月${day}日（${weekday}）`;
}

// public/js/detail.js の記録票と同じ紙・印・のるくまの配置。
function recordImagePaper(ctx) {
  ctx.fillStyle = "#f7f4ec";
  ctx.fillRect(0, 0, 1240, 840);
  // 濃淡のあるにじみに、細かな紙の粒を重ねる。
  for (let i = 0; i < 1800; i++) {
    const x = Math.random() * 1240, y = Math.random() * 840;
    const r = 5 + Math.random() * 29;
    const stain = ctx.createRadialGradient(x, y, 0, x, y, r);
    stain.addColorStop(0, "rgba(90,90,90,.025)");
    stain.addColorStop(1, "rgba(90,90,90,0)");
    ctx.fillStyle = stain;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  ctx.fillStyle = "rgba(70,70,70,.08)";
  for (let i = 0; i < 50000; i++) {
    ctx.fillRect(Math.random() * 1240, Math.random() * 840, Math.random() * 1.5, 0.8);
  }
  for (const [margin, width] of [[41, 3], [55, 1.5]]) {
    ctx.lineWidth = width;
    ctx.strokeStyle = "#3f3f3f";
    ctx.strokeRect(margin, margin, 1240 - margin * 2, 840 - margin * 2);
    ctx.strokeStyle = "rgba(63,63,63,.28)";
    ctx.strokeRect(margin + 1, margin - 1, 1240 - margin * 2, 840 - margin * 2);
  }
}

function recordImageCanvas({ date, from, to, time, seconds }, bear, number) {
  const canvas = createCanvas(2480, 1680);
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  recordImagePaper(ctx);
  ctx.textBaseline = "middle";
  function font(size, bold) {
    ctx.font = (bold ? "bold " : "") + size + "px YomogiRecord, sans-serif";
  }
  function line(text, x, y, size, width = 800, bold = false) {
    font(size, bold);
    ctx.fillText(text, x, y, width);
  }

  ctx.textAlign = "center";
  ctx.fillStyle = "#333";
  Array.from("遅れの記録").forEach((ch, i) => line(ch, 620 + (i - 2) * 77, 165, 58, 80, true));
  ctx.fillStyle = "#666";
  line(`今週いちばん遅れたバス ・ 第${number}回`, 620, 220, 23);
  ctx.textAlign = "left";
  ctx.fillStyle = "#333";
  line("日　付", 135, 295, 26);
  line("区　間", 135, 360, 26);
  line("定　刻", 135, 420, 26);
  line("観測された", 135, 485, 26);
  line("最大の遅れ", 135, 530, 26);
  line(dayLabel(date), 350, 295, 27);
  const route = from + " → " + to;
  let size = 32;
  font(size, true);
  while (size > 24 && ctx.measureText(route).width > 530) font(--size, true);
  line(route, 350, 355, size, 530, true);
  line(time, 350, 420, 27, 210);
  line("右の印のとおり", 350, 485, 26, 204);

  ctx.fillStyle = "#666";
  line("この記録は、バスの位置情報をもとに観測された遅れを", 135, 590, 17, 425);
  line("まとめたものです。バス会社が発行する遅延証明書ではありません。", 135, 635, 17, 560);
  ctx.fillStyle = "#333";
  line("発行　くまもとバスどこ？", 135, 710, 22);
  line("norukuma.com", 135, 745, 20);
  // 素材の上下の余白を除き、のるくまの足元を発行欄に合わせる。
  if (bear) ctx.drawImage(bear, 90, 220, 340, 570, 945, 415, 185, 310);

  // 長い区間名が印の右上まで延びる場合は、印を少し下げる。
  font(size, true);
  ctx.translate(745, ctx.measureText(route).width > 340 ? 520 : 480);
  ctx.rotate(-8 * Math.PI / 180);
  ctx.beginPath();
  ctx.moveTo(-158, -105);
  ctx.arcTo(170, -105, 170, 105, 12);
  ctx.arcTo(170, 105, -170, 105, 12);
  ctx.arcTo(-170, 105, -170, -105, 12);
  ctx.arcTo(-170, -105, 170, -105, 12);
  ctx.closePath();
  ctx.fillStyle = "#f7f4ec";
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = ctx.fillStyle = "#444";
  ctx.stroke();
  ctx.textAlign = "center";
  line("最大の遅れ", 0, -48, 42);
  line(`約${Math.round(seconds / 60)}分`, 0, 34, 76, 310, true);
  return canvas;
}

async function main() {
  const { values } = parseArgs({ options: Object.fromEntries(
    ["input", "from", "to", "number", "out"].map(key => [key, { type: "string" }]),
  ) });
  const { number, out } = values;
  if (!out || !/^[1-9]\d*$/.test(number)) throw new Error("--out と --number が必要です");
  const { candidates, to } = await weekly(values);
  if (!/^\d{8}$/.test(to) || !Array.isArray(candidates)) throw new Error("weekly 応答が不正です");
  const winner = await select(candidates);
  if (!winner) {
    console.log("対象なし");
    process.exitCode = 2;
    return;
  }
  if (!GlobalFonts.registerFromPath(process.env.FONT_PATH, "YomogiRecord")) throw new Error("Yomogi を読み込めません");
  const bear = await loadImage(await readFile(new URL("record-norukuma.webp", publicDir)));
  const canvas = recordImageCanvas(winner, bear, number);
  const { date, from, to: stop, time, seconds } = winner;
  const draft = `今週いちばん遅れたバス ・ 第${number}回

${dayLabel(date)}、${from} → ${stop}（定刻 ${time}）の区間で、最大約${Math.round(seconds / 60)}分の遅れを観測しました。

---

投稿メモ：リンクは自分の返信に入れる
`;
  await mkdir(out, { recursive: true });
  await writeFile(join(out, to + ".png"), canvas.toBuffer("image/png"));
  await writeFile(join(out, to + ".md"), draft);
}

await main();
