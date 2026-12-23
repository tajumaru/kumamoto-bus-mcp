import { jstDate, midnight, runsOn } from "./predcheck.mjs";

export function expectedTrips(groups, at) {
  const today = midnight(jstDate(at));
  let count = 0;
  for (const start of [today - 86400, today]) {
    const date = jstDate(start);
    const minute = Math.floor((at - start) / 60);
    for (const group of groups) {
      if (!runsOn(group, date, start)) continue;
      for (const [first, last] of group.ranges) {
        if (first <= minute && minute <= last) count++;
      }
    }
  }
  return count;
}

export function observedTrips(trips, at) {
  const today = jstDate(at);
  // 便情報だけの更新で古い車両位置を数えない。定刻の便も対象。
  return Object.values(trips).filter(trip => {
    const seen = trip.vehicleAt ?? trip.feedAt ?? trip.lastSeen;
    return Number.isFinite(trip.vehicle?.seq) && seen > at - 300 && (!trip.date || trip.date <= today);
  }).length;
}

// 5分ごとの系列を reduce する。少数運行時や欠測時は連続回数だけリセット。
export function advanceFeed(state, { at, observed, expected }) {
  const slot = Math.floor(at / 300) * 300;
  if (state && slot <= state.slot) return state;
  let since = state?.since ?? null;
  let streak = state?.slot === slot - 300 ? state.streak : 0;
  const inOutage = since !== null;
  const low = observed * 2 < expected;
  streak = expected >= 10 && low !== inOutage ? streak + 1 : 0;
  if (streak === (inOutage ? 2 : 3)) {
    since = inOutage ? null : slot;
    streak = 0;
  }
  return { slot, streak, since };
}
