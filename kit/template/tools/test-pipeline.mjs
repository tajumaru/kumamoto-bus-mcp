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
import { tmpdir } from "node:os";
import { join } from "node:path";

const toolsDir = new URL(".", import.meta.url).pathname;
const slugs = [__GTFS_SLUGS__];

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
        ),
        "routes.txt": (
            "route_id,route_short_name,route_long_name\\n"
            f"R1,テスト,{slug}テスト路線\\n"
        ),
        "calendar.txt": (
            "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\\n"
            "SVC1,1,1,1,1,1,1,1,20260101,20261231\\n"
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
            "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type\\n"
            "T1,08:00:00,08:00:00,S1,1,\\n"
            "T1,08:00:00,08:00:00,S1,2,\\n"
            "T1,08:10:00,08:10:00,S2,3,\\n"
            "T2,09:00:00,09:00:00,S1,1,\\n"
            "T2,09:10:00,09:10:00,S2,2,\\n"
        ),
        "fare_attributes.txt": "fare_id,price\\nF1,200\\n",
        "fare_rules.txt": (
            "fare_id,route_id,origin_id,destination_id\\n"
            "F1,R1,Z1,Z2\\n"
            "F1,R1,Z2,Z1\\n"
        ),
    }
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
                      "build-fares.py", "build-lite.mjs"]) {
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
  run("python3", [join(tools, "add-yomi.py"), join(pub, "data.json")]);
  run("node", [join(tools, "build-lite.mjs")]);
  run("python3", [join(tools, "build-trip-map.py"), gtfs]);
  run("python3", [join(tools, "build-fares.py"), gtfs]);

  const readJson = async name => JSON.parse(await readFile(join(pub, name), "utf8"));
  const data = await readJson("data.json");
  assert.match(data.version ?? "", /^[a-f0-9]{64}$/, "data.json に版番号が付く");
  assert.equal(data.trips.length, slugs.length * 2,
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
  for (const byGroup of Object.values(data.times)) {
    for (const rows of Object.values(byGroup)) {
      const keys = rows.map(row => JSON.stringify(row));
      assert.equal(new Set(keys).size, keys.length,
        "発車一覧に同一の行は重複しない（中6）");
    }
  }

  const lite = await readJson("stops-lite.json");
  assert.equal(lite.version, data.version, "stops-lite.json の版が一致する");
  assert.ok(lite.stops.every(stop => !("lat" in stop) && !("lon" in stop)), "lite の stops に緯度経度は含めない");

  const routesInfo = await readJson("stops-routes.json");
  assert.equal(routesInfo.version, data.version, "stops-routes.json の版が一致する");
  assert.deepEqual(routesInfo.routes, data.routes, "stops-routes.json の routes が一致する");

  const geoInfo = await readJson("stops-geo.json");
  assert.equal(geoInfo.version, data.version, "stops-geo.json の版が一致する");
  assert.deepEqual(geoInfo.geo, data.stops.map(stop => [stop.lat, stop.lon]), "stops-geo.json の緯度経度が一致する");

  const tripMap = await readJson("trip-map.json");
  assert.equal(tripMap.version, data.version, "trip-map.json の版が一致する");
  assert.ok(tripMap.entries.every(entry => entry), "全便が GTFS の便と対応付く");

  const routeMap = await readJson("route-map.json");
  assert.equal(routeMap.version, data.version, "route-map.json の版が一致する");

  const fares = await readJson("fares.json");
  assert.equal(fares.dataVersion, data.version, "fares.json の版が一致する");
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

  console.log("test-pipeline: OK（小さな入力から一式を再生成でき、版番号が全ファイルで一致する）");
} finally {
  await rm(work, { recursive: true, force: true });
}
