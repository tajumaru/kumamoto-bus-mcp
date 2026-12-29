import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lookup } from "../src/bus-lookup.mjs";
import worker from '../src/worker.js';

const asset = path => readFile(new URL('../public' + path, import.meta.url));
const base = 'https://norukuma.com';
const env = {
  ASSETS: { fetch: async req => new Response(await asset(new URL(req.url).pathname)) },
  OPENAI_APPS_CHALLENGE: 'test+token/=',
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
async function callResult(name, args) {
  const { result } = await rpc('tools/call', { name, arguments: args });
  assert.equal(result.isError, false, result.content[0].text);
  return result;
}
async function call(name, args) {
  const result = await callResult(name, args);
  const body = result.content[0].text;
  assert.equal(body.split('\n')[0], jst.format(Date.now()) + '（日本時間）時点');
  const text = body.split('\n').slice(1).join('\n');
  // 利用者向け本文に内部ID（停留所ID・施設ID）を出さない。IDは structuredContent 側で保持する。
  assert.doesNotMatch(text, /\((?:[a-z]+:)[^)]*\)/);
  return text;
}

const challenge = await run('/.well-known/openai-apps-challenge');
assert.match(challenge.headers.get('Content-Type'), /^text\/plain/);
assert.equal(await challenge.text(), env.OPENAI_APPS_CHALLENGE);
for (const page of ['privacy', 'terms', 'support']) {
  const html = (await asset('/' + page + '.html')).toString();
  assert.match(html, /くまもとバスどこ？/);
  assert.match(html, /<title>.+くまもとバスどこ？/);
  assert.match(html, /width=device-width/);
  if (page === 'privacy') assert.match(html, /OpenAI.*保存しません.*利用回数の制限.*IPアドレス/);
  if (page === 'support') {
    assert.match(html, /yuake\.doa@gmail\.com/);
    assert.match(html, /instagram\.com\/noru\.kuma/);
    assert.doesNotMatch(html, /未決定/);
  }
}
assert.equal((await run('/mcp')).status, 405);
assert.equal((await run('/mcp', { method: 'POST', headers: { Origin: 'https://example.org' } })).status, 403);
const broken = await run('/mcp', { method: 'POST', body: '{' });
const parseError = await broken.json();
assert.equal(parseError.id, null);
assert.equal(parseError.error.code, -32700);
const unreadable = await run('/mcp', {
  method: 'POST', duplex: 'half',
  body: new ReadableStream({ pull(controller) { controller.error(new Error('read failed')); } }),
});
const readError = await unreadable.json();
assert.equal(readError.id, null);
assert.equal(readError.error.code, -32603);
assert.equal((await (await post({ method: 'ping', id: 1 })).json()).error.code, -32600);
assert.equal((await rpc('unknown')).error.code, -32601);
assert.equal((await rpc('tools/call', { name: 'unknown', arguments: {} })).error.code, -32602);
assert.equal((await rpc('initialize')).error.code, -32602);
const init = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } };
const initialized = (await rpc('initialize', init)).result;
assert.match(initialized.instructions, /市電.*ツールを使わず.*バスのみ/);
assert.equal(initialized.protocolVersion, init.protocolVersion);
assert.match(initialized.instructions, /熊本市とその周辺のバス専用/);
assert.match(initialized.instructions, /熊本以外.*ツールで探したりウェブの情報で回答したりせず.*対象は熊本のバスだけです/);
assert.match(initialized.instructions, /熊本のバス.*ウェブ検索より先にこのサーバーのツール/);
assert.equal((await rpc('initialize', { ...init, protocolVersion: 'unknown' })).result.protocolVersion, '2025-11-25');
for (const key of Object.keys(init)) {
  assert.equal((await rpc('initialize', { ...init, [key]: undefined })).error.code, -32602);
}
for (const invalid of [{ protocolVersion: ' ' }, { capabilities: [] }, { clientInfo: {} },
  { clientInfo: { name: 'test' } }, { clientInfo: { version: '1' } }]) {
  assert.equal((await rpc('initialize', { ...init, ...invalid })).error.code, -32602);
}
for (const method of ['ping', 'tools/list', 'tools/call', 'initialize']) {
  for (const params of [1, [], null, 'x']) assert.equal((await rpc(method, params)).error.code, -32602);
}
const ping = { jsonrpc: '2.0', method: 'ping', id: 'x'.repeat(256) };
assert.equal((await (await post(ping)).json()).id, ping.id);

{
  const counts = new Map();
  const limitedEnv = {
    ...env,
    MCP_RATE_LIMITER: {
      async limit({ key }) {
        const count = (counts.get(key) || 0) + 1;
        counts.set(key, count);
        return { success: count <= 60 };
      },
    },
  };
  const sendPing = ip => worker.fetch(new Request(base + '/mcp', {
    method: 'POST', headers: { 'CF-Connecting-IP': ip }, body: JSON.stringify(ping),
  }), limitedEnv);
  const ip = '192.0.2.1';
  for (let i = 0; i < 60; i++) {
    const response = await sendPing(ip);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).id, ping.id);
  }
  const blocked = await sendPing(ip);
  assert.equal(blocked.status, 429);
  assert.match(blocked.headers.get('Content-Type'), /^application\/json/);
  assert.deepEqual(await blocked.json(), { error: 'Too many requests' });
  assert.equal(counts.get(ip), 61);
  assert.equal((await sendPing('192.0.2.2')).status, 200);
}

