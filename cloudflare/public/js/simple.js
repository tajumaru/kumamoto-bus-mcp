"use strict";
// かんたんモード（試作）：高齢者向けに、情報量を極端に減らし文字と
// ボタンを大きくした専用画面。通常モードの状態（selection / activeBus /
// alightAlarm）と計算（matchingBuses / showBus / setAlightAlarm）は
// そのまま流用し、表示だけを専用セクションに分ける。ON/OFF は
// localStorage に保存し、次回も維持する。通常モードでは専用
// セクションは hidden のままで、既存画面には一切影響しない。
const simpleKey = "kumamoto-bus-simple";
let simpleMode = false;
let simpleView = "home"; // home | departures | details

function applySimpleMode(on, save = true) {
  // モードを切り替えたら、聞き取り中の音声認識は止める（監査ラウンド
  // 7・A2。認識だけが残って、止まったはずの発話が後から検索に使われ
  // るのを防ぐ）。
  stopVoiceSession();
  simpleMode = on;
  document.documentElement.dataset.simple = on ? "on" : "off";
  document.body.classList.toggle("simple-mode", on);
  if (save) {
    try { localStorage.setItem(simpleKey, on ? "on" : "off"); } catch { /* 保存できない環境では切り替えだけ行う */ }
  }
  if (on) {
    simpleView = "home";
    renderSimpleViews();
    window.scrollTo({ top: 0 });
  } else {
    for (const id of ["simple-exit", "simple-home", "simple-departures", "simple-details"]) {
      $(id).hidden = true;
    }
    window.scrollTo({ top: 0 });
  }
}

function renderSimpleViews() {
  if (!simpleMode) return;
  $("simple-exit").hidden = false;
  $("simple-home").hidden = simpleView !== "home";
  $("simple-departures").hidden = simpleView !== "departures";
  $("simple-details").hidden = simpleView !== "details";
  if (simpleView === "home") renderSimpleHome();
  else if (simpleView === "departures") renderSimpleDepartures();
  else if (simpleView === "details") renderSimpleDetails();
}

// かんたんホームで削除確認を出しているバス停名（再描画をまたいで保持する）。
let simpleDeleteConfirm = null;

// かんたんホーム：いつものバス停（お気に入り＋自動学習、usualNames と
// 同じ顔ぶれ）を大きなボタンで出す。検索欄と候補はここでは触らない
// （入力中の文字を定期更新で消さないため）。
function renderSimpleHome() {
  const box = $("simple-usual");
  if (!box) return;
  box.replaceChildren();
  const hint = $("simple-home")?.querySelector(".simple-hint");
  if (!data) {
    if (hint) hint.hidden = true;
    return;
  }
  const names = usualNames();
  if (hint) hint.hidden = !names.length;
  if (simpleDeleteConfirm && !names.includes(simpleDeleteConfirm)) simpleDeleteConfirm = null;
  if (!names.length) {
    box.append(element("p", "バス停を開くと、よく使うバス停が自動でここに表示されます。", "muted"));
    return;
  }
  for (const name of names) {
    if (name === simpleDeleteConfirm) {
      box.append(simpleDeleteConfirmBox(name));
      continue;
    }
    const btn = element("button", name, "simple-stop-btn");
    btn.type = "button";
    attachSimpleStopPress(btn, name);
    box.append(btn);
  }
}

