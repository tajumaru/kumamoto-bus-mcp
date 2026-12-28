"use strict";
function serviceDay(start) {
  const date = new Date((start + jst) * 1000);
  return { start, key: date.toISOString().slice(0, 10).replaceAll("-", ""), weekday: (date.getUTCDay() + 6) % 7 };
}

function runsOn(group, day) {
  if (group.rem.includes(day.key)) return false;
  return group.add.includes(day.key) ||
    (day.key >= group.start && day.key <= group.end && group.mask[day.weekday] === "1");
}

// ダイヤ種別の判定。グループの mask を「平日系（月〜金のビットのみ）」
// 「土曜系（土のビット）」「日曜系（日のビット）」の3種に分け、今日
// 運行する全グループが1種にそろう時だけ種別を返す。年末年始や祝日で
// 会社ごとにパターンが割れる日は種別を断定できないので null（表示
// しない）。実データ（2026-12〜2027-03の96日）では88日が全社一致し、
// 割れたのは年末年始5日と祝日3日だけだった。
function serviceTypeLabel(day) {
  const families = new Set();
  for (const group of data.groups) {
    if (!runsOn(group, day)) continue;
    const saturday = group.mask[5] === "1";
    const sunday = group.mask[6] === "1";
    families.add(sunday && saturday ? "weekend" : sunday ? "holiday" : saturday ? "saturday" : "weekday");
    if (families.size > 1) return null;
  }
  if (families.size !== 1) return null;
  return { weekday: "平日ダイヤ", saturday: "土曜ダイヤ", holiday: "日曜・祝日ダイヤ" }[[...families][0]] ?? null;
}

function currentTrip(bus) {
  for (const [id, sequences] of tripMap[bus.index] ?? []) {
    const trip = Object.prototype.hasOwnProperty.call(realtime.trips, id) ? realtime.trips[id] : undefined;
    if (trip && (!trip.date || trip.date === bus.day.key)) {
      // その便の予測自体が古くなっていたら、予測は返さない
      // （estimate は時刻表の時刻で計算するようになる）。全体の
      // 鮮度ではなく、その便の予測の更新時刻で判断する。
      if (!predictionsLive(trip)) return {};
      return { trip, sequences };
    }
  }
  return {};
}

// 遅れの傾向：Worker が日々の実績を蓄積し、条件（観測5日以上・平均
// 3分以上の遅れ）を満たした便にだけ /api/rt の trends が付いてくる。
// データが貯まるまでは trends 自体が無い＝何も出ないのが正しい挙動。
// 記録の単位は便（毎日同じ時刻に走る便）で、trends の値は
// { days: 観測日数, avg: 平均遅れ（秒） }。
function trendOf(bus) {
  for (const [id] of tripMap[bus.index] ?? []) {
    const trend = realtime.trends?.[id];
    if (trend && Number.isFinite(trend.avg)) return trend;
  }
  return null;
}

// 発車カードには短く出す（根拠の日数は詳細画面で見せる）。
function trendNote(bus) {
  const trend = trendOf(bus);
  if (!trend) return null;
  const minutes = Math.round(trend.avg / 60);
  if (minutes < 1) return null;
  return `いつも${minutes}分ほど遅れがち`;
}

// 詳細画面では根拠（何日分の記録か）まで添えて出す。日数が読めない
// 形で届いた時は、壊れた文字列を出さないよう根拠の部分だけ落とす。
function trendDetailNote(bus) {
  const trend = trendOf(bus);
  if (!trend) return null;
  const minutes = Math.round(trend.avg / 60);
  if (minutes < 1) return null;
  const basis = Number.isInteger(trend.days) && trend.days > 0 ? `（${trend.days}日分の記録から）` : "";
  return `この便は平均${minutes}分ほど遅れがちです${basis}`;
}

// 蓄積途中（観測1〜4日）の便は、詳細画面にだけ小さく「記録中」と出す。
// 発車カードには出さない（うるさくしないため）。条件を満たした便は
// 傾向として出るので、ここでは扱わない。記録が無い便は何も出ない。
function trendProgressNote(bus) {
  for (const [id] of tripMap[bus.index] ?? []) {
    const progress = realtime.trendProgress?.[id];
    if (progress) {
      const basis = Number.isInteger(progress.days) && progress.days > 0 ? `（${progress.days}日分）` : "";
      return `遅れ傾向を記録中です${basis}`;
    }
  }
  return null;
}

function renderDetailTrend(bus) {
  const detailTrend = $("detail-trend");
  const note = trendDetailNote(bus) ?? trendProgressNote(bus);
  detailTrend.hidden = !note;
  if (note) detailTrend.textContent = note;
}

// バスの現在位置は、車両位置フィードではなく予測イベントから出す。
// 車両位置は会社によって長く止まったままのことがあり（産交では
// 現在位置のイベントが30分以上過去の車両が大半）、「今ここ」が
// 過去の場所になったり消えたりする。予測イベントは「あと◯分」と
// 同じ元データなので、最後に発車予測が現在時刻以前になった
// 停留所を現在位置とする。
function eventPosition(bus, live) {
  const calls = data.trips[bus.index];
  if (!calls || !live?.trip) return -1;
  const now = Date.now() / 1000;
  let at = -1;
  for (let position = 0; position < calls.length; position++) {
    const est = estimate(bus, position, true, live, true);
    // 予測の根拠（停留所ごとの予測か、便全体の遅れ）がない停留所は、
    // 定刻を過ぎていても「通過した」とは判定しない。根拠のないまま
    // 先まで数えると、手前の停留所にもまだ着いていないのに、予測の
    // ない降車先を「今ここ」にしてしまう（到着通知の誤発の元）。
    if (!est.live) continue;
    // 実予測が未来の停留所に来たら、バスはまだそこへ着いていない。
    // それより先は現在位置にしない。
    if (est.predicted > now) break;
    at = position;
  }
  return at;
}

function vehicleCallPosition(bus, live) {
  const vehicle = live.trip?.vehicle;
  if (!vehicle) return -1;
  const calls = data.trips[bus.index];
  if (vehicle.stopId) {
    for (const [position, [index]] of calls.entries()) {
      const rawId = data.stops[index].id.slice(data.stops[index].id.indexOf(":") + 1);
      if (rawId === vehicle.stopId) return position;
    }
  }
  if (Number.isFinite(vehicle.seq)) {
    let at = -1;
    for (const [position] of calls.entries()) {
      const seq = live.sequences?.[position] ?? position + 1;
      if (seq <= vehicle.seq) at = position;
    }
    return at;
  }
  return -1;
}

// 車両位置が「通過した」証拠になるか。予測が古くて currentTrip が
// 記録を返さない便でも、車両位置が乗る停留所より先を示していれば
// 通過は確かめられる。車両位置は遅れて届くことはあっても、まだ
// 着いていない停留所より先を指すことはない（古い位置ほど手前に
// なる）ので、通過の判定に限れば証拠になる。現在位置の表示に
// 使わないのは、古い位置を「今ここ」と見せないためで、理由が違う
// （eventPosition のコメント参照）。2026-12-10夜の実例：保田窪一丁目
// 19:36発は予測の更新が止まって鮮度切れになり「運行情報なし」と
// 出たが、実際は約24分遅れで通過済みで、車両は6つ先にいた。
// 車両位置自体の鮮度は feedAt（車両位置の時刻でも進む）で測り、
// 古すぎる記録は証拠にしない。
const VEHICLE_EVIDENCE_TTL_SEC = 30 * 60;
// 一度「先にいる」と確かめた証拠は、その日のうちは覚えておく。
// 取得対象から外れた便の記録は次の取得で手元から消えるので、
// 覚えていないと「証拠が出た→対象から外れる→記録が消える→
// 証拠が無いことになって一覧に戻る」という往復になる。
const vehiclePassedMemory = new Set();
let vehiclePassedMidnight;
let vehiclePassedDayKey;
function vehiclePassedStop(bus) {
  if (!bus.day?.key) return false;
  const now = Date.now() / 1000;
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  if (midnight !== vehiclePassedMidnight) {
    vehiclePassedMidnight = midnight;
    vehiclePassedDayKey = serviceDay(midnight).key;
    for (const key of vehiclePassedMemory) {
      if (key.split("|", 2)[1] < vehiclePassedDayKey) vehiclePassedMemory.delete(key);
    }
  }
  const key = `${bus.index}|${bus.day.key}|${bus.stopId}`;
  if (vehiclePassedMemory.has(key)) return true;
  for (const [id, sequences] of tripMap[bus.index] ?? []) {
    const trip = Object.prototype.hasOwnProperty.call(realtime.trips, id) ? realtime.trips[id] : undefined;
    if (!trip || trip.date !== bus.day.key) continue;
    if (!trip.vehicle) continue;
    const at = trip.feedAt ?? trip.lastSeen ?? 0;
    if (!(at > 0) || now - at > VEHICLE_EVIDENCE_TTL_SEC) continue;
    if (vehicleCallPosition(bus, { trip, sequences }) > bus.position) {
      if (bus.day.key >= vehiclePassedDayKey) vehiclePassedMemory.add(key);
      return true;
    }
  }
  return false;
}

function estimate(bus, position, departure = false, live = currentTrip(bus), skipPositionFallback = false) {
  const [stopIndex, minutes] = data.trips[bus.index][position];
  const stop = data.stops[stopIndex];
  const rawId = stop.id.slice(stop.id.indexOf(":") + 1);
  const scheduled = bus.day.start + minutes * 60;
  const seq = live.sequences?.[position] ?? position + 1;
  const bySequence = live.trip?.sequence?.[seq];
  const byStop = live.trip?.stops?.[rawId];
  const event = bySequence && (!bySequence.stopId || bySequence.stopId === rawId)
    ? bySequence : byStop && (byStop.seq === undefined || byStop.seq === seq) ? byStop : undefined;
  const reportedTime = departure ? event?.dep ?? event?.arr : event?.arr ?? event?.dep;
  let delay = event?.delay ?? live.trip?.delay;
  let predicted = reportedTime ?? (delay == null ? scheduled : scheduled + delay);
  let isLive = reportedTime != null || delay != null;
  if (!isLive && !skipPositionFallback) {
    // 停留所ごとの予測が無い便でも、バスの実際の位置が分かれば
    // 「今いる停留所の予定時刻と現在時刻の差」を遅れとして予測する。
    const at = eventPosition(bus, live);
    if (at >= 0 && at <= position) {
      const vehicleDelay = Math.round(Date.now() / 1000) - (bus.day.start + data.trips[bus.index][at][1] * 60);
      if (Math.abs(vehicleDelay) <= 1800) {
        delay = vehicleDelay;
        predicted = scheduled + vehicleDelay;
        isLive = true;
      }
    }
  }
  return {
    scheduled,
    predicted,
    delay: delay ?? (reportedTime == null ? null : reportedTime - scheduled),
    live: isLive,
  };
}

// 予測がまだ無い便を「もう行った」と言い切らないための猶予（秒）。
// 便を一覧から外すのは「行った証拠」（予測の時刻を過ぎた・運行情報の
// 記録が終わった）がある時だけ、という原則の証拠が無い側の受け皿。
// 予測がある便は予測そのもので判定し、この猶予は使わない。
// 60分の根拠：観測された遅れの最大は約35分（2026-12-09の実測）。
// 2026-12-10夜には約20分遅れの便が、従来の15分の再照会窓を超えて
// 一覧から消えた（保田窪本町18:37発）。窓より大きい遅れに負けない
// よう、実測の最大に余裕を見て60分とし、それを超えたら運休・記録
// 終了の側に倒して際限なく残さない。
const UNCONFIRMED_DEPARTURE_WINDOW_SEC = 60 * 60;
function unconfirmedDeparture(bus, now) {
  return !bus.live && bus.scheduled < now
    && now - bus.scheduled < UNCONFIRMED_DEPARTURE_WINDOW_SEC
    && !vehiclePassedStop(bus)
    && !nextDeparturePassed(bus, now);
}

// 後続便がこのバス停を通り過ぎた証拠。車両位置が停留所より先を
// 示すか、運行情報の予測時刻を過ぎたこと。定刻が過ぎただけは
// 証拠にしない（その便自体が遅れているだけかもしれない）。
function departurePassedEvidence(bus, now) {
  return vehiclePassedStop(bus) || (bus.live && bus.predicted < now);
}

// 同じバス停（同じレコード）・同じ路線・同じ行き先の次の便が
// 実際に通り過ぎたら、位置不明の前の便はもう来ない。同じ路線では
// 後続便が前の便を追い越さないので、後続の通過は前の便がもう来ない
// ことの証拠になる（2026-12-29朝の実例：07:05発の位置不明便が、
// 次の便が来た後も「まだ来る」と残り続けた）。同名でも別の
// レコードの便では判定しない（条件を絞る）。間に位置不明の便が
// 挟まる場合はそれを飛ばして先の便で判定する（位置不明同士では
// 証拠にならない）。運行情報のある直近の後続便がまだ来ていなければ
// 前の便が来る余地を残し、次の便も位置不明なら証拠は無いので
// 従来どおり60分の猶予に倒す。
function nextDeparturePassed(bus, now) {
  const later = busesAtStop(bus.stopId, {}, [bus.day])
    .filter(other => other.route === bus.route && other.head === bus.head
      && other.scheduled > bus.scheduled)
    .sort((a, b) => a.scheduled - b.scheduled);
  for (const other of later) {
    if (departurePassedEvidence(other, now)) return true;
    if (other.live) return false;
  }
  return false;
}

function keepDeparture(bus, now) {
  return bus.predicted >= now || unconfirmedDeparture(bus, now);
}

function targetStopIds(target) {
  const anchor = target.stopId ? stopsById.get(target.stopId) : undefined;
  return target.ids ?? (anchor ? stopsByLabel.get(groupKey(anchor)) ?? [target.stopId]
    : stopsByName.get(target.stopName));
}