const longId = await (await post({ ...ping, id: ping.id + 'x' })).json();
assert.equal(longId.error.code, -32600);
assert.equal(longId.id, null);
assert.equal((await run('/mcp', { method: 'POST', headers: { 'Content-Length': '65537' }, body: '{}' })).status, 413);
assert.equal((await post({ ...ping, params: { text: 'あ'.repeat(22000) } })).status, 413);
const notification = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
assert.equal(notification.status, 202);
assert.equal(await notification.text(), '');
const { tools } = (await rpc('tools/list')).result;
assert.match(initialized.instructions, /stop・destination.*正式名・ID、施設名・施設ID/);
for (const { inputSchema: { properties } } of tools) {
  if (properties.stop) assert.equal(properties.stop.description, '乗車地（同名の各のりばを含む）');
  if (properties.destination) assert.equal(properties.destination.description, '降車地');
}
const purposes = {
  search_stops: [/バス停.*候補/, /施設.*最寄り/, /同じquery.*offset/],
  next_buses: [/direct_routes/, /今から.*発車見込み/, /遅れ/, /バス停の名前だけ.*行き先の指定は不要/, /○○から次のバスはいつ？.*行き先を聞き返さず.*呼び出して/],
  timetable: [/今日から21日後まで/, /曜日別時刻表/, /時間帯/, /前回の応答に書かれた hour と offset をそのまま/, /offset を飛ばさない/],
  direct_routes: [/next_buses/, /バス停.*直通便/, /時刻.*系統/, /運賃/, /乗り換えは扱いません/],
};
assert.deepEqual(tools.map(t => t.name).sort(), Object.keys(purposes).sort());
assert.match(initialized.instructions, /内部ID.*表示しない/);
assert.match(initialized.instructions, /運賃.*金額も回答に含める/);
for (const tool of tools) {
  assert.doesNotMatch(tool.description, /内部ID.*表示しない/);
  assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  for (const purpose of purposes[tool.name]) assert.match(tool.description, purpose);
}
assert.equal((await rpc('tools/call', { name: 'timetable', arguments: { stop: '通町筋', day: '平日', hour: -1 } })).error.code, -32602);
assert.equal((await rpc('tools/call', { name: 'next_buses', arguments: { stop: '通町筋', cookie: 'x' } })).error.code, -32602);

const schema = tools.find(t => t.name === 'timetable').inputSchema;
assert.deepEqual(schema.anyOf, [{ required: ['day'] }, { required: ['date'] }]);
assert.equal(schema.properties.date.pattern, '^[0-9]{8}$');
for (const name of ['next_buses', 'direct_routes']) {
  const args = { stop: '熊駅', destination: '桜町', date: '20261229' };
  assert.equal((await rpc('tools/call', { name, arguments: args })).error.code, -32602);
}
const invalidDates = [null, 20261229, '２０２６１２２９', '明日', '2026122', '2026-12-29', '2026122x', '202612290'];
for (const args of [{}, ...invalidDates.map(date => ({ date })), { day: '日曜' }, { day: '土曜', hour: 30 }]) {
  const { error } = await rpc('tools/call', { name: 'timetable', arguments: { stop: '通町筋', ...args } });
  assert.equal(error.code, -32602);
  assert.match(error.message, /平日・土曜・日祝.*0〜29/);
}

// 最新の収録データで提出例が成立するか。日本の水曜朝に固定し、曜日指定は時刻表だけに使う。
const data = JSON.parse(await asset('/data.json'));
const jst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'medium' });
const at = Date.parse('2027-01-06T07:00:00+09:00');
const originalNow = Date.now;
Date.now = () => at;
const stop = '保田窪一丁目';
const destination = '通町筋';
const weekday = { stop, day: '平日' };
for (const [name, args] of [
  ['search_stops', { query: '市電' }], ['next_buses', { stop: '市電 通町筋' }],
  ['next_buses', { stop, destination: '路面電車' }], ['timetable', { ...weekday, stop: '市電' }],
  ['direct_routes', { stop, destination: '市電 通町筋' }],
]) {
  const response = await call(name, args);
  assert.match(response, /バス専用.*市電.*案内できません/);
  assert.doesNotMatch(response, /予定|見込み|方面例|期間内の便/);
}
assert.match(await call('search_stops', { query: '健軍電停前' }), /方面例.*\n健軍電停前 .*｜/);
const failed = await worker.fetch(new Request(base + '/mcp', { method: 'POST',
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'next_buses', arguments: { stop } } }) }), { ASSETS: { fetch: () => Response.error() } });
const failure = (await failed.json()).result;
assert.equal(failure.isError, true);
assert.match(failure.content[0].text, /^2027-01-06 07:00:00（日本時間）時点\n.*取得できません.*再度/);
const shops = await call('search_stops', { query: 'ローソン' });
assert.match(shops, /複数.*選んでください.*offset=20/);
assert.doesNotMatch(shops, /最寄り .*緯度・経度/);
const ids = (await callResult('search_stops', { query: 'ローソン' })).structuredContent.places.map(p => p.id);
assert.ok(ids.every(id => id.startsWith('poi:')));
assert.ok(new Set(ids).size > 1);
assert.equal(await call('direct_routes', { stop, destination: 'ローソン' }), shops);
assert.equal(await call('next_buses', { stop: 'ローソン' }), shops);
assert.equal((await callResult('search_stops', { query: ids[1] })).structuredContent.places[0].id, ids[1]);
const selected = await call('search_stops', { query: ids[1] });
assert.match(selected, /直線距離/);
assert.doesNotMatch(await call('direct_routes', { stop, destination: ids[1] }), /選んでください|見つかりません/);
assert.match(await call('direct_routes', { stop, destination: '山の神' }), /複数.*選んで/);
const terminal = '桜町バスターミナル';
const first = await call('search_stops', { query: terminal });
assert.match(first, /残り[1-9]\d*件.*offset=20/);
assert.match(first, /方面例[\s\S]*熊本電鉄｜/);
const second = await call('search_stops', { query: terminal, offset: 20 });
assert.ok(!second.includes(first.split('\n')[1]));
const apart = await call('next_buses', { stop: '今泉三差路' });
assert.match(apart, /離れて.*選んで/);
const stopIds = (await callResult('next_buses', { stop: '今泉三差路' })).structuredContent.stops.map(s => s.id);
assert.ok(new Set(stopIds).size > 1);
assert.doesNotMatch(await call('next_buses', { stop: stopIds[0] }), /選んで|見つかりません/);
assert.match(await call('search_stops', { query: '阿蘇医療センター' }), /バス停を優先/);
const jasm = await call('search_stops', { query: 'JASMまえ' });
assert.match(jasm, /JASM前/);
assert.equal(await call('search_stops', { query: 'ｊａｓｍマエ' }), jasm);

