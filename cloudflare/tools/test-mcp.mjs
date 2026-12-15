import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lookup } from "../src/bus-lookup.mjs";
import worker from '../src/worker.js';

const asset = path => readFile(new URL('../public' + path, import.meta.url));
const base = 'https://norukuma.com';
let live = {};
let stale = false;
let rtCalls = 0;
const env = {
  ASSETS: { fetch: async req => new Response(await asset(new URL(req.url).pathname)) },
  OPENAI_APPS_CHALLENGE: 'test+token/=',
  RT_STORE: {
    idFromName: name => name,
    get: () => ({ fetch(req) {
      assert.equal(new URL(req.url).pathname, '/api/rt');
      rtCalls++;
      return Response.json({ trips: live }, { headers: stale ? { 'X-RT-Stale': '1' } : {} });
    } }),
  },
};
const run = (path, options) => worker.fetch(new Request(base + path, options), env);
const post = body => run('/mcp', { method: 'POST', body: JSON.stringify(body) });
async function rpc(method, params) {
  const response = await post({ jsonrpc: '2.0', id: 0, method, params });
  const msg = await response.json();
  assert.equal(msg.id, 0);
  assert.equal(msg.jsonrpc, '2.0');
  return msg;
}
async function call(name, args) {
  const { result } = await rpc('tools/call', { name, arguments: args });
  assert.equal(result.isError, false, result.content[0].text);
  const body = result.content[0].text;
  assert.match(body, /^\d{4}-\d\d-\d\d .*（日本時間）時点/);
  return body.split('\n').slice(1).join('\n');
}

const challenge = await run('/.well-known/openai-apps-challenge');
assert.match(challenge.headers.get('Content-Type'), /^text\/plain/);
assert.equal(await challenge.text(), env.OPENAI_APPS_CHALLENGE);
for (const page of ['privacy', 'terms', 'support']) {
  const html = (await asset('/' + page + '.html')).toString();
  assert.match(html, /くまもとバスどこ？/);
  if (page === 'support') {
    assert.match(html, /yuake\.doa@gmail\.com/);
    assert.match(html, /threads\.net\/@yuuya_tasima/);
    assert.doesNotMatch(html, /未決定/);
  }
}
assert.equal((await run('/mcp')).status, 405);
assert.equal((await run('/mcp', { method: 'POST', headers: { Origin: 'https://example.org' } })).status, 403);
const init = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } };
assert.equal((await rpc('initialize', init)).result.protocolVersion, init.protocolVersion);
assert.equal((await rpc('initialize', { ...init, protocolVersion: 'unknown' })).result.protocolVersion, '2025-11-25');
for (const key of Object.keys(init)) {
  assert.equal((await rpc('initialize', { ...init, [key]: undefined })).error.code, -32602);
}
for (const invalid of [{ protocolVersion: ' ' }, { capabilities: [] }, { clientInfo: {} }]) {
  assert.equal((await rpc('initialize', { ...init, ...invalid })).error.code, -32602);
}
for (const method of ['ping', 'tools/list', 'tools/call', 'initialize']) {
  for (const params of [1, [], null, 'x']) assert.equal((await rpc(method, params)).error.code, -32602);
}
const ping = { jsonrpc: '2.0', method: 'ping', id: 'x'.repeat(256) };
assert.equal((await (await post(ping)).json()).id, ping.id);
const longId = await (await post({ ...ping, id: ping.id + 'x' })).json();
assert.equal(longId.error.code, -32600);
assert.equal(longId.id, null);
assert.equal((await run('/mcp', { method: 'POST', headers: { 'Content-Length': '65537' }, body: '{}' })).status, 413);
assert.equal((await post({ ...ping, params: { text: 'あ'.repeat(22000) } })).status, 413);
assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
const { tools } = (await rpc('tools/list')).result;
assert.equal(tools.length, 4);
for (const tool of tools) {
  assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  assert.ok(tool.description.includes('時'));
}
assert.equal((await rpc('tools/call', { name: 'timetable', arguments: { stop: '通町筋', day: '平日', hour: -1 } })).error.code, -32602);
assert.equal((await rpc('tools/call', { name: 'next_buses', arguments: { stop: '通町筋', cookie: 'x' } })).error.code, -32602);

// 更新後も収録期間内の平日を使う。
const data = JSON.parse(await asset('/data.json'));
const start = ['sankobus', 'kumabus', 'dentetsu', 'toshibus'].map(slug =>
  data.groups.filter(g => g.slug === slug && g.mask.startsWith('1111')).map(g => g.start).sort()[0]).sort().at(-1);
