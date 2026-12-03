const decoder = new TextDecoder();
export const operators = ["kumabus", "toshibus", "sankobus", "dentetsu"];
export const feeds = { trips: "trip_update", vehicles: "vpos_update", alerts: "alrt_update" };

class Reader {
  constructor(bytes, start = 0, end = bytes.length, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
    this.view = view;
  }

  advance(size) {
    const start = this.pos;
    this.pos += size;
    if (this.pos > this.end) throw new Error("protobuf のデータが途中で終わりました");
    return start;
  }

  int() {
    let value = 0;
    let factor = 1;
    for (let i = 0; i < 10; i++, factor *= 128) {
      const byte = this.bytes[this.advance(1)];
      value += (byte & 127) * factor;
      if (byte < 128) return i < 7 ? value : NaN;
    }
    throw new Error("protobuf の整数が不正です");
  }

  signed() {
    // A negative int32 occupies ten bytes. Keep its low 32 bits.
    let value = 0;
    for (let i = 0; i < 10; i++) {
      const byte = this.bytes[this.advance(1)];
      if (i < 5) value |= (byte & 127) << (7 * i);
      if (byte < 128) return value;
    }
    throw new Error("protobuf の整数が不正です");
  }

  message() {
    const length = this.int();
    if (!Number.isSafeInteger(length)) throw new Error("protobuf の長さが不正です");
    const start = this.advance(length);
    return new Reader(this.bytes, start, this.pos, this.view);
  }

  string() {
    const part = this.message();
    return decoder.decode(this.bytes.subarray(part.pos, part.end));
  }

  float() {
    return this.view.getFloat32(this.advance(4), true);
  }

  read(handlers) {
    while (this.pos < this.end) {
      const tag = this.int();
      const handler = handlers[tag];
      if (handler) handler(this);
      else {
        switch (tag & 7) {
          case 0: this.int(); break;
          case 1: this.advance(8); break;
          case 2: this.message(); break;
          case 5: this.advance(4); break;
          default: throw new Error("protobuf のフィールド形式が不正です");
        }
      }
    }
  }
}

function tripDescriptor(reader) {
  const trip = {};
  reader.read({
    10: r => { trip.id = r.string(); },
    26: r => { trip.date = r.string(); },
    42: r => { trip.route = r.string(); },
  });
  return trip;
}

function stopEvent(reader) {
  const event = {};
  reader.read({
    8: r => { event.delay = r.signed(); },
    16: r => { event.time = r.int(); },
  });
  return event;
}

function tripUpdate(reader) {
  let trip;
  let delay = null;
  const stops = Object.create(null);
  const sequence = Object.create(null);
  reader.read({
    10: r => { trip = tripDescriptor(r.message()); },
    18: r => {
      let id, seq;
      let arrival = {}, departure = {};
      r.message().read({
        8: s => { seq = s.int(); },
        18: s => { arrival = stopEvent(s.message()); },
        26: s => { departure = stopEvent(s.message()); },
        34: s => { id = s.string(); },
      });
      const update = { arr: arrival.time ?? null, dep: departure.time ?? null,
        delay: departure.delay ?? arrival.delay ?? null, seq };
      if (id && !Object.hasOwn(stops, id)) stops[id] = update;
      else if (seq !== undefined) sequence[seq] = { ...update, stopId: id };
    },
    40: r => { delay = r.signed(); },
  });
  return { trip, delay, stops, sequence };
}

function vehiclePosition(reader) {
  let trip;
  const vehicle = { lat: null, lon: null, stopId: null, seq: null };
  reader.read({
    10: r => { trip = tripDescriptor(r.message()); },
    18: r => r.message().read({
      13: p => { vehicle.lat = p.float(); },
      21: p => { vehicle.lon = p.float(); },
    }),
    24: r => { vehicle.seq = r.int(); },
    58: r => { vehicle.stopId = r.string(); },
  });
  return { trip, vehicle };
}

function translated(reader) {
  let translation;
  reader.read({ 10: r => {
    const entry = r.message();
    if (translation === undefined) {
      translation = "";
      entry.read({ 10: t => { translation = t.string(); } });
    }
  } });
  return translation ?? "";
}