// NK-MCP-002：実データで別名の参照先と正式名での応答全文を照合する。
for (const [formal, queries] of [
  [terminal, ['桜町', '桜町BT', '桜町ＢＴ', '桜町bt']],
  ['熊本駅前', ['熊駅', '熊本駅']],
]) {
  assert.ok(data.stops.some(s => s.name === formal), formal);
  const expected = await call('next_buses', { stop: formal });
  assert.ok(expected.startsWith('予定 ') && expected.includes('乗車 ' + formal + ' '), expected);
  for (const input of queries) assert.equal(await call('next_buses', { stop: input }), expected, input);
}
for (const input of ['上熊本駅', '南熊本駅', '西熊本駅']) {
  const formal = input === '西熊本駅' ? input : input + '前';
  const result = await call('next_buses', { stop: input });
  assert.equal(result, await call('next_buses', { stop: formal }), input);
  assert.match(await call('search_stops', { query: input }), new RegExp('\n' + formal + ' '));
  assert.doesNotMatch(result, /乗車 熊本駅前 |\n熊本駅前 /);
}
assert.match(await call('search_stops', { query: '桜町' }), /全43件.*offset=20/);
assert.equal(await call('search_stops', { query: '桜町ＢＴ' }), first);

// 審査材料の成功例 1〜5
const next = await call('next_buses', { stop: destination });
const nextStops = (await callResult('next_buses', { stop: destination })).structuredContent.stops;
assert.ok(nextStops.length && nextStops.every(s => s.name === destination && s.id.includes(':')));
const nextRows = next.split('\n');
assert.equal(nextRows.length, 5);
let previous = at;
for (const [i, row] of nextRows.entries()) {
  const [, scheduled, minutes] = (i ? row.replace(/^予定 同日 /, '予定 2027-01-06 ') : row).match(/^予定 (2027-01-06 .{8}) 乗車 通町筋 .* 予定まで(\d+)分・遅れ不明$/);
  assert.doesNotMatch(row, /見込み/);
  const departure = Date.parse(scheduled.replace(' ', 'T') + '+09:00');
  assert.ok(departure >= previous);
  assert.equal(Number(minutes), Math.ceil((departure - at) / 60000));
  previous = departure;
}
const table = await call('timetable', weekday);
assert.match(table, /平日（.*\d{8}〜\d{8}.*）期間内の運行日を統合・終日\d+件/);
assert.match(table, /時台：この時間帯は\d+件|指定の時間帯は0件・近い時間帯から\d+件/);
assert.match(table, /保田窪一丁目/);
assert.equal(table.split('\n').slice(1).filter(line => /^\d\d:/.test(line)).length,
  Math.min(150, Number(table.match(/(?:この時間帯は|近い時間帯から)(\d+)件/)[1])));