// 「翌日」の印は、時刻表のサービス日ではなく実際の発車日（定刻）で
// 決める。当日分の時刻表に載る24時以降の発車（実発車は翌日0時台）に
// 付け、前日分の深夜便（実発車は当日）には付けない。かんたん表示と
// 「いつものバス停」のカードがサービス日で判定していて、当日分の
// 深夜便に印が付かなかった（レビュー第4弾・中9）。通常の発車一覧の
// 基準に全部の表示を揃える。
function nextDayPrefix(bus, midnight) {
  return bus.scheduled >= midnight + daySeconds ? "翌日 " : "";
}

function matchingBuses(target, now) {
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const days = [-1, 0, 1].map(offset => serviceDay(midnight + offset * daySeconds));
  const ids = targetStopIds(target);
  const all = ids.flatMap(id => busesAtStop(id, target, days));
  // 「今日の便」はサービス日ではなく、実際に発車する日付で分ける
  // （下の「本日の全便」と同じ基準）。前日サービス分の深夜便（実発車
  // は今日）は今日の便に、当日サービス分の25時台（実発車は明日）は
  // 明日の便に入る。運行曜日の判定（runsOn）はサービス日のままで、
  // ここで分けるのは表示上の「本日／翌日」だけ。
  // 今日の便が1本でも残っている間は翌日分を混ぜず、翌日分は今日の
  // 便が全部終わった（終バス通過後）時だけ出す。発車リスト・現在地・
  // いつものバス停はすべてこの収集を通るので、ここで揃えれば表示
  // ごとに結果がずれない。
  const departsToday = bus => bus.scheduled >= midnight && bus.scheduled < midnight + daySeconds;
  // 「まだ来る」には、予測が未来の便のほかに、行った証拠がまだ無い
  // 便（unconfirmedDeparture）も数える。証拠が無い便まで終わった
  // ことにすると、遅れて走っている便を終バス扱いで切り捨てる。
  const hasTodayLeft = all.some(bus => departsToday(bus)
    && (bus.predicted >= now || unconfirmedDeparture(bus, now)));
  const matches = hasTodayLeft ? all.filter(bus => bus.scheduled < midnight + daySeconds) : all;
  return { matches, midnight, all, days };
}

// 今日の全便（過ぎた便も含む、紙の時刻表の一覧用）。前日サービス日を
// 読むのは、日付をまたぐ深夜便（実発車が今日）を拾うためだけ。
// 表示は実際の発車日（定刻）が今日の便だけに絞る：前日の日中便が
// 「本日の全便」に混ざらず、当日サービス日の深夜便（実発車が明日）も
// 今日には出ない。今日の便が全部終わった後でも翌日に化けず、
// 今日の全便をそのまま出す。
function fulldayBuses(target, now) {
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const days = [serviceDay(midnight - daySeconds), serviceDay(midnight)];
  const ids = targetStopIds(target) ?? [];
  const buses = ids.flatMap(id => busesAtStop(id, target, days))
    .filter(bus => bus.scheduled >= midnight && bus.scheduled < midnight + daySeconds);
  return { buses, midnight };
}

// 今日の便が無い時の案内文。本日分が終わったことと翌日分も無い
// ことを、別々の文で出すと同じことを2回言っているように聞こえる
// （2026-12-07 本人の指摘「同じこといってない？」）ので、1つの
// 流れにまとめる。翌日分がある時は、この文の下に翌日の始発一覧が
// 続くので本日分の文だけにする。
function emptyDayMessage(hadService, hasNextDay) {
  const todayPart = hadService ? "本日の終バスは出発済みです。" : "本日の残りの便はありません。";
  return hasNextDay ? todayPart : `${todayPart}翌日の便も時刻表にありません。`;
}

// 終バスの判定単位は「日・バス停名」だけ（行き先では分けない）。
// 行き先ごとの最終便にも印を付けると、その行き先では最後でも他の
// 行き先が夜まで走っているバス停で「今日の最終便」と誤読される。
// 利用者が求めるのは本当の終わりだけ（2026-12-06 本人の判断）なので、
// バッジはバス停全体の最終便1本にだけ付ける。
function lastDepartureKey(day, stopName) {
  return JSON.stringify([day.key, stopName]);
}

function firstDepartureKey(day, stopName, head) {
  return JSON.stringify([day.key, stopName, data.heads[head]]);
}

function lastDepartures(buses) {
  // 表示の絞り込みやのりばの区別にかかわらず、同じ名前の停留所を調べる。
  const stopDays = new Map();
  for (const bus of buses) {
    const name = stopsById.get(bus.stopId).name;
    if (!stopDays.has(name)) stopDays.set(name, new Map());
    stopDays.get(name).set(bus.day.key, bus.day);
  }
  const last = new Map();
  for (const [name, days] of stopDays) {
    for (const stopId of stopsByName.get(name)) {
      for (const [group, rows] of Object.entries(data.times[stopId] ?? {})) {
        for (const day of days.values()) {
          if (!runsOn(data.groups[group], day)) continue;
          for (const [minutes, , , index] of rows) {
            const key = lastDepartureKey(day, name);
            const scheduled = day.start + minutes * 60;
            // 同時刻なら停留所・便の順で表示する1件を決める。
            const previous = last.get(key);
            if (!previous || scheduled > previous.scheduled ||
                (scheduled === previous.scheduled && (stopId < previous.stopId ||
                  (stopId === previous.stopId && index < previous.index)))) {
              last.set(key, { scheduled, stopId, index });
            }
          }
        }
      }
    }
  }
  return last;
}

function isLastDeparture(bus, last) {
  const name = stopsById.get(bus.stopId).name;
  const selected = last.get(lastDepartureKey(bus.day, name));
  return selected?.scheduled === bus.scheduled && selected.stopId === bus.stopId && selected.index === bus.index;
}

// 始発の判定は日・バス停名・行き先ごとの最初の便（終バスとは単位が
// 違う：行き先ごとの始まりは誤読にならない）。lastDepartures と
// 同じ走査で最小の定刻を拾う。
function firstDepartures(buses) {
  const stopDays = new Map();
  for (const bus of buses) {
    const name = stopsById.get(bus.stopId).name;
    if (!stopDays.has(name)) stopDays.set(name, new Map());
    stopDays.get(name).set(bus.day.key, bus.day);
  }
  const first = new Map();
  for (const [name, days] of stopDays) {
    for (const stopId of stopsByName.get(name)) {
      for (const [group, rows] of Object.entries(data.times[stopId] ?? {})) {
        for (const day of days.values()) {
          if (!runsOn(data.groups[group], day)) continue;
          for (const [minutes, , head, index] of rows) {
            const key = firstDepartureKey(day, name, head);
            const scheduled = day.start + minutes * 60;
            const previous = first.get(key);
            if (!previous || scheduled < previous.scheduled ||
                (scheduled === previous.scheduled && (stopId < previous.stopId ||
                  (stopId === previous.stopId && index < previous.index)))) {
              first.set(key, { scheduled, stopId, index });
            }
          }
        }
      }
    }
  }
  return first;
}

function isFirstDeparture(bus, first) {
  const name = stopsById.get(bus.stopId).name;
  const selected = first.get(firstDepartureKey(bus.day, name, bus.head));
  return selected?.scheduled === bus.scheduled && selected.stopId === bus.stopId && selected.index === bus.index;
}

// その便がこのバス停を始発とするか（便の最初の停車がこのバス停の
// レコードで、定刻も一致する）。「始発」バッジは isFirstDeparture
// （行き先ごとの当日最初の便）だけだと、他所始発の便が途中のバス停で
// その日の最初というだけで付いてしまい、「このバス停から出る便」と
// 誤解される。バッジ側ではこちらも満たす便だけに絞る。
function startsAtStop(bus) {
  const calls = data.trips[bus.index];
  if (!calls?.length) return false;
  const [stopIndex, minutes] = calls[0];
  return data.stops[stopIndex]?.id === bus.stopId && bus.day.start + minutes * 60 === bus.scheduled;
}

function busesAtStop(stopId, target, days) {
  const matches = [];
  const groups = data.times[stopId] ?? {};
  // 路線・行き先の「指定なし」は undefined のほか、共有リンク等の経路で
  // null や空文字として届くこともある。どちらも絞り込みなしとして扱う
  // （空の条件のまま比べると、どの便とも一致せず全便が外れてしまう）。
  const routeFilter = target.route === undefined || target.route === null || target.route === ""
    ? undefined : String(target.route);
  const headFilterValue = target.head === undefined || target.head === null || target.head === ""
    ? undefined : String(target.head);
  for (const [group, rows] of Object.entries(groups)) {
    const runningDays = days.filter(day => runsOn(data.groups[group], day));
    if (!runningDays.length) continue;
    // 元データに同じ行が二重に入っていると、同じ便の同じ発車が
    // 2件並んで枠を埋める（レビュー第4弾・中6）。生成側でも落とすが、
    // 既存データでも起きないよう、同一の行は1件だけ通す。
    const seenRows = new Set();
    for (const [minutes, route, head, index] of rows) {
      const rowKey = `${minutes}|${route}|${head}|${index}`;
      if (seenRows.has(rowKey)) continue;
      seenRows.add(rowKey);
      if (routeFilter !== undefined && routeFilter !== String(route) && routeFilter !== data.routes?.[route]) continue;
      if (headFilterValue !== undefined && headFilterValue !== String(head) && headFilterValue !== data.heads?.[head]) continue;
      const calls = data.trips[index];
      if (!calls) continue; // 便の停車順がまだ無い行は対象にしない（読み込み漏れで止めない）
      const position = calls.findIndex(([stopIndex, time], i) => data.stops[stopIndex].id === stopId &&
        time === minutes && (!target.destinations || calls.slice(i + 1).some(([downstream]) =>
          target.destinations.has(data.stops[downstream].id))));
      if (position < 0) continue;
      for (const day of runningDays) {
        const bus = { route, head, index, day, position, stopId };
        const timing = estimate(bus, position, true);
        matches.push({ ...bus, ...timing });
      }
    }
  }
  return matches;
}

// 乗り換え（1回）案内は時刻表を基本に、withLive 時は運行情報の予測も使う。
// 出発指定では3時間以内の最初の60便を調べ、締切指定では60便の制限を外す。
// 同名でも別の場所にあるのりばへ乗り換える場合の徒歩時間（分）。
// 同じレコード同士、または 50m 以内（同じ停留所の向かいののりば等）は
// 移動なしとして 0 を返す。座標が無いレコード同士も 0 として扱い、
// 候補を落とさない。徒歩速度は他の表示と同じ 80m/分で数える。
function transferWalkMinutes(fromStop, toStop) {
  if (!fromStop || !toStop || fromStop.id === toStop.id) return 0;
  if (!Number.isFinite(fromStop.lat) || !Number.isFinite(fromStop.lon) ||
      !Number.isFinite(toStop.lat) || !Number.isFinite(toStop.lon)) return 0;
  const distance = distanceMeters(fromStop.lat, fromStop.lon, toStop);
  return distance <= 50 ? 0 : Math.ceil(distance / 80);
}

// 乗り換えのためだけに1区間、または2分以内しか乗らない候補を除く。
function isShortTransferLeg(stops, rideSeconds) {
  return stops === 1 || rideSeconds <= 2 * 60;
}

// 乗り換えの実質の余裕（分）＝ 待ち時間 − のりば間の徒歩時間。
// secondLeg が「徒歩で間に合わない乗り換え（待ち < 徒歩）」を候補から
// 外しているため、余裕がマイナスになる候補は通常出ない。ただし余裕が
// ゼロ〜わずかな候補は残るので、表示側で「乗り換え注意」を出す。
// 注意の線引きは余裕3分以下（この定数が正）。
const TRANSFER_CAUTION_MARGIN_MINUTES = 3;
function transferMarginMinutes(wait, walkMinutes) {
  return wait / 60 - (walkMinutes ?? 0);
}

// 乗り換え注意の文言。注意が要らない時は null。余裕ゼロは「余裕なし」
// と強く言い、マイナス（計算上間に合わない）はさらに強く伝える
// （検索側で除外済みのため通常は現れないが、表示側でも正直に出す）。
function transferCautionText(wait, walkMinutes, marginShown = false) {
  const margin = transferMarginMinutes(wait, walkMinutes);
  if (margin > TRANSFER_CAUTION_MARGIN_MINUTES) return null;
  if (margin < 0) return "乗り換え注意（余裕なし・間に合わないおそれがあります）";
  if (marginShown) return "乗り換え注意";
  if (margin === 0) return "乗り換え注意（余裕なし）";
  return `乗り換え注意（余裕 約${Math.max(1, Math.floor(margin))}分）`;
}

// 「現在地から すぐ来るバス」（現在地付近の一覧）専用の徒歩まわり。
// 徒歩時間は他の表示と同じ物差し（直線距離 ÷ 80m/分、切り上げ・
// 最低1分）。selection.distances がある一覧だけが対象で、通常の
// バス停単独の発車案内には一切効かせない。

// 「歩くと間に合わないかも」の添え書きに付ける、走る人のピクトグラム
// （インラインSVG、2026-12-08 本人指示）。歩く人のマーク（route.js の
// WALK_ICON_SVG）と同じ流儀で、前傾の走る姿勢＋後ろにダッシュ線3本。
// 動き（人の上下動と線の流れ）は style.css の .dash-note 配下で付け、
// prefers-reduced-motion では止める。色は currentColor で周りの
// 文字（muted）に寄せる。絵文字は使わない。
const DASH_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="dash-line" d="M2 8.6h3.8"/><path class="dash-line" style="animation-delay:.18s" d="M1.2 12.6h4.4"/><path class="dash-line" style="animation-delay:.36s" d="M2 16.6h3.8"/><g class="dash-runner"><circle cx="15.4" cy="4.2" r="1.8"/><path d="M14.7 6.4 12.3 11l3.2 2.2 2 4.6"/><path d="M12.3 11l-3.4 3.2.6 4.6"/><path d="M14.1 7.2l3 2.4 2.6-.4"/><path d="M14.1 7.2l-3.2 1-2.4-1.6"/></g></svg>';