function alertMessage(reader) {
  const alert = { header: "", description: "", routes: [], stops: [] };
  const routes = new Set();
  const stops = new Set();
  reader.read({
    // informed_entity: route_id (field 2) と stop_id (field 5) を拾い、
    // trip (field 4) があればその route_id も対象に含める。
    42: r => r.message().read({
      18: e => routes.add(e.string()),
      34: e => e.message().read({ 42: t => routes.add(t.string()) }),
      42: e => stops.add(e.string()),
    }),
    82: r => { alert.header = translated(r.message()); },
    90: r => { alert.description = translated(r.message()); },
  });
  alert.routes = [...routes];
  alert.stops = [...stops];
  return alert;
}

export function decodeFeed(input, type) {
  const result = [];
  const entity = {
    trips: { 26: r => result.push(tripUpdate(r.message())) },
    vehicles: { 34: r => result.push(vehiclePosition(r.message())) },
    alerts: { 42: r => result.push(alertMessage(r.message())) },
  }[type];
  if (!entity) throw new Error("フィードの種類が不明です");
  let header = false;
  let timestamp = null;
  new Reader(new Uint8Array(input)).read({
    10: r => {
      r.message().read({
        10: h => { header = Boolean(h.string()); },
        24: h => { timestamp = h.int(); },
      });
    },
    18: r => r.message().read(entity),
  });
  if (!header) throw new Error("GTFS-RT のヘッダーがありません");
  result.timestamp = timestamp;
  return result;
}

export async function loadFeed(slug, type, fetcher = fetch) {
  // The serving side has more than one copy of these files and they
  // are not equally fresh: the Worker can be handed a snapshot over
  // an hour old (running buses then look finished and lose their
  // realtime data) while another fetch gets the current one. The
  // feed header carries its own timestamp, so freshness is checkable:
  // retry while the snapshot is stale and keep the freshest copy.
  const url = `https://km.bus-vision.jp/realtime/${slug}_${feeds[type]}.bin?t=${Date.now()}`;
  let lastError;
  let best = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(8000),
        headers: { "Cache-Control": "no-cache" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const entries = decodeFeed(await response.arrayBuffer(), type);
      if (!best || (entries.timestamp ?? 0) > (best.timestamp ?? 0)) best = entries;
      if (entries.timestamp && Date.now() / 1000 - entries.timestamp <= 120) return entries;
    } catch (error) {
      lastError = error;
    }
  }
  if (best) return best;
  throw new Error(`${slug}/${feeds[type]}: ${lastError.message}`, { cause: lastError });
}

export function combineFeeds(results, generatedAt = Math.floor(Date.now() / 1000)) {
  const trips = Object.create(null);
  const alerts = [];
  const seenAlerts = new Map();
  for (const { slug, type, entries } of results) {
    if (type === "alerts") {
      for (const entry of entries) {
        const key = `${(entry.header ?? "").trim()}\n${(entry.description ?? "").trim()}`;
        // route_id は末尾の日付あり・なしの揺れがあるので落として揃え、
        // 事業者 slug を前置して data 側の ID と突き合わせられる形にする
        // （バス停は data 側が "slug:stop_id" 形式なので同じ前置で一致する）。
        const routes = (entry.routes ?? []).map(id => `${slug}:${id.replace(/_\d{8}$/, "")}`);
        const stops = (entry.stops ?? []).map(id => `${slug}:${id}`);
        const existing = seenAlerts.get(key);
        if (existing) {
          // 同じお知らせが複数事業者から来たら、対象路線・バス停は合算する。
          existing.routes = [...new Set([...existing.routes, ...routes])];
          existing.stops = [...new Set([...existing.stops, ...stops])];
          continue;
        }
        const alert = { header: entry.header, description: entry.description,
          routes: [...new Set(routes)], stops: [...new Set(stops)] };
        seenAlerts.set(key, alert);
        alerts.push(alert);
      }
      continue;
    }
    for (const entry of entries) {
      if (!entry.trip?.id) continue;
      const id = `${slug}:${entry.trip.id}`;
      const trip = trips[id] ??= { delay: null, stops: {}, vehicle: null, date: entry.trip.date };
      trip.date ??= entry.trip.date;
      if (type === "trips") {
        trip.delay = entry.delay;
        trip.stops = entry.stops;
        if (Object.keys(entry.sequence).length) trip.sequence = entry.sequence;
      } else if (Number.isFinite(entry.vehicle.lat) && Number.isFinite(entry.vehicle.lon)) {
        trip.vehicle = entry.vehicle;
      }
    }
  }
  return { trips, alerts, generatedAt };
}