// バス停ボタンの押下：短いタップはバス停を開き、約500msの長押しは
// その場に削除確認を出す。判定は指を離した時点で行い、長押しだった
// 場合は続く click（タップ扱い）を飲み込む。スクロール（指の移動）や
// pointercancel では長押しにしない。確認の表示は click の発火後に
// ずらし、指の下に「はい」が現れて誤って押される事故を防ぐ。
function attachSimpleStopPress(btn, name) {
  let downAt = 0;
  let startX = 0;
  let startY = 0;
  let moved = false;
  let longPressed = false;
  btn.addEventListener("pointerdown", (event) => {
    downAt = Date.now();
    startX = event.clientX;
    startY = event.clientY;
    moved = false;
    longPressed = false;
  });
  btn.addEventListener("pointermove", (event) => {
    if (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10) moved = true;
  });
  btn.addEventListener("pointercancel", () => { downAt = 0; });
  btn.addEventListener("pointerup", () => {
    if (downAt && !moved && Date.now() - downAt >= 500) {
      longPressed = true;
      setTimeout(() => {
        simpleDeleteConfirm = name;
        renderSimpleHome();
      }, 50);
    }
    downAt = 0;
  });
  btn.addEventListener("contextmenu", (event) => event.preventDefault());
  btn.addEventListener("click", () => {
    if (longPressed) {
      longPressed = false;
      return;
    }
    simpleDeleteConfirm = null;
    simpleOpenStop(name);
  });
}

// 削除確認その場版：「はい」で通常モードの「消す」と同じ removeUsual を
// 操作し（保存データは共通）、一覧を即時に描き直す。
function simpleDeleteConfirmBox(name) {
  const wrap = element("div", undefined, "simple-del-confirm");
  wrap.append(element("p", `${name}を消しますか？`, "simple-del-q"));
  const row = element("div", undefined, "simple-del-row");
  const yes = element("button", "はい", "simple-del-yes");
  yes.type = "button";
  yes.addEventListener("click", () => {
    simpleDeleteConfirm = null;
    removeUsual(name);
    renderSimpleViews();
  });
  const no = element("button", "やめる", "simple-del-no");
  no.type = "button";
  no.addEventListener("click", () => {
    simpleDeleteConfirm = null;
    renderSimpleHome();
  });
  row.append(yes, no);
  wrap.append(row);
  return wrap;
}

// バス停名・読みの検索。通常の検索（renderStopResults）の名前照合と
// 同じ手順：ローマ字入力はかなに直し、完全一致→前方一致→部分一致の
// 順に並べ、同段ではいつものバス停を先に出す。
function simpleSearchStops(query) {
  const kanaQuery = /^[a-z][a-z\s-]*$/.test(query) && query.replace(/[\s-]/g, "").length >= 2
    ? romajiToKana(query) : null;
  const nameQuery = kanaQuery ? normalize(kanaQuery) : query;
  const priority = priorityStopNames();
  const results = stopSearch.filter(({ search }) => search.includes(nameQuery))
    .map(entry => ({ entry, tier: stopMatchTier(entry, nameQuery) }))
    .sort((a, b) => (a.tier - b.tier) ||
      (Number(priority.has(b.entry.stop.name)) - Number(priority.has(a.entry.stop.name))));
  return [...new Map(results.map(({ entry }) => [entry.stop.name, entry.stop])).values()];
}

function renderSimpleResults() {
  const box = $("simple-results");
  box.replaceChildren();
  if (!data) return;
  const query = normalize($("simple-query").value);
  if (!query) return;
  const stops = simpleSearchStops(query).slice(0, 8);
  if (!stops.length) {
    box.append(element("p", "バス停が見つかりませんでした。バス停名の一部や、読み（ひらがな）でも探せます。", "muted"));
    return;
  }
  for (const stop of stops) {
    const btn = element("button", stop.name, "simple-stop-btn");
    btn.type = "button";
    btn.addEventListener("click", () => simpleOpenStop(stop.name));
    box.append(btn);
  }
}

// かんたんモードでバス停を開く。通常の selectStop と同じ状態遷移
// （記録・絞り込みリセット・アラーム解除）を行い、表示先だけ
// かんたん発車表示に振り替える。
function simpleOpenStop(name) {
  if (!stopsByName.has(name)) return;
  stopSpeech();
  recordUsual({ stopName: name });
  recordRecent({ stopName: name });
  headFilter = null;
  fulldayMode = false;
  platformFilter = null;
  selection = { stopName: name };
  // 通常モードと同じく、URL も選んだバス停に合わせる。合わせないと
  // 再読み込みした時に、通常モードで前に開いていたバス停が URL から
  // 復元されて戻ってしまう（レビュー第5弾・低7）。
  history.replaceState(null, "", sharePath(selection));
  activeBus = undefined;
  clearAlightAlarm();
  simpleView = "departures";
  renderSimpleViews();
  refreshRealtime();
  $("simple-departures").scrollIntoView({ block: "start" });
}

