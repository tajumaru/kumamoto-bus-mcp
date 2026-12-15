import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18');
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

// 審査材料の成功例 1〜5
const next = await call('next_buses', { stop: destination });
assert.equal(next.split('\n').length, 5);
assert.match(next, /あと\d+分 遅れ不明/);
assert.equal(rtCalls, 1);
const table = await call('timetable', weekday);
assert.match(table, /平日（代表日 \d{8}）全\d+本/);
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
assert.match(await call('next_buses', { stop: '東京駅' }), /熊本市内のバスのみ/);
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
    for (const [id] of entries[trip]) live[id] = { date: key, delayAt: now, delay: 120 };
  }
}
const filtered = () => call('next_buses', { stop, destination });
assert.match(await filtered(), /→ 通町筋 .*120秒遅れ/);
stale = true;
assert.doesNotMatch(await filtered(), /120秒遅れ/);
stale = false;
for (const trip of Object.values(live)) trip.delayAt = now - 181;
assert.doesNotMatch(await filtered(), /120秒遅れ/);
for (const trip of Object.values(live)) Object.assign(trip, { delayAt: now, date: '20000101' });
assert.doesNotMatch(await filtered(), /120秒遅れ/);
delete env.RT_STORE;
assert.match(await filtered(), /遅れ不明/);
console.log('test-mcp OK（4ツール、審査8件、運行情報、ドメイン確認）');