// Buses flicker in and out of the source feeds: a vehicle that was
// present in one refresh can be missing from the next few, then come
// back. Without a grace period those buses vanish from the app (and
// silently fall back to timetable-only times). So trips missing from
// the fresh merge are carried over from the previous merge, stamped
// with when the feed last actually reported them (lastSeen), and only
// while that stamp is under 150 seconds old — a bus that really ended
// its run ages out instead of lingering.
export function mergeWithPrevious(fresh, previous) {
  if (!previous?.trips) return fresh;
  let trips = null;
  for (const [id, trip] of Object.entries(previous.trips)) {
    if (id in fresh.trips) continue;
    const lastSeen = trip.lastSeen ?? previous.generatedAt ?? 0;
    if (fresh.generatedAt - lastSeen > 150) continue;
    trips ??= { ...fresh.trips };
    trips[id] = { ...trip, lastSeen };
  }
  return trips ? { ...fresh, trips } : fresh;
}

// The merged realtime snapshot lives in a single Durable Object so
// every edge location serves the same data and the carry-over history
// actually persists. (With the per-location Cache API, each location
// had its own usually-cold cache: the previous merge was almost never
// there when a refresh ran, so buses flickered in and out depending on
// which location a request happened to land on.)
// Trips are stored one key each: a whole snapshot exceeds the
// per-value storage limit.
export class RtStore {
  constructor(state, env) {
    this.state = state;
    this.data = null;
    this.loading = null;
  }

  async load() {
    if (this.data) return this.data;
    const meta = await this.state.storage.get("meta");
    if (!meta) return null;
    const entries = await this.state.storage.list({ prefix: "t:" });
    const trips = {};
    for (const [key, trip] of entries) trips[key.slice(2)] = trip;
    this.data = { trips, alerts: meta.alerts, generatedAt: meta.generatedAt };
    return this.data;
  }

  async refresh() {
    const previous = await this.load();
    const results = await Promise.all(operators.flatMap(slug =>
      Object.keys(feeds).map(async type => ({ slug, type, entries: await loadFeed(slug, type) }))));
    const fresh = combineFeeds(results);
    for (const trip of Object.values(fresh.trips)) trip.lastSeen = fresh.generatedAt;
    const data = mergeWithPrevious(fresh, previous);
    const puts = { meta: { alerts: data.alerts, generatedAt: data.generatedAt } };
    for (const [id, trip] of Object.entries(data.trips)) puts[`t:${id}`] = trip;
    await this.state.storage.put(puts);
    if (previous) {
      const gone = Object.keys(previous.trips).filter(id => !(id in data.trips)).map(id => `t:${id}`);
      if (gone.length) await this.state.storage.delete(gone);
    }
    this.data = data;
    return data;
  }

  async fetch(request) {
    const url = new URL(request.url);
    let data = await this.load();
    const fresh = data && Date.now() / 1000 - data.generatedAt < 20;
    if (!fresh) {
      try {
        this.loading ??= this.refresh().finally(() => { this.loading = null; });
        data = await this.loading;
      } catch (error) {
        if (!data) {
          return Response.json({ error: error.message }, { status: 502, headers: { "Cache-Control": "no-store" } });
        }
        return Response.json(filterData(data, url), { headers: { "Cache-Control": "no-store", "X-RT-Stale": "1" } });
      }
    }
    return Response.json(filterData(data, url), { headers: { "Cache-Control": "no-store" } });
  }
}

// --- Web Push の土台 ---
// 購読の保存（PushStore）と、登録直後の確認通知1通の送信まで。
// 定期送信ジョブ（バスが10分前に近づいたら送る）は次段で、ここには無い。
// VAPID 鍵は env の secret（VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY /
// VAPID_SUBJECT）で渡す。未設定なら /api/push/key が enabled:false を
// 返し、画面側は通知ボタン自体を出さない。登録だけは鍵なしでも受け、
// テスト送信は鍵がある時だけ行う。
// 鍵の形式: PUBLIC は非圧縮点（65バイト）の base64url、PRIVATE は
// 秘密スカラー d（32バイト）の base64url。