// 元の停車順から、乗車時刻より後に目的地で降りられる便を探す。
function connects(origin, minute, target, line) {
  return Object.values(data.times[origin]).flat().some(([time, route, head, trip]) => {
    if (minute != null && (time !== minute || data.routes[route].split('：')[0] + ' ' + data.heads[head] + '行' !== line)) return false;
    const calls = data.trips[trip];
    const board = calls.findIndex(([i, t]) => data.stops[i].id === origin && t === time);
    return board >= 0 && calls.slice(board + 1).some(([i, t, skip]) => t >= time && skip !== 1 && target(data.stops[i]));
  });
}
const direct = await call('direct_routes', { stop, destination });
// 保田窪一丁目→通町筋は全便同額で運賃が確定するため、先頭にまとめ行が付く。
const directLines = direct.split('\n');
assert.equal(directLines[0], '運賃は全便280円');
for (const [i, row] of directLines.slice(1).entries()) {
  const [, h, m, line] = (i ? row.replace(/^予定 同日 /, '予定 2027-01-06 ') : row).match(/^予定 2027-01-06 (\d\d):(\d\d):00 乗車 保田窪一丁目 (?:\d+番 )?(\S.*) → 降車 通町筋 (?:\d+番 )?予定まで\d+分・遅れ不明(?: 運賃 \d+円)?$/);
  assert.ok(data.stops.filter(s => s.name === stop)
    .some(origin => connects(origin.id, Number(h) * 60 + Number(m), s => s.name === destination, line)), row);
  // 保田窪一丁目→通町筋は全便で区間運賃が確定する（実データの運賃表で照合）。
  assert.match(row, /運賃 280円$/, row);
}
// 乗車地・降車地のIDは structuredContent に保持され、ID指定の後続検索に使える。
const directStops = (await callResult('direct_routes', { stop, destination })).structuredContent.stops;
assert.ok(directStops.some(s => s.name === stop && s.id.includes(':')));
assert.ok(directStops.some(s => s.name === destination && s.id.includes(':')));
const castle = await call('search_stops', { query: '熊本城' });
assert.match(castle, /^熊本城からの直線距離.*\n家庭裁判所前 .*約208m/);
assert.equal((await callResult('search_stops', { query: '熊本城' })).structuredContent.places[0].id,
  'poi:32.80536,130.70549:熊本城');
assert.match(castle, /緯度・経度/);
const distances = [...castle.matchAll(/約(\d+)m/g)].map(m => Number(m[1]));
assert.ok(distances.length > 1);
assert.deepEqual(distances, [...distances].sort((a, b) => a - b));
const hour = await call('timetable', { ...weekday, hour: 7 });
// 変更前の同じ固定日時・収録データの応答全文。
assert.equal(createHash('sha256').update(hour).digest('hex'),
  '5223ad58eade077eea8ef06f517ee82a56a9ad23ebb2945ec251778e32334ec6');
const terminalBus = await call('direct_routes', { stop: destination, destination: terminal });
assert.match(terminalBus, /乗車 通町筋 .*→ 降車 桜町バスターミナル \d+番 /);
assert.match(terminalBus, /運賃 200円/);
// 通町筋→桜町BTは便により運賃が違う（200円と350円）ため、まとめ行は付かない。
assert.match(terminalBus.split('\n')[0], /^予定 /);
assert.match(terminalBus, /運賃 350円/);
Date.now = () => Date.parse('2026-12-28T07:00:00+09:00');
const dated = await call('timetable', { stop, date: '20261229', hour: 7 });
assert.match(dated, /^20261229 平日.*\n.+\n\d\d:/);
assert.equal(await call('timetable', { stop, date: '20261229', day: '土曜', hour: 7 }), dated);
assert.match(await call('timetable', { stop, date: '20270101' }), /^20270101 日祝.*\n.+\n\d\d:/);
for (const date of ['20261227', '20300101', '20270230', '20260230']) {
  assert.equal(await call('timetable', { stop, date }), date + 'の時刻表データがありません。');
}
const stationDate = { date: '20261229', hour: 7 };
const stationTable = await call('timetable', { stop: '熊駅', ...stationDate });
assert.match(stationTable, /^20261229 平日.*\n.+\n\d\d:/);
assert.equal(stationTable, await call('timetable', { stop: '熊本駅前', ...stationDate }));
assert.match(await call('timetable', { stop, date: '20261231' }), /^20261231 平日.*\n.+\n\d\d:/);
for (const [time, today] of [['2026-12-28T23:59', '20261228'], ['2026-12-29T00:01', '20261229']]) {
  Date.now = () => Date.parse(time + ':00+09:00');
  assert.match(await call('timetable', { ...weekday, hour: 7 }), new RegExp(today + '〜'));
  assert.ok((await call('timetable', { stop, date: today })).startsWith(today + ' 平日'));
}
assert.equal(await call('timetable', { stop, date: '20261228' }), '20261228の時刻表データがありません。');
Date.now = () => at;
assert.match(hour, /07:\d\d/);
assert.match(hour, /6〜8時台：この時間帯は/);
assert.ok(hour.split('\n').every(line => !/^\d\d:/.test(line) || /^(06|07|08):/.test(line)));

// 審査材料の不成立例 1〜3
const missing = 'バス停・施設が見つかりません。熊本市とその周辺を含む収録地域のバスが対象です。バス停名の一部や読み、近くの施設の正式名で探し直してください。';
assert.equal(await call('next_buses', { stop: '東京駅' }), missing);
const from = '水前寺駅通り';
const to = 'すずかけ台';
for (const name of [from, to]) {
  assert.ok(data.stops.some(s => s.name === name));
  assert.ok((await call('search_stops', { query: name })).includes('\n' + name + ' '));
}
for (const s of data.stops.filter(s => s.name === from)) {
  assert.equal(connects(s.id, null, target => target.name === to), false);
}
assert.match(await call('direct_routes', { stop: from, destination: to }), /^検索期限 \d{8}営業日までに直通便はありません。.*出発地.*到着地.*近くの別のバス停.*$/);
assert.equal(await call('timetable', { ...weekday, stop: 'あいうえお停留所' }), missing);
assert.match(await call('timetable', { ...weekday, stop: '保田窪一丁日' }), /見つかりません.*候補 .*\n保田窪一丁目 /);