function nearbyWalkMinutes(distance) {
  return Math.max(1, Math.ceil(distance / 80));
}

// その便に歩いて間に合うか。徒歩時間が発車までの時間を上回る時だけ
// 「間に合わない」とする（ちょうどは間に合う）。距離が無い便は
// 判定できないので間に合う側に倒す。
function nearbyCatchable(bus, distances, now) {
  const distance = distances?.[bus.stopId];
  if (distance === undefined) return true;
  return nearbyWalkMinutes(distance) * 60 <= bus.predicted - now;
}

// 現在地付近の一覧の並び：間に合う便を時刻順のまま前に、間に合わない
// 便を後ろに回す（どちらの組の中でも時刻順は保つ）。全便が間に合わ
// ない場合は元の並びのまま返る（空にはしない）。distances が無い
// 通常の一覧では渡された並びをそのまま返す。
function orderNearbyBuses(buses, distances, now) {
  if (!distances) return buses;
  const catchable = [];
  const late = [];
  for (const bus of buses) {
    (nearbyCatchable(bus, distances, now) ? catchable : late).push(bus);
  }
  return [...catchable, ...late];
}

async function secondLeg(xStop, arrival, day0, destinationIds, originIds, state, arrivalLimit, destWalkSeconds) {
  const days = [day0, serviceDay(day0.start + daySeconds)];
  const departures = [];
  const transferIds = stopsByName.get(xStop.name) ?? [xStop.id];
  const times = ensureTimesForStops(transferIds);
  if (times && !await times) return null;
  for (const xid of transferIds) {
    // 2本目が離れたのりばから出る場合は、のりば間の徒歩を待ち時間で
    // まかなえる便だけを候補にする（間に合わない乗り換えを出さない）。
    const walkMinutes = transferWalkMinutes(xStop, stopsById.get(xid));
    for (const [group, rows] of Object.entries(data.times[xid] ?? {})) {
      for (const day of days) {
        if (!runsOn(data.groups[group], day)) continue;
        for (const [minutes, route, head, index] of rows) {
          if (state.routes && !state.routes.has(route)) continue;
          const dep = day.start + minutes * 60;
          const wait = dep - arrival;
          const live = state.withLive ? currentTrip({ index, day }) : null;
          const buffer = live?.trip ? 1800 : 0;
          if (wait + buffer < walkMinutes * 60 || wait - buffer > 3600 || dep - buffer > (state.deadline ?? Infinity)) continue;
          if (state.budget-- <= 0) return null;
          departures.push({ dep, wait, day, minutes, route, head, index, stopId: xid, walkMinutes, live });
        }
      }
    }
  }
  departures.sort((a, b) => a.dep - b.dep);
  const trips = ensureTripsFor(departures.slice(0, state.budget).map(leg => leg.index));
  if (trips && !await trips) return null;
  // 発車が早い順ではなく、行き先への到着が最も早い組み合わせを採る
  // （後から出て先に着く便を落とさない）。徒歩込みで同着ならバスの到着が早い方を優先する。
  let best = null;
  let bestTotal = Infinity;
  for (const leg2 of departures) {
    if (state.budget-- <= 0) break;
    const calls = data.trips[leg2.index];
    if (!calls) continue;
    const position = calls.findIndex(([stopIndex, time]) =>
      data.stops[stopIndex].id === leg2.stopId && time === leg2.minutes);
    if (position < 0) continue;
    const bus = state.withLive
      ? { route: leg2.route, head: leg2.head, index: leg2.index, day: leg2.day, stopId: leg2.stopId, position } : null;
    const dep = leg2.live?.trip ? estimate(bus, position, true, leg2.live).predicted : leg2.dep;
    const wait = dep - arrival;
    if (wait < leg2.walkMinutes * 60 || wait > 3600 || dep > state.deadline) continue;
    for (let i = position + 1; i < calls.length; i++) {
      const [stopIndex, time, noDrop] = calls[i];
      const stop = data.stops[stopIndex];
      if (noDrop !== 1 && destinationIds.has(stop.id)) {
        const destArrival = leg2.live?.trip ? estimate(bus, i, false, leg2.live).predicted
          : leg2.day.start + time * 60;
        if (!arrivalLimit || destArrival <= arrivalLimit(stop.name)) {
          const total = destArrival + (destWalkSeconds?.(stop.name) ?? 0);
          if (!best || total < bestTotal || (total === bestTotal && destArrival < best.destArrival)) {
            bestTotal = total;
            best = {
              leg2: { ...leg2, dep, wait }, destArrival,
              ...(bus ? { ride2: { bus, alightPosition: i } } : {}),
              arrStopName: stop.name, transferWalkMinutes: leg2.walkMinutes,
            };
          }
          if (!destWalkSeconds) break;
        }
      }
      // 出発地を再訪した後の降車は、そこから直接乗れるので除外する。
      if (originIds.has(stop.id)) break;
    }
  }
  return best;
}

async function transferOptions(originName, destinationIds, now, deadline = null, arrivalLimit = () => deadline, isCurrent = () => true, withLive = false, destWalkSeconds) {
  const originIds = stopsByName.get(originName) ?? [];
  if (!originIds.length || !destinationIds.size) return [];
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  // 前日サービス分の深夜便（実発車は今日の0時台）は、出発指定でも
  // 乗り換えの1本目になりうるので、到着指定と同じく前日分も読む。
  // 実際に発車する日時が範囲内（dep >= now）の便だけが残るため、
  // 前日の日中便が混ざることはない。3時間・60便の上限は従来どおり。
  const days = [-1, 0, 1]
    .map(offset => serviceDay(midnight + offset * daySeconds));
  const latest = deadline ?? now + 3 * 3600;
  const originIdSet = new Set(originIds);
  const firstLegs = [];
  for (const id of originIds) {
    for (const [group, rows] of Object.entries(data.times[id] ?? {})) {
      for (const day of days) {
        if (!runsOn(data.groups[group], day)) continue;
        for (const [minutes, route, head, index] of rows) {
          const dep = day.start + minutes * 60;
          const live = withLive ? currentTrip({ index, day }) : null;
          const buffer = live?.trip ? 1800 : 0;
          if (dep + buffer >= now && dep - buffer <= latest) {
            firstLegs.push({ dep, day, minutes, route, head, index, stopId: id, live });
          }
        }
      }
    }
  }
  firstLegs.sort((a, b) => a.dep - b.dep);
  const candidates = deadline === null ? firstLegs.slice(0, 60) : firstLegs;
  const trips = ensureTripsFor(candidates.map(leg => leg.index));
  if (trips && !await trips) return [];
  const source = data;
  const found = [];
  const seen = new Set();
  // 降車のみの停車も含む路線索引で、目的地を通る可能性のある便に絞る。
  const routes = routesAtStops(destinationIds);
  const state = { budget: 100000, deadline: deadline ?? Infinity, routes, withLive };
  const canTransferAt = name => !routes || (stopsByName.get(name) ?? [])
    .some(id => [...(stopRoutes[stopIndexById.get(id)] ?? [])].some(route => routes.has(route)));
  for (const leg1 of candidates) {
    if (found.length >= 3 || state.budget <= 0) break;
    const calls = data.trips[leg1.index];
    if (!calls) continue;
    const position = calls.findIndex(([stopIndex, time]) =>
      data.stops[stopIndex].id === leg1.stopId && time === leg1.minutes);
    if (position < 0) continue;
    const bus = withLive
      ? { route: leg1.route, head: leg1.head, index: leg1.index, day: leg1.day, stopId: leg1.stopId, position } : null;
    const dep = leg1.live?.trip ? estimate(bus, position, true, leg1.live).predicted : leg1.dep;
    if (dep < now || dep > latest) continue;
    // この便自体が行き先に着くなら直通として出るので、乗り換えは探さない。
    // 降車できない停車で行き先に「着く」ことにはならない。
    if (calls.slice(position + 1).some(([stopIndex, , noDrop]) =>
      noDrop !== 1 && destinationIds.has(data.stops[stopIndex].id))) continue;
    for (let i = position + 1; i < calls.length; i++) {
      if (found.length >= 3 || state.budget <= 0) break;
      // 降車できない停車では乗り換えられない。
      if (!callAllowsDrop(calls[i])) continue;
      const [xIndex, xMinutes] = calls[i];
      const xStop = data.stops[xIndex];
      if (xStop.name === originName || !canTransferAt(xStop.name)) continue;
      const arrival = leg1.live?.trip ? estimate(bus, i, false, leg1.live).predicted
        : leg1.day.start + xMinutes * 60;
      if (deadline !== null && arrival > deadline) break;
      if (isShortTransferLeg(i - position, arrival - dep)) continue;
      const result = await secondLeg(xStop, arrival, leg1.day, destinationIds, originIdSet, state, deadline === null ? undefined : arrivalLimit, destWalkSeconds);
      if (data !== source || fullLoadFailed || !isCurrent()) return [];
      if (!result || result.leg2.index === leg1.index) continue;
      const key = `${xStop.name}|${result.leg2.head}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        originName,
        dep1: dep, ...(bus ? { ride1: { bus, alightPosition: i }, ride2: result.ride2 } : {}), route1: leg1.route, head1: leg1.head,
        index1: leg1.index, index2: result.leg2.index,
        transferName: xStop.name, transferIds: stopsByName.get(xStop.name) ?? [xStop.id],
        dayStart: leg1.day.start,
        arrTransfer: arrival,
        transferPfFrom: xStop.pf ?? "",
        transferPfTo: stopsById.get(result.leg2.stopId)?.pf ?? "",
        dep2: result.leg2.dep, route2: result.leg2.route, head2: result.leg2.head,
        wait: result.leg2.wait, destArrival: result.destArrival, arrStopName: result.arrStopName,
        transferWalkMinutes: result.transferWalkMinutes,
      });
      break;
    }
  }
  return found;
}

// 時刻の探し方は2択チップで選ぶ。状態は「着きたい時間で探す」チップの
// aria-pressed が持つ。時刻入力の横に見出しは出さず（チップと同じ言葉が
// 重なるため）、読み上げ向けに input の aria-label だけ連動させる。
// 既定は「出発する時間で探す」（いまから乗れる便を探す）。
function arriveBySelected() {
  return $("time-mode-arrive").getAttribute("aria-pressed") === "true";
}

function setTimeMode(arrive) {
  $("time-mode-depart").setAttribute("aria-pressed", String(!arrive));
  $("time-mode-arrive").setAttribute("aria-pressed", String(arrive));
  const label = arrive ? "到着時刻" : "出発時刻";
  $("arrive-by-time").setAttribute("aria-label", label);
  renderRouteResults();
}

// 日付も2択チップで選ぶ（今日／明日）。状態は「明日」チップの
// aria-pressed が持ち、既定は「今日」。明日のボタンには曜日を
// 併記し、日付の取り違えを減らす。古い画面との混在でボタンが
// 無い時は「今日」として扱う。
function tomorrowSelected() {
  return $("time-day-tomorrow")?.getAttribute("aria-pressed") === "true";
}

function setTimeDay(tomorrow) {
  $("time-day-today")?.setAttribute("aria-pressed", String(!tomorrow));
  $("time-day-tomorrow")?.setAttribute("aria-pressed", String(tomorrow));
  renderRouteResults();
}

// 曜日1文字（日月火水木金土）。JST の日番号から求める
// （1970-01-01 は木曜）。
const weekdayChars = "日月火水木金土";
function weekdayCharOf(seconds) {
  const dayIndex = Math.floor((seconds + jst) / daySeconds);
  return weekdayChars[(((dayIndex + 4) % 7) + 7) % 7];
}

function updateDayChips(now = Date.now() / 1000) {
  const button = $("time-day-tomorrow");
  if (button) button.textContent = `明日（${weekdayCharOf(now + daySeconds)}）`;
}

// 結果の見出し用に、その時刻が今日・明日・それより後かを言葉で
// 返す（カードの時刻表示用の dayPrefixOf とは別に、見出しでは
// 「明日」とはっきり言う）。今日なら空文字。
function dayNameOf(seconds, now) {
  const dayOf = value => Math.floor((value + jst) / daySeconds);
  const diff = dayOf(seconds) - dayOf(now);
  if (diff <= 0) return "";
  return diff === 1 ? "明日 " : "翌日 ";
}

// 到着時刻の逆算（行き先から探す用）。時刻表ベースで計算し、遅れは
// 反映されない。日付チップが「明日」なら締切は明日の指定時刻。
// 「今日」で、すでに過ぎていたら翌日の同じ時刻として扱う
// （例：夜に「8時までに着く」と指定したら翌朝）。読み替えた場合も
// 結果の見出しで「明日」と明示される（renderRouteResults の見出し）。
function arriveByDeadline(now) {
  if (!arriveBySelected()) return null;
  const value = $("arrive-by-time").value;
  if (!value) return null;
  const [hours, minutes] = value.split(":").map(Number);
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  let deadline = midnight + hours * 3600 + minutes * 60;
  if (tomorrowSelected()) deadline += daySeconds;
  else if (deadline <= now) deadline += daySeconds;
  return deadline;
}

// 「出発する時間」の入力を絶対時刻（秒）に直す。dayOffset は日付
// チップの分（明日なら1）。未入力・書式が不正・すでに過ぎている
// 場合は null（＝いまから探す）。出発モードではこの時刻より前に
// 出る便は候補にしない。
function departStartAt(now, value, dayOffset = 0) {
  if (!value) return null;
  const [hours, minutes] = value.split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const at = midnight + dayOffset * daySeconds + hours * 3600 + minutes * 60;
  return at > now ? at : null;
}

// 同じ便が目的地より先に出発地へ戻り、そこで乗れるなら、後の乗車だけを案内する。
// 降車専用の停留所には発車一覧の行がないので、元の乗車を残す。
function directAlightPosition(calls, position, destinationIds, originIds, group, index, destWalkSeconds, arrivalAt) {
  const departure = calls[position][1];
  if (!Number.isFinite(departure)) return -1;
  let best = -1, bestTotal = Infinity, bestArrival = Infinity;
  for (let i = position + 1; i < calls.length; i++) {
    const [stopIndex, time, noDrop] = calls[i];
    const id = data.stops[stopIndex].id;
    if (noDrop !== 1 && destinationIds.has(id)) {
      if (!Number.isFinite(time) || time < departure) return best;
      if (!destWalkSeconds) return i;
      const arrival = arrivalAt ? arrivalAt(i) : time * 60;
      const total = arrival + (destWalkSeconds(data.stops[stopIndex].name) ?? 0);
      if (total < bestTotal || (total === bestTotal && arrival < bestArrival)) {
        best = i;
        bestTotal = total;
        bestArrival = arrival;
      }
    }
    if (time > departure && originIds.includes(id) &&
        data.times[id]?.[group]?.some(row => row[3] === index && row[0] === time)) break;
  }
  return best;
}

// 締切までに目的地に着く直通便を、出発地を遅く出られる順に
// 最大3件返す。対象は締切当日の
// サービスデーと前日分（深夜便が締切当日の未明に着くことがある）。
// 徒歩（乗るバス停まで／降りてから行き先まで）は件数を絞る前に
// 考慮する。バス停への到着だけで先に3件へ絞ると、徒歩を足すと
// 締切を過ぎる便ばかりが残り、徒歩込みでは間に合う便が落ちて
// いた（レビュー第5弾・中3）。walk.earliest は徒歩込みで乗れる
// 最早の発車（秒）、walk.destWalkSeconds は降りるバス停の名前から
// 目的地までの徒歩（秒）を返す関数。
function arriveByOptions(originName, destinationIds, deadline, now, walk = {}) {
  const originIds = stopsByName.get(originName) ?? [];
  if (!originIds.length || !destinationIds.size) return [];
  const deadlineMidnight = Math.floor((deadline + jst) / daySeconds) * daySeconds - jst;
  const days = [serviceDay(deadlineMidnight - daySeconds), serviceDay(deadlineMidnight)];
  const found = [];
  const seen = new Set();
  for (const id of originIds) {
    for (const [group, rows] of Object.entries(data.times[id] ?? {})) {
      const runningDays = days.filter(day => runsOn(data.groups[group], day));
      if (!runningDays.length) continue;
      for (const [minutes, route, head, index] of rows) {
        const calls = data.trips[index];
        if (!calls) continue;
        const position = calls.findIndex(([stopIndex, time]) =>
          data.stops[stopIndex].id === id && time === minutes);
        if (position < 0) continue;
        for (const day of runningDays) {
          const bus = walk.withLive ? { route, head, index, day, position, stopId: id } : null;
          const live = bus ? currentTrip(bus) : null;
          const dep = live?.trip ? estimate(bus, position, true, live).predicted : day.start + minutes * 60;
          const arrivalAt = i => live?.trip ? estimate(bus, i, false, live).predicted
            : day.start + calls[i][1] * 60;
          const alightPosition = directAlightPosition(calls, position, destinationIds, originIds, group, index,
            walk.destWalkSeconds, arrivalAt);
          if (alightPosition < 0) continue;
          const arr = arrivalAt(alightPosition);
          if (dep < now || arr > deadline) continue;
          const arrStopName = data.stops[calls[alightPosition][0]].name;
          // 徒歩込みで間に合う便だけを候補にする（件数の絞り込み前）。
          if (walk.earliest != null && dep < walk.earliest) continue;
          if (arr + (walk.destWalkSeconds?.(arrStopName) ?? 0) > deadline) continue;
          const key = `${index}|${day.key}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({ originName, dep, arr, route, head, index, arrStopName, dayStart: day.start,
            ...(bus ? { ride1: { bus, alightPosition } } : {}) });
        }
      }
    }
  }
  // 同じ出発停留所までの徒歩時間は全便共通なので、乗車時刻だけで比較できる。
  found.sort((a, b) => b.dep - a.dep);
  return found.slice(0, 3);
}

