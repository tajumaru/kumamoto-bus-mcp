"use strict";

function runsOn(group, day, weekday) {
  return !group.rem.includes(day) && (group.add.includes(day) ||
    (group.start <= day && day <= group.end && group.mask[weekday] === "1"));
}

function serviceDate(date) {
  return { key: date.toISOString().slice(0, 10).replaceAll("-", ""), weekday: (date.getUTCDay() + 6) % 7 };
}

function timeLabel(minutes) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

(function liveBoard() {
  const { groups, departures, heads, stopIds, feedTrips } = JSON.parse(document.getElementById("stop-data").textContent);
  const board = document.getElementById("stop-board");
  const daySeconds = 86400;
  const jst = 9 * 3600;
  let trips = {};
  let pending = false;

  function departuresOn(start) {
    const { key, weekday } = serviceDate(new Date((start + jst) * 1000));
    return Object.entries(departures).filter(([index]) => runsOn(groups[index], key, weekday))
      .flatMap(([, rows]) => rows.map(([minute, head, stop, tripIdx]) => ({
        minute, head: heads[head], stopId: stopIds[stop], feedTripIds: feedTrips[tripIdx],
        day: key, scheduled: start + minute * 60,
      })));
  }

  function predict(bus, now) {
    for (const id of bus.feedTripIds) {
      const trip = Object.hasOwn(trips, id) ? trips[id] : undefined;
      if (!trip || (trip.date && trip.date !== bus.day) || !(trip.delayAt > 0) || now - trip.delayAt > 180) continue;
      const rawId = bus.stopId.slice(bus.stopId.indexOf(":") + 1);
      const event = trip.stops?.[rawId];
      if (Number.isFinite(event?.dep)) return event.dep;
      const delay = event?.delay ?? trip.delay;
      if (Number.isFinite(delay)) return bus.scheduled + delay;
    }
    return null;
  }

  function candidates(now, midnight) {
    return [...departuresOn(midnight - daySeconds), ...departuresOn(midnight)]
      .map(bus => ({ ...bus, predicted: predict(bus, now) }))
      .filter(bus => bus.predicted === null ? bus.scheduled > now - 3600 : bus.predicted >= now)
      .sort((a, b) => (a.predicted ?? a.scheduled) - (b.predicted ?? b.scheduled));
  }

  function render(rows, now, midnight) {
    if (!rows.length) {
      const tomorrow = departuresOn(midnight + daySeconds).sort((a, b) => a.minute - b.minute)[0];
      board.textContent = tomorrow
        ? `本日の運行は終了しました。翌日の始発は ${timeLabel(tomorrow.minute)}（${tomorrow.head}方面）です。`
        : "本日の運行は終了しました。翌日の始発は時刻表でご確認ください。";
      return;
    }
    const list = document.createElement("ul");
    for (const bus of rows.slice(0, 8)) {
      const item = document.createElement("li");
      item.textContent = `${bus.head}方面 · 定刻 ${timeLabel(bus.minute)}`;
      if (bus.predicted !== null) {
        const delay = bus.predicted - bus.scheduled;
        const wait = Math.max(0, Math.ceil((bus.predicted - now) / 60));
        const status = Math.abs(delay) < 60 ? "定刻通り"
          : `約${Math.round(Math.abs(delay) / 60)}分${delay > 0 ? "遅れ" : "早い"}`;
        item.textContent += ` · あと${wait}分 · ${status}`;
      }
      list.append(item);
    }
    board.replaceChildren(list);
  }

  const midnightInJapan = now => Math.floor((now + jst) / daySeconds) * daySeconds - jst;

  async function refresh() {
    if (document.hidden || pending) return;
    const now = Date.now() / 1000;
    const midnight = midnightInJapan(now);
    const rows = candidates(now, midnight);
    render(rows, now, midnight);
    const ids = [...new Set(rows.filter((bus, index) => index < 8 || bus.scheduled < now && bus.predicted === null)
      .flatMap(bus => bus.feedTripIds))];
    if (!ids.length) return;
    pending = true;
    try {
      const batches = [];
      for (let offset = 0; offset < ids.length; offset += 300) {
        batches.push(ids.slice(offset, offset + 300));
      }
      const snapshots = await Promise.all(batches.map(async batch => {
        const response = await fetch(`/api/rt?trips=${batch.map(encodeURIComponent).join(",")}`, {
          signal: AbortSignal.timeout(12000),
        });
        if (!response.ok || response.headers.has("X-RT-Stale")) throw new Error("予測を取得できません");
        return (await response.json()).trips;
      }));
      trips = Object.assign({}, ...snapshots);
    } catch {
      trips = {};
    } finally {
      pending = false;
    }
    const updated = Date.now() / 1000;
    if (!document.hidden) {
      const currentMidnight = midnightInJapan(updated);
      render(candidates(updated, currentMidnight), updated, currentMidnight);
    }
  }

  document.addEventListener("visibilitychange", refresh);
  setInterval(refresh, 30000);
  refresh();
})();
