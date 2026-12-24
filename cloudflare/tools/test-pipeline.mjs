// 時刻表データ生成パイプライン全体の回帰テスト。
// 保存済みファイルの整合を見る test-data.mjs と違い、こちらは小さな
// GTFS フィード（4社分）から、定期更新ワークフロー
// （bus-data-refresh.yml）と同じ順序で一式を作り直し、最後まで
// 止まらずに完了することと、版番号が全ファイルで一致することを
// 確認する。
// 過去の事故: 対応表（build-trip-map.py）は時刻表の版番号が必須
// なのに、版番号を確定させる build-lite.mjs より前に実行する順序に
// なっていて自動更新が途中で止まった。また運賃表
// （build-fares.py）は対応表の新しい形式 {"version","entries"} を
// 一覧として直接読んでいた（Codex レビュー第4弾・高1）。
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";

const toolsDir = new URL(".", import.meta.url).pathname;
const slugs = ["kumabus", "toshibus", "sankobus", "dentetsu"];

const fixtureScript = `
import sys
from pathlib import Path
from zipfile import ZipFile

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
for slug in ${JSON.stringify(slugs)}:
    files = {
        "stops.txt": (
            "stop_id,stop_name,stop_lat,stop_lon,zone_id,platform_code\\n"
            f"S1,{slug}始発,32.80,130.70,Z1,\\n"
            f"S2,{slug}終点,32.81,130.71,Z2,\\n"
            f"S3,{slug}中間,32.805,130.705,Z3,\\n"
        ),
        "routes.txt": (
            "route_id,route_short_name,route_long_name\\n"
            f"R1,テスト,{slug}テスト路線\\n"
        ),
        "calendar.txt": (
            "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\\n"
            "SVC1,1,1,1,1,1,1,1,20260101,20270131\\n"
        ),
        "calendar_dates.txt": (
            "service_id,date,exception_type\\n"
            "SVC2,20261205,1\\n"
        ),
        "trips.txt": (
            "route_id,service_id,trip_id,trip_headsign\\n"
            f"R1,SVC1,T1,{slug}終点\\n"
            f"R1,SVC2,T2,{slug}終点\\n"
        ),
        "stop_times.txt": (
            "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\\n"
            "T1,08:00:00,08:00:00,S1,1,,1\\n"
            "T1,08:00:00,08:00:00,S1,2,,1\\n"
            "T1,08:05:00,08:05:00,S3,3,,1\\n"
            "T1,08:10:00,08:10:00,S2,4,,\\n"
            "T2,09:00:00,09:00:00,S1,1,,1\\n"
            "T2,09:10:00,09:10:00,S2,2,,\\n"
        ),
        "fare_attributes.txt": "fare_id,price\\nF1,200\\n",
        "fare_rules.txt": (
            "fare_id,route_id,origin_id,destination_id\\n"
            "F1,R1,Z1,Z2\\n"
            "F1,R1,Z2,Z1\\n"
            "F1,R1,Z1,Z3\\n"
            "F1,R1,Z3,Z2\\n"
        ),
    }
    if slug == "kumabus":
        files["calendar.txt"] = files["calendar.txt"].replace("SVC1,1,1,1,1,1,1,1,", "SVC1,1,0,1,0,0,1,0,")
        files["calendar_dates.txt"] += "SVC1,20251231,1\\nSVC1,20260102,1\\nSVC1,20260102,2\\nSVC1,20260103,2\\n"
    if slug == "sankobus":
        files["routes.txt"] += "R2,SS,SS：熊本城周遊バス\\n"
        files["trips.txt"] += "R2,SVC1,T3,城\\n"
        files["stop_times.txt"] += (
            "T3,08:00:00,08:00:00,S1,1,,\\n"
            "T3,08:10:00,08:10:00,S2,2,,\\n"
        )
        files["calendar_dates.txt"] += "SVC1,20270101,1\\n"
    with ZipFile(out / (slug + ".zip"), "w") as archive:
        for name, text in files.items():
            archive.writestr(name, text)
`;

// add-yomi.py は pykakasi を必須とするが、ここで確かめたいのは
// 読みの品質ではなく手順とファイル形式なので、入力をそのまま
// 返すだけの代用品を PYTHONPATH に置く。
const pykakasiStub = `
class kakasi:
    def convert(self, text):
        return [{"hira": text}]
`;