// 指定時刻までに着く直通便が1件も無い時に使う「いちばん近い便」。
// arriveByOptions と同じ材料・同じ物差しで、目的地まで（降りて
// からの徒歩込み）の到着が指定時刻より後になる便のうち、到着が
// 早い順に最大3件返す。呼び出し側は「間に合いません」と明示して
// 先頭の1件だけを出す。
function afterDeadlineOptions(originName, destinationIds, deadline, now, walk = {}) {
  const originIds = stopsByName.get(originName) ?? [];
  if (!originIds.length || !destinationIds.size) return [];
  const deadlineMidnight = Math.floor((deadline + jst) / daySeconds) * daySeconds - jst;
  const days = [serviceDay(deadlineMidnight - daySeconds), serviceDay(deadlineMidnight)];
  const found = [];
  const seen = new Set();
  for (const id of originIds) {
    for (const [group, rows] of Object.entries(data.times[id] ?? {})) {
      const runningDays = days.filter(day => runsOn(data.groups[group], day));
      if (!runningDays.length) continue;
      for (const [minutes, route, head, index] of rows) {
        const calls = data.trips[index];
        if (!calls) continue;
        const position = calls.findIndex(([stopIndex, time]) =>
          data.stops[stopIndex].id === id && time === minutes);
        if (position < 0) continue;
        for (const day of runningDays) {
          const bus = walk.withLive ? { route, head, index, day, position, stopId: id } : null;
          const live = bus ? currentTrip(bus) : null;
          const dep = live?.trip ? estimate(bus, position, true, live).predicted : day.start + minutes * 60;
          const arrivalAt = i => live?.trip ? estimate(bus, i, false, live).predicted
            : day.start + calls[i][1] * 60;
          const alightPosition = directAlightPosition(calls, position, destinationIds, originIds, group, index,
            walk.destWalkSeconds, arrivalAt);
          if (alightPosition < 0) continue;
          const arr = arrivalAt(alightPosition);
          if (dep < now) continue;
          const arrStopName = data.stops[calls[alightPosition][0]].name;
          if (walk.earliest != null && dep < walk.earliest) continue;
          // 徒歩込みで指定時刻に間に合う便は、間に合う側の探索が
          // 拾っている。ここで拾うのは徒歩込みでも過ぎる便だけ。
          if (arr + (walk.destWalkSeconds?.(arrStopName) ?? 0) <= deadline) continue;
          const key = `${index}|${day.key}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({ originName, dep, arr, route, head, index, arrStopName, dayStart: day.start,
            ...(bus ? { ride1: { bus, alightPosition } } : {}) });
        }
      }
    }
  }
  const total = card => card.arr + (walk.destWalkSeconds?.(card.arrStopName) ?? 0);
  found.sort((a, b) => total(a) - total(b) || a.dep - b.dep);
  return found.slice(0, 3);
}

// いまから乗れる直通便を、目的地側の停留所への到着時刻つきで返す
// （行き先から探すの旅程カード用）。時刻表ベースで、遅れは反映されない。
// 前日のサービス分（未明に走る深夜便）から翌日分までを対象にし、
// 到着が早い順に最大8件返す。
function directOptions(originName, destinationIds, now, withLive = false, destWalkSeconds = () => 0) {
  const originIds = stopsByName.get(originName) ?? [];
  if (!originIds.length || !destinationIds.size) return [];
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const days = [-1, 0, 1].map(offset => serviceDay(midnight + offset * daySeconds));
  const found = [];
  const seen = new Set();
  for (const id of originIds) {
    for (const [group, rows] of Object.entries(data.times[id] ?? {})) {
      const runningDays = days.filter(day => runsOn(data.groups[group], day));
      if (!runningDays.length) continue;
      for (const [minutes, route, head, index] of rows) {
        const calls = data.trips[index];
        if (!calls) continue;
        const position = calls.findIndex(([stopIndex, time]) =>
          data.stops[stopIndex].id === id && time === minutes);
        if (position < 0) continue;
        for (const day of runningDays) {
          const bus = withLive ? { route, head, index, day, position, stopId: id } : null;
          const live = bus ? currentTrip(bus) : null;
          const dep = live?.trip ? estimate(bus, position, true, live).predicted : day.start + minutes * 60;
          if (dep < now) continue;
          const arrivalAt = i => live?.trip ? estimate(bus, i, false, live).predicted
            : day.start + calls[i][1] * 60;
          const alightPosition = directAlightPosition(calls, position, destinationIds, originIds, group, index,
            destWalkSeconds, arrivalAt);
          if (alightPosition < 0) continue;
          const arr = arrivalAt(alightPosition);
          const key = `${index}|${dep}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({
            originName, dep, arr, route, head, index,
            ...(bus ? { ride1: { bus, alightPosition } } : {}),
            arrStopName: data.stops[calls[alightPosition][0]].name, dayStart: day.start,
          });
        }
      }
    }
  }
  if (withLive) {
    const total = card => card.arr + destWalkSeconds(card.arrStopName);
    found.sort((a, b) => total(a) - total(b) || a.dep - b.dep);
  } else found.sort((a, b) => a.arr - b.arr || a.dep - b.dep);
  return found.slice(0, 8);
}

// 時刻が「今日」より後なら「翌日 」を付ける（旅程カードの時刻表示用）。
function dayPrefixOf(seconds, now) {
  return Math.floor((seconds + jst) / daySeconds) > Math.floor((now + jst) / daySeconds) ? "翌日 " : "";
}

// 時刻の並びを上から順に描く時の日付の印。同じ旅程の行が並ぶ
// タイムラインでは毎行「翌日」と付くとノイズになるので、印は日が
// 前の行から変わる行にだけ付ける（翌日の便なら最初の行だけ、日を
// またぐ便ならまたぎ目の行だけ）。印を付けるかどうかの判定は
// dayPrefixOf と同じ（実際の暦日が今日より後か）。
function dayPrefixSequence(now) {
  let prevDay = Math.floor((now + jst) / daySeconds);
  return seconds => {
    const day = Math.floor((seconds + jst) / daySeconds);
    if (day === prevDay) return "";
    prevDay = day;
    return dayPrefixOf(seconds, now);
  };
}

function routeBadge(bus) {
  const text = `${data.routes[bus.route]} ${data.heads[bus.head]}`;
  if (text.includes("特急")) return "特急";
  if (text.includes("空港")) return "空港";
  if (text.includes("高速")) return "高速";
  return null;
}

// 読み上げ：画面に出ている先頭2本を音声で案内する。目が離せない時や
// 高齢の利用者向け。もう一度押すと止まる。読み上げる内容は
// renderDepartures が表示中の便から speechBuses に控えておく。
function speechTimeText(seconds) {
  const [hour, minute] = timeText(seconds).split(":").map(Number);
  return `${hour}時${minute}分`;
}

// 読み上げ専用の残り時間の言い方。画面表示の countdownText は標準語の
// ままにし、音声だけ熊本弁で柔らかく言う（数字はそのままはっきり読む）。
function speechCountdownText(predicted, now) {
  if (predicted < now) return "定刻経過・現在位置不明";
  const minutes = Math.ceil((predicted - now) / 60);
  if (minutes < 1) return "まもなく来よるよ";
  if (minutes < 60) return `あと${minutes}分ばい`;
  return `あと${Math.floor(minutes / 60)}時間${minutes % 60 ? `${minutes % 60}分` : ""}ばい`;
}

// 読み上げ専用の遅れ・早着の言い方（画面表示の delayText とは別）。
// 1分未満は誤差の範囲として「定刻通り」と言う（delayText と同じ線引き）。
function speechDelayText(seconds) {
  const length = Math.abs(seconds);
  if (length < 60) return "定刻通りだよ。";
  const duration = `${Math.round(length / 60)}分`;
  return seconds > 0 ? `${duration}遅れとるよ。` : `${duration}早かよ。`;
}

function buildSpeechText() {
  // 防災の帯が出ている時は、その文を先に読み上げる（home.js の
  // bousaiSpeechText。警報名と見出し文は公式文言そのまま）。
  const bousai = typeof bousaiSpeechText === "function" ? bousaiSpeechText() : "";
  const now = Date.now() / 1000;
  const upcoming = speechBuses.filter(bus => bus.predicted >= now);
  if (!upcoming.length) return bousai + "この先のバスはなかよ。";
  const sentence = (bus, lead) => {
    const main = `${lead}、${bus.head}行き、${bus.nextDay ? "翌日の" : ""}${speechTimeText(bus.predicted)}発、${speechCountdownText(bus.predicted, now)}。`;
    return bus.delay ? main + speechDelayText(bus.delay) : main;
  };
  const parts = [sentence(upcoming[0], "次のバスは")];
  if (upcoming[1]) parts.push(sentence(upcoming[1], "2本目は"));
  return bousai + parts.join("");
}

function stopSpeech() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  speechSpeaking = false;
}

