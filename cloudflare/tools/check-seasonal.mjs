// node tools/check-seasonal.mjs <data.json のパスまたは HTTP(S) URL> [期間定義 JSON]
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

const defaultPeriods = new URL("./seasonal-periods.json", import.meta.url);
const dateFromKey = key => new Date(`${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}T00:00:00Z`);
const dayKey = date => date.toISOString().slice(0, 10).replaceAll("-", "");

function runsOn(group, day) {
  if (group.rem.includes(day.key)) return false;
  return group.add.includes(day.key) ||
    (day.key >= group.start && day.key <= group.end && group.mask[day.weekday] === "1");
}

function closureDays({ from, to, checkYear }) {
  const start = dateFromKey(`${checkYear}${from}`);
  const end = dateFromKey(`${checkYear + Number(to < from)}${to}`);
  const days = [];
  for (let date = new Date(start.getTime() - 86400000); date <= end.getTime() + 86400000;
       date.setUTCDate(date.getUTCDate() + 1)) {
    days.push({ key: dayKey(date), closed: date >= start && date <= end });
  }
  return days;
}

function difference(left, right) {
  let count = 0;
  for (const [key, rows] of left) count += Math.abs(rows - (right.get(key) ?? 0));
  for (const [key, rows] of right) if (!left.has(key)) count += rows;
  return count;
}

function compare(data, periods) {
  const closures = periods.closures.map(closure => ({
    ...closure,
    closedDays: new Set(closureDays(closure).filter(day => day.closed).map(day => day.key)),
    routes: new Set(data.routes.flatMap((name, index) => name.includes(closure.routeContains) ? [index] : [])),
  }));
  const groups = data.groups.map(calendar => ({
    calendar, departures: new Map(), closures: closures.map(() => 0),
  }));
  const operators = new Set(Object.keys(periods.references));
  for (const [stop, byGroup] of Object.entries(data.times)) {
    for (const [index, rows] of Object.entries(byGroup)) {
      const group = groups[index];
      const { slug } = group.calendar;
      for (const [minute, route, head] of rows) {
        if (operators.has(slug)) {
          // 改正をまたぐと同名路線の索引が変わるため、名称で比較し、発車の重複件数は保持する。
          const departures = group.departures.get(route) ?? new Map();
          const key = JSON.stringify([stop, minute, data.routes[route], data.heads?.[head] ?? head]);
          departures.set(key, (departures.get(key) ?? 0) + 1);
          group.departures.set(route, departures);
        }
        closures.forEach((closure, i) => {
          if (closure.slug === slug && closure.routes.has(route)) group.closures[i]++;
        });
      }
    }
  }

  const activeDays = new Map();
  function activeOn(key) {
    if (!activeDays.has(key)) {
      const weekday = (dateFromKey(key).getUTCDay() + 6) % 7;
      activeDays.set(key, groups.filter(group => runsOn(group.calendar, { key, weekday })));
    }
    return activeDays.get(key);
  }
  const snapshots = new Map();
  function snapshot(slug, date, excluded = new Set()) {
    const key = `${slug}:${date}:${[...excluded].join(",")}`;
    if (!snapshots.has(key)) {
      const departures = new Map();
      let count = 0;
      for (const group of activeOn(date)) {
        if (group.calendar.slug !== slug) continue;
        for (const [route, tuples] of group.departures) {
          if (excluded.has(route)) continue;
          for (const [tuple, rows] of tuples) {
            departures.set(tuple, (departures.get(tuple) ?? 0) + rows);
            count += rows;
          }
        }
      }
      snapshots.set(key, { departures, count });
    }
    return snapshots.get(key);
  }
  let passed = true;
  function report(ok, row) {
    passed &&= ok;
    console.log(`${ok ? "PASS" : "FAIL"} ${row}`);
  }
  for (const [date, expectations] of Object.entries(periods.days)) {
    for (const [slug, expected] of Object.entries(expectations)) {
      const actual = snapshot(slug, date);
      const comparisons = Object.entries(periods.references[slug]).map(([label, ref]) => {
        // 公表済みの路線運休による差を、事業者全体の種別差と誤認しない。
        const excluded = new Set();
        for (const closure of closures) {
          if (closure.slug === slug && closure.closedDays.has(date) !== closure.closedDays.has(ref)) {
            for (const route of closure.routes) excluded.add(route);
          }
        }
        const comparable = snapshot(slug, date, excluded);
        const reference = snapshot(slug, ref, excluded);
        return { label, available: comparable.count > 0 && reference.count > 0,
          diff: difference(comparable.departures, reference.departures) };
      });
      const target = comparisons.find(({ label }) => label === (expected.sameAs ?? expected.differentFrom));
      const matches = comparisons.filter(({ available, diff }) => available && diff === 0).map(({ label }) => label);
      const ok = target.available &&
        (expected.sameAs ? target.diff === 0 : target.diff > 0);
      const expectation = expected.sameAs ?? `${expected.label}（${expected.differentFrom}と異なる）`;
      report(ok, `${date} ${slug} 期待=${expectation} 一致=${matches.join("・") || "なし"} 発車=${actual.count} 差分=${target.diff}`);
    }
  }
  closures.forEach((closure, i) => {
    for (const { key, closed } of closureDays(closure)) {
      const count = activeOn(key).reduce((sum, group) => sum + group.closures[i], 0);
      report(closed ? count === 0 : count > 0,
        `${key} ${closure.slug} ${closure.routeContains} 期待=${closed ? "運休" : "運行"} 発車=${count}`);
    }
  });
  return passed;
}

async function readData(source) {
  if (!/^https?:\/\//i.test(source)) return JSON.parse(await readFile(source, "utf8"));
  const response = await fetch(source, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${source}`);
  return response.json();
}

const [source, definitions] = process.argv.slice(2);
try {
  if (!source) throw new Error("Usage: node tools/check-seasonal.mjs <path-or-url> [periods.json]");
  const start = performance.now();
  const [data, periods] = await Promise.all([
    readData(source),
    readFile(definitions ?? defaultPeriods, "utf8").then(JSON.parse),
  ]);
  process.exitCode = compare(data, periods) ? 0 : 1;
  console.log(`実行時間 ${((performance.now() - start) / 1000).toFixed(2)} 秒`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