const work = await mkdtemp(join(tmpdir(), "busdoko-pipeline-"));
try {
  const root = join(work, "cloudflare");
  const tools = join(root, "tools");
  const pub = join(root, "public");
  const gtfs = join(work, "gtfs");
  const pylib = join(work, "pylib");
  await mkdir(tools, { recursive: true });
  await mkdir(pub, { recursive: true });
  await mkdir(pylib, { recursive: true });
  for (const name of ["gtfs_inputs.py", "export-data.py", "add-yomi.py", "build-trip-map.py",
                      "build-fares.py", "build-lite.mjs", "seasonal_closures.py",
                      "seasonal-periods.json"]) {
    await cp(join(toolsDir, name), join(tools, name));
  }
  await writeFile(join(pylib, "pykakasi.py"), pykakasiStub);
  await writeFile(join(work, "make-fixture.py"), fixtureScript);

  const env = { ...process.env, PYTHONPATH: pylib };
  const run = (command, args) =>
    execFileSync(command, args, { env, stdio: "pipe", encoding: "utf8" });

  run("python3", [join(work, "make-fixture.py"), gtfs]);

  // ワークフローと同じ順序: 書き出し → 読み付与 → 版番号の確定
  // （build-lite）→ 対応表 → 運賃表。
  run("python3", [join(tools, "export-data.py"), gtfs, join(pub, "data.json")]);
  await writeFile(join(pub, "tram.json"), JSON.stringify({
    stops: [{ name: "電停", lat: 32.80, lon: 130.70 }],
  }));
  run("python3", [join(tools, "add-yomi.py"), join(pub, "data.json")]);
  run("node", [join(tools, "build-lite.mjs")]);
  run("python3", [join(tools, "build-trip-map.py"), gtfs]);
  run("python3", [join(tools, "build-fares.py"), gtfs]);

  // 同一路線が複数バケットにまたがり、base にない行や 0 マスクもある表を往復する。
  run("python3", ["-c", `
import json, runpy, sys, tempfile
from pathlib import Path
sys.path.insert(0, sys.argv[1])
write = runpy.run_path(str(Path(sys.argv[1]) / "build-fares.py"))["write_fares"]
original = {"dataVersion": "v", "flat": {1: 200}, "zones": [0, 1, 32],
            "base": {0: {1: 200}, 32: {1: 300}},
            "over": {2: {0: {1: 0}, 1: {32: 400}}, 3: {32: {1: 350}}}}
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    write(root, original)
    assert not (root / "fares.json").exists()
    result = json.loads((root / "fares-index.json").read_text())
    count = result.pop("bucketCount")
    result.update(base={}, over={})
    for n in range(count):
        bucket = json.loads((root / f"fares-buckets/fares-{n}.json").read_text())
        assert bucket["dataVersion"] == result["dataVersion"]
        for table in [bucket["base"], *bucket["over"].values()]:
            assert all(int(origin) % count == n for origin in table)
        result["base"].update(bucket["base"])
        for route, rows in bucket["over"].items():
            result["over"].setdefault(route, {}).update(rows)
    assert result == json.loads(json.dumps(original))
`, tools]);

  const readJson = async name => JSON.parse(await readFile(join(pub, name), "utf8"));
  const data = await readJson("data.json");
  assert.match(data.version ?? "", /^[a-f0-9]{64}$/, "data.json に版番号が付く");
  assert.equal(data.trips.length, slugs.length * 2 + 1,
    "通常便と calendar_dates のみの臨時便が取り込まれる（レビュー第4弾・中7）");
  const special = data.groups.filter(group => group.mask === "0000000");
  assert.equal(special.length, slugs.length, "臨時便用の追加日だけのグループができる");
  assert.ok(special.every(group => group.add.length === 1 && group.add[0] === "20261205"),
    "臨時便のグループは指定日だけを add に持つ");
  for (const pattern of data.trips) {
    for (let i = 1; i < pattern.length; i++) {
      assert.notDeepEqual(pattern[i], pattern[i - 1],
        "停車順に同じ停留所・同じ時刻は連続しない（中6）");
    }
  }
  // 降車不可（drop_off_type=1）の停車には3番目の要素 1 が付き、
  // 降車できる停車には付かない。先頭 slug（dentetsu）の T1 / T2 で確かめる。
  const idxOf = id => data.stops.findIndex(stop => stop.id === id);
  assert.deepEqual(data.trips[0], [
    [idxOf("dentetsu:S1"), 480, 1],
    [idxOf("dentetsu:S3"), 485, 1],
    [idxOf("dentetsu:S2"), 490],
  ], "T1: 始発と途中の乗車専用停車にフラグが付き、終点には付かない");
  assert.deepEqual(data.trips[1], [
    [idxOf("dentetsu:S1"), 540, 1],
    [idxOf("dentetsu:S2"), 550],
  ], "T2（臨時便）も同じ形になる");
  for (const byGroup of Object.values(data.times)) {
    for (const rows of Object.values(byGroup)) {
      const keys = rows.map(row => JSON.stringify(row));
      assert.equal(new Set(keys).size, keys.length,
        "発車一覧に同一の行は重複しない（中6）");
    }
  }

  const departures = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
  const runsOn = runInNewContext(departures.slice(0, departures.indexOf("// ダイヤ種別")) + "\nrunsOn");
  // 曜日が非対称の GTFS と例外専用便を含め、生成された全グループを照合する。
  const predicate = async (path, name, globals = {}) => {
    const text = await readFile(new URL(path, import.meta.url), "utf8");
    const start = text.indexOf("function " + name + "(");
    assert.ok(start >= 0, path);
    return runInNewContext(text.slice(start, text.indexOf("\n}", start) + 2) + "\n" + name, globals);
  };
  const serviceDay = await predicate("../public/js/departures.js", "serviceDay", { jst: 32400 });
  const worker = await predicate("../src/predcheck.mjs", "runsOn", { JST_OFFSET: 32400 });
  const lookup = await predicate("../src/bus-lookup.mjs", "running");
  const pages = await predicate("./build-stop-pages.mjs", "runsOn");
  const seasonal = await predicate("./check-seasonal.mjs", "runsOn");
  const patternGroup = data.groups.find(g => g.slug === "kumabus" && g.mask === "1010010");
  assert.deepEqual(patternGroup.add, ["20251231", "20260102"]);
  assert.deepEqual(patternGroup.rem, ["20260102", "20260103"]);
  for (let ms = Date.UTC(2025, 11, 30); ms <= Date.UTC(2027, 1, 2); ms += 86400000) {
    const start = ms / 1000 - 32400;
    const day = serviceDay(start);
    const key = new Date(ms).toISOString().slice(0, 10).replaceAll("-", "");
    assert.equal(day.key, key);
    for (const group of data.groups) {
      const expected = runsOn(group, day);
      if (group === patternGroup) {
        assert.equal(expected, key === "20251231" || (key >= "20260101" && key <= "20270131"
          && key !== "20260103" && [1, 3, 6].includes(new Date(ms).getUTCDay())), key);
      }
      assert.equal(worker(group, key, start), expected, key);
      assert.equal(lookup(group, day), expected, key);
      assert.equal(pages(group, key, day.weekday), expected, key);
      assert.equal(seasonal(group, day), expected, key);
    }
  }

  const regular = data.routes.indexOf("sankobusテスト路線");
  const castle = data.routes.indexOf("SS：熊本城周遊バス");
  const startGroups = data.times["sankobus:S1"];
  const counts = (key, weekday) => {
    const rows = Object.entries(startGroups)
      .filter(([index]) => runsOn(data.groups[index], { key, weekday }))
      .flatMap(([, departures]) => departures);
    return [regular, castle].map(route => rows.filter(row => row[1] === route).length);
  };
  assert.deepEqual(counts("20261229", 1), [1, 1]);
  for (const [key, weekday] of [["20261230", 2], ["20261231", 3], ["20270101", 4], ["20270102", 5]]) {
    assert.deepEqual(counts(key, weekday), [1, 0], key);
  }
  assert.deepEqual(counts("20270103", 6), [1, 1]);

  const lite = await readJson("stops-lite.json");
  assert.equal(lite.version, data.version, "stops-lite.json の版が一致する");
  assert.ok(lite.stops.every(stop => !("lat" in stop) && !("lon" in stop)), "lite の stops に緯度経度は含めない");

  const routesInfo = await readJson("stops-routes.json");
  assert.equal(routesInfo.version, data.version, "stops-routes.json の版が一致する");
  assert.deepEqual(routesInfo.routes, data.routes, "stops-routes.json の routes が一致する");

  const tramTimes = await readJson("tram-times.json");
  assert.equal(tramTimes.version, data.version, "tram-times.json の版が一致する");
  const linked = data.stops.filter(stop => stop.lat === 32.80 && stop.lon === 130.70);
  assert.ok(linked.length > 0);
  assert.deepEqual(tramTimes.times, Object.fromEntries(linked.map(({ id }) => [id, data.times[id] ?? {}])),
    "tram-times.json は電停に近い始発停留所の発車だけを含む");

  const geoInfo = await readJson("stops-geo.json");
  assert.equal(geoInfo.version, data.version, "stops-geo.json の版が一致する");
  assert.deepEqual(geoInfo.geo, data.stops.map(stop => [stop.lat, stop.lon]), "stops-geo.json の緯度経度が一致する");

  const tripMap = await readJson("trip-map.json");
  assert.equal(tripMap.version, data.version, "trip-map.json の版が一致する");
  assert.ok(tripMap.entries.every(entry => entry), "全便が GTFS の便と対応付く");

  const routeMap = await readJson("route-map.json");
  assert.equal(routeMap.version, data.version, "route-map.json の版が一致する");

  const fares = await readJson("fares-index.json");
  assert.equal(fares.dataVersion, data.version, "fares-index.json の版が一致する");
  assert.equal(Object.keys(fares.flat).length, slugs.length,
    "均一運賃が証明できた路線に flat が付く");

  const chunk = JSON.parse(await readFile(join(pub, "times-chunks", "times-0.json"), "utf8"));
  assert.equal(chunk.version, data.version, "分割ファイルの版が一致する");

  const zip = join(gtfs, slugs[0] + ".zip");
  await cp(zip, join(gtfs, "unknown.zip"));
  const warning = run("python3", ["-c", `
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from gtfs_inputs import check_feeds
sys.stderr = sys.stdout
check_feeds(Path(sys.argv[2]))
`, tools, gtfs]);
  assert.match(warning, /unknown\.zip/);
  run("python3", ["-c", `
import sys
from zipfile import ZipFile
with ZipFile(sys.argv[1]) as archive:
    files = {n: archive.read(n) for n in archive.namelist() if n != "calendar_dates.txt"}
with ZipFile(sys.argv[1], "w") as archive:
    for n, data in files.items():
        archive.writestr(n, data)
`, zip]);
  const generate = (script, args, feed) => {
    const result = spawnSync("python3", [join(tools, script), ...args], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stderr.split("\n").some(line => line.startsWith("::warning::")
      && line.includes(feed) && line.includes("calendar_dates.txt") && line.includes("例外日なし")), result.stderr);
  };
  generate("export-data.py", [gtfs], slugs[0] + ".zip");
  const withoutDates = await readJson("data.json");
  assert.equal(withoutDates.trips.length, data.trips.length - 1, "追加日だけの便が1便減る");
  for (const group of withoutDates.groups.filter(g => g.slug === slugs[0])) {
    assert.deepEqual(group.add, []);
    assert.deepEqual(group.rem, []);
  }
  run("node", [join(tools, "build-lite.mjs")]);
  for (const script of ["build-trip-map.py", "build-fares.py"]) {
    generate(script, [gtfs], slugs[0] + ".zip");
  }

  const tram = join(gtfs, "shiden.zip");
  run("python3", ["-c", `
import sys
from zipfile import ZipFile
with ZipFile(sys.argv[1]) as bus, ZipFile(sys.argv[2], "w") as archive:
    for name in ("calendar", "stops", "trips", "stop_times"):
        archive.writestr(name + ".txt", bus.read(name + ".txt"))
    archive.writestr("feed_info.txt", "feed_start_date,feed_end_date\\n20260101,20270131")
    archive.writestr("routes.txt", "route_id,route_long_name,route_color\\nR1,市電,000000")
    archive.writestr("fare_attributes.txt", "fare_id,price,currency_type\\nF1,200,JPY")
    archive.writestr("fare_rules.txt", "fare_id\\nF1")
`, zip, tram]);
  generate("export-data.py", ["--tram", tram, join(pub, "tram.json")], "shiden.zip");
  assert.equal((await readJson("tram.json")).trips.length, 1);

  console.log("test-pipeline: OK（小さな入力から一式を再生成でき、版番号が全ファイルで一致する）");
} finally {
  await rm(work, { recursive: true, force: true });
}