function toggleSpeech() {
  if (speechSpeaking) {
    stopSpeech();
    renderDepartures();
    return;
  }
  const utterance = new SpeechSynthesisUtterance(buildSpeechText());
  utterance.lang = "ja-JP";
  speechSpeaking = true;
  utterance.onend = utterance.onerror = () => {
    if (!speechSpeaking) return;
    speechSpeaking = false;
    renderDepartures();
  };
  // iOS Safari では、止まっている時の cancel() 直後の speak() が
  // 無音になることがある。喋っていない時は cancel() を挟まず、
  // 挟んだ時も少し間を置いてから喋らせる。
  const synth = window.speechSynthesis;
  if (synth.speaking || synth.pending) {
    synth.cancel();
    setTimeout(() => synth.speak(utterance), 60);
  } else {
    synth.speak(utterance);
  }
  renderDepartures();
}

// 絞り込みチップの表示分を選ぶ。大きなバス停では行き先・のりばが
// 何十件もあり、全部並べると発車一覧に届くまでが長いので、既定は
// 先頭 FILTER_CHIP_LIMIT 件までとし、「すべて見る」で広げる。
// 選択中のキーは折りたたみ時でも見えるよう、常に先頭に出す。
const FILTER_CHIP_LIMIT = 8;
function visibleFilterKeys(keys, selected, expanded) {
  const ordered = selected !== null && selected !== undefined && keys.includes(selected)
    ? [selected, ...keys.filter(key => key !== selected)]
    : keys;
  return expanded ? ordered : ordered.slice(0, FILTER_CHIP_LIMIT);
}

// 発車案内の描画の世代（共通部品 core.js の makeGenerationGuard）。
const departureRenderGuard = makeGenerationGuard();
// 行き先の絞り込み：終点がその行き先の便だけでなく、途中でその
// バス停に停まる便も残す。終点は桜町バスターミナルでも、水道町に
// 停まる便は水道町まで乗れるため（利用者の指摘で追加）。
function viaStopCall(bus, key) {
  const calls = data.trips?.[bus.index];
  const name = data.heads[key];
  if (!calls || !name || String(bus.head) === key) return;
  const board = bus.position ?? calls.findIndex(([i]) => data.stops[i]?.id === bus.stopId);
  if (board < 0) return;
  return calls.find(([i], position) => position > board && data.stops[i]?.name === name);
}

function busMatchesHead(bus, key) {
  return String(bus.head) === key || !!viaStopCall(bus, key);
}

function appendFilterArrival(card, bus) {
  if (headFilter === null) return;
  const call = viaStopCall(bus, headFilter);
  if (!call) return;
  const arrival = bus.day.start + call[1] * 60;
  card.append(element("strong", `${timeText(arrival)} ${data.heads[headFilter]}着`));
}

function busMatchesHeadFilter(bus) {
  if (headFilter === null) return true;
  return busMatchesHead(bus, headFilter);
}

// 便の発車のりば（pf）。同名バス停でも便ごとにのりばが違うため、
// バス停ではなく便から引く。
function busPlatform(bus) {
  return stopsById.get(bus.stopId)?.pf ?? "";
}

// 候補の絞り込み（行き先→のりば）：選んだ行き先の便（終点の便＋
// 途中でそのバス停に停まる便）が発車するのりばの集合。これに無い
// のりばは、行き先と組み合わせると0件になるので選べなくする。
function platformsServedByHead(buses, key) {
  const result = new Set();
  for (const bus of buses) {
    if (busMatchesHead(bus, key)) result.add(busPlatform(bus));
  }
  return result;
}

// 候補の絞り込み（のりば→行き先）：選んだのりばから出る便が届く
// 行き先（終点＋途中で停まるバス停）の集合。判定は行き先の絞り込み
// 本体（busMatchesHead）とそろえる。
function headsServedByPlatform(buses, pf, keys) {
  const result = new Set();
  for (const bus of buses) {
    if (busPlatform(bus) !== pf) continue;
    for (const key of keys) {
      if (!result.has(key) && busMatchesHead(bus, key)) result.add(key);
    }
  }
  return result;
}

// 日本の祝日（2025〜2028年分、振替休日・国民の休日を含む）。
// ヘッダーの曜日色（土=青、日・祝=赤、カレンダーの慣例）専用で、
// 時刻表のサービス日判定とは別物。通信には頼らず、この表だけで決める。
// tools/build-holidays.mjs で生成
const jpHolidays = new Set([
  "20250101", "20250113", "20250211", "20250223", "20250224", "20250320",
  "20250429", "20250503", "20250504", "20250505", "20250506", "20250721",
  "20250811", "20250915", "20250923", "20251013", "20251103", "20251123",
  "20251124",
  "20260101", "20260112", "20260211", "20260223", "20260320", "20260429",
  "20260503", "20260504", "20260505", "20260506", "20260720", "20260811",
  "20260921", "20260922", "20260923", "20261012", "20261103", "20261123",
  "20270101", "20270111", "20270211", "20270223", "20270321", "20270322",
  "20270429", "20270503", "20270504", "20270505", "20270719", "20270811",
  "20270920", "20270923", "20271011", "20271103", "20271123",
  "20280101", "20280110", "20280211", "20280223", "20280320", "20280429",
  "20280503", "20280504", "20280505", "20280717", "20280811", "20280918",
  "20280922", "20281009", "20281103", "20281123",
]);

const dowChars = "月火水木金土日";

// 曜日の色分け（カレンダーの慣例）。祝日は土曜より優先して赤にする。
function dowColorClass(day) {
  if (jpHolidays.has(day.key)) return "dow-holiday";
  if (day.weekday === 5) return "dow-sat";
  if (day.weekday === 6) return "dow-sun";
  return "";
}

// 帯に出すダイヤ種別の文言。種別判定（serviceTypeLabel）の「日曜・
// 祝日ダイヤ」をそのまま出すと、かんたんモードの大きな文字では
// 360px幅で1行に収まらず「です。」だけが2行目に落ちる（2026-12-08
// 実機指摘）。当日が日曜なら「日曜ダイヤ」、祝日なら「祝日ダイヤ」と
// 当日の種類で出し分け、どちらでもない特別な運行日（年末年始など）
// だけ従来の「日曜・祝日ダイヤ」のままにする。
function bandTypeLabel(day, typeLabel) {
  if (typeLabel !== "日曜・祝日ダイヤ") return typeLabel;
  if (day.weekday === 6) return "日曜ダイヤ";
  if (jpHolidays.has(day.key)) return "祝日ダイヤ";
  return typeLabel;
}

// ヘッダーの「○月○日（○） ○○ダイヤです。」の行。日付と曜日は
// 路線情報が無くても出せるので常に出し、ダイヤ種別は運行日グループ
// （路線情報）が要るので、起動時と路線情報の到着時の両方から呼んで
// 届いた時点で付け足す。曜日はカレンダーの慣例で色分けする
// （土=青、日・祝=赤）。色だけだと見落とす人向けに、ダイヤ種別の
// 文字も併記する。文言は1行に収まる短い形（「本日は」は付けない、
// 日曜・祝日系は bandTypeLabel で出し分け）。帯（.led）の背景色も
// 曜日で変えるため、同じ色クラスを帯にも付ける（平日はクラスなし
// ＝黒）。
function paintServiceType() {
  const now = Date.now() / 1000;
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const day = serviceDay(midnight);
  const typeLabel = serviceTypeLabel(day);
  const colorClass = dowColorClass(day);
  const dow = element("span", dowChars[day.weekday], colorClass);
  const band = document.querySelector(".led");
  if (band) {
    band.classList.remove("dow-sat", "dow-sun", "dow-holiday");
    if (colorClass) band.classList.add(colorClass);
  }
  document.body.classList.toggle("svc-weekday", typeLabel === "平日ダイヤ");
  $("service-type").replaceChildren(
    `${Number(day.key.slice(4, 6))}月${Number(day.key.slice(6, 8))}日（`,
    dow,
    "）",
    ...(typeLabel ? [element("span", ` ${bandTypeLabel(day, typeLabel)}です。`, "service-kind")] : []),
  );
  $("service-type").hidden = false;
}

// 発車カード共通の部品：路線表記の分解（路線名／経由／経由が
// 矢印つなぎだけの表記か）。通常の発車一覧と本日の全便で同じ規則。
function routeParts(bus) {
  const rawRoute = String(data.routes[bus.route]);
  const [routeName, ...viaParts] = rawRoute.split("：");
  const via = viaParts.join("：");
  const chainOnly = !via && rawRoute.includes("→");
  let cardVia = via;
  if (chainOnly) {
    const lastSeparator = Math.max(rawRoute.lastIndexOf("→"), rawRoute.lastIndexOf("～"));
    cardVia = rawRoute.slice(lastSeparator + 1) === data.heads[bus.head]
      ? rawRoute.slice(0, lastSeparator)
      : rawRoute;
  }
  return { rawRoute, routeName, via, chainOnly, cardVia };
}

// 発車カード共通の部品：終バス・始発・種別バッジを時刻の行に足す。
// 通常の発車一覧と本日の全便で同じ並び・同じ条件。
function appendServiceBadges(row, bus, last, first) {
  if (isLastDeparture(bus, last)) {
    row.append(element("span", "終バス", "last"));
  }
  if (isFirstDeparture(bus, first) && startsAtStop(bus)) {
    row.append(element("span", "始発", "first"));
  }
  const badge = routeBadge(bus);
  if (badge) row.append(element("span", badge, "badge"));
}

// 発車一覧で最初に出す翌日分の本数。翌日分はこの本数まで出し、
// 残りは畳む（夜に今日の便が終わると、翌日の始発が一覧の枠いっぱいに
// 並んでしまう出しすぎ対策 2026-12-07）。今日の分の並びと本数は
// 変えない。「本日の始発」のまとまりは今日の分なので対象にしない。
const nextDayCardLimit = 5;

// 表示する便の列に対応する「畳むか」の列を返す。翌日分（dayBoundary
// 以後の発車）のうち、nextDayCardLimit 本を超えた分だけ true。
// 境界の判定は「翌日の始発」の見出しと同じ（scheduled が境界以後）。
function nextDayFoldFlags(buses, dayBoundary) {
  let nextDaySeen = 0;
  return buses.map(bus => {
    if (bus.scheduled < dayBoundary) return false;
    nextDaySeen += 1;
    return nextDaySeen > nextDayCardLimit;
  });
}

// 方面分け（2026-12-09 本人承認のA案）：発車一覧では両方向の便が
// 時系列に混ざって並ぶので、このバス停を出たあとの「次の停留所」が
// 同じ便同士を1つの方面グループとし、見出しを付けて分ける。物理的に
// 同じ向きに出る便を束ねる機械的な規則で、行き先名では分けていない
// （同じ行き先でも最初の停留所が違えば別の向きとして分かれる）。
function busDirectionKey(bus) {
  const calls = data.trips?.[bus.index];
  const nextStop = calls?.[bus.position + 1] ? data.stops[calls[bus.position + 1][0]] : undefined;
  // 次の停留所が無い便（このバス停が終点の便など）は、行き先自体を
  // キーにして独立のグループにする。推測で他のグループへ寄せない。
  if (!nextStop) return `head:${bus.head}`;
  return `stop:${nextStop.id}`;
}

// 見出し用の行き先名：末尾の「バスターミナル」「営業所」は見出しでは
// 落として短くする（カード内の行き先表示は従来どおり正式名のまま）。
function directionHeadLabel(name) {
  const shortened = String(name).replace(/バスターミナル$/, "").replace(/営業所$/, "");
  return shortened || String(name);
}

// グループの見出し：グループ内の行き先（短縮形で重複を除き、早い便の
// 順）を束ねて「○○・○○方面」とする。
function directionHeadingText(buses) {
  const labels = [];
  for (const bus of buses) {
    const label = directionHeadLabel(data.heads[bus.head]);
    if (!labels.includes(label)) labels.push(label);
  }
  return `${labels.join("・")}方面`;
}