const date = new Date(start.replace(/(....)(..)(..)/, '$1-$2-$3T07:00:00+09:00'));
while ([0, 6].includes(new Date(+date + 32400000).getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
Date.now = () => +date;
const stop = '保田窪一丁目';
const destination = '通町筋';
const weekday = { stop, day: '平日' };
const shops = await call('search_stops', { query: 'ローソン' });
assert.match(shops, /複数.*選んでください.*offset=20/);
const ids = [...shops.matchAll(/\((poi:[^)]+)\) 最寄り/g)].map(m => m[1]);
assert.ok(new Set(ids).size > 1);
assert.equal(await call('direct_routes', { stop, destination: 'ローソン' }), shops);
assert.equal(await call('next_buses', { stop: 'ローソン' }), shops);
const selected = await call('search_stops', { query: ids[1] });
assert.ok(selected.includes(ids[1]));
assert.match(selected, /直線距離/);
assert.doesNotMatch(await call('direct_routes', { stop, destination: ids[1] }), /選んでください|見つかりません/);
assert.match(await call('direct_routes', { stop, destination: '山の神' }), /複数.*選んで/);
const terminal = '桜町バスターミナル';
const first = await call('search_stops', { query: terminal });
assert.match(first, /残り[1-9]\d*件.*offset=20/);
assert.match(first, /熊本電鉄 方面例/);
const second = await call('search_stops', { query: terminal, offset: 20 });
assert.ok(!second.includes(first.split('\n')[1]));
assert.match(await call('next_buses', { stop: '今泉三差路' }), /離れて.*選んで/);
assert.match(await call('search_stops', { query: '阿蘇医療センター' }), /バス停を優先/);
const jasm = await call('search_stops', { query: 'JASMまえ' });
assert.match(jasm, /JASM前/);
assert.equal(await call('search_stops', { query: 'ｊａｓｍマエ' }), jasm);

// 審査材料の成功例 1〜5
const next = await call('next_buses', { stop: destination });
assert.equal(next.split('\n').length, 5);
assert.match(next, /あと\d+分 遅れ不明/);
assert.equal(rtCalls, 1);
const table = await call('timetable', weekday);
assert.match(table, /平日（.*\d{8}〜\d{8}.*）期間内の便 全\d+本/);
assert.match(table, /\d\d:\d\d .*保田窪一丁目/);
const busy = await call("timetable", { ...weekday, stop: destination });
assert.match(busy, /offset=150/);
assert.match(await call("timetable", { ...weekday, stop: destination, offset: 150 }), /\d\d:\d\d/);
const direct = await call('direct_routes', { stop, destination });
assert.match(direct, /\d\d:\d\d:\d\d 保田窪一丁目 .* [A-Z]\d-\d.* → 通町筋/);
const castle = await call('search_stops', { query: '熊本城' });
assert.match(castle, /直線距離/);
const distances = [...castle.matchAll(/約(\d+)m/g)].map(m => Number(m[1]));
assert.ok(distances.length > 1);
assert.deepEqual(distances, [...distances].sort((a, b) => a - b));
const hour = await call('timetable', { ...weekday, hour: 7 });
assert.match(hour, /07:\d\d/);
assert.ok(hour.split('\n').slice(1).every(line => line.startsWith('07:')));

// 審査材料の不成立例 1〜3
assert.match(await call('next_buses', { stop: '東京駅' }), /熊本市とその周辺を含む収録地域/);
assert.match(await call('direct_routes', { stop: '水前寺駅通り', destination: 'すずかけ台' }), /直通便はありません/);
assert.match(await call('timetable', { ...weekday, stop: 'あいうえお停留所' }), /見つかりません/);

assert.match(await call('search_stops', { query: '保田窪' }), /保田窪一丁目 \(sankobus:/);
for (const day of ['土曜', '日祝']) assert.match(await call('timetable', { stop, day }), /\d\d:\d\d/);
assert.match(await call('direct_routes', { stop, destination: '熊本城' }), /施設まで直線/);

// 実データの対象便にだけ合成した TripUpdate を付け、時刻・鮮度・日付を検証。
const entries = JSON.parse(await asset('/trip-map.json')).entries;
const origin = data.stops.find(s => s.name === stop && s.id.endsWith('_1'));
const now = Date.now() / 1000;
const key = new Date(+date + 32400000).toISOString().slice(0, 10).replaceAll('-', '');
for (const rows of Object.values(data.times[origin.id])) {
  for (const [minute, , , trip] of rows) {
    if (minute < 420 || minute > 465) continue;
    for (const [id] of entries[trip]) live[id] = { delayDate: key, delayAt: now, delay: 120 };
  }
}
const filtered = () => call('next_buses', { stop, destination });
assert.match(await filtered(), /→ 通町筋 .*120秒遅れ/);
stale = true;
assert.doesNotMatch(await filtered(), /120秒遅れ/);
stale = false;
for (const trip of Object.values(live)) trip.delayAt = now - 181;
assert.doesNotMatch(await filtered(), /120秒遅れ/);
for (const trip of Object.values(live)) Object.assign(trip, { delayAt: now, delayDate: '20000101' });
assert.doesNotMatch(await filtered(), /120秒遅れ/);
delete env.RT_STORE;
assert.match(await filtered(), /遅れ不明/);

// 2027/1/6（水）朝。翌週の月曜は成人の日。
const morning = Date.parse('2027-01-06T07:00:00+09:00') / 1000;
const update = { date: '20270106', delayAt: morning, delay: 120 };
const daily = { slug: 'a', start: '20270101', end: '20270131', mask: '1111111', add: [], rem: [] };
const groups = [daily];
const departures = { 0: [[480, 0, 0, 0]] };
const files = {
  '/stops-lite.json': { stops: [
    { id: 'a:1', name: '始発', agency: 'a' }, { id: 'a:2', name: '終点', agency: 'a' },
    { id: 'b:1', name: '始発', agency: 'b' },
  ], chunkCount: 1, tripCount: 1, tripChunkCount: 1 },
  '/stops-geo.json': { geo: [[32, 130], [33, 130], [32, 130]] },
  '/poi.json': {},
  '/stops-routes.json': { groups, routes: ['A'], heads: ['終点'], stopRoutes: [[0], [0], []] },
  '/times-chunks/times-0.json': { times: { 'a:1': departures, 'b:1': {} } },
  '/trips-chunks/trips-0.json': { trips: { 0: [[0, 480], [1, 500]] } },
  '/trip-map.json': { entries: [[['bus']]] },
};
const fixture = {
  ASSETS: { fetch: req => Response.json(files[new URL(req.url).pathname]) },
  RT_STORE: { idFromName: x => x, get: () => ({ fetch: () => Response.json({ trips: { bus: update } }) }) },
};
const query = (name, args = {}, at = morning) => lookup(fixture, base, name, { stop: 'a:1', ...args }, at);
for (const name of ['next_buses', 'direct_routes']) {
  const result = await query(name, name === 'direct_routes' ? { destination: 'a:2' } : {});
  assert.deepEqual([...result.matchAll(/予定 2027-01-(\d+) 08:00/g)].map(m => m[1]), ['06', '07', '08', '09', '10']);
  assert.doesNotMatch(result, /120秒遅れ/);
}
// 先の営業日より当日の便を優先。降車できない便は飛ばし、6本目以降のファイルは不要。
const sample = structuredClone(files);
Object.assign(sample['/stops-lite.json'], { tripCount: 7, tripChunkCount: 7 });
const sampleRows = sample['/times-chunks/times-0.json'].times['a:1'][0] = [];
for (let i = 6; i >= 0; i--) {
  sampleRows.push([480 + i, 0, 0, i]);
  if (i < 6) sample['/trips-chunks/trips-' + i + '.json'] = { trips: { [i]: [[0, 480 + i], [1, 500, i === 1 ? 1 : 0]] } };
}
const paths = [];
const limited = { ASSETS: { fetch(req) {
  const path = new URL(req.url).pathname;
  if (path.startsWith('/trips-chunks/')) paths.push(path);
  return Response.json(sample[path]);
} } };
const early = await lookup(limited, base, 'direct_routes', { stop: 'a:1', destination: 'a:2' }, morning);
assert.deepEqual([...early.matchAll(/予定 2027-01-06 08:(..)/g)].map(m => m[1]), ['00', '02', '03', '04', '05']);
assert.equal(paths.length, 6);
update.stops = { 1: { dep: morning + 3720 } };
assert.match(await query('next_buses'), /予定 2027-01-07 .*遅れ不明/);
update.delayDate = '20270106';
assert.match(await query('next_buses'), /120秒遅れ.*\n予定 2027-01-07 .*遅れ不明/);
update.stops[1] = { arr: morning + 3720, delay: 120 };
assert.doesNotMatch(await query('next_buses'), /120秒遅れ/);
groups.push({ ...daily, mask: '0000100' }, { ...daily, mask: '0000000', add: ['20270111'] },
  { ...daily, slug: 'b', end: '20270105' });
departures[1] = [[1499, 0, 0, 1]];
departures[2] = [[555, 0, 0, 2]];
daily.rem = ['20270107'];
const weekdays = await query('timetable', { day: '平日', stop: '始発' });
assert.match(weekdays, /24:59 .*【金】/);
assert.match(weekdays, /b 収録なし/);
assert.match(weekdays, /08:00 .*20270107.*を除く/);
assert.doesNotMatch(weekdays, /20270111|09:15/);
assert.match(await query('timetable', { day: '日祝' }), /09:15 .*20270111.*祝/);
console.log('test-mcp OK（4ツール、審査8件、運行情報、日付別の便、ドメイン確認）');