// かんたん一覧の現在位置行：簡易詳細と同じ eventPosition で出し、
// 位置の根拠がある便にだけ1行足す。時刻表のみの便には出さない
// （根拠のない位置は出さない。通常詳細の予測と同じ考え方）。
function simplePositionText(bus) {
  const calls = data.trips[bus.index];
  if (!calls) return null;
  const at = eventPosition(bus, currentTrip(bus));
  if (at < 0 || at > bus.position) return null;
  const late = bus.delay != null && bus.delay > 0 ? `・${delayText(bus.delay)}` : "";
  if (at === bus.position) return `今、乗るバス停におるよ${late}`;
  return `今 ${data.stops[calls[at][0]].name}におるよ（あと${bus.position - at}停留所）${late}`;
}

// かんたん発車表示：次の3本だけを大きく出す。バッジや絞り込みは出さない。
function renderSimpleDepartures() {
  if (!selection) return;
  kickTripMap();
  const stop = stopsById.get(selection.stopId);
  $("simple-stop-title").textContent = stop ? stopLabel(stop) : selection.stopName;
  const status = $("simple-bus-status");
  const list = $("simple-buses");
  list.replaceChildren();
  const target = selection;
  const pending = fullLoaded && !fullLoadFailed && ensureStopDeparturesFirst(targetStopIds(target) ?? [], true);
  if (fullLoaded && !fullLoadFailed) {
    const beginRest = () => {
      const rest = ensureStopDepartures(targetStopIds(target) ?? [], true);
      if (rest) rest.then(() => {
        if (selection === target && simpleMode) {
          renderSimpleDepartures();
          void refreshRealtime();
        }
      });
    };
    if (pending) pending.then(beginRest, beginRest);
    else beginRest();
  }
  if (!fullLoaded || fullLoadFailed || pending) {
    status.textContent = fullLoadFailed
      ? "発車時刻のデータを読み込めませんでした。ページを再読み込みしてください。"
      : "発車時刻のデータを読み込んでいます…";
    if (pending) pending.then(() => {
      if (selection === target && simpleMode) {
        renderSimpleDepartures();
        void refreshRealtime();
      }
    });
    return;
  }
  status.textContent = "";
  const now = Date.now() / 1000;
  const { matches, midnight } = matchingBuses(selection, now);
  const upcoming = matches.filter(bus => bus.predicted >= now)
    .sort((a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled).slice(0, 3);
  if (!upcoming.length) {
    list.append(element("p", "今日の残りのバスはなかよ。", "simple-none"));
    return;
  }
  for (const bus of upcoming) {
    const card = element("button", undefined, "simple-bus");
    card.type = "button";
    card.append(
      element("span", nextDayPrefix(bus, midnight) + timeText(bus.predicted), "simple-bus-time"),
      element("span", countdownText(bus.predicted, now), "simple-bus-cd"),
      element("span", `${data.heads[bus.head]}行き`, "simple-bus-dest"),
    );
    const posText = simplePositionText(bus);
    if (posText) card.append(element("span", posText, "simple-bus-pos"));
    card.setAttribute("aria-label", `${timeText(bus.predicted)}発 ${data.heads[bus.head]}行きの詳細を見る${posText ? `（${posText}）` : ""}`);
    card.addEventListener("click", () => void simpleOpenBus(bus));
    list.append(card);
  }
}

async function simpleOpenBus(bus) {
  await showBus(bus);
  if (!simpleMode || !activeBus) return;
  simpleView = "details";
  renderSimpleViews();
  $("simple-details").scrollIntoView({ block: "start" });
}

// かんたん簡易詳細：現在位置を大きく出し、経由バス停ごとに大きな
// 「ここで降りる」ボタンを置く。設定は既存の setAlightAlarm を使う
// （発火判定・通知は通常詳細側の renderAlightAlarm が担う）。
function renderSimpleDetails() {
  if (!activeBus) return;
  const bus = activeBus;
  const calls = data.trips[bus.index];
  if (!calls) return;
  const live = currentTrip(bus);
  const at = eventPosition(bus, live);
  const target = alightTargetOf(bus);
  $("simple-detail-title").textContent = `${data.heads[bus.head]}行き`;
  const nowSummary = $("simple-now");
  if (at >= 0 && at < bus.position) {
    nowSummary.textContent = `バスは今「${data.stops[calls[at][0]].name}」におるよ（ここまであと${bus.position - at}停留所）`;
    nowSummary.hidden = false;
  } else if (at === bus.position && at >= 0) {
    nowSummary.textContent = "バスは今、乗るバス停におるよ";
    nowSummary.hidden = false;
  } else if (at > bus.position) {
    nowSummary.textContent = "バスは乗るバス停を通り過ぎたよ";
    nowSummary.hidden = false;
  } else {
    nowSummary.hidden = true;
  }
  const banner = $("simple-alight-banner");
  if (target >= 0) {
    const targetName = data.stops[calls[target][0]].name;
    const remaining = at >= 0 ? target - at : null;
    banner.textContent = remaining !== null && remaining <= 0
      ? `まもなく降りるバス停ばい（「${targetName}」）`
      : remaining !== null && remaining <= 2
        ? `もうすぐ「${targetName}」に着くよ（あと${remaining}停留所）`
        : `「${targetName}」で降りるようになっとるよ`;
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
  const list = $("simple-route-list");
  list.replaceChildren();
  for (const [position, [index]] of calls.entries()) {
    const call = estimate(bus, position, false, live);
    const item = element("li");
    if (position < bus.position) item.classList.add("passed");
    const head = element("div");
    head.append(
      element("span", timeText(call.predicted), "st-time"),
      element("span", data.stops[index].name, "st-name"),
    );
    item.append(head);
    if (position === bus.position) {
      item.append(element("span", "ここから乗車", "simple-set"));
    }
    if (position === target) {
      item.append(element("span", "降車予定", "simple-set"));
      const cancel = element("button", "解除する", "simple-alight-btn");
      cancel.type = "button";
      cancel.addEventListener("click", () => {
        clearAlightAlarm();
        updateDetails();
        renderSimpleDetails();
      });
      item.append(cancel);
    } else if (alightSettable(bus, position, at) && callAllowsDrop(calls[position])) {
      const btn = element("button", "ここで降りる", "simple-alight-btn");
      btn.type = "button";
      btn.addEventListener("click", () => {
        setAlightAlarm(position);
        renderSimpleDetails();
      });
      item.append(btn);
    } else if (position > bus.position && !callAllowsDrop(calls[position])) {
      // 乗車専用の区間では降りられないことを明示する（ボタンが無い
      // だけだと故障に見えるため）。
      item.append(element("span", "ここでは降りられません", "simple-nodrop"));
    }
    list.append(item);
  }
}

$("simple-on").addEventListener("click", () => applySimpleMode(true));
$("simple-off").addEventListener("click", () => applySimpleMode(false));
$("simple-dep-back").addEventListener("click", () => {
  simpleView = "home";
  renderSimpleViews();
  window.scrollTo({ top: 0 });
});
$("simple-det-back").addEventListener("click", () => {
  simpleView = "departures";
  renderSimpleViews();
  $("simple-departures").scrollIntoView({ block: "start" });
});
$("simple-form").addEventListener("submit", event => {
  event.preventDefault();
  renderSimpleResults();
});
$("simple-query").addEventListener("input", renderSimpleResults);
applySimpleMode(document.documentElement.dataset.simple === "on", false);