// 時系列順の便の列を方面グループに分ける。グループの並びは各グループの
// 最速便が早い順（入力が時系列順なので、最初に現れたグループから
// 並べればそうなる）、グループ内は入力の順（時系列）を保つ。
function groupBusesByDirection(buses) {
  const groups = [];
  const byKey = new Map();
  for (const bus of buses) {
    const key = busDirectionKey(bus);
    let group = byKey.get(key);
    if (!group) {
      group = { key, buses: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.buses.push(bus);
  }
  return groups;
}

// 同文の見出しだけを経由で区別する。同じ方面に停車順が複数ある
// 場合は、定刻順に見て他方面と区別できる最初の経由を採用する。
function directionHeadingsForGroups(groups) {
  const headings = new Map();
  const byHeading = new Map();
  for (const group of groups) {
    const heading = directionHeadingText(group.buses);
    headings.set(group.key, heading);
    if (!byHeading.has(heading)) byHeading.set(heading, []);
    byHeading.get(heading).push(group);
  }
  for (const [heading, duplicates] of byHeading) {
    if (duplicates.length < 2) continue;
    const byNextName = new Map();
    for (const group of duplicates) {
      if (group.key.startsWith("head:")) continue;
      const routes = group.buses.map(bus => data.trips[bus.index].slice(bus.position + 1)
        .map(([stopIndex]) => data.stops[stopIndex].name));
      const nextName = routes[0][0];
      if (!byNextName.has(nextName)) byNextName.set(nextName, []);
      byNextName.get(nextName).push({ key: group.key, routes });
    }
    const used = new Set([...byNextName].filter(([, paths]) => paths.length === 1).map(([name]) => name));
    for (const [nextName, paths] of byNextName) {
      if (paths.length === 1) {
        headings.set(paths[0].key, `${heading}（${nextName}経由）`);
        continue;
      }
      for (const path of paths) {
        const otherRoutes = paths.filter(other => other !== path).flatMap(other => other.routes);
        for (const names of path.routes) {
          // 一方が共通区間で終点になる時は、続く側だけに経由を付ける。
          const differences = otherRoutes.map(other =>
            names.findIndex((name, i) => name !== other[i]));
          if (differences.includes(-1)) continue;
          const via = names[Math.max(...differences)];
          if (used.has(via)) continue;
          headings.set(path.key, `${heading}（${via}経由）`);
          used.add(via);
          break;
        }
      }
    }
  }
  return headings;
}

// 発車日ごとの表示に登場しうるサービス日を発車時刻表から求める。
// その日の停車順がそろうまでは、先行分のカードを時系列で表示する。
function departureDirectionSchedule(stopIds, days, all, remaining, start, end) {
  const relevantDays = new Set(remaining.map(bus => bus.day.key));
  const serviceRows = [];
  for (const id of stopIds) {
    for (const [group, rows] of Object.entries(data.times[id] ?? {})) {
      for (const day of days) {
        if (!runsOn(data.groups[group], day)) continue;
        serviceRows.push({ day, rows });
        if (rows.some(([minutes]) => {
          const scheduled = day.start + minutes * 60;
          return scheduled >= start && scheduled < end;
        })) relevantDays.add(day.key);
      }
    }
  }
  if (serviceRows.some(({ day, rows }) => relevantDays.has(day.key) &&
      rows.some(([, , , index]) => !data.trips[index]))) return null;
  // 深夜便と当日の便が混ざる場合も、各方面の初出はその方面が
  // 発車日の一覧に出るサービス日の時刻表から取る。
  const keysByService = new Map();
  for (const bus of [...all.filter(bus => bus.scheduled >= start && bus.scheduled < end), ...remaining]) {
    if (!keysByService.has(bus.day.key)) keysByService.set(bus.day.key, new Set());
    keysByService.get(bus.day.key).add(busDirectionKey(bus));
  }
  return all.filter(bus => keysByService.get(bus.day.key)?.has(busDirectionKey(bus)));
}

function departureDirectionItems(remaining, visible, schedule) {
  if (schedule === null) return visible;
  const scheduledOrder = (a, b) => a.scheduled - b.scheduled ||
    a.index - b.index || a.position - b.position;
  const groups = groupBusesByDirection([...remaining].sort(scheduledOrder));
  if (groups.length < 2) return visible;
  const headings = directionHeadingsForGroups(groups);
  const visibleByKey = new Map(groupBusesByDirection(visible.map(item => item.bus))
    .map(group => [group.key, group.buses]));
  const itemsByBus = new Map(visible.map(item => [item.bus, item]));
  return groupBusesByDirection([...schedule].sort(scheduledOrder)).flatMap(({ key }) => {
    const buses = visibleByKey.get(key);
    return buses ? [{ heading: headings.get(key) }, ...buses.map(bus => itemsByBus.get(bus))] : [];
  });
}

function renderDepartures() {
  if (!selection) return;
  kickTripMap();
  const generation = departureRenderGuard.next();
  const stop = stopsById.get(selection.stopId);
  const origin = stop ? { stopId: stop.id } : { stopName: selection.stopName };
  const actions = $("stop-actions");
  const list = $("buses");
  $("departures").hidden = false;
  $("stop-title").textContent = stop ? stopLabel(stop) : selection.stopName;
  const titleRomaji = romajiNode(stop ?? stopsById.get(stopsByName.get(selection.stopName)?.[0]));
  if (titleRomaji) $("stop-title").append(titleRomaji);
  const notice = $("stop-notice");
  notice.textContent = typeof activeStopNotice === "function" ? activeStopNotice(selection, Date.now()) : "";
  notice.hidden = !notice.textContent;
  actions.replaceChildren();
  const headIcons = $("stop-head-icons");
  headIcons.replaceChildren();
  if (!selection.ids) {
    headIcons.append(favoriteIconButton(origin));
    const shareBtn = button("共有", shareStop);
    shareBtn.classList.add("icon-btn", "share-icon");
    shareBtn.textContent = "";
    shareBtn.setAttribute("aria-label", "共有");
    shareBtn.innerHTML = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"/><path d="M7 8l5-4 5 4"/><path d="M5 13v6a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-6"/></svg>';
    headIcons.append(shareBtn);
  }
  const target = selection;
  const targetIds = targetStopIds(target) ?? [];
  const pending = loadDepartures();
  appendStopActions();
  paintRtStatus(true);
  // paintRtStatus は予測の鮮度が切り替わった時に renderDepartures を
  // 呼び戻す（相互再入）。その場合は新しい世代が画面を描き終えている
  // ので、この世代の描画はここで打ち切る。続行すると、新しい世代が
  // 付けた見出しアイコン（読み上げ）や操作ブロック（「本日の全便を
  // 見る」・「絞り込み」）の上から古い世代がもう一度付けて二重に出る
  // （2026-12-06 実機で確認。回帰テストは
  // tools/test-departures-reentry.mjs）。
  if (!departureRenderGuard.isCurrent(generation) || selection !== target) return;
  list.replaceChildren();
  if (!fullLoaded || fullLoadFailed || pending) {
    if (!fullLoadFailed) list.append(skeletonCard(), skeletonCard(), skeletonCard());
    if (pending) pending.then(refreshLoadedDepartures);
    $("bus-status").textContent = fullLoadFailed
      ? "発車時刻のデータを読み込めませんでした。ページを再読み込みしてください。"
      : "発車時刻のデータを読み込んでいます…";
    speechBuses = [];
    return;
  }
  const now = Date.now() / 1000;
  const { matches, midnight, all, days } = matchingBuses(selection, now);
  // 「本日の全便」との切替。全便モードでも行き先チップと
  // 高速・特急・空港の絞り込みはそのまま効かせる。
  const fullday = fulldayMode ? fulldayBuses(selection, now) : null;
  appendModeControls();
  const filters = element("div", undefined, "filters");
  const pool = fullday ? fullday.buses : matches;
  // 適用中は、対象の便が母数から消えてもトグル自体は出し続ける
  // （監査ラウンド7・A7。行が消えると外す手段がなくなる）。
  if (expressOnly || pool.some(bus => routeBadge(bus))) {
    const toggle = button("高速・特急・空港のみ", () => { expressOnly = !expressOnly; renderDepartures(); });
    toggle.setAttribute("aria-pressed", String(expressOnly));
    toggle.classList.add("chip", "small");
    const row = element("div", undefined, "row");
    row.append(toggle);
    filters.append(row);
  }
  const last = lastDepartures(pool);
  const first = firstDepartures(pool);
  // 行った証拠が無い便（unconfirmedDeparture）は、定刻を過ぎていても
  // 一覧に残す。現在地付近の一覧（distances）では歩けるかどうかの
  // 判定が予測時刻に依存するので、そちらには入れない。
  const upcomingAll = matches.filter(bus => bus.predicted >= now
    || (!selection.distances && unconfirmedDeparture(bus, now)))
    .sort((a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled);
  const pfOf = busPlatform;
  appendFilters();
  // 現在地付近の一覧だけ、歩いて間に合わない便を後ろに回す
  // （selection.distances が無い通常の一覧では並びは変わらない）。
  const upcoming = orderNearbyBuses(upcomingAll.filter(bus =>
    (!expressOnly || routeBadge(bus)) && busMatchesHeadFilter(bus) &&
    (platformFilter === null || pfOf(bus) === platformFilter)),
    selection.distances, now);
  prepareSpeech();
  if (fullday) {
    renderFullday(fullday, last, first, now, generation, target);
    return;
  }
  appendEmptyMessages();
  // 始発前（今日の便がまだ1本も出ていない）かどうか。終バス後の
  // 翌日分と同じ見出しで、始発のまとまりだと分かるようにする。
  const todaysPool = matches.filter(bus => bus.scheduled < midnight + daySeconds);
  const dayNotStarted = todaysPool.length > 0 && todaysPool.every(bus => bus.predicted >= now);
  const foldedCards = [];
  const shown = upcoming.slice(0, 16);
  const foldFlags = nextDayFoldFlags(shown, midnight + daySeconds);
  // カードの枠と畳み判定は従来の列で確定し、発車日ごとに方面を並べる。
  const visible = shown.map((bus, i) => ({ bus, folded: foldFlags[i] }));
  const nextMidnight = midnight + daySeconds;
  const byDay = selection.distances ? visible : [false, true].flatMap(nextDay => {
    const forDay = bus => (bus.scheduled >= nextMidnight) === nextDay;
    const cards = visible.filter(item => forDay(item.bus));
    if (!cards.length) return [];
    const remaining = upcoming.filter(forDay);
    const schedule = departureDirectionSchedule(targetIds, days, all, remaining,
      nextDay ? nextMidnight : midnight, nextDay ? nextMidnight + daySeconds : nextMidnight);
    return departureDirectionItems(remaining, cards, schedule);
  });
  const displayItems = byDay.some(item => item.heading) ? byDay : visible;
  // 方面の先頭と重なる時は日付の見出しを先に出す。
  let nextDayHeadingShown = false;
  let firstBus = true;
  let directionHeading = null;
  let hasUnconfirmed = false;
  for (const item of displayItems) {
    if (item.heading) {
      directionHeading = item.heading;
      continue;
    }
    const bus = item.bus;
    const isNextDay = bus.scheduled >= midnight + daySeconds;
    if (isNextDay && !nextDayHeadingShown) {
      list.append(element("h3", "翌日の始発", "day-heading"));
      nextDayHeadingShown = true;
    } else if (firstBus && dayNotStarted) {
      list.append(element("h3", "本日の始発", "day-heading"));
    }
    firstBus = false;
    if (directionHeading) {
      list.append(element("h3", directionHeading, "dir-heading"));
      directionHeading = null;
    }
    const card = element("article", undefined, "bus");
    const row = element("div", undefined, "row");
    const line = { stopId: bus.stopId, route: String(bus.route), head: String(bus.head) };
    const pending = unconfirmedDeparture(bus, now);
    if (pending) hasUnconfirmed = true;
    row.append(element("time", nextDayPrefix(bus, midnight) + timeText(bus.predicted)),
      // 運行情報が無い便は、長い説明文でなくバッジでひと目で分かる
      // 形にする（2026-12-10 本人指示）。
      element("span", pending ? "定刻経過・現在位置不明" : countdownText(bus.predicted, now),
        pending ? "cd nolive-badge" : "cd"));
    if (bus.live) row.append(element("small", `予測（定刻 ${timeText(bus.scheduled)}・${delayText(bus.delay)}）`,
      (bus.delay ?? 0) >= 300 ? "delay-late" : undefined));
    appendServiceBadges(row, bus, last, first);
    row.append(favoriteIconButton(line));
    const { routeName, chainOnly, cardVia } = routeParts(bus);
    card.append(row, element("p", chainOnly
      ? `${data.heads[bus.head]}行き`
      : `${routeName} ／ ${data.heads[bus.head]}行き`, "line"));
    appendFilterArrival(card, bus);
    if (cardVia) card.append(element("small", `経由：${cardVia}`, "muted"));
    if (fares.flat?.[bus.route]) card.append(element("small", `運賃 ${fares.flat[bus.route]}円（全区間均一）`, "muted"));
    appendDepartureDetails(card, bus);
    if (item.folded) {
      card.classList.add("nextday-folded");
      foldedCards.push(card);
    }
    list.append(card);
  }
  if (hasUnconfirmed) {
    list.prepend(element("p", "定刻経過・現在位置不明の便は、遅れている可能性があります。", "muted"));
  }
  // 畳んだ翌日分がある時は、行き先候補の畳みと同じ流儀のボタンで
  // 開けるようにする（破線のピル＋本数の明示＋aria-expanded）。
  if (foldedCards.length) {
    const moreLabel = `翌日の便をもっと見る（あと${foldedCards.length}本） ▽`;
    const more = button(moreLabel, () => {
      const open = foldedCards[0].classList.contains("nextday-folded");
      for (const card of foldedCards) card.classList.toggle("nextday-folded", !open);
      more.textContent = open ? "翌日の便を畳む △" : moreLabel;
      more.setAttribute("aria-expanded", String(open));
    });
    more.classList.add("nextday-more");
    more.setAttribute("aria-expanded", "false");
    list.append(more);
  }

  function refreshLoadedDepartures() {
    if (selection === target && departureRenderGuard.isCurrent(generation)) {
      renderDepartures();
      void refreshRealtime();
    }
  }

  function loadDepartures() {
    if (!fullLoaded || fullLoadFailed) return null;
    if (fulldayMode) return ensureStopDepartures(targetIds, true);
    return ensureStopDeparturesFirst(targetIds, true, {
      target, limit: 16,
      filter: expressOnly || platformFilter !== null || headFilter !== null
        ? bus => (!expressOnly || routeBadge(bus)) &&
          (platformFilter === null || busPlatform(bus) === platformFilter) &&
          (headFilter === null || String(bus.head) === headFilter)
        : null,
      isCurrent: () => selection === target && departureRenderGuard.isCurrent(generation),
    });
  }

  function appendStopActions() {
    // ベルは通知側（push.js）が組み立てて返し、置くのは見出しアイコン列の
    // 所有者であるここ（描画の所有権。ARCHITECTURE.md 参照）。
    const pushBell = renderPushAction(actions, fullLoaded && !fullLoadFailed && !pending);
    if (pushBell) headIcons.append(pushBell);
    if (selection.route !== undefined || selection.head !== undefined) {
      actions.append(button("すべての路線", () => selectStop({ ...origin, destinations: selection.destinations })));
    }
    if (selection.destinations) {
      actions.append(element("span", "行き先付近に停まる直通バス", "muted"),
        button("直通の絞り込みを解除", () => selectStop(origin)));
    }
    if (selection.distances) {
      // 現在地付近の一覧は開いた瞬間の位置で固定されるので、移動した
      // 後に位置を取り直して作り直せる導線を1つだけ置く（自動追跡は
      // 電池の都合でしない）。置き場所は操作ブロックのピルボタンでは
      // なく、見出し右上のアイコン列（ベル・読み上げと同格の .icon-btn）。
      // 成功すれば selectStop が描き直す。失敗した時は案内文が上の
      // 見出しの下に出るので、終わったらこの画面のままなら描き直して
      // ボタンを戻す（別の画面へ移っていたら何もしない）。
      // 終バス後は出さない（運行情報の取得停止と足並みをそろえ、
      // 時刻表だけの画面で更新が生きているように見せない）。
      if (!rtQuietHours()) {
        const refreshBtn = button("", () => {
          refreshBtn.disabled = true;
          locateNearbyStops(true, () => {
            if (selection === target) renderDepartures();
          });
        });
        refreshBtn.classList.add("icon-btn", "geo-refresh-icon");
        refreshBtn.setAttribute("aria-label", "現在地を更新");
        refreshBtn.innerHTML = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>';
        headIcons.append(refreshBtn);
      }
    }
  }

  function appendModeControls() {
    // 全便表示の切替は操作ボタンの行と分け、小さめの別行に置く
    // （読み上げは見出し右上のアイコン列へ移した）。絞り込みはさらに
    // 下の、見出し付きの行に置く。
    const subActions = element("div", undefined, "row sub-actions");
    const modeToggle = button(fulldayMode ? "これからの便に戻る" : "本日の全便を見る", () => {
      delete selection.fulldayDirection;
      fulldayMode = !fulldayMode;
      renderDepartures();
    });
    modeToggle.setAttribute("aria-pressed", String(fulldayMode));
    subActions.append(modeToggle);
    if (!selection.ids && targetIds.length) {
      subActions.append(button("遅れの記録", () => openDelayRecord(targetIds)));
    }
    actions.append(subActions);
  }

  function selectableKeysFirst(keys, validKeys) {
    // 選べる候補を先に並べ、選べない候補は後ろで薄く出す。
    if (validKeys === null) return keys;
    return [...keys.filter(key => validKeys.has(key)), ...keys.filter(key => !validKeys.has(key))];
  }

  function filterChip(label, selected, updateFilter) {
    const chip = button(label, () => {
      updateFilter();
      // 選んだ条件は概要行に残し、チップの一覧は畳む。
      filtersOpen = false;
      renderDepartures();
    });
    chip.classList.add("chip", "small");
    chip.setAttribute("aria-pressed", String(selected));
    return chip;
  }

  function appendChipToggle(row, count, expanded, toggleExpanded) {
    if (count <= FILTER_CHIP_LIMIT) return;
    const toggle = button(expanded ? "少なく表示" : `すべて見る（全${count}件）`, () => {
      toggleExpanded();
      renderDepartures();
    });
    toggle.classList.add("chip", "small");
    toggle.setAttribute("aria-expanded", String(expanded));
    row.append(toggle);
  }

  function appendFilters() {
    // 行き先チップ：このバス停から出る行き先が2つ以上ある時に並べる。
    // 全便モードでは過ぎた便も含めた今日の全便を行き先の母数にする
    // （もう出た行き先でも絞れるように）。
    const chipSource = fullday
      ? [...fullday.buses].sort((a, b) => a.scheduled - b.scheduled)
      : upcomingAll;
    const headKeys = [...new Set(chipSource.map(bus => String(bus.head)))];
    if (headFilter !== null && !headKeys.includes(headFilter)) headFilter = null;
    // のりばの候補は先に確定させる（行き先との相互絞り込みで使うため）。
    // 母数は行き先チップと同じ chipSource にそろえる（監査ラウンド7・
    // A7。全便モードで行き先は全便から作るのに、のりばだけ未来の便
    // から作ると、過ぎた便しかないのりばが候補から抜け落ちる）。
    const platformKeys = [...new Set(chipSource.map(pfOf).filter(pf => pf !== ""))]
      .sort((a, b) => a.localeCompare(b, "ja", { numeric: true }));
    if (platformFilter !== null && !platformKeys.includes(platformFilter)) platformFilter = null;
    // 候補の相互絞り込み：一方を選んだら、もう一方は実際に組み合わせが
    // ある候補だけを選べるようにする（0件になる組み合わせを選ばせない）。
    // 判定の母数は、画面で実際に絞り込みが効く便の集合にそろえる。
    // 高速・特急・空港の絞り込みも母数に反映する（監査ラウンド7・
    // A7。反映しないと、高速便の無い行き先・のりばが選べてしまい、
    // 選ぶと0件になる）。
    const filterPool = (fullday ? fullday.buses : upcomingAll)
      .filter(bus => !expressOnly || routeBadge(bus));
    // 両方選ばれているのに組み合わせが無くなった状態（時刻の経過で便が
    // 出発した等）は、のりば側を外して一貫させる。
    if (headFilter !== null && platformFilter !== null &&
        !platformsServedByHead(filterPool, headFilter).has(platformFilter)) {
      platformFilter = null;
    }
    const validHeads = platformFilter !== null
      ? headsServedByPlatform(filterPool, platformFilter, headKeys) : null;
    const validPlatforms = headFilter !== null
      ? platformsServedByHead(filterPool, headFilter) : null;
    const orderedHeadKeys = selectableKeysFirst(headKeys, validHeads);
    const orderedPlatformKeys = selectableKeysFirst(platformKeys, validPlatforms);
    // 折りたたみ式の絞り込み（A案・採用）: チップの行は chipRows に集め、最後に
    // 「絞り込み」1行の後ろへ開いた時だけ差し込む。
    const chipRows = element("div", undefined, "chip-rows");
    const headRowShown = headKeys.length >= 2;
    const platformRowShown = platformKeys.length >= 2;
    if (headRowShown) {
      const row = element("div", undefined, "row");
      row.append(element("span", "停車地で絞る", "filter-label"));
      for (const key of visibleFilterKeys(orderedHeadKeys, headFilter, headChipsExpanded)) {
        const chip = filterChip(`${data.heads[key]}に停車`, headFilter === key, () => {
          headFilter = headFilter === key ? null : key;
        });
        if (validHeads !== null && !validHeads.has(key)) chip.disabled = true;
        row.append(chip);
      }
      appendChipToggle(row, headKeys.length, headChipsExpanded, () => {
        headChipsExpanded = !headChipsExpanded;
      });
      chipRows.append(row);
    }
    // のりばチップ：同名バス停に複数ののりば（pf）があり、それぞれから
    // 発車がある時にだけ並べる。pf を持つ発車が1種類だけのバス停や、
    // pf が無いバス停では出さない（platformKeys は上の相互絞り込みで確定済み）。
    if (platformRowShown) {
      const row = element("div", undefined, "row");
      row.append(element("span", "のりばで絞る", "filter-label"));
      for (const key of visibleFilterKeys(orderedPlatformKeys, platformFilter, platformChipsExpanded)) {
        const chip = filterChip(`${key}のりば`, platformFilter === key, () => {
          platformFilter = platformFilter === key ? null : key;
        });
        if (validPlatforms !== null && !validPlatforms.has(key)) chip.disabled = true;
        row.append(chip);
      }
      appendChipToggle(row, platformKeys.length, platformChipsExpanded, () => {
        platformChipsExpanded = !platformChipsExpanded;
      });
      chipRows.append(row);
    }
    appendFilterSummary(chipRows, headRowShown, platformRowShown);
    if (filters.childElementCount) actions.append(filters);
  }

  function appendFilterSummary(chipRows, headRowShown, platformRowShown) {
    // 絞り込み: チップ群がある時は、まず「絞り込み＋現在の条件」の1行だけを
    // 出す。タップで開き、条件を選ぶと畳む（もう一度タップすれば開ける）。
    // 適用中の条件がある時は、チップ行が出ない状況（候補が1つ以下に
    // 減った等）でも条件の行は出し続ける（監査ラウンド7・A7。行ごと
    // 消えると、絞り込みが効いたまま外せなくなる）。
    const activeFilters = [];
    if (headFilter !== null) activeFilters.push(`${data.heads[headFilter]}に停車`);
    if (platformFilter !== null) activeFilters.push(`${platformFilter}のりば`);
    if (chipRows.childElementCount || activeFilters.length) {
      const summary = element("div", undefined, "row filter-summary-row");
      if (chipRows.childElementCount) {
        const toggle = button(filtersOpen ? "絞り込みを閉じる" : "絞り込み", () => {
          filtersOpen = !filtersOpen;
          renderDepartures();
        });
        toggle.classList.add("chip", "small");
        toggle.setAttribute("aria-expanded", String(filtersOpen));
        summary.append(toggle);
      }
      summary.append(element("span", activeFilters.length ? activeFilters.join("／") : "条件なし", "filter-current"));
      // 適用中の条件のチップ行が出ていない時は、ここから外せるように
      // する（チップ行がある時は従来どおりチップの再タップで外す）。
      if ((headFilter !== null && !headRowShown) || (platformFilter !== null && !platformRowShown)) {
        const clear = button("絞り込みを解除", () => {
          headFilter = null;
          platformFilter = null;
          renderDepartures();
        });
        clear.classList.add("chip", "small");
        summary.append(clear);
      }
      filters.append(summary);
      if (filtersOpen && chipRows.childElementCount) filters.append(chipRows);
    }
  }

  function prepareSpeech() {
    // 読み上げ用に、画面に出ている先頭2本を控える。あと何分は押した
    // 時点で数え直すので、予測時刻と遅れだけを持っておく。
    // 読み上げは、証拠が無い便（定刻が過去）を次のバスとして読まない。
    speechBuses = upcoming.filter(bus => !unconfirmedDeparture(bus, now)).slice(0, 2).map(bus => ({
      head: data.heads[bus.head],
      predicted: bus.predicted,
      delay: bus.live ? bus.delay : 0,
      nextDay: bus.scheduled >= midnight + daySeconds,
    }));
    if ("speechSynthesis" in window) {
      // 読み上げも副次操作として、見出し右上のアイコン列（★・共有・ベル）
      // に同格で置く。読み上げ中はベルの登録済みと同じく金色＋塗りで
      // 状態が見て分かるようにする。
      const speechBtn = button("", toggleSpeech, speechSpeaking);
      speechBtn.classList.add("icon-btn", "speech-icon");
      speechBtn.setAttribute("aria-label", speechSpeaking ? "読み上げを止める" : "読み上げ");
      speechBtn.innerHTML = `<svg width="21" height="21" viewBox="0 0 24 24" fill="${speechSpeaking ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
      headIcons.append(speechBtn);
    }
  }

  function appendEmptyMessages() {
    const today = upcoming.filter(bus => bus.scheduled < midnight + daySeconds);
    if (!upcoming.length && (expressOnly || headFilter !== null || platformFilter !== null)) {
      list.append(element("p", headFilter !== null
        ? "この行き先の便は、この先の時刻表にありません。"
        : platformFilter !== null
          ? "こののりばの便は、この先の時刻表にありません。"
          : "高速・特急・空港の便は、この先の時刻表にありません。"));
      list.append(element("p", "上の絞り込みを外すと、他の便が表示されます。", "muted"));
    } else {
      if (!today.length) {
        const hadService = matches.some(bus => bus.scheduled >= midnight && bus.scheduled < midnight + daySeconds);
        // 今日の全便への導線は上部のモード切替で足りるので、ここには
        // ボタンを重ねて出さない。
        list.append(element("p", emptyDayMessage(hadService, upcoming.length > 0)));
      }
    }
  }

  function appendDepartureDetails(card, bus) {
    const trend = trendNote(bus);
    if (trend) card.append(element("small", trend, "muted"));
    if (cardStopDiffers(bus)) {
      const cardStop = stopsById.get(bus.stopId);
      const label = stopLabel(cardStop);
      const distance = selection.distances?.[bus.stopId];
      const labelNode = element("p", distance === undefined ? label : `${label}（徒歩 約${nearbyWalkMinutes(distance)}分）`, "muted");
      const cardRomaji = romajiNode(cardStop);
      if (cardRomaji) labelNode.append(cardRomaji);
      card.append(labelNode);
    }
    // 現在地付近の一覧で、歩くと発車に間に合わない便にはその旨を
    // 添える（並びは orderNearbyBuses で後ろに回してある）。文言の
    // そばには走る人のアニメーションを付ける（2026-12-08 本人指示）。
    if (selection.distances && !nearbyCatchable(bus, selection.distances, now)) {
      const dashNote = element("small", undefined, "muted dash-note");
      dashNote.innerHTML = DASH_ICON_SVG + "<span>歩くと間に合わないかも</span>";
      card.append(dashNote);
    }
    const buttons = element("div", undefined, "row");
    buttons.append(element("span", "経由を見る ›", "go"));
    card.append(buttons);
    if (activeBus && activeBus.index === bus.index && activeBus.day.key === bus.day.key &&
      activeBus.stopId === bus.stopId && activeBus.scheduled === bus.scheduled) {
      card.classList.add("selected");
    }
    clickableCard(card, () => showBus(bus),
      `${timeText(bus.predicted)}発 ${data.heads[bus.head]}行きの経由を見る`);
  }
}

// 今日の全便一覧（紙の時刻表のイメージ）。方面ごとに定刻順で発車を並べ、
// 過ぎた便は薄くし、いまの時刻の直後の便を「次のバス」として
// 目立たせる。並びは時刻表らしく定刻基準で、過ぎた／次の判定は
// 予測時刻（遅れ込み）で行う。行は通常の発車カードと同じく
// タップで経由表示に進める。
function renderFullday(fullday, last, first, now, generation, target) {
  const list = $("buses");
  const rows = fullday.buses
    .filter(bus => (!expressOnly || routeBadge(bus)) &&
      busMatchesHeadFilter(bus) &&
      (platformFilter === null || (stopsById.get(bus.stopId)?.pf ?? "") === platformFilter))
    .sort((a, b) => a.scheduled - b.scheduled || a.predicted - b.predicted);
  // 表示を猶予する便も次便の候補からは外す。予測が同じなら定刻順。
  function nextDeparture(buses) {
    let next;
    for (const bus of buses) {
      if (bus.predicted >= now && (!next || bus.predicted < next.predicted)) next = bus;
    }
    return next;
  }
  const dirGroups = groupBusesByDirection(rows);
  const headings = directionHeadingsForGroups(dirGroups);
  const selected = dirGroups.find(group => group.key === selection.fulldayDirection);
  function openDirection(key) {
    selection.fulldayDirection = key;
    renderDepartures();
    $("buses").querySelector(".fd-next")?.scrollIntoView({ block: "center" });
  }
  if (rows.length && !selected && selection.fulldayDirection !== "all") {
    list.append(element("p", `本日の全便（${rows.length}本）`, "muted"));
    for (const group of dirGroups) {
      const next = nextDeparture(group.buses);
      const label = next ? `次便 ${timeText(next.predicted)}` : "本日の次便なし";
      const toggle = button(`${headings.get(group.key)}　${label}`, () => openDirection(group.key));
      toggle.classList.add("fd-direction");
      list.append(toggle);
    }
    list.append(button("全件表示", () => openDirection("all")));
    return;
  }
  if (rows.length) list.append(button("方面一覧に戻る", () => openDirection(null)));
  const grouped = !selected && !selection.distances && dirGroups.length >= 2;
  const displayRows = selected ? selected.buses : grouped ? dirGroups.flatMap(group => group.buses) : rows;
  const nextBus = nextDeparture(displayRows);
  const directionHeadings = new Map();
  if (grouped) {
    let start = 0;
    for (const group of dirGroups) {
      directionHeadings.set(start, headings.get(group.key));
      start += group.buses.length;
    }
  }
  const buildCard = bus => {
    const card = element("article", undefined, "bus fd-card");
    const row = element("div", undefined, "row");
    row.append(element("time", timeText(bus.scheduled)));
    const { routeName, chainOnly, cardVia } = routeParts(bus);
    row.append(element("span", chainOnly
      ? `${data.heads[bus.head]}行き`
      : `${routeName} ／ ${data.heads[bus.head]}行き`, "dest"));
    appendServiceBadges(row, bus, last, first);
    if (bus === nextBus) {
      row.append(element("span", `次のバス（${countdownText(bus.predicted, now)}）`, "fd-next-tag"));
      card.classList.add("fd-next");
    }
    card.append(row);
    appendFilterArrival(card, bus);
    if (cardVia) card.append(element("small", `経由：${cardVia}`, "muted"));
    if (bus.predicted < now) card.classList.add("fd-passed");
    if (cardStopDiffers(bus)) {
      const cardStop = stopsById.get(bus.stopId);
      if (cardStop) card.append(element("p", stopLabel(cardStop), "muted"));
    }
    clickableCard(card, () => showBus(bus),
      `${timeText(bus.scheduled)}発 ${data.heads[bus.head]}行きの経由を見る`);
    return card;
  };
  const unknown = bus => bus && !bus.live && bus.scheduled < now && !vehiclePassedStop(bus);
  const appendBus = (fragment, index) => {
    const directionHeading = directionHeadings.get(index);
    if (directionHeading) fragment.append(element("h3", directionHeading, "dir-heading"));
    if (unknown(displayRows[index]) && (directionHeading || !unknown(displayRows[index - 1]))) {
      fragment.append(element("h4", "定刻経過・現在位置不明", "muted"));
    }
    const card = buildCard(displayRows[index]);
    fragment.append(card);
    return card;
  };
  let emptyMessage = "本日の便はありません。";
  if (!rows.length && fullday.buses.length) {
    if (headFilter !== null) emptyMessage = "この行き先の便は、本日の時刻表にありません。";
    else if (platformFilter !== null) emptyMessage = "こののりばの便は、本日の時刻表にありません。";
    else if (expressOnly) emptyMessage = "高速・特急・空港の便は、本日の時刻表にありません。";
  }
  const header = element("p", rows.length
    ? `${selected ? headings.get(selected.key) : "本日の全便"}（${displayRows.length}本・${grouped ? "方面別・定刻順" : "定刻順"}）`
    : emptyMessage, "muted");
  // カードは断片に組み立ててから一括で差し込む（1枚ずつ実リストへ
  // append すると、その都度レイアウトが走って重くなる）。さらに
  // 枚数が多い時は「次のバス」の前後だけを先に描き、残りを
  // フレームに分けて足す（桜町バスターミナル＝1,363枚で、全部を
  // 一度に組み立てると約550ms の長いタスクになり画面が固まる）。
  // カードには content-visibility も付けて画面外の描画を省く
  // （fd-card の CSS）。
  const SYNC_LIMIT = 240;
  if (displayRows.length <= SYNC_LIMIT) {
    const fragment = document.createDocumentFragment();
    fragment.append(header);
    for (let i = 0; i < displayRows.length; i++) appendBus(fragment, i);
    list.append(fragment);
    return;
  }
  const nextIndex = displayRows.indexOf(nextBus);
  const focus = nextIndex >= 0 ? nextIndex : displayRows.length - 1;
  const winStart = Math.max(0, focus - 20);
  const winEnd = Math.min(displayRows.length, focus + 40);
  const fragment = document.createDocumentFragment();
  let anchor = null;
  for (let i = winStart; i < winEnd; i++) {
    const card = appendBus(fragment, i);
    if (!anchor) anchor = card;
  }
  // 初期範囲が方面の先頭なら、その見出しの前に前方の便を差し込む。
  let insertPoint = fragment.firstChild;
  fragment.prepend(header);
  list.append(fragment);
  // 残りはフレームに分けて足す。後ろ（winEnd〜）を先に足し、前に
  // 残った分（0〜winStart）はアンカーの前へ順に差し込む。描画の
  // 世代が進むか、別のバス停へ移るか、アンカーが消えたら打ち切る
  // （新しい世代の描画がリストを作り直している）。
  const CHUNK = 200;
  const alive = () => departureRenderGuard.isCurrent(generation)
    && selection === target && anchor && list.contains(anchor);
  const schedule = cb => (typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(cb) : setTimeout(cb, 0));
  let tail = winEnd;
  let head = winStart;
  const step = () => {
    if (!alive()) return;
    if (tail < displayRows.length) {
      const frag = document.createDocumentFragment();
      const until = Math.min(displayRows.length, tail + CHUNK);
      for (; tail < until; tail++) appendBus(frag, tail);
      list.append(frag);
      schedule(step);
      return;
    }
    if (head > 0) {
      const frag = document.createDocumentFragment();
      const from = Math.max(0, head - CHUNK);
      for (let i = from; i < head; i++) appendBus(frag, i);
      head = from;
      const firstNode = frag.firstChild;
      list.insertBefore(frag, insertPoint);
      insertPoint = firstNode;
      schedule(step);
    }
  };
  schedule(step);
}


// カードに出す乗車バス停名が見出しと重複するか。見出しはバス停を
// 選んだ時点で出ているので、同じ名前ならカード側は出さない。
// 現在地付近など複数バス停が混ざる一覧では、名前が違うカードにだけ出す。
function cardStopDiffers(bus) {
  const cardStop = stopsById.get(bus.stopId);
  if (!cardStop) return false;
  const title = selection?.stopId
    ? stopsById.get(selection.stopId)?.name
    : selection?.stopName;
  return title !== undefined && cardStop.name !== title;
}

// 遅れ・早着の言い方。1分未満は時刻表（分単位）と配信の更新粒度から
// 見て誤差の範囲なので、秒を言い切らず「定刻通り」と出す（2026-12-08
// 本人判断）。予測計算そのものは秒の遅れをそのまま使う。
function delayText(seconds) {
  if (!Number.isFinite(seconds)) return "遅れ不明";
  const length = Math.abs(seconds);
  if (length < 60) return "定刻通り";
  return `${Math.round(length / 60)}分${seconds > 0 ? "遅れ" : "早い"}`;
}

// 降車アラームの対象にできる停留所か。アラームの「発火」には現在位置が
// 要るが、「設定」自体は時刻表だけでできるので、運行情報の有無（live が
// 取れているか）には依存させない。ただし現在位置が分かっている時
// （at >= 0）は、通過済み・到着済みの停留所にはボタンを出さない。
function alightSettable(bus, position, at) {
  return position > bus.position && (at < 0 || position > at);
}

// その停車で降車できるか。GTFS の drop_off_type が "1" の停車（空港
// リムジン等の乗車専用区間）は、便のパターンに3番目の要素 1 が付く。
// 無印は降車可（古いデータでも壊れない）。
function callAllowsDrop(call) {
  return !call || call[2] !== 1;
}

// この便に対して設定済みの降車予定の位置。未設定・別の便の設定なら -1。
function alightTargetOf(bus) {
  return alightAlarm && alightAlarm.key === busKey(bus) ? alightAlarm.target : -1;
}


// 待つココ。発車のある別の停留所から運行グループと路線だけを引く。
// 候補の停車位置・時刻は終点と降車専用区間も含む停車列で決める。
let pickup = null;
let pickupMetadata;
function pickupCalls(name) {
  if (!pickupMetadata || pickupMetadata.source !== data.trips) {
    const byTrip = new Map();
    for (const groups of Object.values(data.times)) {
      for (const [group, rows] of Object.entries(groups)) {
        for (const [, route, head, index] of rows) {
          if (!byTrip.has(index)) byTrip.set(index, { route, head, groups: new Set() });
          byTrip.get(index).groups.add(data.groups[group]);
        }
      }
    }
    pickupMetadata = { source: data.trips, byTrip };
  }
  const calls = [];
  data.trips.forEach((pattern, index) => {
    const meta = pickupMetadata.byTrip.get(index);
    if (!meta) return;
    pattern.forEach((call, position) => {
      const stop = data.stops[call[0]];
      if (stop.name === name && callAllowsDrop(call)) {
        calls.push({ index, position, stopId: stop.id, minutes: call[1], ...meta });
      }
    });
  });
  return calls;
}

async function loadPickupCalls(name) {
  if (!timetableChunks) return pickupCalls(name);
  const source = data;
  const ids = stopsByName.get(name) ?? [];
  const [ok] = await Promise.all([ensureArrivalsForStops(ids) ?? true, ensureRouteInfo()]);
  if (!ok || data !== source || !routeInfoReady) return null;
  if (!timetableChunks) return pickupCalls(name);

  const calls = [];
  for (const stopId of ids) {
    for (const [index, position, minutes, route, head, groups, noDrop] of data.arrivals[stopId]) {
      if (!callAllowsDrop([stopIndexById.get(stopId), minutes, noDrop])) continue;
      calls.push({ index, position, stopId, minutes, route, head,
        groups: new Set(groups.map(group => data.groups[group])) });
    }
  }
  // 同名ののりばをまとめた後も全便走査と同じ順序にする。
  calls.sort((a, b) => a.index - b.index || a.position - b.position);
  const request = ensureTripsFor(calls.map(call => call.index));
  if (request && !await request) return null;
  return timetableChunks ? calls : pickupCalls(name);
}

function pickupTiming(bus, now) {
  const live = currentTrip(bus);
  const timing = estimate(bus, bus.position, false, live);
  // 便全体の遅れだけから位置を断定しない。停留所別の記録で確かめる。
  let status = "";
  if (vehiclePassedStop(bus)) status = "すでに通過しました";
  else if (live.trip) {
    const events = { ...live, trip: { ...live.trip, delay: null } };
    const at = eventPosition(bus, events);
    const arrival = estimate(bus, bus.position, false, events, true);
    if (at > bus.position) status = "すでに通過しました";
    else if (arrival.live && arrival.predicted <= now) status = "着きました";
  }
  const remaining = timing.predicted - now;
  const ended = Boolean(status) || (remaining < 0 &&
    (timing.live || now - timing.scheduled >= UNCONFIRMED_DEPARTURE_WINDOW_SEC));
  return { ...bus, ...timing, remaining, ended, status };
}

function pickupCandidates(calls, now) {
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const days = [-1, 0, 1].map(offset => serviceDay(midnight + offset * daySeconds));
  const buses = [];
  for (const call of calls) {
    for (const day of days) {
      const scheduled = day.start + call.minutes * 60;
      if (scheduled > now + 3 * 3600 || !Array.from(call.groups).some(group => runsOn(group, day))) continue;
      const bus = pickupTiming({ ...call, day, scheduled }, now);
      if (!bus.ended) buses.push(bus);
    }
  }
  return buses.sort((a, b) => Math.abs(a.remaining) - Math.abs(b.remaining));
}

function pickupTracked(now) {
  if (!pickup || !pickup.bus) return null;
  if (!pickup.bus.status) pickup.bus = pickupTiming(pickup.bus, now);
  return pickup.bus;
}

const PICKUP_AGENCY_NAMES = { sankobus: "産交バス", toshibus: "都市バス", kumabus: "熊本バス", dentetsu: "電鉄バス" };
function pickupLabel(bus) {
  const { routeName, chainOnly } = routeParts(bus);
  const agency = stopsById.get(bus.stopId).agency;
  const operator = PICKUP_AGENCY_NAMES[agency] || agency;
  const name = routeName.trim();
  const operatorOnly = name === operator || name === operator?.replace(/バス$/, "");
  return [operator, chainOnly || operatorOnly ? "" : routeName].filter(Boolean).join(" ");
}

function pickupMessage(bus) {
  if (bus.status) return bus.status;
  if (bus.remaining < 0) return "到着を確認できません";
  if (bus.remaining < 60) return "まもなく着きます";
  return "あと" + Math.ceil(bus.remaining / 60) + "分";
}

function pickupTimeNote(bus) {
  return "時刻表では" + speechTimeText(bus.scheduled) + "着・遅れ不明";
}
