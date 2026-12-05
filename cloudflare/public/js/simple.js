"use strict";
// かんたんモード（試作）：高齢者向けに、情報量を極端に減らし文字と
// ボタンを大きくした専用画面。通常モードの状態（selection / activeBus /
// alightAlarm）と計算（matchingBuses / showBus / setAlightAlarm）は
// そのまま流用し、表示だけを専用セクションに分ける。ON/OFF は
// localStorage に保存し、次回も維持する。通常モードでは専用
// セクションは hidden のままで、既存画面には一切影響しない。
const simpleKey = "kumamoto-bus-simple";
let simpleMode = false;
let simpleView = "home"; // home | departures | details | voice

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
    for (const id of ["simple-exit", "simple-home", "simple-departures", "simple-details", "simple-voice"]) {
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
  $("simple-voice").hidden = simpleView !== "voice";
  if (simpleView === "home") renderSimpleHome();
  else if (simpleView === "departures") renderSimpleDepartures();
  else if (simpleView === "details") renderSimpleDetails();
  else if (simpleView === "voice") renderSimpleVoice();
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

// 声で聞いた語から開くバス停を決める。文字検索と同じ照合
// （simpleSearchStops）で候補を出し、候補が1件だけ、または名前が
// 完全に一致するバス停が1件だけならそれを開く。どちらでもなければ
// 候補ボタンの一覧で選んでもらう（黙って決めない）。
function simpleStopVoiceChoice(query) {
  const stops = simpleSearchStops(normalize(query));
  if (stops.length === 1) return { pick: stops[0], candidates: [] };
  const wanted = normalize(query);
  const exact = stops.filter(stop => normalize(stop.name) === wanted);
  if (exact.length === 1) return { pick: exact[0], candidates: [] };
  return { pick: null, candidates: stops.slice(0, 8) };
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

// かんたんモードの音声アシスタント：声で行き先を聞くと、現在地の
// 最寄り（取れなければいつものバス停）から行き方を組み立て、次の
// バスを大きな表示で出し、結果を読み上げる。行き先の解決は通常
// モードの音声（voicePlaceQuery / searchLocalPlaces / voiceRoutePick）
// をそのまま使い、認識の開始・停止の規律も共通部品
// （claimVoiceSession / voiceStopGuard）に乗る。あいまいな時は
// 黙って決めず、大きな候補ボタンで選んでもらう。
let simpleVoicePhase = "idle"; // idle | searching | candidates | result | message
let simpleVoiceMessage = "";
let simpleVoiceCandidates = [];
let simpleVoiceResult = null; // { placeLabel, originName, directs, transfers }
let simpleVoiceRequest = 0;

// 声の候補から次の一手を決める。通常モードの自動確定
// （voiceRoutePick）と同じ基準で、行き先が1か所に定まればその場所を
// 返し、定まらなければ候補ボタンの一覧を返す。候補が無い時は
// どちらも空。
function simpleVoiceChoice(results) {
  const pick = voiceRoutePick(results);
  if (pick) return { pick, candidates: [] };
  return { pick: null, candidates: dedupePlaces(results).slice(0, 6) };
}

// 行き先の場所から、到着側のバス停ID群を作る。通常モードの
// showNearby と同じ顔ぶれ（最寄りのバス停5件＋500m圏のバス停）。
// 通常モードの状態（routeDestination 等）には触らない。
function simpleVoiceDestinationIds(place) {
  const nearest = data.stops
    .filter(stop => Number.isFinite(stop.lat) && Number.isFinite(stop.lon))
    .map(stop => ({ stop, distance: distanceMeters(Number(place.lat), Number(place.lon), stop) }))
    .sort((a, b) => a.distance - b.distance);
  const seenNames = new Set();
  const destinations = nearest.filter(({ stop }) => {
    if (seenNames.has(stop.name)) return false;
    seenNames.add(stop.name);
    return true;
  }).slice(0, 5);
  const ids = new Set(destinations.flatMap(({ stop }) => stopsByName.get(stop.name) ?? [stop.id]));
  const walkNames = new Set();
  for (const { stop, distance } of nearest) {
    if (distance > 500 || walkNames.size >= 12) break;
    walkNames.add(stop.name);
  }
  for (const name of walkNames) {
    for (const id of stopsByName.get(name) ?? []) ids.add(id);
  }
  return ids;
}

// 出発地のバス停名を決める。現在地が取れれば最寄りのバス停、
// 取れなければいつものバス停の先頭。それも無ければ null。
function simpleVoiceOriginName(position) {
  if (position) {
    const nearest = nearestStopNameWide(position.lat, position.lon);
    if (nearest) return nearest;
  }
  return usualNames()[0] ?? null;
}

// 声の結果の読み上げ文。読み上げ専用の言い方（speechTimeText /
// speechCountdownText、熊本弁）に合わせる。
function buildSimpleVoiceSpeech(placeLabel, originName, directs, transfers) {
  const now = Date.now() / 1000;
  if (directs.length) {
    const bus = directs[0];
    return `${placeLabel}への次のバスは、${originName}から、${speechTimeText(bus.dep)}発、${data.heads[bus.head]}行きばい。${speechCountdownText(bus.dep, now)}。`;
  }
  if (transfers.length) {
    const t = transfers[0];
    return `${placeLabel}へは乗り換えがあるよ。${originName}から、${speechTimeText(t.dep1)}発、${data.heads[t.head1]}行きに乗って、${t.transferName}で乗り換えると、${speechTimeText(t.destArrival)}に着くよ。`;
  }
  return `${placeLabel}へ行くバスは、今日はもうなかよ。`;
}

// かんたんモードの音声案内。発車表示の読み上げ（toggleSpeech）とは
// 別に、短い文を1つ喋る。対応していない端末では何もしない。
function speakSimpleText(text) {
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "ja-JP";
  const synth = window.speechSynthesis;
  // toggleSpeech と同じ作法：喋っている最中は cancel して少し置く
  // （iOS Safari で cancel 直後の speak が無音になる対策）。
  if (synth.speaking || synth.pending) {
    synth.cancel();
    setTimeout(() => synth.speak(utterance), 60);
  } else {
    synth.speak(utterance);
  }
}

// 声で聞いた語から行き先を探し、定まれば行き方まで進める。
// 定まらなければ候補ボタンを出し、見つからなければ理由を出す。
async function startSimpleVoiceRoute(query) {
  const request = ++simpleVoiceRequest;
  simpleView = "voice";
  simpleVoicePhase = "searching";
  simpleVoiceMessage = "探しよるよ…";
  simpleVoiceCandidates = [];
  simpleVoiceResult = null;
  renderSimpleViews();
  $("simple-voice").scrollIntoView({ block: "start" });
  let results = [];
  try {
    // 同梱の読み込みが遅い時は締切で打ち切る（通常モードの声と
    // 同じ。無言で止まらないように）。
    results = await withLocalDeadline(searchLocalPlaces(query)) ?? [];
  } catch {
    results = [];
  }
  if (request !== simpleVoiceRequest || !simpleMode) return;
  const { pick, candidates } = simpleVoiceChoice(results);
  if (pick) {
    void simpleVoiceShowPlace(pick, request);
    return;
  }
  if (candidates.length) {
    simpleVoicePhase = "candidates";
    simpleVoiceMessage = candidates.length > 1
      ? "どっちのこと？下のボタンを押してね。"
      : "これのこと？ボタンを押してね。";
    simpleVoiceCandidates = candidates;
    renderSimpleViews();
    speakSimpleText("行きたい場所を選んでね。ボタンを押してね。");
    return;
  }
  simpleVoicePhase = "message";
  simpleVoiceMessage = `「${query}」は見つからなかったよ。バス停の名前や、施設の名前で、もう一度言ってみてね。`;
  renderSimpleViews();
  speakSimpleText(simpleVoiceMessage);
}

// 行き先が決まった後の流れ：出発地（現在地の最寄り→いつもの
// バス停）を決め、行き方を組み立てて大きな表示と読み上げを出す。
async function simpleVoiceShowPlace(place, request) {
  const placeLabel = placeLabelOf(place);
  simpleVoicePhase = "searching";
  simpleVoiceMessage = "バスを探しよるよ…";
  simpleVoiceCandidates = [];
  renderSimpleViews();
  const position = await currentPosition();
  if (request !== simpleVoiceRequest || !simpleMode) return;
  const originName = simpleVoiceOriginName(position);
  if (!originName) {
    simpleVoicePhase = "message";
    simpleVoiceMessage = "出発するバス停が決まらなかったよ。いつものバス停を開いてから、もう一度試してね。";
    renderSimpleViews();
    speakSimpleText(simpleVoiceMessage);
    return;
  }
  const destinationIds = simpleVoiceDestinationIds(place);
  const pending = ensureStopDepartures(stopsByName.get(originName) ?? []);
  if (pending) await pending;
  if (request !== simpleVoiceRequest || !simpleMode) return;
  const now = Date.now() / 1000;
  const directs = directOptions(originName, destinationIds, now).slice(0, 3);
  const transfers = directs.length
    ? []
    : (await transferOptions(originName, destinationIds, now)).slice(0, 1);
  if (request !== simpleVoiceRequest || !simpleMode) return;
  simpleVoiceResult = { placeLabel, originName, directs, transfers };
  simpleVoicePhase = "result";
  simpleVoiceMessage = "";
  renderSimpleViews();
  speakSimpleText(buildSimpleVoiceSpeech(placeLabel, originName, directs, transfers));
}

// かんたん音声の画面：状態（simpleVoicePhase）に応じて、探し中・
// 候補ボタン・結果の大きなバス表示・理由の案内を出す。
function renderSimpleVoice() {
  const title = $("simple-voice-title");
  const message = $("simple-voice-message");
  const candidatesBox = $("simple-voice-candidates");
  const busesBox = $("simple-voice-buses");
  if (!title || !message || !candidatesBox || !busesBox) return;
  candidatesBox.replaceChildren();
  busesBox.replaceChildren();
  if (simpleVoicePhase === "candidates") {
    title.textContent = "行きたい場所";
    message.textContent = simpleVoiceMessage;
    message.hidden = false;
    const supplements = placeSupplements(simpleVoiceCandidates);
    for (const place of simpleVoiceCandidates) {
      const btn = element("button", undefined, "simple-stop-btn");
      btn.type = "button";
      btn.append(element("span", placeLabelOf(place)));
      const supplement = supplements.get(place);
      if (supplement) btn.append(element("span", `（${supplement}）`, "simple-voice-sub"));
      btn.addEventListener("click", () => {
        stopSpeech();
        void simpleVoiceShowPlace(place, ++simpleVoiceRequest);
        $("simple-voice").scrollIntoView({ block: "start" });
      });
      candidatesBox.append(btn);
    }
    return;
  }
  if (simpleVoicePhase === "result" && simpleVoiceResult) {
    const { placeLabel, originName, directs, transfers } = simpleVoiceResult;
    title.textContent = `${placeLabel}へのバス`;
    message.textContent = `${originName}から乗るよ`;
    message.hidden = false;
    const now = Date.now() / 1000;
    if (!directs.length && !transfers.length) {
      busesBox.append(element("p", "今日はもう、行くバスはなかよ。", "simple-none"));
      return;
    }
    for (const bus of directs) {
      const card = element("div", undefined, "simple-bus");
      card.append(
        element("span", dayPrefixOf(bus.dep, now) + timeText(bus.dep), "simple-bus-time"),
        element("span", countdownText(bus.dep, now), "simple-bus-cd"),
        element("span", `${data.heads[bus.head]}行き`, "simple-bus-dest"),
        element("span", `${bus.arrStopName}に ${timeText(bus.arr)} 着`, "simple-bus-pos"),
      );
      busesBox.append(card);
    }
    for (const t of transfers) {
      const card = element("div", undefined, "simple-bus");
      card.append(
        element("span", dayPrefixOf(t.dep1, now) + timeText(t.dep1), "simple-bus-time"),
        element("span", countdownText(t.dep1, now), "simple-bus-cd"),
        element("span", `${data.heads[t.head1]}行き`, "simple-bus-dest"),
        element("span", `${t.transferName}で乗り換え`, "simple-bus-pos"),
        element("span", `${data.heads[t.head2]}行き ${timeText(t.dep2)}発`, "simple-bus-pos"),
        element("span", `${t.arrStopName}に ${timeText(t.destArrival)} 着`, "simple-bus-pos"),
      );
      busesBox.append(card);
    }
    return;
  }
  title.textContent = "声で行き方を聞く";
  message.textContent = simpleVoiceMessage;
  message.hidden = !simpleVoiceMessage;
}

// かんたんモードの声の入口。通常モードの音声（PR #192/#238）と
// 同じ作法で、対応環境でのみ大きなボタンを出す。聞き取り中は
// もう一度押すと止まる。結果が確定したらその場で認識を止めて
// 表示を戻す（end が返らない端末でも聞き取り状態が続かないよう）。
const SimpleVoiceRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
// ボタンは初期状態で hidden で、対応環境のときだけ下で表示する。
// 非対応の端末ではボタン自体が出ないので、案内も何も残らない。
if (SimpleVoiceRecognition && $("simple-voice-button") && $("simple-voice-status")) {
  const simpleVoiceButton = $("simple-voice-button");
  const simpleVoiceStatus = $("simple-voice-status");
  simpleVoiceButton.hidden = false;
  let activeRecognition = null;
  let activeGuard = null;
  let activeOwner = null;
  const simpleVoiceReset = () => {
    activeGuard?.();
    activeGuard = null;
    activeRecognition = null;
    releaseVoiceSession(activeOwner);
    activeOwner = null;
    simpleVoiceButton.classList.remove("listening");
    simpleVoiceButton.setAttribute("aria-pressed", "false");
    simpleVoiceButton.textContent = "声で行き方を聞く";
  };
  // そのセッションの認識でなければ何もしない終了処理（他の入口と
  // 同じ作法）。
  const endSimpleVoice = recognition => {
    if (activeRecognition !== recognition) return;
    simpleVoiceReset();
  };
  const simpleVoiceFail = () => {
    simpleVoiceStatus.textContent = "聞き取れなかったよ。もう一度、ボタンを押して話してね。";
    simpleVoiceStatus.hidden = false;
  };
  simpleVoiceButton.addEventListener("click", () => {
    if (activeRecognition) {
      // 録音中にもう一度押したら止める。end が返らない端末でも
      // 表示が戻るよう、止める操作はこちらでも行う。
      activeRecognition.stop();
      simpleVoiceReset();
      return;
    }
    stopSpeech();
    simpleVoiceStatus.hidden = true;
    const recognition = new SimpleVoiceRecognition();
    activeRecognition = recognition;
    // 他の入口で聞き取り中なら、そちらを止めてから始める。
    activeOwner = claimVoiceSession(() => {
      try { recognition.stop(); } catch { /* 既に止まっていれば何もしない */ }
      endSimpleVoice(recognition);
    });
    recognition.lang = "ja-JP";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.addEventListener("result", event => {
      // 古いセッションの結果が遅れて届いても行き方に使わない。
      if (activeRecognition !== recognition) return;
      const text = event.results[0]?.[0]?.transcript?.trim();
      const query = text ? voicePlaceQuery(text) : "";
      if (!query) {
        simpleVoiceFail();
      } else if (!data) {
        simpleVoiceStatus.textContent = "時刻表を読み込み中だよ。少し待ってから、もう一度試してね。";
        simpleVoiceStatus.hidden = false;
      } else {
        void startSimpleVoiceRoute(query);
      }
      // 結果が確定したら、端末任せにせずその場で認識を止めて
      // 表示を戻す。
      recognition.stop();
      simpleVoiceReset();
    });
    recognition.addEventListener("error", event => {
      // 古いセッションのエラーで状態表示を書き換えない。
      if (activeRecognition !== recognition) return;
      // 自分で止めた時（もう一度押した時）はエラー扱いしない。
      if (event.error === "aborted") return;
      // 許可が無い時は、言い方を変えても解決しない。「聞き取れ
      // なかった」とは言わず、許可へ案内する。
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        simpleVoiceStatus.textContent = "マイクの許可がいるよ。端末の設定でマイクを許可してね。";
        simpleVoiceStatus.hidden = false;
        return;
      }
      simpleVoiceFail();
    });
    recognition.addEventListener("end", () => endSimpleVoice(recognition));
    simpleVoiceButton.classList.add("listening");
    simpleVoiceButton.setAttribute("aria-pressed", "true");
    simpleVoiceButton.textContent = "聞き取り中…";
    try {
      recognition.start();
    } catch {
      simpleVoiceReset();
      simpleVoiceFail();
      return;
    }
    // 長くても10秒で必ず止める見張り。見張りの終了もその
    // セッションだけに効かせる。
    activeGuard = voiceStopGuard(recognition, () => endSimpleVoice(recognition));
  });
}

// かんたんモードの「バス停を探す」の声入力：検索ボタンの横の
// マイク（.icon-btn のバッチ）からバス停名を話すと、そのバス停の
// かんたん発車表示が開く。大きな声ボタン（行き方）とは別の入口で、
// 認識の開始・停止の規律は共通部品（claimVoiceSession /
// voiceStopGuard）に乗る。候補が複数ある時は、検索欄に聞き取った
// 語を入れて通常の候補ボタン（大きなボタン）で選んでもらう。
// 対応していない端末ではボタン自体を出さない。
const SimpleStopVoiceRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SimpleStopVoiceRecognition && $("simple-stop-voice-button") && $("simple-stop-voice-status")) {
  const stopVoiceButton = $("simple-stop-voice-button");
  const stopVoiceStatus = $("simple-stop-voice-status");
  stopVoiceButton.hidden = false;
  let stopVoiceRecognition = null;
  let stopVoiceGuard = null;
  let stopVoiceOwner = null;
  const stopVoiceReset = () => {
    stopVoiceGuard?.();
    stopVoiceGuard = null;
    stopVoiceRecognition = null;
    releaseVoiceSession(stopVoiceOwner);
    stopVoiceOwner = null;
    stopVoiceButton.classList.remove("listening");
    stopVoiceButton.setAttribute("aria-pressed", "false");
  };
  // そのセッションの認識でなければ何もしない終了処理（他の入口と
  // 同じ作法）。
  const endStopVoice = recognition => {
    if (stopVoiceRecognition !== recognition) return;
    stopVoiceReset();
  };
  const stopVoiceFail = () => {
    stopVoiceStatus.textContent = "聞き取れなかったよ。もう一度、ボタンを押して話してね。";
    stopVoiceStatus.hidden = false;
  };
  stopVoiceButton.addEventListener("click", () => {
    if (stopVoiceRecognition) {
      // 録音中にもう一度押したら止める。end が返らない端末でも
      // 表示が戻るよう、止める操作はこちらでも行う。
      stopVoiceRecognition.stop();
      stopVoiceReset();
      return;
    }
    stopSpeech();
    stopVoiceStatus.hidden = true;
    const recognition = new SimpleStopVoiceRecognition();
    stopVoiceRecognition = recognition;
    // 他の入口で聞き取り中なら、そちらを止めてから始める。
    stopVoiceOwner = claimVoiceSession(() => {
      try { recognition.stop(); } catch { /* 既に止まっていれば何もしない */ }
      endStopVoice(recognition);
    });
    recognition.lang = "ja-JP";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.addEventListener("result", event => {
      // 古いセッションの結果が遅れて届いてもバス停の解決に使わない。
      if (stopVoiceRecognition !== recognition) return;
      const text = event.results[0]?.[0]?.transcript?.trim();
      if (!text) {
        stopVoiceFail();
      } else if (!data) {
        stopVoiceStatus.textContent = "時刻表を読み込み中だよ。少し待ってから、もう一度試してね。";
        stopVoiceStatus.hidden = false;
      } else {
        // 聞き取った語は検索欄にも残し、候補ボタンや文字での
        // 直しがそのまま続けられるようにする。
        $("simple-query").value = text;
        const { pick, candidates } = simpleStopVoiceChoice(text);
        if (pick) {
          stopVoiceStatus.hidden = true;
          simpleOpenStop(pick.name);
        } else if (candidates.length) {
          renderSimpleResults();
          stopVoiceStatus.textContent = "いくつか見つかったよ。下のボタンを押してね。";
          stopVoiceStatus.hidden = false;
        } else {
          renderSimpleResults();
          stopVoiceStatus.textContent = `「${text}」のバス停は見つからなかったよ。もう一度言ってみるか、文字で入れてね。`;
          stopVoiceStatus.hidden = false;
        }
      }
      // 結果が確定したら、端末任せにせずその場で認識を止めて
      // 表示を戻す。
      recognition.stop();
      stopVoiceReset();
    });
    recognition.addEventListener("error", event => {
      // 古いセッションのエラーで状態表示を書き換えない。
      if (stopVoiceRecognition !== recognition) return;
      // 自分で止めた時（もう一度押した時）はエラー扱いしない。
      if (event.error === "aborted") return;
      // 許可が無い時は、言い方を変えても解決しない。「聞き取れ
      // なかった」とは言わず、許可へ案内する。
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        stopVoiceStatus.textContent = "マイクの許可がいるよ。端末の設定でマイクを許可してね。";
        stopVoiceStatus.hidden = false;
        return;
      }
      stopVoiceFail();
    });
    recognition.addEventListener("end", () => endStopVoice(recognition));
    stopVoiceButton.classList.add("listening");
    stopVoiceButton.setAttribute("aria-pressed", "true");
    try {
      recognition.start();
    } catch {
      stopVoiceReset();
      stopVoiceFail();
      return;
    }
    // 長くても10秒で必ず止める見張り。見張りの終了もその
    // セッションだけに効かせる。
    stopVoiceGuard = voiceStopGuard(recognition, () => endStopVoice(recognition));
  });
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
$("simple-voice-back").addEventListener("click", () => {
  // 探し中の声の流れは打ち切り、読み上げも止めてホームへ戻る。
  simpleVoiceRequest++;
  stopSpeech();
  simpleView = "home";
  renderSimpleViews();
  window.scrollTo({ top: 0 });
});
$("simple-form").addEventListener("submit", event => {
  event.preventDefault();
  renderSimpleResults();
});
$("simple-query").addEventListener("input", renderSimpleResults);
applySimpleMode(document.documentElement.dataset.simple === "on", false);

