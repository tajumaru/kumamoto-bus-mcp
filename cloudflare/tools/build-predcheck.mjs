import { readFileSync, writeFileSync } from "node:fs";
import { targetTimetable } from "../src/predcheck.mjs";

const asset = (name) => new URL(`../public/${name}.json`, import.meta.url);
const data = JSON.parse(readFileSync(asset("data"), "utf8"));
writeFileSync(asset("predcheck-timetable"), JSON.stringify(targetTimetable(data)));
