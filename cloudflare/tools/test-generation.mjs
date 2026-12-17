import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { AGENCY_NAMES, AGENCY_ORDER } from "./agencies.mjs";

const source = path => readFileSync(new URL(path, import.meta.url), "utf8");
execFileSync(process.execPath, [new URL("./build-holidays.mjs", import.meta.url).pathname, "--check"]);

// 表示先独自の略称・正式名だけを明示し、他の表記と対象事業者は共通にする。
const city = JSON.parse(source("../../kit/cities/kumamoto.json"));
assert.deepEqual(JSON.parse(JSON.stringify(runInNewContext("(" + city.AGENCIES_JS + ")"))), AGENCY_NAMES);
assert.deepEqual(JSON.parse(city.AGENCY_ORDER_JSON), AGENCY_ORDER);
const literal = source("../src/bus-lookup.mjs").match(/const agencyNames = (.*);/)[1];
assert.deepEqual({ ...runInNewContext("(" + literal + ")") }, { ...AGENCY_NAMES, dentetsu: "熊本電鉄" });

const names = execFileSync("python3", ["-B", "-c", `
import json, build_db
from contextlib import redirect_stderr
from io import BytesIO, StringIO
from zipfile import ZipFile
stderr = StringIO()
with ZipFile(BytesIO(), "w") as archive, redirect_stderr(stderr):
    archive.filename = "dentetsu.zip"
    assert list(build_db.records(archive, "calendar_dates")) == []
assert stderr.getvalue().startswith("::warning::")
assert "dentetsu.zip" in stderr.getvalue() and "calendar_dates.txt" in stderr.getvalue()
print(json.dumps(build_db.FEEDS))
`], { cwd: new URL("../../", import.meta.url) });
assert.deepEqual(JSON.parse(names), { ...AGENCY_NAMES, sankobus: "九州産交バス・産交バス" });
console.log("test-generation: OK");