assert.match(await call('search_stops', { query: '保田窪' }), /方面例[\s\S]*保田窪一丁目 .*｜/);
for (const day of ['土曜', '日祝']) assert.match(await call('timetable', { stop, day }), /\d\d:\d\d/);
assert.match(await call('direct_routes', { stop, destination: '熊本城' }), /施設まで直線/);

Date.now = originalNow;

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
let stale = false;
const fixture = {
  ASSETS: { fetch: req => Response.json(files[new URL(req.url).pathname]) },
  RT_STORE: { idFromName: x => x, get: () => ({ fetch: () => Response.json({ trips: { bus: update } },
    { headers: stale ? { 'X-RT-Stale': '1' } : {} }) }) },
};
const query = async (name, args = {}, at = morning) =>
  (await lookup(fixture, base, name, { stop: 'a:1', ...args }, at)).text;
// NK-MCP-002：実データに依存しない距離・ページ境界と別名失効の確認。
{
  const sample = structuredClone(files);
  const stops = sample['/stops-lite.json'].stops = Array.from({ length: 21 }, (_, i) =>
    ({ id: 'a:' + (i + 1), name: '熊本駅前', agency: 'a' }));
  const geo = sample['/stops-geo.json'].geo = stops.map(() => [32, 130]);
  sample['/times-chunks/times-0.json'].times = Object.fromEntries(stops.map(s => [s.id, departures]));
  const assets = { fetch: req => Response.json(sample[new URL(req.url).pathname]) };
  const nextAt = async stop => (await lookup({ ASSETS: assets }, base, 'next_buses', { stop }, morning)).text;
  assert.match(await nextAt('熊本駅'), /乗車 熊本駅前/);
  assert.equal(await nextAt('熊本駅'), await nextAt('熊本駅前'));
  for (const input of ['熊', '本駅']) assert.match(await nextAt(input), /候補 全21件/);
  geo[20] = [32.003, 130];
  for (const input of ['熊駅', '熊本駅', '熊本駅前']) assert.match(await nextAt(input), /300m以上.*IDで選んで/);
  geo[20] = [32, 130];
  geo[0] = null;
  assert.match(await nextAt('熊本駅'), /IDで選んで.*緯度・経度.*｜不明/s);
  geo[0] = [32, 130];
  stops[20].name = '熊本駅東口';
  assert.equal(await nextAt('熊本駅'), await nextAt('熊本駅前'));
  assert.match(await nextAt('熊本'), /候補 全21件.*offset=20/);
  stops[20].name = '熊本駅';
  assert.match(await nextAt('熊本駅'), /乗車 熊本駅 /);
  // 本文にIDは出ないが、structured には選ばれた停留所のIDが保持される。
  assert.deepEqual((await lookup({ ASSETS: assets }, base, 'next_buses', { stop: '熊本駅' }, morning))
    .structured.stops.map(s => s.id), ['a:21']);
  stops[20].name = '熊駅';
  assert.match(await nextAt('熊駅'), /乗車 熊駅 /);
  for (const s of stops) s.name = '新熊駅口';
  assert.match(await nextAt('熊駅'), /候補 全21件/);
}

// 1日1便。日付をまたぐ5便の順番と残り分を、各行の全文で確認する。
const expectedNext = [60, 1500, 2940, 4380, 5820].map((minutes, index) => {
  const stamp = '2027-01-' + String(6 + index).padStart(2, '0') + ' 08:00:00';
  return `予定 ${stamp} 乗車 始発 A 終点行 予定まで${minutes}分・遅れ不明`;
});
assert.deepEqual((await query('next_buses')).split('\n'), expectedNext);
assert.deepEqual((await query('direct_routes', { destination: 'a:2' })).split('\n'),
  expectedNext.map(row => row.replace(' 予定まで', ' → 降車 終点 予定まで')));
// ID指定検索の入口になるIDは structured 側に保持される（本文には出ない）。
assert.deepEqual((await lookup(fixture, base, 'next_buses', { stop: 'a:1' }, morning))
  .structured.stops.map(s => s.id), ['a:1']);
assert.deepEqual((await lookup(fixture, base, 'direct_routes', { stop: 'a:1', destination: 'a:2' }, morning))
  .structured.stops.map(s => s.id), ['a:1', 'a:2']);

// 運賃：確定できる区間だけ表示し、路線別の上書き・マスク・版ずれでは出さない。
{
  const withFares = structuredClone(files);
  withFares['/fares-index.json'] = { dataVersion: 'fare-v1', zones: [0, 1, 0], bucketCount: 32, flat: {} };
  withFares['/fares-buckets/fares-0.json'] = { dataVersion: 'fare-v1', base: { 0: { 1: 210 } }, over: {} };
  const fareEnv = () => ({ ASSETS: { fetch: req => Response.json(withFares[new URL(req.url).pathname]) } });
  const directFare = async () =>
    (await lookup(fareEnv(), base, 'direct_routes', { stop: 'a:1', destination: 'a:2' }, morning)).text;
  const plain = expectedNext.map(row => row.replace(' 予定まで', ' → 降車 終点 予定まで'));
  assert.deepEqual((await directFare()).split('\n'),
    ['運賃は全便210円', ...plain.map(row => row + ' 運賃 210円')]);
  // next_buses には運賃を付けない（降車地が決まっていないため）。
  assert.deepEqual((await lookup(fareEnv(), base, 'next_buses', { stop: 'a:1' }, morning)).text.split('\n'), expectedNext);
  withFares['/fares-buckets/fares-0.json'].over = { 0: { 0: { 1: 260 } } };
  assert.deepEqual((await directFare()).split('\n'),
    ['運賃は全便260円', ...plain.map(row => row + ' 運賃 260円')]);
  withFares['/fares-buckets/fares-0.json'].over = { 0: { 0: { 1: 0 } } };
  assert.deepEqual((await directFare()).split('\n'), plain);
  withFares['/fares-buckets/fares-0.json'].over = {};
  withFares['/fares-index.json'].dataVersion = 'fare-v2';
  assert.deepEqual((await directFare()).split('\n'), plain);
}

