import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
const at = Date.parse('2027-01-06T07:00:00+09:00');
const originalNow = Date.now;
Date.now = () => at;

const queries = [
  ['next_buses', { stop: '通町筋' }],
  ['direct_routes', { stop: '通町筋', destination: '桜町バスターミナル' }],
  ['timetable', { stop: '熊本駅前', date: '20270106', hour: 7 }],
  ['search_stops', { query: '桜町' }],
  ['search_stops', { query: '熊本城' }],
  ['next_buses', { stop: '今泉三差路' }],
];

try {
  const init = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'measure', version: '1' } };
  const instructions = (await rpc('initialize', init)).result.instructions.length;
  const list = (await rpc('tools/list')).result;
  assert.equal(list.tools.length, 4);
  const definitions = JSON.stringify(list).length;
  console.log('fixed', definitions + instructions, { definitions, instructions });
  for (const [name, args] of queries) {
    const result = await callResult(name, args);
    const text = result.content[0].text.length;
    const structured = JSON.stringify(result.structuredContent ?? '').length;
    console.log(name, args, text + structured, { text, structured });
  }
} finally {
  Date.now = originalNow;
}