function bytesFromB64url(value) {
  const base64 = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
}

function bytesToB64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function pushConfigured(env) {
  return Boolean(env?.VAPID_PUBLIC_KEY && env?.VAPID_PRIVATE_KEY);
}

async function hmacSha256(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

// VAPID (RFC 8292): push サービス宛ての JWT を ES256 で署名する。
export async function createVapidJwt(endpoint, env) {
  const publicBytes = bytesFromB64url(env.VAPID_PUBLIC_KEY);
  if (publicBytes.length !== 65 || publicBytes[0] !== 4) {
    throw new Error("VAPID_PUBLIC_KEY は非圧縮点（65バイト）で指定してください");
  }
  const jwk = {
    kty: "EC", crv: "P-256",
    x: bytesToB64url(publicBytes.subarray(1, 33)),
    y: bytesToB64url(publicBytes.subarray(33, 65)),
    d: env.VAPID_PRIVATE_KEY,
  };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const encode = value => bytesToB64url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${encode({ typ: "JWT", alg: "ES256" })}.${encode({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.VAPID_SUBJECT || "mailto:busdoko@example.invalid",
  })}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input));
  return `${input}.${bytesToB64url(new Uint8Array(signature))}`;
}

// ペイロード暗号化 (RFC 8291, aes128gcm)。戻り値はそのまま POST の body。
export async function encryptPayload(payload, p256dh, auth) {
  const uaPublic = bytesFromB64url(p256dh);
  const authSecret = bytesFromB64url(auth);
  const serverKeys = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const serverPublic = new Uint8Array(await crypto.subtle.exportKey("raw", serverKeys.publicKey));
  const uaKey = await crypto.subtle.importKey(
    "raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: uaKey }, serverKeys.privateKey, 256));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prkKey = await hmacSha256(authSecret, shared);
  const info = new Uint8Array([...new TextEncoder().encode("WebPush: info\0"), ...uaPublic, ...serverPublic]);
  const ikm = await hmacSha256(prkKey, new Uint8Array([...info, 1]));
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk,
    new Uint8Array([...new TextEncoder().encode("Content-Encoding: aes128gcm\0"), 1]))).subarray(0, 16);
  const nonce = (await hmacSha256(prk,
    new Uint8Array([...new TextEncoder().encode("Content-Encoding: nonce\0"), 1]))).subarray(0, 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  // 単一レコード前提: 本文 + 区切り 0x02（パディングなし）。
  const plain = new Uint8Array([...new TextEncoder().encode(payload), 2]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce }, aesKey, plain));
  const header = new Uint8Array(16 + 4 + 1 + serverPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = serverPublic.length;
  header.set(serverPublic, 21);
  return new Uint8Array([...header, ...cipher]);
}