{
  const counts = new Map();
  const counted = { ...fixture, ASSETS: { fetch(req) {
    const path = new URL(req.url).pathname;
    counts.set(path, (counts.get(path) ?? 0) + 1);
    return fixture.ASSETS.fetch(req);
  } } };
  const expected = await query('direct_routes', { stop: '始発', destination: 'a:2' });
  for (const n of [1, 2]) {
    const result = (await lookup(counted, base, 'direct_routes', { stop: '始発', destination: '終点' }, morning)).text;
    assert.equal(result, expected);
    for (const path of ['/stops-geo.json', '/poi.json', '/stops-routes.json']) assert.equal(counts.get(path), n);
  }
}

// 先発便の停車順に乗車バス停がなくても、後続便は返す。
const mixed = structuredClone(files);
mixed['/stops-lite.json'].tripCount = 2;
mixed['/times-chunks/times-0.json'].times['a:1'][0].unshift([450, 0, 0, 1]);
mixed['/trips-chunks/trips-0.json'].trips[1] = [[1, 470]];
const mixedEnv = { ASSETS: { fetch: req => Response.json(mixed[new URL(req.url).pathname]) } };
assert.equal((await lookup(mixedEnv, base, 'direct_routes', { stop: 'a:1', destination: 'a:2' }, morning)).text,
  await query('direct_routes', { destination: 'a:2' }));

// 06:00〜11:06の307便を逆順で収録。窓（6〜8時台＝180本）のページ境界と時間帯の端も照合する。
const timetable = structuredClone(files);
const minutes = Array.from({ length: 307 }, (_, i) => 360 + i);
timetable['/times-chunks/times-0.json'].times['a:1'][0] = minutes.map((m, i) => [m, 0, 0, i]).reverse();
const expectedRows = minutes.map(m => new Date(m * 60000).toISOString().slice(11, 16) + ' A 終点行');
async function readPage(options, total) {
  const assets = { fetch: req => Response.json(timetable[new URL(req.url).pathname]) };
  const result = (await lookup({ ASSETS: assets }, base, 'timetable', { stop: 'a:1', day: '平日', ...options }, morning)).text;
  const [header, counts, ...rest] = result.split('\n');
  assert.match(header, /期間内の運行日を統合・終日307件/);
  if (!options.offset || options.offset < total) assert.ok(header.endsWith(' 始発'));
  const expected = options.hour === 4 ? '指定の時間帯は0件・近い時間帯から10件' : 'この時間帯は' + total + '件';
  assert.ok(counts.includes(expected), counts);
  return rest;
}
// 無指定は今（07:00）の前後1時間＝6〜8時台の180本が、ページングで全部たどれる。
const windowRows = expectedRows.slice(0, 180);
const allRows = [];
let offset = 0;
for (;;) {
  const lines = await readPage(offset ? { hour: 7, offset } : {}, windowRows.length);
  const more = /^続きは hour=7 offset=(\d+) を指定してください$/.exec(lines.at(-1));
  if (more) lines.pop();
  assert.deepEqual(lines, windowRows.slice(offset, offset + 150));
  allRows.push(...lines);
  if (!more) break;
  offset = Number(more[1]);
  assert.equal(offset, allRows.length);
  assert.ok(offset < windowRows.length);
}
assert.deepEqual(allRows, windowRows);
for (const end of [windowRows.length, windowRows.length + 1]) {
  assert.deepEqual(await readPage({ offset: end }, windowRows.length), ['これ以上、続きの便はありません']);
}
// hour=6 は 5〜7時台＝120本、hour=7 は 6〜8時台＝180本（1ページ目は150本＋続き案内）。
assert.deepEqual(await readPage({ hour: 6 }, 120), expectedRows.slice(0, 120));
assert.deepEqual(await readPage({ hour: 7 }, 180),
  [...windowRows.slice(0, 150), '続きは hour=7 offset=150 を指定してください']);
// 窓内に便が無い hour=4（3〜5時台）は、近い便10本にフォールバックする。
assert.deepEqual(await readPage({ hour: 4 }, 10), expectedRows.slice(0, 10));

// 先の営業日より当日の便を優先。降車できない便は飛ばし、6本目以降のファイルは不要。
const sample = structuredClone(files);
Object.assign(sample['/stops-lite.json'], { tripCount: 8, tripChunkCount: 8 });
const sampleRows = sample['/times-chunks/times-0.json'].times['a:1'][0] = [];
for (let i = 7; i >= 0; i--) {
  sampleRows.push([480 + i, 0, 0, i]);
  // 1は降車禁止、2は目的地を先に通る。7のファイルは用意しない。
  const calls = [[0, 480 + i], [1, 500, i === 1 ? 1 : 0]];
  if (i === 2) calls.splice(0, 2, [1, 470], [0, 482]);
  if (i < 7) sample['/trips-chunks/trips-' + i + '.json'] = { trips: { [i]: calls } };
}
const paths = [];
const limited = { ASSETS: { fetch(req) {
  const path = new URL(req.url).pathname;
  if (path.startsWith('/trips-chunks/')) paths.push(path);
  return Response.json(sample[path]);
} } };
const early = (await lookup(limited, base, 'direct_routes', { stop: 'a:1', destination: 'a:2' }, morning)).text;
assert.deepEqual(early.split('\n'), ['00', '03', '04', '05', '06'].map(m =>
  `予定 ${m === '00' ? '2027-01-06' : '同日'} 08:${m}:00 乗車 始発 A 終点行 → 降車 終点 予定まで${60 + Number(m)}分・遅れ不明`));
assert.equal(paths.length, 7);

update.stops = { 1: { dep: morning + 3720 } };
assert.match(await query('next_buses'), /予定 2027-01-07 .*遅れ不明/);
update.delayDate = '20270106';
assert.match(await query('next_buses'), /2分遅れ.*\n予定 2027-01-07 .*遅れ不明/);
update.stops[1] = { arr: morning + 3720, delay: 120 };
assert.deepEqual((await query('next_buses')).split('\n'), expectedNext);
delete update.stops;
const filtered = async () => (await query('next_buses', { destination: 'a:2' })).split('\n')[0];
const unknown = expectedNext[0].replace(' 予定まで', ' → 降車 終点 予定まで');
assert.match(await filtered(), /→ 降車 終点 .*見込み 2027-01-06 08:02:00 あと62分 2分遅れ/);
for (const [delay, status] of [[-90, '2分早い'], [-59, '59秒早着'], [0, '定刻通り'], [59, '59秒遅れ'], [60, '1分遅れ']]) {
  update.delay = delay;
  assert.ok((await filtered()).includes(status + '（運行情報'), status);
}
for (const delay of [null, false, undefined]) {
  update.delay = delay;
  assert.equal(await filtered(), unknown);
}
update.delay = 120;
stale = true;
assert.equal(await filtered(), unknown);
stale = false;
update.delayAt = morning - 181;
assert.equal(await filtered(), unknown);
Object.assign(update, { delayAt: morning, delayDate: '20270105' });
assert.equal(await filtered(), unknown);
update.delayDate = '20270106';
{
  const alias = structuredClone(files);
  alias['/stops-lite.json'].stops[0].name = terminal;
  const assets = { fetch: req => Response.json(alias[new URL(req.url).pathname]) };
  assert.match((await lookup({ ...fixture, ASSETS: assets }, base, 'next_buses', { stop: '桜町' }, morning)).text,
    /^予定 .*乗車 桜町バスターミナル .*2分遅れ/);
  for (const elapsed of [119, 120, 121]) {
    const now = morning + (60 + elapsed) * 60;
    Object.assign(update, { delayAt: now, delay: 122 * 60 });
    const result = await query('direct_routes', { destination: 'a:2' }, now);
    if (elapsed <= 120) assert.match(result, /^予定 2027-01-06 08:00:00 .*122分遅れ/);
    else assert.match(result, /^予定 2027-01-07 08:00:00 /);
  }
  Object.assign(update, { delayAt: morning, delay: 120 });
  const store = fixture.RT_STORE;
  for (const name of ['next_buses', 'direct_routes']) {
    let count = 0;
    fixture.RT_STORE = { ...store, get() { count++; return store.get(); } };
    const firstBus = async () => (await query(name, { destination: 'a:2' })).split('\n')[0];
    assert.equal(await firstBus(), unknown.replace('予定まで60分・遅れ不明',
      '見込み 2027-01-06 08:02:00 あと62分 2分遅れ（運行情報 2027-01-06 07:00:00）'));
    assert.equal(count, 1);
    update.delayAt = morning - 181;
    assert.equal(await firstBus(), unknown);
    update.delayAt = morning;
    fixture.RT_STORE = { ...store, get: () => ({ fetch() { throw new Error('offline'); } }) };
    assert.equal(await firstBus(), unknown);
    delete fixture.RT_STORE;
    assert.equal(await firstBus(), unknown);
  }
  // 予定を過ぎた便の次の営業日は、当日の後続5便より遅い。
  const live = structuredClone(files);
  const start = morning + 3660;
  live['/stops-lite.json'].tripCount = 6;
  for (let i = 1; i <= 5; i++) {
    live['/times-chunks/times-0.json'].times['a:1'][0].push([482 + i, 0, 0, i]);
    live['/trips-chunks/trips-0.json'].trips[i] = [[0, 482 + i], [1, 500]];
  }
  update.delayAt = start;
  const liveEnv = { RT_STORE: store, ASSETS: { fetch: req => Response.json(live[new URL(req.url).pathname]) } };
  const directLive = async () => (await lookup(liveEnv, base, 'direct_routes', { stop: 'a:1', destination: 'a:2' }, start)).text;
  const results = (await directLive()).split('\n');
  assert.equal(results.length, 5);
  assert.match(results[0], /08:00:00 .*見込み .*08:02:00 あと1分/);
  update.delay = 600;
  assert.match(await directLive(), /^予定 .*08:03:00 .*\n(?:.*\n){3}予定 .*08:07:00 /);
}
delete fixture.RT_STORE;
assert.equal(await filtered(), unknown);