export async function sendPush(subscription, payload, env, fetcher = fetch) {
  const jwt = await createVapidJwt(subscription.endpoint, env);
  const body = await encryptPayload(payload, subscription.keys.p256dh, subscription.keys.auth);
  const response = await fetcher(subscription.endpoint, {
    method: "POST",
    headers: {
      "Authorization": `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "60",
    },
    body,
  });
  if (!response.ok && response.status !== 201) {
    throw new Error(`push サービスが HTTP ${response.status} を返しました`);
  }
  return response.status;
}

// 購読の保存先。RtStore とは別クラスにしてある（役割も更新頻度も違う）。
// 1 endpoint = 1 レコード（キー s:<endpoint の SHA-256>）で、その中に
// 通知対象のバス停（stop: { name?, id? }）の配列を持つ。
export class PushStore {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async keyFor(endpoint) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
    return "s:" + [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  }

  async subscribe(body) {
    const subscription = body?.subscription;
    const stop = body?.stop;
    const endpoint = subscription?.endpoint;
    const keys = subscription?.keys;
    if (typeof endpoint !== "string" || !endpoint.startsWith("https://")
      || typeof keys?.p256dh !== "string" || typeof keys?.auth !== "string"
      || !stop || (typeof stop.name !== "string" && typeof stop.id !== "string")) {
      return Response.json({ error: "購読の形式が不正です" }, { status: 400 });
    }
    const key = await this.keyFor(endpoint);
    const record = await this.state.storage.get(key)
      ?? { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, stops: [] };
    record.keys = { p256dh: keys.p256dh, auth: keys.auth };
    const label = JSON.stringify({ name: stop.name ?? null, id: stop.id ?? null });
    if (!record.stops.some(s => JSON.stringify({ name: s.name ?? null, id: s.id ?? null }) === label)) {
      record.stops.push({ name: stop.name ?? undefined, id: stop.id ?? undefined });
    }
    if (record.stops.length > 20) record.stops = record.stops.slice(-20);
    record.updatedAt = Date.now();
    await this.state.storage.put(key, record);
    // 登録できた確認として1通だけ送る。鍵未設定なら送らず、その旨を返す。
    let testSent = false;
    if (pushConfigured(this.env)) {
      try {
        await sendPush(record, JSON.stringify({
          title: "Kumamoto BusDoko",
          body: "通知を登録しました。対象のバスが近づいたらお知らせします。",
        }), this.env);
        testSent = true;
      } catch { /* 送信失敗でも登録自体は有効。testSent:false で伝える */ }
    }
    return Response.json({ ok: true, testSent, stops: record.stops.length });
  }

  async unsubscribe(body) {
    const endpoint = body?.endpoint;
    if (typeof endpoint !== "string") {
      return Response.json({ error: "endpoint が必要です" }, { status: 400 });
    }
    const key = await this.keyFor(endpoint);
    const record = await this.state.storage.get(key);
    if (!record) return Response.json({ ok: true, stops: 0 });
    if (body.stop) {
      const label = JSON.stringify({ name: body.stop.name ?? null, id: body.stop.id ?? null });
      record.stops = record.stops.filter(
        s => JSON.stringify({ name: s.name ?? null, id: s.id ?? null }) !== label);
    } else {
      record.stops = [];
    }
    if (!record.stops.length) await this.state.storage.delete(key);
    else await this.state.storage.put(key, record);
    return Response.json({ ok: true, stops: record.stops.length });
  }

  async fetch(request) {
    if (new URL(request.url).pathname !== "/api/push/subscribe") {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    let body;
    try { body = await request.json(); } catch {
      return Response.json({ error: "JSON が不正です" }, { status: 400 });
    }
    if (request.method === "POST") return this.subscribe(body);
    if (request.method === "DELETE") return this.unsubscribe(body);
    return new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } });
  }
}

// Clients only need realtime data for the trips on screen. Filtering here
// keeps each 30-second poll small: no filter = everything (legacy),
// ?alerts=1 = alerts only, ?trips=id,id = just those trips plus alerts.
function filterData(data, url) {
  if (url.searchParams.has("alerts")) {
    return { trips: {}, alerts: data.alerts, generatedAt: data.generatedAt };
  }
  const wanted = url.searchParams.get("trips");
  if (!wanted) return data;
  const keys = new Set(wanted.split(",").filter(Boolean).slice(0, 300));
  if (!keys.size) return data;
  const trips = {};
  for (const key of keys) {
    if (Object.hasOwn(data.trips, key)) trips[key] = data.trips[key];
  }
  return { trips, alerts: data.alerts, generatedAt: data.generatedAt };
}

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    if (requestUrl.pathname === "/api/push/key") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      const enabled = pushConfigured(env);
      return Response.json(
        { enabled, publicKey: enabled ? env.VAPID_PUBLIC_KEY : null },
        { headers: { "Cache-Control": "no-store" } });
    }
    if (requestUrl.pathname === "/api/push/subscribe") {
      const stub = env.PUSH_STORE.get(env.PUSH_STORE.idFromName("global"));
      return stub.fetch(request);
    }
    if (requestUrl.pathname !== "/api/rt") return env.ASSETS.fetch(request);
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    const stub = env.RT_STORE.get(env.RT_STORE.idFromName("global"));
    return stub.fetch(request);
  },
};