files['/poi.json'] = { test: [['出発施設', 32.001, 130], ['遠方', 33.01, 130]] };
for (const name of ['next_buses', 'direct_routes']) {
  const rows = (await query(name, { stop: '出発施設', destination: 'a:2' })).split('\n');
  assert.match(rows.pop(), /bは時刻表データがありません/);
  assert.equal(rows.pop(), '施設からの直線距離：始発 約111m。徒歩時間は含みません。');
  assert.deepEqual(rows, expectedNext.map(row => row.replace(' 予定まで', ' → 降車 終点 予定まで')));
}
assert.match(await query('search_stops', { query: '遠方' }), /800m以内.*最寄りの収録バス停は終点（直線約1110m/);
const nearbyTime = await query('timetable', { day: '平日', stop: 'a:1', hour: 4 });
assert.match(nearbyTime, /終日1件.*\n.*近い時間帯から1件/);

// 同名停留所で直通を持つのは a 社だけ。b 社の収録期間は検索期限を超える。
groups.push({ ...daily, slug: 'b' });
for (const name of ['next_buses', 'direct_routes']) {
  const args = { stop: '始発', destination: 'a:2' };
  daily.end = '20270103';
  assert.equal(await query(name, args),
    '確認できた範囲では該当がありませんでした。aは2027年1月3日より後の時刻表データがありません。');
  daily.end = '20270107';
  const partial = await query(name, args);
  assert.match(partial, /^予定 2027-01-06/);
  assert.match(partial, /一覧はデータがある範囲の分です。aは2027年1月7日より後の時刻表データがありません。$/);
}
const otherStop = files['/times-chunks/times-0.json'].times['b:1'];
otherStop[1] = [[485, 0, 0, 1]];
const mixedPage = await query('timetable', { stop: '始発', day: '平日', hour: 8 });
assert.match(mixedPage, /終日2件 始発\n.+\n08:00 A 終点行【.+】\n08:05 A 終点行$/);
delete otherStop[1];
const zero = await query('timetable', { stop: 'b:1', day: '平日' });
assert.match(zero, /終日0件.*\n.*別の曜日区分（day）/);
assert.doesNotMatch(zero, /hour/);
groups.push({ ...daily, start: '20270112', end: '20270131', rem: ['20270110'] });
assert.match(await query('timetable', { stop: '始発', day: '平日' }), /a 20270106〜20270127（1月8日〜1月9日は収録なし）（1月11日は収録なし）、b 20270106〜20270127）/);
groups.pop();
daily.end = '20270131';
groups.pop();

groups.push({ ...daily, mask: '0000100' }, { ...daily, mask: '0000000', add: ['20270111'] },
  { ...daily, slug: 'b', end: '20270105' });
departures[1] = [[1499, 0, 0, 1]];
departures[2] = [[555, 0, 0, 2]];
daily.rem = ['20270107'];
const weekdaysLate = await query('timetable', { day: '平日', stop: '始発', hour: 24 });
assert.match(weekdaysLate, /【金】\n.+\n24:59（＝翌日0:59） A 終点行$/);
assert.match(weekdaysLate, /b 収録なし/);
assert.match(weekdaysLate, /20270106〜20270127/);
const weekdays = await query('timetable', { day: '平日', stop: '始発', hour: 8 });
assert.match(weekdays, /20270107.*を除く.*\n.+\n08:00 A 終点行$/);
assert.doesNotMatch(weekdays, /20270111|09:15/);
assert.match(await query('timetable', { day: '日祝', hour: 9 }), /09:15 .*20270111.*祝/);
departures[0].push([1799, 0, 0, 3]);
assert.match(await query('timetable', { day: '土曜', hour: 29 }), /20270109〜20270123.*\n.+\n29:59（＝翌日5:59） /);

{
  const special = structuredClone(files);
  const date = '20261229';
  const regular = { ...daily, start: '20261201', rem: [] };
  special['/stops-routes.json'].groups = [regular, { ...regular, rem: [date] },
    { ...regular, mask: '0000000', add: [date] }];
  special['/times-chunks/times-0.json'].times['a:1'] = {
    0: [[420, 0, 0, 0]], 1: [[430, 0, 0, 1]], 2: [[440, 0, 0, 2], [1445, 0, 0, 3]],
  };
  const assets = { fetch: req => Response.json(special[new URL(req.url).pathname]) };
  const tableOn = async (date, hour) => (await lookup({ ASSETS: assets }, base, 'timetable',
    { stop: 'a:1', date, hour }, Date.parse('2026-12-01T07:00:00+09:00') / 1000)).text;
  assert.deepEqual((await tableOn(date, 7)).split('\n').slice(2), ['07:00 A 終点行', '07:20 A 終点行']);
  special['/stops-routes.json'].groups[1].rem.push('20261231');
  special['/stops-routes.json'].groups[2].add.push('20261231');
  assert.deepEqual((await tableOn('20261231', 7)).split('\n').slice(2), ['07:00 A 終点行', '07:20 A 終点行']);
  assert.match(await tableOn(date, 24), /24:05（＝翌日0:05） A 終点行$/);
  assert.deepEqual((await tableOn('20270101', 7)).split('\n').slice(2), ['07:00 A 終点行', '07:10 A 終点行']);
}

console.log('test-mcp OK（4ツール、審査8件、運行情報、日付別の便、ドメイン確認）');
