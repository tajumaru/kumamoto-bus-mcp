"use strict";
// かんたんモード：高齢者向けに、情報量を極端に減らし文字と
// ボタンを大きくした専用画面。通常モードの状態（selection / activeBus /
// alightAlarm）と計算（matchingBuses / showBus / setAlightAlarm）は
// そのまま流用し、表示だけを専用セクションに分ける。ON/OFF は
// localStorage に保存し、次回も維持する。通常モードでは専用
// セクションは hidden のままで、既存画面には一切影響しない。
const simpleKey = "kumamoto-bus-simple";
let simpleMode = false;
let simpleView = "home"; // home | departures | details | voice | duty | return | settings | qr

function applySimpleMode(on, save = true, view = "home") {
  // モードを切り替えたら、聞き取り中の音声認識は止める（監査ラウンド
  // 7・A2。認識だけが残って、止まったはずの発話が後から検索に使われ
  // るのを防ぐ）。
  stopVoiceSession();
  simpleVoiceRequest++;
  simpleVoiceFailures = 0;
  simpleDutyRequest++;
  if (simpleMode && simpleView === "departures") {
    showBusGuard.invalidate();
    eventTripGuard.invalidate();
  }
  if (simpleMode && simpleView === "voice") stopSpeech();
  resetSimpleDeleteModes();
  if (simpleMode && !on) selectBottomTab($("bottom-home"));
  if (simpleView === "qr") {
    stopSimpleCamera();
    closeSimpleCodePanel();
  }
  const returningToNormal = simpleMode && !on;
  simpleMode = on;
  if (returningToNormal && typeof refreshDelayMapEntry === "function") void refreshDelayMapEntry();
  if (returningToNormal && typeof paintEventPop === "function") paintEventPop();
  const createLabel = $("bottom-create")?.querySelector?.("span");
  if (createLabel) createLabel.textContent = on ? "行き先を作る" : "送る";
  $("mode-simple").setAttribute("aria-pressed", String(on));
  $("mode-normal").setAttribute("aria-pressed", String(!on));
  $("bottom-settings-button").setAttribute("aria-controls", on ? "simple-settings" : "settings-view");
  document.documentElement.dataset.simple = on ? "on" : "off";
  document.body.classList.toggle("simple-mode", on);
  // 初期化で simple.js が先に動く時は、home.js が読み込まれてから描画する。
  if (typeof paintNorukumaHitokoto === "function") paintNorukumaHitokoto();
  if (save) {
    try { localStorage.setItem(simpleKey, on ? "on" : "off"); } catch { /* 保存できない環境では切り替えだけ行う */ }
  }
  if (on) {
    simpleView = view;
    renderSimpleViews();
    window.scrollTo({ top: 0 });
  } else {
    for (const id of ["simple-settings", "simple-qr", "simple-home", "simple-departures", "simple-details", "simple-voice", "simple-duty-view", "simple-return-view"]) {
      $(id).hidden = true;
    }
    window.scrollTo({ top: 0 });
  }
}

function renderSimpleViews() {
  if (!simpleMode) return;
  // 行き先が入ったお知らせはホームでだけ出す。ホームを離れたら消す。
  if (simpleView !== "home") {
    resetSimpleDeleteModes();
    simpleDestNotice = null;
    simpleHomeNotice = null;
  }
  const tabs = { return: "bottom-return", settings: "bottom-settings-button", qr: "bottom-qr" };
  const homeRoute = simpleView === "voice" && simpleVoiceResult?.goingHome;
  selectBottomTab($(homeRoute ? "bottom-return" : tabs[simpleView] || "bottom-home"));
  if (simpleView !== "qr" && $("simple-qr").hidden === false) stopSimpleCamera();
  $("simple-qr").hidden = simpleView !== "qr";
  $("simple-settings").hidden = simpleView !== "settings";
  $("simple-home").hidden = simpleView !== "home";
  $("simple-departures").hidden = simpleView !== "departures";
  $("simple-details").hidden = simpleView !== "details";
  $("simple-voice").hidden = simpleView !== "voice";
  $("simple-duty-view").hidden = simpleView !== "duty";
  $("simple-return-view").hidden = simpleView !== "return";
  if (simpleView === "voice") {
    $("simple-delay-panel-voice").hidden = !SimpleStopVoiceRecognition || simpleVoicePhase !== "result";
  }
  // 別の便や行き帰りの切り替えに、前の回答を持ち越さない。
  for (const view of ["departures", "details", "voice"]) {
    const status = $("simple-delay-" + view);
    if (!status || !status.micEnabled) continue;
    const context = simpleView !== view ? null : view === "voice" ? simpleVoiceResult
      : view === "details" ? activeBus : selection;
    if (status.voiceContext !== context) {
      status.voiceContext = context;
      status.hidden = true;
    }
  }
  if (simpleView === "home") renderSimpleHome();
  else if (simpleView === "departures") renderSimpleDepartures();
  else if (simpleView === "details") renderSimpleDetails();
  else if (simpleView === "voice") renderSimpleVoice();
  else if (simpleView === "duty") renderSimpleDuty();
  else if (simpleView === "return") renderSimpleReturnDetail();
}

// かんたんホームで削除確認を出しているバス停名（再描画をまたいで保持する）。
let simpleDeleteConfirm = null;
let simpleDestDeleteConfirm = null;
let simpleStopDeleteMode = false;
let simpleDestDeleteMode = false;

function resetSimpleDeleteModes() {
  simpleDeleteConfirm = null;
  simpleDestDeleteConfirm = null;
  simpleStopDeleteMode = false;
  simpleDestDeleteMode = false;
}

// かんたんホーム：いつものバス停（お気に入り＋自動学習、usualNames と
// 同じ顔ぶれ）を大きなボタンで出す。検索欄と候補はここでは触らない
// （入力中の文字を定期更新で消さないため）。
function renderSimpleHome() {
  const box = $("simple-usual");
  if (!box) return;
  // home.js で定義される描画（防災・避難所・冠水）は、
  // simple.js の方が先に読み込まれるため、起動直後の描画ではまだ
  // 関数が無い。その場合は飛ばし、データ読み込み後の再描画
  // （startup.js の renderSimpleViews）で出す。ここで例外になると
  // simple.js の残りの初期化（圧縮リンクの取り込み等）まで止まって
  // しまうため、未定義の間は呼ばない。
  // 当番医のボタンは当番日とその前日だけ出す（対象日で文言も変える）。
  paintSimpleDutyButton();
  // 防災の帯は行き先ボタン等より上に出す（home.js の paintSimpleBousai）。
  if (typeof paintSimpleBousai === "function") paintSimpleBousai();
  // 避難所の入口も帯の下に出す（home.js の paintSimpleShelter）。
  if (typeof paintSimpleShelter === "function") paintSimpleShelter();
  // 冠水の入口も帯の下に出す（雨系の警報時だけ。home.js の
  // paintSimpleKansui）。
  if (typeof paintSimpleKansui === "function") paintSimpleKansui();
  // 行きたい場所のボタンと、届いた直後のお知らせは、時刻表の
  // 読み込み前でも出す（押した時の行き方計算だけが data を要する）。
  paintSimpleDests();
  // 自宅のバス停ボタンも同じく、読み込み前から出す。
  paintSimpleHomeStop();
  box.replaceChildren();
  const hint = $("simple-home")?.querySelector(".simple-hint");
  const deleteButton = $("simple-usual-delete");
  const names = data ? usualNames() : [];
  $("simple-usual-card").hidden = !names.length;
  if (!names.length) simpleStopDeleteMode = false;
  deleteButton.hidden = !names.length;
  deleteButton.setAttribute("aria-pressed", String(simpleStopDeleteMode));
  deleteButton.onclick = () => {
    simpleStopDeleteMode = !simpleStopDeleteMode;
    simpleDeleteConfirm = null;
    renderSimpleHome();
  };
  if (hint) hint.hidden = !simpleStopDeleteMode;
  if (simpleDeleteConfirm && !names.includes(simpleDeleteConfirm)) simpleDeleteConfirm = null;
  for (const name of names) {
    if (name === simpleDeleteConfirm) {
      box.append(simpleDeleteConfirmBox(name, () => {
        simpleDeleteConfirm = null;
        simpleStopDeleteMode = false;
        removeUsual(name);
        renderSimpleViews();
      }, () => {
        simpleDeleteConfirm = null;
        simpleStopDeleteMode = false;
        renderSimpleHome();
      }));
      continue;
    }
    const btn = element("button", name, "simple-stop-btn");
    btn.type = "button";
    attachSimpleStopPress(btn, name);
    box.append(btn);
  }
}

// かんたんホームの「行きたい場所」ボタン。家族がリンクで用意した
// 行き先（loadSimpleDests）を、ホームの一番上に大きな濃色ボタンで
// 出す。本人は押すだけ（設計書の軸D）。リンクで届いた直後は、
// 大きなお知らせをボタンの上に出す。お知らせの材料は core.js の
// 取り込み（importDestsFromHash）が destImportNotice に残したもの。
let simpleDestNotice = destImportNotice;
let simpleHomeNotice = homeImportNotice;
let simpleLineNotice = lineImportNotice;

function paintSimpleDests() {
  const notice = $("simple-dest-notice");
  if (notice) renderImportNotice(notice);
  const wrap = $("simple-dests");
  const list = $("simple-dest-list");
  if (!wrap || !list) return;
  const dests = loadSimpleDests();
  list.replaceChildren();
  wrap.hidden = !dests.length;
  const deleteButton = $("simple-dest-delete");
  if (!dests.length) simpleDestDeleteMode = false;
  deleteButton.hidden = !dests.length;
  deleteButton.setAttribute("aria-pressed", String(simpleDestDeleteMode));
  deleteButton.onclick = () => {
    simpleDestDeleteMode = !simpleDestDeleteMode;
    simpleDestDeleteConfirm = null;
    renderSimpleHome();
  };
  if (simpleDestDeleteConfirm &&
      JSON.stringify(dests[simpleDestDeleteConfirm.index]) !== simpleDestDeleteConfirm.entry) {
    simpleDestDeleteConfirm = null;
  }
  for (const [index, dest] of dests.entries()) {
    const entry = JSON.stringify(dest);
    if (simpleDestDeleteConfirm?.index === index) {
      list.append(simpleDeleteConfirmBox(dest.label, () => {
        const savedDests = loadSimpleDests();
        // 描画後に保存内容が変わっていたら、別の行き先を消さない。
        if (JSON.stringify(savedDests[index]) === entry) {
          savedDests.splice(index, 1);
          saveSimpleDests(savedDests);
        }
        simpleDestDeleteConfirm = null;
        simpleDestDeleteMode = false;
        renderSimpleViews();
      }, () => {
        simpleDestDeleteConfirm = null;
        simpleDestDeleteMode = false;
        renderSimpleHome();
      }));
      continue;
    }
    const destinationButton = element("button", undefined, "simple-dest-btn");
    destinationButton.type = "button";
    destinationButton.append(element("span", dest.label, "simple-dest-label"));
    // ボタン名に場所の名前が含まれない時だけ、場所名を下に添える
    // （「スーパーへ行く」の下に「ゆめタウンはません」）。
    if (!dest.label.includes(dest.name)) {
      destinationButton.append(element("span", dest.name, "simple-dest-sub"));
    }
    // 行き方を開く操作には時刻表が必要。保存済みのボタンは読み込み中も消せる。
    if (!data && !simpleDestDeleteMode) destinationButton.disabled = true;
    const confirmDelete = () => {
      simpleDeleteConfirm = null;
      simpleDestDeleteConfirm = { index, entry };
      renderSimpleHome();
    };
    attachSimplePress(destinationButton, confirmDelete, () => {
      if (simpleDestDeleteMode) return confirmDelete();
      if (!data) return;
      simpleDestDeleteConfirm = null;
      stopSpeech();
      simpleDestNotice = null;
      simpleView = "voice";
      // 行き方の組み立てと大きな表示は、声の行き方と同じ流れ
      // （simpleVoiceShowPlace）を使う。出発地は現在地の最寄り
      // （取れなければいつものバス停）で自動に決まるが、家族が
      // 乗るバス停を決めてあればそちらから乗る。結果には大きな
      // 時刻表示と「帰る」ボタンが出る。
      void simpleVoiceShowPlace(
        { name: dest.name, label: dest.name, lat: dest.lat, lon: dest.lon },
        ++simpleVoiceRequest,
        dest.boardName ?? null);
      $("simple-voice").scrollIntoView({ block: "start" });
    });
    list.append(destinationButton);
  }

  function renderImportNotice(notice) {
    const hasDests = !!(simpleDestNotice && simpleDestNotice.length);
    if (hasDests || simpleHomeNotice) {
      // 行き先と自宅が両方届いた時は行き先の見出しを優先し、自宅
      // だけの時は見出しも自宅に寄せる。
      $("simple-dest-notice-title").textContent = hasDests
        ? "行き先が入りました" : "自宅のバス停が入りました";
      $("simple-dest-notice-names").textContent = hasDests
        ? `${simpleDestNotice.join("と、")}`
        : `${simpleHomeNotice}`;
      notice.hidden = false;
    } else {
      notice.hidden = true;
    }
    // LINE のアプリ内ブラウザで開いた時は、保存がそちら側に残って
    // ホーム画面のアプリにボタンが出ない。お知らせに開き直しの
    // 案内を1行足す（旧リンクで届いた場合の保険）。
    let lineNote = notice.querySelector(".simple-dest-line-note");
    if (simpleLineNotice && !notice.hidden) {
      if (!lineNote) {
        lineNote = element("p", "", "simple-dest-line-note");
        notice.append(lineNote);
      }
      lineNote.textContent = "LINEの中で開いています。このままではホーム画面のアプリにボタンが出ません。右上の「…」から「ブラウザで開く」を選んで、開き直してください。";
      lineNote.hidden = false;
    } else if (lineNote) {
      lineNote.hidden = true;
    }
  }
}

// かんたんホーム先頭の「自宅のバス停」ボタン。家族が #d= リンクで
// 渡した自宅のバス停（loadSimpleHomeStop）を大きなボタンで出し、
// 押すと いつものバス停と同じく そのバス停の発車表示を開く。
function paintSimpleHomeStop() {
  const wrap = $("simple-home-stop");
  const body = $("simple-home-stop-body");
  if (!wrap || !body) return;
  const stop = loadSimpleHomeStop();
  body.replaceChildren();
  wrap.hidden = !stop;
  if (!stop) return;
  const btn = element("button", stop.name, "simple-stop-btn");
  btn.type = "button";
  if (!data) btn.disabled = true;
  btn.addEventListener("click", () => {
    if (!data) return;
    simpleHomeNotice = null;
    simpleOpenStop(stop.name);
  });
  body.append(btn);
}

// バス停ボタンの押下：短いタップはバス停を開き、約500msの長押しは
// その場に削除確認を出す。判定は指を離した時点で行い、長押しだった
// 場合は続く click（タップ扱い）を飲み込む。スクロール（指の移動）や
// pointercancel では長押しにしない。確認の表示は click の発火後に
// ずらし、指の下に「はい」が現れて誤って押される事故を防ぐ。
function attachSimpleStopPress(btn, name) {
  const confirmDelete = () => {
    simpleDestDeleteConfirm = null;
    simpleDeleteConfirm = name;
    renderSimpleHome();
  };
  attachSimplePress(btn, confirmDelete, () => {
    if (simpleStopDeleteMode) return confirmDelete();
    simpleDeleteConfirm = null;
    simpleOpenStop(name);
  });
}

function attachSimplePress(btn, onLongPress, onTap) {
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
    if (!btn.disabled && downAt && !moved && Date.now() - downAt >= 500) {
      longPressed = true;
      setTimeout(onLongPress, 50);
    }
    downAt = 0;
  });
  btn.addEventListener("contextmenu", (event) => event.preventDefault());
  btn.addEventListener("click", () => {
    if (longPressed) {
      longPressed = false;
      return;
    }
    if (!btn.disabled) onTap();
  });
}

// かんたんホームの削除確認を、対象ボタンの位置に表示する。
function simpleDeleteConfirmBox(name, onConfirm, onCancel) {
  const wrap = element("div", undefined, "simple-del-confirm");
  wrap.append(element("p", `${name}を消しますか？`, "simple-del-q"));
  const row = element("div", undefined, "simple-del-row");
  const yes = element("button", "はい", "simple-del-yes");
  yes.type = "button";
  yes.addEventListener("click", onConfirm);
  const no = element("button", "やめる", "simple-del-no");
  no.type = "button";
  no.addEventListener("click", onCancel);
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
// 完全に一致するバス停が1件だけならその名前を確認する。
// どちらでもなければ候補を一件ずつ聞く。
function simpleStopVoiceChoice(query) {
  const stops = simpleSearchStops(normalize(query));
  if (stops.length === 1) return { pick: stops[0], candidates: [] };
  const wanted = normalize(query);
  const exact = stops.filter(stop => normalize(stop.name) === wanted);
  if (exact.length === 1) return { pick: exact[0], candidates: [] };
  return { pick: null, candidates: stops.slice(0, 8) };
}

// 入力中はバス停だけを候補にし、検索を押した時だけ施設まで探す。
function renderSimpleResults(submitted = false) {
  const text = $("simple-query").value.trim();
  renderSimpleStopChoices($("simple-results"), text, name => simpleOpenStop(name), () => {
    if (submitted) void startSimpleVoiceUnified(text);
  });
}

function renderSimpleStopChoices(box, value, onSelect, onMiss) {
  box.replaceChildren();
  if (!data) return;
  const query = normalize(value);
  if (!query) return;
  const stops = simpleSearchStops(query).slice(0, 8);
  if (!stops.length) {
    if (onMiss) onMiss();
    else box.append(element("p", "バス停が見つかりませんでした。バス停名の一部や、読み（ひらがな）でも探せます。", "muted"));
    return;
  }
  for (const stop of stops) {
    const btn = element("button", stop.name, "simple-stop-btn");
    btn.type = "button";
    btn.addEventListener("click", () => onSelect(stop.name));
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
// 残りは停留所の数ではなく、乗るバス停に着くまでの予測分で言う
// （停留所を数える言い方は、認知症の人には伝わりにくいため）。
function simplePositionText(bus) {
  const calls = data.trips[bus.index];
  if (!calls) return null;
  const at = eventPosition(bus, currentTrip(bus));
  if (at < 0 || at > bus.position) return null;
  if (at === bus.position) return `今、乗るバス停におるよ`;
  if (!bus.live) return `今 ${data.stops[calls[at][0]].name}におるよ`;
  return `今 ${data.stops[calls[at][0]].name}におるよ（${countdownText(bus.predicted, Date.now() / 1000)}）`;
}

// かんたん詳細の大きな現在位置文。simplePositionText と同じ考え方で、
// 残りは停留所の数ではなく予測分で言い、乗るバス停の名前も出す。
// 位置が分からない時は、位置を言わず時刻表の予定だけを正直に出す
// （根拠のない位置や停留所数は出さない）。
function simpleNowText(bus, live, at, now) {
  const calls = data.trips[bus.index];
  const boardName = data.stops[calls[bus.position][0]].name;
  if (at >= 0 && at < bus.position) {
    const { predicted } = estimate(bus, bus.position, true, live);
    const nowName = data.stops[calls[at][0]].name;
    if (predicted < now) return `バスは今「${nowName}」におるよ。`;
    const countdown = countdownText(predicted, now);
    return countdown === "まもなく"
      ? `バスは今「${nowName}」におるよ。乗るバス停「${boardName}」にもうすぐ来るよ`
      : `バスは今「${nowName}」におるよ。乗るバス停「${boardName}」には${countdown}で来るよ`;
  }
  if (at === bus.position) return `バスは今、乗るバス停「${boardName}」におるよ`;
  if (at > bus.position) return `バスは乗るバス停「${boardName}」を通り過ぎたよ`;
  return `バスが今どこにおるかは分からんよ。乗るバス停「${boardName}」には、時刻表で${timeText(estimate(bus, bus.position, false, live).scheduled)}ごろ来る予定だよ`;
}

// かんたん発車表示：次の3本だけを大きく出す。バッジや絞り込みは出さない。
function simpleDepartureBoard({ matches, all }, now) {
  const order = (a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled;
  // 今日の未確認便だけが残る場合にも、翌日の始発を出す。
  const pool = matches.some(bus => bus.predicted >= now) ? matches : all;
  const ordered = pool.filter(bus => keepDeparture(bus, now)).sort(order);
  return {
    upcoming: ordered.filter(bus => bus.predicted >= now).slice(0, 3),
    past: ordered.filter(bus => bus.predicted < now).reverse(),
  };
}

function renderSimpleDepartures() {
  if (!selection) return;
  kickTripMap();
  const stop = stopsById.get(selection.stopId);
  $("simple-stop-title").textContent = stop ? stopLabel(stop) : selection.stopName;
  const status = $("simple-bus-status");
  const list = $("simple-buses");
  const pastOpen = list.lastElementChild?.open;
  list.replaceChildren();
  const target = selection;
  const pending = fullLoaded && !fullLoadFailed && ensureStopDeparturesFirst(
    targetStopIds(target) ?? [], true, {
      target, limit: 3, isCurrent: () => selection === target && simpleMode,
    });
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
  const { all, matches, midnight } = matchingBuses(selection, now);
  const { upcoming, past } = simpleDepartureBoard({ matches, all }, now);
  if (!upcoming.length && !past.length) {
    list.append(element("p", "今日の残りのバスはなかよ。", "simple-none"));
    return;
  }
  function departureCard(bus) {
    const card = element("button", undefined, "simple-bus");
    card.type = "button";
    const timing = bus.predicted < now ? "定刻経過・現在位置不明"
      : bus.live ? `${countdownText(bus.predicted, now)}・${delayText(bus.delay)}` : "時刻表・遅れ不明";
    card.append(
      element("span", nextDayPrefix(bus, midnight) + timeText(bus.predicted), "simple-bus-time"),
      element("span", timing, "simple-bus-cd"),
      element("span", `${data.heads[bus.head]}行き`, "simple-bus-dest"),
    );
    const posText = simplePositionText(bus);
    if (posText) card.append(element("span", posText, "simple-bus-pos"));
    card.setAttribute("aria-label", `${timeText(bus.predicted)}発 ${timing} ${data.heads[bus.head]}行きの詳細を見る${posText ? `（${posText}）` : ""}`);
    card.addEventListener("click", () => void simpleOpenBus(bus));
    return card;
  }
  for (const bus of upcoming) list.append(departureCard(bus));
  if (past.length) {
    const details = element("details");
    details.open = pastOpen ?? !upcoming.length;
    details.append(element("summary", "定刻を過ぎたバス（現在位置不明）"));
    for (const bus of past) details.append(departureCard(bus));
    list.append(details);
  }
  return upcoming[0];
}

async function simpleOpenBus(bus) {
  const target = selection;
  await showBus(bus);
  if (!simpleMode || simpleView !== "departures" || selection !== target || activeBus !== bus) return;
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
  nowSummary.textContent = simpleNowText(bus, live, at, Date.now() / 1000);
  nowSummary.hidden = false;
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
// 一件ずつ聞き返し、最後に必ず本人に確認する。
let simpleVoicePhase = "idle"; // idle | searching | candidates | confirm | boarding | situation | alighting | result | message
let simpleVoiceMessage = "";
let simpleVoiceCandidates = [];
let simpleVoiceResult = null; // { placeLabel, originName, directs, transfers }
let simpleVoiceRequest = 0;
let simpleVoiceFailures = 0;
let simpleVoiceIsStop = false;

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
// ここは画面表示ではない内部参照なので、表示用に絞った usualNames
// ではなく記録全体から拾う usualNamesAll を使う（1回だけ開いた
// バス停も従来どおりフォールバックに使える）。
function simpleVoiceOriginName(position) {
  if (position) {
    const nearest = nearestStopNameWide(position.lat, position.lon);
    if (nearest) return nearest;
  }
  return usualNamesAll()[0] ?? null;
}

// 声の結果の読み上げ文。読み上げ専用の言い方（speechTimeText /
// speechCountdownText、熊本弁）に合わせる。
function buildSimpleVoiceSpeech(placeLabel, originName, directs, transfers) {
  const now = Date.now() / 1000;
  const time = seconds => dayPrefixOf(seconds, now) + speechTimeText(seconds);
  const bus = directs.find(item => item.dep >= now);
  if (bus) {
    const arrival = Number.isFinite(bus.arr) ? time(bus.arr) + "に着くよ。" : "到着時刻は分かりません。";
    return `${placeLabel}への次のバスは、${originName}から、${time(bus.dep)}発、${data.heads[bus.head]}行きばい。${speechCountdownText(bus.dep, now)}。${arrival}`;
  }
  const transfer = transfers.find(item => item.dep1 >= now);
  if (transfer) {
    const arrival = Number.isFinite(transfer.destArrival) ? time(transfer.destArrival) + "に着くよ。" : "到着時刻は分かりません。";
    return `${placeLabel}へは乗り換えがあるよ。${originName}から、${time(transfer.dep1)}発、${data.heads[transfer.head1]}行きに乗って、${transfer.transferName}で乗り換えると、${arrival}${speechCountdownText(transfer.dep1, now)}。`;
  }
  return `${placeLabel}へ行くバスは、今日はもうなかよ。`;
}

// かんたんモードの音声案内。発車表示の読み上げ（toggleSpeech）とは
// 別に、短い文を1つ喋る。対応していない端末では何もしない。
function speakSimpleText(text, done) {
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
    if (done) done();
    return;
  }
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "ja-JP";
  if (done) {
    utterance.onend = done;
    utterance.onerror = done;
  }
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

function simpleSituationSpeech(bus, next, now, passed, alert, tram) {
  const time = seconds => dayPrefixOf(seconds, now) + speechTimeText(seconds);
  let answer = "";
  if (tram) {
    answer = "市電は時刻表だけで、遅れは分かりません。";
  } else if (bus) {
    answer = time(bus.scheduled) + "発の" + data.heads[bus.head] + "行きは、";
    if (passed) answer += "もう出発したよ。";
    else {
      answer += Number.isFinite(bus.delay) ? speechDelayText(bus.delay) : "遅れは分かりません。";
      if (bus.predicted >= now) {
        answer += (bus.live ? "" : "時刻表では") + speechCountdownText(bus.predicted, now) + "。";
      }
    }
  } else answer = "遅れは分かりません。";
  if (alert) answer += "運休に関するお知らせが出ているよ。";
  return answer + simpleNextSpeech(next, now, tram);
}

function simpleNextSpeech(next, now, tram) {
  const time = seconds => dayPrefixOf(seconds, now) + speechTimeText(seconds);
  if (!next) return "次の便の時刻は分かりません。画面を見てね。";
  const head = tram ? "" : data.heads[next.head] + "行き、";
  return "次の便は" + head + (next.live ? "" : "時刻表では") +
    time(next.predicted) + "発、" + speechCountdownText(next.predicted, now) + "。";
}

async function simpleVoiceSituation(tram) {
  const request = ++simpleVoiceRequest;
  simpleVoiceFailures = 0;
  const view = simpleView;
  const result = view === "voice" && simpleVoicePhase === "result" ? simpleVoiceResult : null;
  const detail = view === "details" ? activeBus : null;
  const target = result ? { stopName: result.originName }
    : view === "departures" || detail ? selection : null;
  if (!target && !tram) {
    simpleView = "voice";
    simpleVoiceResult = null;
    simpleVoicePhase = "situation";
    simpleVoiceMessage = "どのバス停で待ってる？";
    renderSimpleViews();
    $("simple-voice").scrollIntoView({ block: "start" });
    speakSimpleText(simpleVoiceMessage);
    return;
  }
  const status = $(view === "home" ? "simple-stop-voice-status" : "simple-delay-" + view);
  const current = () => simpleMode && simpleView === view && request === simpleVoiceRequest &&
    (result ? simpleVoiceResult === result : !target || selection === target) &&
    (!detail || activeBus === detail);
  function say(text) {
    if (!current()) return;
    status.textContent = text;
    status.hidden = false;
    speakSimpleText(text);
  }
  const card = result && (result.directs[0] || result.transfers[0]);
  if (tram || (card && card.ride1 && card.ride1.tram)) {
    const now = Date.now() / 1000;
    const following = result && result.directs.filter(item => item !== card && item.ride1 &&
      item.ride1.tram && item.dep >= now && item.dep > card.dep).sort((a, b) => a.dep - b.dep)[0];
    return say(simpleSituationSpeech(null, following && { predicted: following.dep }, now, false, false, true));
  }
  function unknown() {
    if (!current()) return;
    const text = simpleSituationSpeech(null, null);
    if (!result || !stopsByName.has(result.originName)) return say(text);
    simpleOpenStop(result.originName);
    const notice = $("simple-delay-departures");
    notice.hidden = false;
    notice.textContent = text;
    speakSimpleText(text);
  }
  if (result && !card) return unknown();
  status.hidden = false;
  status.textContent = "運行情報を調べよるよ…";
  const pending = ensureStopDepartures(targetStopIds(target) ?? [], true);
  if (pending && !await pending) return unknown();
  if (!current()) return;
  // 行き方は到着順なので、便と乗車時刻で先頭カードを特定する。
  // 次の便も同じ系統・行き先で、同じ降車地点まで行く便に絞る。
  const filter = { ...target };
  if (card) {
    filter.route = card.route ?? card.route1;
    filter.head = card.head ?? card.head1;
    filter.destinations = new Set(stopsByName.get(card.transferName || card.arrStopName));
  } else if (detail) {
    filter.route = detail.route;
    filter.head = detail.head;
  }
  const now = Date.now() / 1000;
  const { all, matches } = matchingBuses(filter, now);
  const order = (a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled;
  const first = card ? all.find(bus => bus.index === (card.index ?? card.index1) &&
    bus.scheduled === (card.dep ?? card.dep1))
    : detail || simpleDepartureBoard({ matches, all }, now).upcoming[0];
  if (!first) return unknown();
  const others = all.filter(bus => bus.predicted >= now &&
    (bus.index !== first.index || bus.day.start !== first.day.start)).sort(order);
  await ensureTripMap();
  if (!current()) return;
  const ids = [first, ...others.slice(0, 3)].flatMap(bus => (tripMap[bus.index] ?? []).map(([id]) => id));
  if (ids.length) await refreshRealtime(ids);
  if (!current()) return;
  const at = Date.now() / 1000;
  const update = bus => ({ ...bus, ...estimate(bus, bus.position, true) });
  // 運行情報の更新で順序が変わるため、描き直した一覧の先頭を読む。
  const bus = view === "departures" ? renderSimpleDepartures() : update(first);
  if (!bus) return unknown();
  const alert = realtime.alerts.some(item =>
    /運休/.test(item.header + " " + item.description) &&
    ((item.stops ?? []).includes(bus.stopId) ||
      (item.routes ?? []).some(id => (routeMap[bus.route] ?? []).includes(id))));
  if (view === "departures") {
    const delay = Number.isFinite(bus.delay) ? speechDelayText(bus.delay) : "遅れは分かりません。";
    const notice = alert ? "運休に関するお知らせが出ているよ。" : "";
    return say(notice + simpleNextSpeech(bus, at, false) + delay);
  }
  const passed = vehiclePassedStop(bus) || eventPosition(bus, currentTrip(bus)) > bus.position;
  const next = others.map(update).filter(item => item.predicted >= at &&
    (passed || item.predicted >= bus.predicted)).sort(order).find(item => !vehiclePassedStop(item));
  say(simpleSituationSpeech(bus, next, at, passed, alert));
}

// 業種の言葉は、同じ名前のバス停があっても施設から探す。
async function startSimpleVoiceUnified(text) {
  if (!simpleMode) return;
  const words = text.replace(/[\s？?！!。、]/g, "");
  if (/(遅れ|おくれ|あと(?:何|なん)分|来ない|こない|来ん|遅い|もう(?:行|い)っ(?:ちゃっ)?た|運休)/.test(words)) {
    return simpleVoiceSituation(words.includes("市電"));
  }
  const query = voicePlaceQuery(text) || text;
  const stopChoice = simpleStopVoiceChoice(query);
  if (stopChoice.pick && !poiCategoryKeyForQuery(query)) {
    simpleVoiceRequest++;
    simpleVoiceOffer([stopChoice.pick], true, true);
    return;
  }
  await startSimpleVoiceRoute(query, stopChoice.pick ? [stopChoice.pick] : stopChoice.candidates);
}

function simpleVoiceOffer(candidates, confirm, isStop) {
  simpleView = "voice";
  simpleVoiceResult = null;
  simpleVoiceCandidates = candidates;
  simpleVoiceIsStop = isStop;
  simpleVoiceAsk(confirm);
  $("simple-voice").scrollIntoView({ block: "start" });
}

function simpleVoiceAsk(confirm) {
  const first = simpleVoiceCandidates[0];
  let label = simpleVoiceIsStop ? first.name : placeLabelOf(first);
  if (!simpleVoiceIsStop) {
    const note = placeSupplements(simpleVoiceCandidates).get(first);
    if (note) label += `（${note}）`;
  }
  simpleVoicePhase = confirm ? "confirm" : "candidates";
  simpleVoiceMessage = label + (confirm ? "で合ってる？" : "ですか？");
  renderSimpleViews();
  speakSimpleText(simpleVoiceMessage);
}

function simpleVoiceAnswer(yes) {
  if (!simpleMode || simpleView !== "voice" ||
      (simpleVoicePhase !== "candidates" && simpleVoicePhase !== "confirm")) return;
  stopSpeech();
  if (!yes) {
    simpleVoiceCandidates.shift();
    if (simpleVoiceCandidates.length) simpleVoiceAsk(false);
    else simpleVoiceRetry("ほかに行きたい場所の名前を言ってね。");
    return;
  }
  if (simpleVoicePhase === "candidates") return simpleVoiceAsk(true);
  const chosen = simpleVoiceCandidates[0];
  simpleVoiceFailures = 0;
  simpleVoicePhase = "idle";
  simpleVoiceCandidates = [];
  if (simpleVoiceIsStop) simpleOpenStop(chosen.name);
  else void simpleVoiceShowPlace(chosen, ++simpleVoiceRequest, chosen.boardName);
}

// 候補をすべて断った場合も、一度の聞き取りにつき失敗は一回。
function simpleVoiceRetry(reason) {
  if (!simpleMode) return;
  const fallback = ++simpleVoiceFailures >= 3;
  simpleView = "home";
  simpleVoicePhase = "idle";
  simpleVoiceMessage = simpleVoiceFailures === 1 ? reason
    : "近くのバス停や、建物の名前を言ってみてね。";
  if (fallback) {
    simpleVoiceFailures = 0;
    simpleVoiceMessage = "ボタンで選ぶ画面にしますね";
  }
  renderSimpleViews();
  const status = $("simple-stop-voice-status");
  status.textContent = simpleVoiceMessage;
  status.hidden = false;
  const dests = $("simple-dests");
  const target = fallback ? (dests.hidden ? $("simple-usual") : dests) : $("simple-form");
  target.scrollIntoView({ block: "center" });
  speakSimpleText(simpleVoiceMessage);
}

async function startSimpleVoiceRoute(query, stops = []) {
  if (!simpleMode) return;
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
  // 業種の言葉（設計書A1）: 声でも通常モードと同じ対応表を効か
  // せる。「近くの温泉」のような言い方で、その種類の施設を近い順
  // に一件ずつ聞く。店名の完全一致があれば先に置く。
  const categoryKey = poiCategoryKeyForQuery(query);
  if (categoryKey) {
    // カテゴリ一覧も同梱検索と同じ締切で待つ（過ぎたら従来の候補
    // のまま進み、声の流れを止めない）。
    const categoryResults =
      await withLocalDeadline(categoryWordCandidates(categoryKey)) ?? [];
    if (categoryResults.length) {
      const exact = results.filter(place => (place.matchTier ?? 2) === 0);
      results = mergeCategoryWordResults(exact, categoryResults);
    }
  }
  if (request !== simpleVoiceRequest || !simpleMode) return;
  // 登録済みの名前を優先し、家族が指定した乗車バス停も引き継ぐ。
  const saved = loadSimpleDests().filter(dest => normalize(dest.name) === normalize(query)
    || (categoryKey && dest.name.includes(query.replace(/^近くの/, ""))))
    .map(dest => ({ ...dest, label: dest.name, matchTier: 0 }));
  const matches = saved.concat(results);
  const { pick, candidates } = simpleVoiceChoice(matches);
  if (pick) {
    const places = dedupePlaces([pick, ...matches.filter(place => place !== pick)]).slice(0, 6);
    simpleVoiceOffer(places, !categoryKey, false);
  } else if (candidates.length) {
    simpleVoiceOffer(candidates, false, false);
  } else if (stops.length) {
    simpleVoiceOffer(stops, false, true);
  } else {
    simpleVoiceRetry("行き先が見つからなかったよ。バス停の名前や、施設の名前を言ってね。");
  }
}

// 行き先が決まった後の流れ：出発地（現在地の最寄り→いつもの
// バス停）を決め、行き方を組み立てて大きな表示と読み上げを出す。
// boardStopName があり、今の時刻表にもそのバス停があれば、現在地
// を取らずにそこを出発地にする（行きたい場所ボタンで、家族が
// 乗るバス停を決めてある場合）。バス停が見つからなければ従来の
// 自動決定に倒す。
async function simpleVoiceShowPlace(place, request, boardStopName = null, goingHome = false) {
  const placeLabel = placeLabelOf(place);
  const fromDuty = simpleView === "duty";
  simpleView = "voice";
  simpleVoicePhase = "searching";
  simpleVoiceResult = goingHome ? { goingHome } : null;
  simpleVoiceMessage = "バスを探しよるよ…";
  simpleVoiceCandidates = [];
  renderSimpleViews();
  if (fromDuty) $("simple-voice").scrollIntoView({ block: "start" });
  let originName = (boardStopName && stopsByName?.has(boardStopName)) ? boardStopName : null;
  if (!originName) {
    const position = await currentPosition();
    if (request !== simpleVoiceRequest || !simpleMode) return;
    // 自宅の近くにいる時は「自宅へのバス」は出さない（2026-12-16 本人
    // 指示「自宅にいるときの自宅帰る、これはいらんよね」）。
    if (goingHome && position && place.lat != null && place.lon != null
      && distanceMeters(position.lat, position.lon,
        { lat: Number(place.lat), lon: Number(place.lon) }) <= 300) {
      simpleVoicePhase = "message";
      simpleVoiceResult = { goingHome };
      simpleVoiceMessage = "もう自宅に着いています";
      renderSimpleViews();
      speakSimpleText(simpleVoiceMessage);
      return;
    }
    originName = goingHome
      ? position && nearestStopNameWide(position.lat, position.lon)
      : simpleVoiceOriginName(position);
  }
  if (!originName) {
    simpleVoicePhase = "message";
    simpleVoiceResult = { pendingPlace: place, goingHome };
    simpleVoiceMessage = "出発するバス停が決まらなかったよ。乗るバス停を選んでね。";
    renderSimpleViews();
    speakSimpleText(simpleVoiceMessage);
    return;
  }
  const destinationIds = simpleVoiceDestinationIds(place);
  const pending = ensureStopDepartures(stopsByName.get(originName) ?? []);
  const loaded = pending ? await pending : true;
  if (request !== simpleVoiceRequest || !simpleMode) return;
  if (!loaded) {
    simpleVoicePhase = "message";
    simpleVoiceMessage = "発車時刻のデータを読み込めませんでした。ページを再読み込みしてください。";
    renderSimpleViews();
    speakSimpleText(simpleVoiceMessage);
    return;
  }
  const now = Date.now() / 1000;
  const directs = directOptions(originName, destinationIds, now).slice(0, 3);
  const transfers = directs.length
    ? []
    : (await transferOptions(originName, destinationIds, now)).slice(0, 1);
  if (request !== simpleVoiceRequest || !simpleMode) return;
  // 帰りの出発点になる、行き先側のバス停。実際に降りるバス停が
  // 分かればそれを、便が1本も無ければ行き先の最寄りのバス停を使う。
  const destStopName = directs[0]?.arrStopName ?? transfers[0]?.arrStopName
    ?? nearestStopNameWide(Number(place.lat), Number(place.lon));
  simpleVoiceResult = { place, placeLabel, originName, directs, transfers, direction: "out", destStopName, goingHome };
  simpleVoicePhase = "result";
  simpleVoiceMessage = "";
  renderSimpleViews();
  speakSimpleText(buildSimpleVoiceSpeech(placeLabel, originName, directs, transfers));
}

// バス停名から、その周辺を降車側として扱うためのバス停ID群を作る。
// 帰りの行き先（行きで乗ったバス停）の解決に使う。到着側の組み立て
// （simpleVoiceDestinationIds）と同じ顔ぶれにし、座標が取れない時は
// そのバス停そのものだけに倒す。
function simpleVoiceStopDestinationIds(stopName) {
  const ids = stopsByName.get(stopName) ?? [];
  const stop = data.stops.find(entry => entry.id === ids[0]);
  if (stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon)) {
    return simpleVoiceDestinationIds({ lat: stop.lat, lon: stop.lon });
  }
  return new Set(ids);
}

// 帰りの結果の読み上げ文。行きの文（buildSimpleVoiceSpeech）と同じ
// 言い方（熊本弁）に揃える。
function buildSimpleReturnSpeech(originName, directs, transfers) {
  const now = Date.now() / 1000;
  if (directs.length) {
    const bus = directs[0];
    return `帰りのバスは、${originName}から、${speechTimeText(bus.dep)}発、${data.heads[bus.head]}行きばい。${speechCountdownText(bus.dep, now)}。`;
  }
  if (transfers.length) {
    const transfer = transfers[0];
    return `帰りは乗り換えがあるよ。${originName}から、${speechTimeText(transfer.dep1)}発、${data.heads[transfer.head1]}行きに乗って、${transfer.transferName}で乗り換えると、${speechTimeText(transfer.destArrival)}に着くよ。`;
  }
  return "帰りのバスは、今日はもうなかよ。";
}

// 「帰る」を押した時の流れ：行きで降りるバス停（行き先側）から、
// 行きで乗ったバス停へ戻る旅程を組み立て、同じ大きな表示で出す。
// 行きの結果は outbound に控えておき、「行きを見る」でそのまま
// 戻れるようにする。次のバスが無ければ、帰りの文言でその旨を出す。
async function simpleVoiceShowReturn(request, selectedStop) {
  const out = simpleVoiceResult;
  if (!out || out.direction !== "out" || !out.destStopName) return;
  const names = [...new Set([...out.directs, ...out.transfers].map(bus => bus.arrStopName).filter(Boolean))];
  if (!selectedStop && names.length > 1) {
    simpleVoicePhase = "alighting";
    simpleVoiceMessage = "行きに降りたバス停を選んでね。";
    simpleVoiceCandidates = names;
    renderSimpleViews();
    speakSimpleText(simpleVoiceMessage);
    return;
  }
  const returnOriginName = selectedStop || out.destStopName;
  simpleVoicePhase = "searching";
  simpleVoiceMessage = "帰りのバスを探しよるよ…";
  renderSimpleViews();
  const pending = ensureStopDepartures(stopsByName.get(returnOriginName) ?? []);
  const loaded = pending ? await pending : true;
  if (request !== simpleVoiceRequest || !simpleMode) return;
  function showLoadError() {
    simpleVoicePhase = "message";
    simpleVoiceMessage = "発車時刻のデータを読み込めませんでした。ページを再読み込みしてください。";
    renderSimpleViews();
    speakSimpleText(simpleVoiceMessage);
  }
  if (!loaded) return showLoadError();
  const destinationIds = simpleVoiceStopDestinationIds(out.originName);
  const now = Date.now() / 1000;
  const directs = directOptions(returnOriginName, destinationIds, now).slice(0, 3);
  const transfers = directs.length
    ? []
    : (await transferOptions(returnOriginName, destinationIds, now)).slice(0, 1);
  if (request !== simpleVoiceRequest || !simpleMode) return;
  if (fullLoadFailed) return showLoadError();
  simpleVoiceResult = {
    placeLabel: out.originName, originName: returnOriginName, directs, transfers,
    direction: "back", destStopName: out.originName, outbound: out,
  };
  simpleVoicePhase = "result";
  simpleVoiceMessage = "";
  renderSimpleViews();
  speakSimpleText(buildSimpleReturnSpeech(returnOriginName, directs, transfers));
}

// 帰りの表示から行きへ戻る。行きの結果は組み立て直さず、控えて
// おいたものをそのまま出す（その場で組み直すと時刻が変わって
// 見えることがあり、迷わせるため）。
function simpleVoiceShowOutbound() {
  const back = simpleVoiceResult;
  if (!back || back.direction !== "back" || !back.outbound) return;
  simpleVoiceResult = back.outbound;
  simpleVoicePhase = "result";
  simpleVoiceMessage = "";
  renderSimpleViews();
  $("simple-voice").scrollIntoView({ block: "start" });
}

// 結果画面の下に置く大きな行き帰りボタン。行きの表示では「帰る」、
// 帰りの表示では「行きを見る」を同じ場所に出す。行きの便が1本も
// 無い時は、降りるバス停を前提にした帰りは出さない。
function paintSimpleVoiceActions(actionsBox, result) {
  if (!actionsBox) return;
  actionsBox.replaceChildren();
  if (result.direction === "back") {
    const btn = element("button", "行きを見る", "simple-return-btn");
    btn.type = "button";
    btn.addEventListener("click", () => {
      stopSpeech();
      simpleVoiceShowOutbound();
    });
    actionsBox.append(btn);
    return;
  }
  if (result.goingHome || !result.destStopName || (!result.directs.length && !result.transfers.length)) return;
  const btn = element("button", "帰る", "simple-return-btn");
  btn.type = "button";
  btn.addEventListener("click", () => {
    stopSpeech();
    void simpleVoiceShowReturn(++simpleVoiceRequest);
    $("simple-voice").scrollIntoView({ block: "start" });
  });
  actionsBox.append(btn);
}

// かんたん音声の画面：状態（simpleVoicePhase）に応じて、探し中・
// 候補ボタン・結果の大きなバス表示・理由の案内を出す。
function renderSimpleVoice() {
  const title = $("simple-voice-title");
  const message = $("simple-voice-message");
  const candidatesBox = $("simple-voice-candidates");
  const busesBox = $("simple-voice-buses");
  const actionsBox = $("simple-voice-actions");
  if (!title || !message || !candidatesBox || !busesBox) return;
  // 時刻の更新で入力中の文字やキーボードを消さない。
  if ((simpleVoicePhase === "boarding" || simpleVoicePhase === "situation") && candidatesBox.querySelector("input")) return;
  candidatesBox.replaceChildren();
  busesBox.replaceChildren();
  if (actionsBox) actionsBox.replaceChildren();
  if (simpleVoicePhase === "alighting") return renderAlightingChoices();
  if (simpleVoicePhase === "situation") {
    title.textContent = "バスの遅れ";
    message.textContent = simpleVoiceMessage;
    message.hidden = false;
    const choose = name => {
      simpleOpenStop(name);
      if (simpleView === "departures") void simpleVoiceSituation(false);
    };
    for (const name of usualNamesAll().slice(0, 5)) {
      const button = element("button", name, "simple-stop-btn");
      button.type = "button";
      button.addEventListener("click", () => choose(name));
      candidatesBox.append(button);
    }
    return stopInput(choose);
  }
  if (simpleVoiceResult?.pendingPlace) return renderBoardingChoice();
  if (simpleVoicePhase === "candidates" || simpleVoicePhase === "confirm") return renderPlaceChoices();
  if (simpleVoicePhase === "result" && simpleVoiceResult) return renderBusResults();
  title.textContent = simpleVoiceResult?.goingHome ? "自宅へのバス" : "行き方を探す";
  message.textContent = simpleVoiceMessage;
  message.hidden = !simpleVoiceMessage;

  function renderAlightingChoices() {
    title.textContent = "帰りのバス";
    message.textContent = simpleVoiceMessage;
    message.hidden = false;
    for (const name of simpleVoiceCandidates) {
      const btn = element("button", name, "simple-stop-btn");
      btn.type = "button";
      btn.addEventListener("click", () => {
        stopSpeech();
        void simpleVoiceShowReturn(++simpleVoiceRequest, name);
      });
      candidatesBox.append(btn);
    }
  }

  function renderBoardingChoice() {
    const { pendingPlace, goingHome } = simpleVoiceResult;
    title.textContent = placeLabelOf(pendingPlace) + "へのバス";
    message.hidden = false;
    if (simpleVoicePhase !== "boarding") {
      message.textContent = simpleVoiceMessage;
      const choose = element("button", "乗るバス停を選ぶ", "simple-stop-btn");
      choose.type = "button";
      choose.addEventListener("click", () => {
        stopSpeech();
        simpleVoicePhase = "boarding";
        renderSimpleVoice();
      });
      candidatesBox.append(choose);
      return;
    }
    message.textContent = "乗るバス停の名前を入れてね。ひらがなでも探せるよ。";
    stopInput(name => void simpleVoiceShowPlace(pendingPlace, ++simpleVoiceRequest, name, goingHome));
  }

  function stopInput(choose) {
    const input = element("input");
    input.type = "search";
    input.placeholder = "乗るバス停";
    input.setAttribute("aria-label", "乗るバス停");
    const results = element("div");
    input.addEventListener("input", () => {
      renderSimpleStopChoices(results, input.value, choose);
    });
    candidatesBox.append(input, results);
    input.focus();
  }

  function renderPlaceChoices() {
    title.textContent = simpleVoiceIsStop ? "バス停" : "行きたい場所";
    message.textContent = simpleVoiceMessage;
    message.hidden = false;
    for (const yes of [true, false]) {
      const btn = element("button", yes ? "はい" : "ちがう", "simple-stop-btn");
      btn.type = "button";
      btn.addEventListener("click", () => simpleVoiceAnswer(yes));
      candidatesBox.append(btn);
    }
  }

  function renderBusResults() {
    const { placeLabel, originName, directs, transfers } = simpleVoiceResult;
    const returning = simpleVoiceResult.direction === "back";
    title.textContent = returning ? "帰りのバス" : `${placeLabel}へのバス`;
    message.textContent = `${originName}から乗るよ`;
    message.hidden = false;
    const now = Date.now() / 1000;
    if (!directs.length && !transfers.length) {
      busesBox.append(element("p",
        returning ? "帰りのバスは、今日はもうなかよ。" : "今日の残りのバスはなかよ。",
        "simple-none"));
    }
    // 便ごとに最後の降り場を特定する。自宅の座標は経路検索に渡さない。
    const result = simpleVoiceResult;
    // 共有リンクの座標を直接使わず、同梱施設の名前と座標が一致した時だけ
    // 施設側の座標を使う。照合は各便で共用し、バスの表示は待たせない。
    let destinationPromise;
    async function findPublicDestination(place) {
      try {
        const poiData = await loadPoiData();
        for (const entries of Object.values(poiData)) {
          if (!Array.isArray(entries)) continue;
          const match = entries.find(([name, lat, lon]) =>
            name === place.name && lat === place.lat && lon === place.lon);
          if (match) return walkDiagramPoint(match[1], match[2]);
        }
      } catch { /* 施設を確認できなければ図は出さない */ }
      return null;
    }
    async function addDiagram(card, kind, item) {
      const place = result.place;
      if (returning || result.goingHome || !place || place.mapPick || place.lon == null) return;
      if (!destinationPromise) destinationPromise = findPublicDestination(place);
      const to = await destinationPromise;
      if (!to || simpleVoiceResult !== result) return;
      const rideSteps = itineraryGuideSteps(kind, item, null, now).filter(step => step.leg);
      const leg = rideSteps[rideSteps.length - 1]?.leg;
      if (!leg) return;
      const fromName = item.arrStopName;
      const from = walkDiagramAlightPoint(fromName, { leg, bus: itineraryLegBus(leg) });
      if (!from || (from[0] === to[0] && from[1] === to[1])) return;
      const button = element("button", "降りたあとの歩き方を見る", "walk-diagram-open");
      button.type = "button";
      addLazyWalkDiagramButton({ simpleResult: result }, card, button,
        { fromName, toName: placeLabel, toDescription: "到着です", from, to });
    }
    function createBusCard(departure, headIndex) {
      const card = element("div", undefined, "simple-bus");
      card.append(
        element("span", dayPrefixOf(departure, now) + timeText(departure), "simple-bus-time"),
        element("span", countdownText(departure, now), "simple-bus-cd"),
        element("span", `${data.heads[headIndex]}行き`, "simple-bus-dest"),
      );
      return card;
    }

    for (const bus of directs) {
      const card = createBusCard(bus.dep, bus.head);
      card.append(
        element("span", `${bus.arrStopName}に ${timeText(bus.arr)} 着`, "simple-bus-pos"),
      );
      void addDiagram(card, "direct", bus);
      busesBox.append(card);
    }
    for (const transfer of transfers) {
      const card = createBusCard(transfer.dep1, transfer.head1);
      card.append(
        element("span", `${transfer.transferName}で乗り換え`, "simple-bus-pos"),
        element("span", `${data.heads[transfer.head2]}行き ${timeText(transfer.dep2)}発`, "simple-bus-pos"),
        element("span", `${transfer.arrStopName}に ${timeText(transfer.destArrival)} 着`, "simple-bus-pos"),
      );
      void addDiagram(card, "transfer", transfer);
      // 実質の余裕（待ち − のりば間の徒歩）が3分以下なら、大きな
      // 文字で注意も出す（通常モードの「乗り換え注意」と同じ物差し）。
      const caution = transferCautionText(transfer.wait, transfer.transferWalkMinutes);
      if (caution) card.append(element("span", caution, "simple-bus-caution"));
      busesBox.append(card);
    }
    paintSimpleVoiceActions(actionsBox, simpleVoiceResult);
  }
}

// ホームと各結果画面で認識の開始・停止、許可の案内を共用する。
const SimpleStopVoiceRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SimpleStopVoiceRecognition && $("simple-stop-voice-button") && $("simple-stop-voice-status")) {
  bindSimpleMic("home", $("simple-stop-voice-button"), $("simple-stop-voice-status"));
  for (const view of ["departures", "details", "voice"]) {
    const panel = $("simple-delay-panel-" + view);
    panel.hidden = view === "voice";
    bindSimpleMic(view, panel.querySelector("button"), $("simple-delay-" + view));
  }
}

function bindSimpleMic(view, stopVoiceButton, stopVoiceStatus) {
  stopVoiceStatus.micEnabled = true;
  stopVoiceButton.hidden = false;
  $("simple-voice-privacy").hidden = false;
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
    if (view !== "home") {
      stopVoiceStatus.textContent = "聞き取れなかったよ。もう一度、ボタンを押して話してね。";
      stopVoiceStatus.hidden = false;
      speakSimpleText(stopVoiceStatus.textContent);
      return;
    }
    simpleVoiceRetry("聞き取れなかったよ。もう一度、ボタンを押して話してね。");
  };
  stopVoiceButton.addEventListener("click", () => {
    if (stopVoiceRecognition) {
      // 録音中にもう一度押したら止める。end が返らない端末でも
      // 表示が戻るよう、止める操作はこちらでも行う。
      const active = stopVoiceRecognition;
      stopVoiceReset();
      stopSpeech();
      stopVoiceStatus.hidden = true;
      try { active.stop(); } catch { /* 読み上げ中はまだ開始していない */ }
      return;
    }
    stopSpeech();
    const request = ++simpleVoiceRequest;
    const context = stopVoiceStatus.voiceContext;
    const current = () => simpleMode && simpleView === view && request === simpleVoiceRequest &&
      stopVoiceStatus.voiceContext === context;
    stopVoiceStatus.textContent = view !== "home" ? "バスのことを聞いてね。" : simpleVoiceFailures === 0 ? "どちらへ行きたいですか？"
      : simpleVoiceFailures === 1 ? "行きたい場所の名前は何ですか？" : "近くに何がありますか？";
    stopVoiceStatus.hidden = false;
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
      if (!current()) return endStopVoice(recognition);
      const text = event.results[0]?.[0]?.transcript?.trim();
      if (!text) {
        stopVoiceFail();
      } else if (!data) {
        stopVoiceStatus.textContent = "時刻表を読み込み中だよ。少し待ってから、もう一度試してね。";
        stopVoiceStatus.hidden = false;
      } else {
        // 聞き取った語は検索欄にも残し、候補ボタンや文字での
        // 直しがそのまま続けられるようにする。解決はバス停→
        // 場所の順（startSimpleVoiceUnified）に任せる。
        stopVoiceStatus.hidden = true;
        $("simple-query").value = text;
        $("simple-results").replaceChildren();
        void startSimpleVoiceUnified(text);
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
      if (!current() || event.error === "aborted") return;
      // 許可が無い時は、言い方を変えても解決しない。「聞き取れ
      // なかった」とは言わず、許可へ案内する。
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        stopVoiceStatus.textContent = "マイクの許可がいるよ。端末の設定でマイクを許可してね。";
        stopVoiceStatus.hidden = false;
        speakSimpleText("マイクの許可がいるよ。端末の設定でマイクを許可してね。");
        return;
      }
      stopVoiceFail();
    });
    recognition.addEventListener("end", () => endStopVoice(recognition));
    // 自分の質問を拾わないよう、読み終えてから聞き取る。
    // 読み上げの終了通知が来ない端末でも、待ち続けない。
    stopVoiceButton.setAttribute("aria-pressed", "true");
    let started = false;
    const listen = () => {
      if (started || stopVoiceRecognition !== recognition) return;
      started = true;
      clearTimeout(timer);
      if (!current()) return endStopVoice(recognition);
      stopVoiceButton.classList.add("listening");
      try {
        recognition.start();
      } catch {
        stopVoiceReset();
        stopVoiceFail();
        return;
      }
      stopVoiceGuard = voiceStopGuard(recognition, () => endStopVoice(recognition));
    };
    const timer = setTimeout(() => {
      if (stopVoiceRecognition !== recognition) return;
      stopSpeech();
      listen();
    }, 5000);
    speakSimpleText(stopVoiceStatus.textContent, listen);
  });
}

// 「自宅に帰る」からは保存した予定がなくても開ける。
// 予定の有無だけでは終バスを判断できないので、バス停の検索へ案内する。
function renderSimpleReturnDetail() {
  const box = $("simple-return-detail");
  if (!box) return;
  box.replaceChildren();
  const plan = loadReturnKeepPlan();
  if (!plan) {
    const search = button("乗るバス停を探す", () => {
      simpleView = "home";
      renderSimpleViews();
      $("simple-query").focus();
    });
    search.classList.add("simple-return-btn");
    box.append(element("p", "帰りの予定が見つからんよ。乗るバス停から探してみてね。", "simple-none"), search);
    return;
  }
  const now = Date.now() / 1000;
  const band = element("div", undefined, "simple-return-band");
  band.append(
    element("span", "バスまで", "simple-return-band-small"),
    element("span", countdownText(plan.dep, now), "simple-return-band-big"));
  box.append(band);
  const card = element("div", undefined, "simple-return-timeline");
  const boardRow = element("div", undefined, "simple-return-row");
  boardRow.append(
    element("span", timeText(plan.dep), "simple-return-row-time"),
    element("span", plan.fromName, "simple-return-row-stop"),
    element("span", "のります", "simple-return-row-act"));
  card.append(boardRow);
  const item = plan.item ?? {};
  if (plan.kind === "transfer") {
    card.append(element("p",
      `${item.transferName ?? ""}で乗り換え（${timeText(item.dep2)}発）`, "simple-return-bus"));
  } else if (plan.kind === "walk") {
    card.append(element("p", `${item.transferName ?? ""}で降りて歩きます`, "simple-return-bus"));
  } else {
    card.append(element("p", `${plan.toName}行き ・ 乗り換えなし`, "simple-return-bus"));
  }
  const arrRow = element("div", undefined, "simple-return-row");
  arrRow.append(
    element("span", timeText(plan.arr), "simple-return-row-time"),
    element("span", plan.toName, "simple-return-row-stop"),
    element("span", "つきます", "simple-return-row-act"));
  card.append(arrRow);
  box.append(card);
  const clear = button("この予定を消す", () => {
    clearReturnKeepPlan();
    simpleView = "home";
    renderSimpleViews();
    window.scrollTo({ top: 0 });
  });
  clear.classList.add("simple-return-clearbtn");
  box.append(clear);
}

// かんたんホームの当番医ボタンの表示と文言。対象日（/api/duty が
// 返した date）が今日なら「今日あいてる病院」、明日なら「明日
// あいてる病院」。それ以外の日は出さない（かんたんモードは物を
// 増やさない）。当日分は全施設の受付が終わったら隠す。
async function paintSimpleDutyButton() {
  const dutyBox = $("simple-duty");
  if (!dutyBox) return;
  const duty = await loadDutyData().catch(() => null);
  if (!dutyInShowWindow(duty?.date) || dutyReceptionEnded(duty)) {
    dutyBox.hidden = true;
    return;
  }
  $("simple-duty-open").textContent =
    dutyDateRelation(duty.date) === "today" ? "今日あいてる病院" : "明日あいてる病院";
  dutyBox.hidden = false;
}

// かんたんモードの当番医一覧。大きなボタンの一覧だけを出し、座標が
// ある施設は声の行き方と同じ大きな行き方表示へつなぐ。取得に失敗
// したら、その旨を大きな文字で伝える（他の機能には影響しない）。
let simpleDutyRequest = 0;

async function renderSimpleDuty() {
  const message = $("simple-duty-message");
  const list = $("simple-duty-list");
  if (!message || !list) return;
  const request = ++simpleDutyRequest;
  message.textContent = "探しよるよ…";
  list.replaceChildren();
  let items;
  try {
    items = await dutyItems();
  } catch {
    if (request !== simpleDutyRequest || !simpleMode) return;
    message.textContent = "当番医の情報が取れなかったよ。";
    speakSimpleText(message.textContent);
    return;
  }
  if (request !== simpleDutyRequest || !simpleMode) return;
  // 対象日が明日なら、題と文言も明日に合わせる。
  const duty = await loadDutyData().catch(() => null);
  if (request !== simpleDutyRequest || !simpleMode) return;
  // 出すのは対象日が今日か明日の時だけ（通常モードのブロックと
  // 同じゲート）。それより先の当番日はまだ出さない。
  if (!dutyInShowWindow(duty?.date)) {
    message.textContent = "今日と明日の当番医は見つからなかったよ。";
    speakSimpleText(message.textContent);
    return;
  }
  const tomorrow = dutyDateRelation(duty?.date) === "tomorrow";
  const title = $("simple-duty-title");
  if (title) title.textContent = tomorrow ? "明日あいてる病院" : "今日あいてる病院";
  if (!items.length) {
    message.textContent = tomorrow
      ? "明日の当番医は見つからなかったよ。"
      : "今日の当番医は見つからなかったよ。";
    speakSimpleText(message.textContent);
    return;
  }
  message.textContent = "行きたい病院を押してね。";
  for (const { entry, place, distance } of items) {
    list.append(dutyEntryNode(entry, place, distance, true));
  }
}

$("simple-duty-open").addEventListener("click", () => {
  simpleView = "duty";
  renderSimpleViews();
  $("simple-duty-view").scrollIntoView({ block: "start" });
});
$("simple-duty-back").addEventListener("click", () => {
  simpleDutyRequest++;
  simpleView = "home";
  renderSimpleViews();
  window.scrollTo({ top: 0 });
});
$("simple-return-back")?.addEventListener("click", () => {
  simpleView = "home";
  renderSimpleViews();
  window.scrollTo({ top: 0 });
});
$("mode-simple").addEventListener("click", () => {
  if (!simpleMode) applySimpleMode(true);
});
$("mode-normal").addEventListener("click", () => {
  if (simpleMode) applySimpleMode(false);
});
$("settings-simple").addEventListener("click", () => {
  showHomeView();
  applySimpleMode(true);
});
$("simple-normal").addEventListener("click", () => applySimpleMode(false));
$("simple-home-edit").addEventListener("click", () => openHomePlaceModal());
$("simple-home-stop-edit").addEventListener("click", () => openHomePlaceModal("simple-home-stop"));

$("simple-dep-back").addEventListener("click", () => {
  eventTripGuard.invalidate();
  showBusGuard.invalidate();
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
  simpleVoiceFailures = 0;
  stopSpeech();
  simpleView = "home";
  renderSimpleViews();
  window.scrollTo({ top: 0 });
});
// 家族が用意する画面：家族が自分のスマホ（通常モード）で行き先を
// 最大3つまで選び、ボタンの名前を付けて、QRか番号で渡す。
// QRの中身はリンクと同じ URL で、本人の端末では開くだけで
// ボタンが入る（core.js の importDestsFromHash）。家族側の操作は
// このモーダルで完結させ、本人のかんたん画面には持ち込まない
// （設計書の軸D）。
let familyPicked = []; // { name, lat, lon, label?, boardName?, boardLat?, boardLon? }
let familyResults = [];
// 候補の折りたたみを開いたかどうか。新しい検索では閉じた状態に戻す。
let familyResultsOpen = false;
// 家族画面の候補の初期表示は、行き先検索（route.js の候補）と
// 同じく最初の5件まで。残りは「ほかの候補を見る」に畳む。
const familyResultLimit = 5;
let familyQrUrl = "";
// QR と番号には同じ内容を使い、編集したら両方を作り直す。
let familySentDests = null;
// 発行済みの番号の期限（Date.now() のミリ秒）と、期限切れで画面を
// 戻すタイマー。番号が有効な間は「番号で渡す」ボタンを隠す（押す
// たびに新しい番号が作られ、サーバーに無駄な預かりが増えるため。
// 本人の実機指摘 2026-12-08）。画面側はサーバーが返した期限を使う。
let familyCodeExpiresAt = 0;
let familyCodeTimer = null;
// 乗るバス停の検索結果と、どの行き先の欄で探したか。欄の描き直し
// （renderFamilyNames）で結果を戻すために控えておく。
let familyBoardResults = [];
let familyBoardIndex = -1;
// 近くのバス停で現在地が取れなかった時の案内（結果欄に出す）。
let familyBoardNote = "";
// 「選ぶ」で検索欄を開いた行き先の番号。-1 ならすべて閉じている。
let familyBoardEditIndex = -1;

// 家族画面の非同期処理の世代管理（共通部品 core.js の
// makeGenerationGuard。約束ごとは ARCHITECTURE.md の「描画の
// 所有権と世代管理」）。待ちを跨いだ古い完了が、新しい画面や入力を
// 上書きしないために使う（監査第9弾・中1／中6）。
// - familyFormGuard：渡す準備（URL作成）と番号の発行。閉じる・
//   開き直す（resetFamilyForm）、「もどる」、作り直しで無効になる。
// - familySearchGuard：行き先検索。連続検索の遅れた結果を捨てる。
// - familyBoardNearbyGuard：「近くのバス停」の検索で、
//   名前検索や欄の作り直しを跨いだ古い結果を捨てる。
const familyFormGuard = makeGenerationGuard();
const familySearchGuard = makeGenerationGuard();
const familyBoardNearbyGuard = makeGenerationGuard();

// 同じ場所かどうか（同名で座標が100m以内）。候補の重複除去
// （dedupePlaces）と同じ物差し。
function familySamePlace(a, b) {
  return a.name === b.name &&
    distanceMeters(Number(a.lat), Number(a.lon), { lat: Number(b.lat), lon: Number(b.lon) }) < 100;
}

function familyPickedIndex(place) {
  return familyPicked.findIndex(dest => familySamePlace(dest, place));
}

// 取り消し・除外は、赤文字のテキストではなく✕のアイコンボタン
// （44px、☆と同じ .icon-btn の流儀）に統一する（本人の指示
// 2026-12-08）。意味は aria-label で持たせる。再入力できる操作
// なので、確認は挟まない。
const familyRemoveIconSvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14"/><path d="M19 5L5 19"/></svg>';
function familyRemoveButton(label, onClick) {
  const btn = element("button", "", "icon-btn family-remove-icon");
  btn.type = "button";
  btn.innerHTML = familyRemoveIconSvg;
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", onClick);
  return btn;
}

async function familySearchPlaces(query) {
  // 連続して探した時は、遅れて戻った前の検索を捨てる（新しい検索の
  // 候補を古い結果で上書きしない。監査第9弾・中6）。
  const gen = familySearchGuard.next();
  const status = $("family-status");
  status.textContent = "探しています…";
  status.hidden = false;
  let results = [];
  try {
    // 同梱候補の検索は声の流れと同じ締切で待つ（無言で止まらない）。
    results = await withLocalDeadline(searchLocalPlaces(query)) ?? [];
  } catch {
    results = [];
  }
  if (!familySearchGuard.isCurrent(gen)) return;
  // 業種の言葉（「病院」「スーパー」など）は、通常の行き先検索と
  // 同じ対応表でカテゴリ一覧を近い順に足す（設計書A1。声の流れと
  // 同じ合成）。店名の完全一致があれば先に置く。中心（現在地や
  // 開いているバス停）が取れず一覧が作れない時は、熊本の中心
  // （緯度32.8039・経度130.7079）から近い順で代用する。家族は
  // 名前を見て選ぶため、並びの中心が多少ずれても困らない。
  const categoryKey = poiCategoryKeyForQuery(query);
  if (categoryKey) {
    let categoryResults =
      await withLocalDeadline(categoryWordCandidates(categoryKey)) ?? [];
    if (!familySearchGuard.isCurrent(gen)) return;
    if (!categoryResults.length) {
      try {
        categoryResults = await poiCategoryResults(categoryKey, { lat: 32.8039, lon: 130.7079 });
      } catch {
        categoryResults = [];
      }
      if (!familySearchGuard.isCurrent(gen)) return;
    }
    if (categoryResults.length) {
      const exact = results.filter(place => (place.matchTier ?? 2) === 0);
      results = mergeCategoryWordResults(exact, categoryResults);
    }
  }
  familyResults = dedupePlaces(results).slice(0, 8);
  familyResultsOpen = false;
  if (familyResults.length) {
    status.hidden = true;
  } else {
    status.textContent = "見つかりませんでした。名前を変えて、もう一度探してください。";
  }
  renderFamilyResults();
}

function renderFamilyResults() {
  const box = $("family-results");
  box.replaceChildren();
  familyResults.forEach((place, index) => {
    const name = place.name || placeLabelOf(place);
    const row = element("button", undefined, "family-result");
    row.type = "button";
    // 6件目以降は畳む（行き先検索の候補と同じ形）。開いた状態は
    // familyResultsOpen で持ち、描き直しでも保つ。
    if (index >= familyResultLimit && !familyResultsOpen) {
      row.classList.add("family-folded");
    }
    const texts = element("span", undefined, "family-result-texts");
    texts.append(element("span", name, "family-result-name"));
    const nearest = data ? nearestStopNameWide(Number(place.lat), Number(place.lon)) : null;
    if (nearest) texts.append(element("span", `最寄り：${nearest}`, "family-result-sub"));
    row.append(texts);
    const picked = familyPickedIndex({ name, lat: place.lat, lon: place.lon }) >= 0;
    row.disabled = picked;
    if (picked) {
      row.classList.add("family-add-picked");
      row.append(element("span", "追加済み"));
    }
    row.addEventListener("click", () => {
      const lat = Number(place.lat);
      const lon = Number(place.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      if (familyPickedIndex({ name, lat, lon }) >= 0) return;
      if (familyPicked.length >= SIMPLE_DESTS_MAX) {
        const status = $("family-status");
        status.textContent = "ボタンは3つまでです。先にどれかを外してください。";
        status.hidden = false;
        return;
      }
      familyPicked.push({ name, lat, lon });
      familySearchGuard.invalidate();
      familyResults = [];
      $("family-query").value = "";
      $("family-status").hidden = true;
      $("family-search").hidden = true;
      renderFamilyResults();
      renderFamilyPicked();
    });
    box.append(row);
  });
  // 候補が多い時は、残りを「ほかの候補を見る」に畳む（行き先検索
  // の候補と同じ文言と開閉の流儀）。
  if (familyResults.length > familyResultLimit) {
    const foldedCount = familyResults.length - familyResultLimit;
    const moreLabel = `ほかの候補を見る（あと${foldedCount}件） ▽`;
    const more = element("button", familyResultsOpen ? "候補を畳む △" : moreLabel, "family-more");
    more.type = "button";
    more.setAttribute("aria-expanded", String(familyResultsOpen));
    more.addEventListener("click", () => {
      familyResultsOpen = !familyResultsOpen;
      renderFamilyResults();
    });
    box.append(more);
  }
}

function renderFamilyPicked() {
  const box = $("family-picked");
  box.replaceChildren();
  familyPicked.forEach((dest, index) => {
    const row = element("div", undefined, "family-picked-row");
    row.append(
      element("span", String(index + 1), "family-picked-num"),
      element("span", dest.name, "family-picked-name"),
    );
    const remove = familyRemoveButton(`${dest.name}を外す`, () => {
      familyPicked.splice(index, 1);
      renderFamilyResults();
      renderFamilyPicked();
    });
    row.append(remove);
    box.append(row);
  });
  if (!familyPicked.length) $("family-search").hidden = false;
  const remaining = SIMPLE_DESTS_MAX - familyPicked.length;
  const more = $("family-more-dests");
  more.hidden = !$("family-search").hidden || !remaining;
  more.textContent = `＋ ほかの行き先を入れる（あと${remaining}つまで）`;
  // 「つぎへ」は行き先が1件以上ある時だけ押せる（本人の決定
  $("family-to-names").disabled = !familyPicked.length;
}

// 乗るバス停の検索欄。見た目は
// 通常の「行き先から探す」と同じ丸いバー（虫眼鏡＋入力＋バー内の
// 「検索」ボタン）に揃え、「近くのバス停」は通常フォームの補助
// ピル（地図から選ぶ）と同じ形でバーの下に置く（本人の指摘
// 2026-12-08：形も文言もバラバラだったバス停探しを通常側に統一）。
const familySearchIconSvg = '<svg class="bar-icon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>';
// ピンのパスは通常フォーム「地図から選ぶ」（index.html）と完全一致
// させること。第2円弧の終端を「0 1 12 6.5」と誤記すると穴が巨大な
// 円弧になり、ピンが潰れて見える（2026-12-08 本人の実機指摘）。
const familyNearPinSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="var(--accent)" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg>';
function familyStopSearchForm({ placeholder, ariaLabel, onSearch, onNearby, beforeNearby, guard }) {
  const wrap = element("div", undefined, "family-board-form");
  const bar = element("div", undefined, "bar");
  bar.innerHTML = familySearchIconSvg;
  const input = document.createElement("input");
  input.type = "search";
  input.className = "family-board-input";
  input.placeholder = placeholder;
  input.setAttribute("aria-label", ariaLabel);
  const searchBtn = element("button", "検索", "bar-go");
  searchBtn.type = "button";
  const runSearch = () => {
    const query = input.value.trim();
    if (!query) return;
    // 名前検索を始めたら、待ち中の「近くのバス停」の結果は捨てる。
    guard?.next();
    onSearch(query);
  };
  searchBtn.addEventListener("click", runSearch);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      runSearch();
    }
  });
  bar.append(input, searchBtn);
  wrap.append(bar);
  // 名前を打たなくても、現在地から近いバス停を一覧から選べる補助。
  const nearBtn = element("button", "", "family-board-near-btn");
  nearBtn.type = "button";
  nearBtn.innerHTML = familyNearPinSvg;
  const nearLabel = element("span", "近くのバス停");
  const nearNote = element("small", "現在地から近い順");
  nearBtn.append(nearLabel, nearNote);
  nearBtn.addEventListener("click", async () => {
    if (beforeNearby) beforeNearby();
    // 位置情報の待ちの間に名前検索・「もどる」・欄の作り直しが
    // 挟まったら、戻ってきた候補は捨てる（監査第9弾・中6）。
    const gen = guard ? guard.next() : 0;
    nearBtn.disabled = true;
    nearLabel.textContent = "探しています…";
    const stops = await familyLocateNearbyStops();
    nearBtn.disabled = false;
    nearLabel.textContent = "近くのバス停";
    if (guard && !guard.isCurrent(gen)) return;
    onNearby(stops);
  });
  wrap.append(nearBtn);
  return wrap;
}

// 乗るバス停の名前検索。同名のバス停は1件にまとめ、名前や読みの
// 前方一致を先に置く。バス停索引（stopSearch）は名前と読みの
// 両方を持つので、ひらがなでも探せる。
function familySearchBoardStops(query) {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery || !stopSearch) return [];
  const seenNames = new Set();
  const hits = [];
  for (const entry of stopSearch) {
    if (!entry.search.includes(normalizedQuery)) continue;
    const name = entry.stop.name;
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    hits.push({
      name,
      lat: Number(entry.stop.lat),
      lon: Number(entry.stop.lon),
      rank: entry.nameKey.startsWith(normalizedQuery) || entry.yomiKey.startsWith(normalizedQuery) ? 0 : 1,
    });
  }
  hits.sort((a, b) => a.rank - b.rank);
  return hits.slice(0, 8).map(({ name, lat, lon }) => ({ name, lat, lon }));
}

// 現在地から近いバス停（名前単位、近い順に最大8件）。家族画面の
// バス停入力の補助で、名前を打たなくても近くのバス停から選べる
// （本人の指摘 2026-12-08）。位置は用意している本人の端末のもの
// （currentPosition の共有キャッシュ）を使う。
function familyNearbyStops(position) {
  if (!data || !position) return [];
  const all = [];
  for (const stop of data.stops) {
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) continue;
    all.push({
      name: stop.name, lat: Number(stop.lat), lon: Number(stop.lon),
      distance: distanceMeters(position.lat, position.lon, stop),
    });
  }
  all.sort((a, b) => a.distance - b.distance);
  const seen = new Set();
  const picked = [];
  for (const stop of all) {
    if (seen.has(stop.name)) continue;
    seen.add(stop.name);
    picked.push(stop);
    if (picked.length >= 8) break;
  }
  return picked;
}

// 近くのバス停を探す共通処理。現在地が取れなければ null。
async function familyLocateNearbyStops() {
  if (!data) return null;
  const position = await currentPosition();
  return position ? familyNearbyStops(position) : null;
}

// バス停の選択肢ボタンの文字。近くのバス停から出した時は距離も添える。
function familyStopButtonLabel(stop) {
  return Number.isFinite(stop.distance)
    ? `${stop.name}（${distanceLabel(stop.distance)}）`
    : stop.name;
}

function familyBoardFor(dest) {
  if (dest.boardName) {
    return { name: dest.boardName, lat: dest.boardLat, lon: dest.boardLon };
  }
  return null;
}

// 乗るバス停の欄（行き先ごと、任意）。変更するときだけ検索欄を開く。
function renderFamilyBoard(dest, index) {
  const wrap = element("div", undefined, "family-board");
  const board = familyBoardFor(dest);
  const editing = familyBoardEditIndex === index;
  const head = element("div", undefined, "family-board-head");
  head.append(element("p", `乗るバス停（任意）：${board ? board.name : "未指定"}`, "family-board-picked"));
  function changeBoard(next) {
    familyBoardNearbyGuard.invalidate();
    invalidateFamilyHandoff();
    familyCollectLabels();
    familyBoardEditIndex = next;
    familyBoardIndex = -1;
    familyBoardResults = [];
    renderFamilyNames();
  }
  const action = element("button", "選ぶ", "family-board-clear");
  action.type = "button";
  if (editing) action.textContent = "閉じる";
  action.setAttribute("aria-expanded", String(editing));
  action.addEventListener("click", () => changeBoard(editing ? -1 : index));
  head.append(action);
  wrap.append(head);
  if (!editing) return wrap;
  function clearBoard() {
    delete dest.boardName;
    delete dest.boardLat;
    delete dest.boardLon;
    changeBoard(-1);
  }
  if (board) {
    head.append(familyRemoveButton(`乗るバス停（${board.name}）をやめる`, clearBoard));
  }
  const form = familyStopSearchForm({
    placeholder: "例：桜町バスターミナル",
    ariaLabel: `${dest.name}へ乗るバス停の名前`,
    guard: familyBoardNearbyGuard,
    beforeNearby() {
      familyCollectLabels();
    },
    onSearch(query) {
      familyCollectLabels();
      familyBoardIndex = index;
      familyBoardNote = "";
      familyBoardResults = data ? familySearchBoardStops(query) : [];
      renderFamilyNames();
    },
    onNearby(stops) {
      // 結果の置き先は「何番目の行き先か」で持つため、待ちの間に
      // 行き先の並びが変わっていたら、別の行き先の欄に出さない
      // よう結果を捨てる（監査第9弾・中6）。
      if (familyPicked[index] !== dest) return;
      familyCollectLabels();
      familyBoardIndex = index;
      familyBoardResults = stops ?? [];
      familyBoardNote = stops ? "" : "現在地を使えませんでした。名前で探してください。";
      renderFamilyNames();
    },
  });
  wrap.append(form);
  if (familyBoardIndex === index) {
    const results = element("div", undefined, "family-board-results");
    if (familyBoardNote) {
      results.append(element("p", familyBoardNote, "family-board-none"));
    } else if (familyBoardResults.length) {
      for (const stop of familyBoardResults) {
        const pick = element("button", familyStopButtonLabel(stop), "family-board-result-btn");
        pick.type = "button";
        pick.addEventListener("click", () => {
          invalidateFamilyHandoff();
          familyCollectLabels();
          dest.boardName = stop.name;
          dest.boardLat = stop.lat;
          dest.boardLon = stop.lon;
          familyBoardIndex = -1;
          familyBoardEditIndex = -1;
          familyBoardNote = "";
          familyBoardResults = [];
          renderFamilyNames();
        });
        results.append(pick);
      }
    } else {
      results.append(element("p", "見つかりませんでした。名前を変えて探してください。", "family-board-none"));
    }
    wrap.append(results);
  }
  return wrap;
}

function defaultFamilyLabel(name) {
  const suffix = "へ行く";
  return name.slice(0, 30 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix;
}

// 編集前の内容を渡さないように、作成中のものも含めて表示を取り消す。
function invalidateFamilyHandoff() {
  familyFormGuard.invalidate();
  familyQrUrl = "";
  familySentDests = null;
  resetFamilyCode();
  $("family-handoff-options").hidden = true;
  $("family-qr-box").hidden = true;
  $("family-qr-status").hidden = true;
}

// 名前決めの入力欄を描く。前回入力した名前（dest.label）があれば
// それを初期値にし、無ければ「（場所名）へ行く」を提案する。
// 各欄の下には乗るバス停の欄（任意）も付ける。
function renderFamilyNames() {
  const box = $("family-names");
  box.replaceChildren();
  familyPicked.forEach((dest, index) => {
    const block = element("div", undefined, "family-name-block");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "family-name-input";
    input.addEventListener("input", invalidateFamilyHandoff);
    input.maxLength = 30;
    input.value = dest.label || defaultFamilyLabel(dest.name);
    input.setAttribute("aria-label", `${dest.name}のボタンの名前`);
    block.append(input);
    block.append(renderFamilyBoard(dest, index));
    box.append(block);
  });
}

// 名前決めの入力を familyPicked へ写し取る（行き来で消えないように）。
function familyCollectLabels() {
  const inputs = $("family-names").querySelectorAll(".family-name-input");
  familyPicked.forEach((dest, index) => {
    const label = inputs[index]?.value.trim();
    dest.label = label || defaultFamilyLabel(dest.name);
  });
}

// 用意する側の入力途中の内容（行き先・乗るバス停・検索結果）を
// 消す。受け取り側に保存された行き先ボタンや自宅のバス停
// （localStorage 側）には触れない。ステップ1の欄も空で描き直す。
function clearFamilyInputs() {
  // 入力を消す時点で、待ち中の検索・近くのバス停の結果も無効に
  // する（戻ってきても、消した画面に候補を足さない）。
  familySearchGuard.invalidate();
  familyBoardNearbyGuard.invalidate();
  familyPicked = [];
  familyResults = [];
  familyResultsOpen = false;
  familyBoardResults = [];
  familyBoardIndex = -1;
  familyBoardEditIndex = -1;
  familyBoardNote = "";
  $("family-query").value = "";
  const status = $("family-status");
  status.textContent = "";
  status.hidden = true;
  renderFamilyResults();
  renderFamilyPicked();
}

// 番号まわりの画面状態を「まだ発行していない」に戻す。タイマーも
// 止める（閉じた画面の裏で期限切れ処理が走らないように）。閉じて
// 開き直した時に、有効な番号が残っているのにボタンだけ戻るような
// 食い違いが起きないよう、リセットは常にこの形に揃える。
function resetFamilyCode() {
  if (familyCodeTimer !== null) {
    clearTimeout(familyCodeTimer);
    familyCodeTimer = null;
  }
  familyCodeExpiresAt = 0;
  $("family-code-box").hidden = true;
  $("family-code-text").textContent = "";
  const codeStatus = $("family-code-status");
  codeStatus.textContent = "";
  codeStatus.hidden = true;
  const button = $("family-make-code");
  button.disabled = false;
  button.hidden = false;
}

// 番号の期限が切れたら、番号の表示を畳んでボタンを出し直す
// （相手が受け取ったかどうかは送る側には分からないので、作り直し
// のきっかけは期限切れが基本線）。
function expireFamilyCode() {
  familyCodeTimer = null;
  familyCodeExpiresAt = 0;
  $("family-code-box").hidden = true;
  $("family-code-text").textContent = "";
  $("family-make-code").hidden = false;
  const status = $("family-code-status");
  status.textContent = "番号の期限が切れました。もう一度「番号で渡す」を押すと、新しい番号が作れます。";
  status.hidden = false;
}

// 発行できた番号を画面に出し、有効な間はボタンを隠す。期限が
// 来たら expireFamilyCode でボタンを出し直す。
function showFamilyCode({ code, expiresAt }) {
  if (familyCodeTimer !== null) clearTimeout(familyCodeTimer);
  const remainingMs = expiresAt - Date.now();
  if (remainingMs <= 0) {
    expireFamilyCode();
    return;
  }
  familyCodeExpiresAt = expiresAt;
  $("family-code-text").textContent = code;
  $("family-code-box").hidden = false;
  $("family-make-code").hidden = true;
  familyCodeTimer = setTimeout(expireFamilyCode, remainingMs);
}

// モーダルを開く・閉じる時は入力を残さず、空の状態から始める
// （本人の実機指摘 2026-12-08「閉じた後に情報が残るのはうざい」）。
// 作った渡し方（QR・番号）も閉じる時に消す。
function resetFamilyForm() {
  // 開く・閉じるのたびに、前の画面で始めた渡す準備や番号の発行を
  // 無効にする（戻ってきた結果が新しい準備を上書きしないため）。
  invalidateFamilyHandoff();
  clearFamilyInputs();
  $("family-names").replaceChildren();
  $("family-qr-status").textContent = "";
}

function openFamilyModal() {
  resetFamilyForm();
  openBottomView("create-view", "bottom-create", "create-title");
  $("family-step1").hidden = false;
  $("family-step2").hidden = true;
}

$("bottom-create")?.addEventListener("click", () => {
  if (simpleMode) return openFamilyModal();
  closePickup();
  $("pickup-title").textContent = "送る";
  $("pickup-title").classList.add("visually-hidden");
  $("send-menu").hidden = false;
  $("pickup-search").hidden = true;
  $("pickup-result").hidden = true;
  openBottomView("pickup-view", "bottom-create", "pickup-title");
});
$("send-family")?.addEventListener("click", openFamilyModal);
$("send-bus")?.addEventListener("click", () => openPickupSearch(true));
$("family-form").addEventListener("submit", event => {
  event.preventDefault();
  const query = $("family-query").value.trim();
  if (!query) return;
  if (!data) {
    const status = $("family-status");
    status.textContent = "時刻表を読み込み中です。少し待ってから、もう一度探してください。";
    status.hidden = false;
    return;
  }
  void familySearchPlaces(query);
});
$("family-more-dests").addEventListener("click", () => {
  $("family-more-dests").hidden = true;
  $("family-search").hidden = false;
  $("family-query").focus();
});
$("family-to-names").addEventListener("click", () => {
  if (!familyPicked.length) return;
  familyBoardIndex = -1;
  familyBoardEditIndex = -1;
  familyBoardResults = [];
  renderFamilyNames();
  $("family-step1").hidden = true;
  $("family-step2").hidden = false;
  $("family-step2").querySelector(".family-heading").focus();
  $("family-handoff-options").hidden = true;
});
$("family-back").addEventListener("click", () => {
  familyCollectLabels();
  // 選び直しに戻るので、進みかけの渡す準備は無効にする（戻って
  // きた結果が、選び直した入力を消さないため）。
  invalidateFamilyHandoff();
  familyBoardNearbyGuard.invalidate();
  $("family-step2").hidden = true;
  $("family-step1").hidden = false;
  $("family-step1").querySelector(".family-heading").focus();
});
$("family-edit").addEventListener("click", () => {
  invalidateFamilyHandoff();
  $("family-to-names").click();
});
$("family-prepare-handoff").addEventListener("click", async () => {
  familyCollectLabels();
  // 行き先0件では渡す準備をしない（本人の決定 2026-12-08）。
  invalidateFamilyHandoff();
  if (!familyPicked.length) return;
  // 材料作りの世代。閉じる・もどる・選び直し・もう一度準備する、
  // のいずれかが待ちの間に挟まったら、戻ってきた結果は捨てる
  // （古い準備が新しい入力や表示を上書きしないため。監査第9弾・中1）。
  const gen = familyFormGuard.next();
  // 画面に表示した行き先ごとの乗るバス停を載せる。
  const dests = familyPicked.map(dest => {
    const board = familyBoardFor(dest);
    return {
      label: dest.label, name: dest.name, lat: dest.lat, lon: dest.lon,
      ...(board
        ? { boardName: board.name, boardLat: board.lat, boardLon: board.lon }
        : {}),
    };
  });
  const qrUrl = await buildDestLinkUrl(dests);
  if (!familyFormGuard.isCurrent(gen)) return;
  familySentDests = dests;
  familyQrUrl = qrUrl;
  familyBoardNearbyGuard.invalidate();
  $("family-step2").hidden = true;
  $("family-handoff-options").hidden = false;
  $("family-handoff-options").querySelector(".family-heading").focus();
  $("family-code-area").hidden = !dests.length;
  const status = $("family-qr-status");
  const qr = familyQrUrl ? qrMatrixForText(familyQrUrl) : null;
  if (!qr) {
    status.textContent = "QRコードを作れませんでした。番号で渡してください。";
    status.hidden = false;
    return;
  }
  drawFamilyQr(qr);
  status.hidden = true;
  $("family-qr-box").hidden = false;
});
// QR を canvas に描く（白の余白＝クワイエットゾーン込み）。
function drawFamilyQr(qr) {
  // 再表示でも描画途中の状態を見せないよう、完成後に差し替える。
  const previous = $("family-qr-canvas");
  const canvas = previous.cloneNode(false);
  const quiet = 4;
  const scale = 8;
  const dim = (qr.size + quiet * 2) * scale;
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, dim, dim);
  ctx.fillStyle = "#000000";
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.rows[y][x] === 1) {
        ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
    }
  }
  previous.replaceWith(canvas);
}
$("family-make-code").addEventListener("click", async () => {
  const status = $("family-code-status");
  const button = $("family-make-code");
  if (!familySentDests) return;
  // 有効な番号が出ている間は作り直さない（ボタンは隠れているが、
  // 二重押しにも耐えるよう、ここでも止める）。
  if (familyCodeExpiresAt > Date.now()) return;
  button.disabled = true;
  status.hidden = true;
  // 発行する材料の控えと世代。通信の間に閉じる・選び直す・渡す
  // 準備をし直したら、戻ってきた番号は今の材料と食い違うため
  // 捨てる（見せたQRと伝えた番号で別の行き先が渡るのを防ぐ。
  // 監査第9弾・中1）。サーバー側に作られた番号は期限で消える。
  const sentDests = familySentDests;
  const gen = familyFormGuard.next();
  const issued = await createHandoffCode(sentDests);
  if (!familyFormGuard.isCurrent(gen)) return;
  button.disabled = false;
  if (!issued) {
    status.textContent = "番号を作れませんでした。もう一度押すか、QRで渡してください。";
    status.hidden = false;
    return;
  }
  // 4桁をそのまま大きく出し、有効な間はボタンを隠す。
  showFamilyCode(issued);
});
$("simple-form").addEventListener("submit", event => {
  event.preventDefault();
  renderSimpleResults(true);
});
// 「QR読み込み」から開く番号入力。開くたびに数字と案内を空に戻す。
// 画面のキーパッドで入力した数字を大きく表示する。
let simpleCodeDigits = "";
// 番号画面の世代（共通部品の世代管理）。開くたびに控えた番号が
// その開き直しのものか、受け取りの完了時に確かめる。閉じた後や
// 開き直した後に戻ってきた完了が、今の画面の数字・案内・背景の
// 固定を触らないために使う（監査第9弾・中2）。
const simpleCodeGuard = makeGenerationGuard();
let simpleCodeSession = 0;
function renderSimpleCodeDisplay() {
  const display = $("simple-code-display");
  display.querySelectorAll(".simple-code-slot").forEach((slot, i) => {
    const digit = simpleCodeDigits[i];
    slot.textContent = digit ?? "－";
    slot.classList.toggle("is-empty", !digit);
  });
  display.setAttribute("aria-label", simpleCodeDigits
    ? `入れた番号は ${simpleCodeDigits.split("").join(" ")} です`
    : "まだ番号が入っていません");
}
// 家族のQRは端末内で読み、リンク先には移動しない。
const cameraGuard = makeGenerationGuard();
let scanTimer;
let readerLoading;
function loadQrReader() {
  if (!readerLoading) {
    readerLoading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/vendor/jsQR-1.4.0.min.js";
      script.onload = () => resolve(window.jsQR);
      script.onerror = reject;
      document.head.append(script);
    }).catch(error => {
      readerLoading = null;
      throw error;
    });
  }
  return readerLoading;
}

function stopSimpleCamera() {
  cameraGuard.invalidate();
  clearTimeout(scanTimer);
  const video = $("simple-camera");
  video.srcObject?.getTracks().forEach(track => track.stop());
  video.srcObject = null;
  video.hidden = true;
}

async function readFamilyQr(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.origin !== location.origin) return null;
  const match = /^#d=([A-Za-z0-9_-]+)$/.exec(url.hash);
  return match ? parseDestLinkDecoded(match[1]) : null;
}

async function startSimpleCamera() {
  stopSimpleCamera();
  const session = cameraGuard.next();
  const current = () => cameraGuard.isCurrent(session);
  const video = $("simple-camera");
  const status = $("simple-qr-status");
  const fail = () => {
    if (!current()) return;
    stopSimpleCamera();
    status.textContent = "カメラで読み込めません。家族に4桁の番号を聞いて、入れてください。";
  };
  status.textContent = "カメラを準備しています…";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } }, audio: false,
    });
    if (!current()) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    video.srcObject = stream;
    video.hidden = false;
    stream.getVideoTracks()[0].onended = fail;
    const [reader] = await Promise.all([loadQrReader(), video.play()]);
    if (!current()) return;
    status.textContent = "家族のQRコードを映してください。";
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    async function scan() {
      if (!current()) return;
      try {
        const size = Math.min(video.videoWidth, video.videoHeight);
        if (size) {
          const side = Math.min(size, 800);
          if (canvas.width !== side) canvas.width = canvas.height = side;
          ctx.drawImage(video, (video.videoWidth - size) / 2, (video.videoHeight - size) / 2, size, size, 0, 0, side, side);
          const result = reader(ctx.getImageData(0, 0, side, side).data, side, side, { inversionAttempts: "dontInvert" });
          if (result) {
            const decoded = await readFamilyQr(result.data);
            if (!current()) return;
            if (decoded?.dests) {
              stopSimpleCamera();
              destImportNotice = homeImportNotice = null;
              const saved = applyDestLink(decoded.dests, decoded.home, false);
              if (saved === null) {
                status.textContent = "受け取りをやめました。";
                return;
              }
              if (!saved) {
                status.textContent = "行き先を保存できませんでした。";
                return;
              }
              simpleDestNotice = destImportNotice;
              simpleHomeNotice = homeImportNotice;
              applySimpleMode(true, false);
              return;
            }
            status.textContent = "行き先のQRコードを映してください。";
          }
        }
        scanTimer = setTimeout(scan, 200);
      } catch { fail(); }
    }
    void scan();
  } catch { fail(); }
}

$("bottom-qr").addEventListener("click", () => {
  applySimpleMode(true, false, "qr");
  void startSimpleCamera();
});
$("simple-bus-code").addEventListener("click", () => {
  applySimpleMode(false, false);
  openPickup();
  $("pickup-code").focus();
});
$("pickup-destination-code").addEventListener("click", () => {
  applySimpleMode(true, false, "qr");
  openSimpleCodePanel();
});
$("simple-qr-code").addEventListener("click", () => {
  stopSimpleCamera();
  openSimpleCodePanel();
});
function leaveSimpleCamera() {
  if (simpleMode && simpleView === "qr") applySimpleMode(true, false);
}
window.addEventListener("pagehide", leaveSimpleCamera);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) leaveSimpleCamera();
});

let pendingSimpleCode = null;
$("simple-code-retry").addEventListener("click", () => void submitSimpleCode());
function openSimpleCodePanel() {
  pendingSimpleCode = null;
  $("simple-code-retry").hidden = true;
  $("simple-code-pad").hidden = false;
  simpleCodeSession = simpleCodeGuard.next();
  simpleCodeDigits = "";
  renderSimpleCodeDisplay();
  $("simple-code-status").textContent = "";
  $("simple-qr-code").hidden = true;
  $("simple-qr-status").hidden = true;
  $("simple-code-panel").hidden = false;
}
function closeSimpleCodePanel() {
  // 閉じた時点で、その開き直し向けの受け取り完了は無効にする
  // （完了側がもう一度閉じる処理を呼ばないことも含む）。
  pendingSimpleCode = null;
  simpleCodeGuard.invalidate();
  $("simple-code-panel").hidden = true;
  $("simple-qr-code").hidden = false;
  $("simple-qr-status").hidden = false;
}
$("simple-code-close").addEventListener("click", () => {
  closeSimpleCodePanel();
  void startSimpleCamera();
});
// 番号の受け取り本体。4桁そろった時点でキーパッド側から呼ばれる。
// 成功したらリンク取り込みと同じ後処理（applyDestLink）で保存し、
// 番号入力を閉じてお知らせつきでホームを描き直す。失敗は
// 番号入力の下に大きな文字ではっきり出し、読み上げでも
// 伝え、数字は空に戻して打ち直せる形にする（黙って閉じたり
// ホームに戻して終わりにしたりはしない）。二重送信は
// simpleCodeBusy で止める。
let simpleCodeBusy = false;
async function submitSimpleCode() {
  if (simpleCodeBusy) return;
  const status = $("simple-code-status");
  const say = (text, speech) => {
    status.textContent = text;
    if (speech) speakSimpleText(speech);
  };
  const code = simpleCodeDigits;
  if (code.length !== 4) return;
  const session = simpleCodeSession;
  simpleCodeBusy = true;
  status.textContent = "";
  try {
    const result = pendingSimpleCode || await claimHandoffCode(code);
    if (result.ok) {
      // 受け取りは一度きりで番号は消費済みのため、通信の間に
      // 閉じていても、届いた行き先は保存してホームに反映する
      // （届け損ねにしない）。ただし画面の操作は同じ開き直しの
      // 時だけ行う：閉じた後の完了で、もう一度閉じる処理を
      // 呼んだり、開き直した画面の数字を消したりしない。
      const saved = applyDestLink(result.dests, result.home, simpleMode);
      if (!saved) {
        if (!simpleCodeGuard.isCurrent(session)) return;
        // 番号は使用済み。画面を閉じるまで中身だけで保存をやり直す。
        pendingSimpleCode = result;
        $("simple-code-pad").hidden = true;
        const retry = $("simple-code-retry");
        retry.hidden = false;
        retry.textContent = saved === null ? "受け取る" : "もう一度保存する";
        const message = saved === null ? "行き先は変更していません。" : "保存できませんでした。もう一度保存してください。";
        say(message, message);
        return;
      }
      pendingSimpleCode = null;
      simpleDestNotice = destImportNotice;
      simpleHomeNotice = homeImportNotice;
      simpleLineNotice = lineImportNotice;
      if (simpleCodeGuard.isCurrent(session)) {
        simpleCodeDigits = "";
        closeSimpleCodePanel();
        simpleView = "home";
      }
      renderSimpleViews();
      return;
    }
    // 失敗の案内は、同じ開き直しの画面にだけ出す。閉じた後や
    // 開き直した後の完了は、今の画面の数字も案内も触らない。
    if (!simpleCodeGuard.isCurrent(session)) return;
    // 失敗したら数字を空に戻し、理由が伝わる文言で案内する。
    simpleCodeDigits = "";
    renderSimpleCodeDisplay();
    if (result.reason === "expired") {
      say("番号の期限が切れています。もう一度作ってもらってください。", "番号の期限が切れているよ。もう一度作ってもらってね。");
    } else if (result.reason === "used") {
      say("その番号は、もう使われています。新しい番号を作ってもらってください。", "その番号は、もう使われているよ。新しい番号を作ってもらってね。");
    } else if (result.reason === "not_found") {
      say("番号がちがうようです。確かめてください。", "番号がちがうみたい。確かめてね。");
    } else if (result.reason === "limited") {
      say("何度もまちがえたので、しばらく使えません。少し待ってください。", "何度もまちがえたので、少し待ってね。");
    } else {
      say("つながりませんでした。もう一度入れてください。", "つながらなかったよ。もう一度入れてね。");
    }
  } finally {
    simpleCodeBusy = false;
  }
}
// 番号のボタン（画面のキーパッド）：大きなボタンを押して番号を
// 入れる。押した数字は表示エリアに足し、「消す」は末尾の1桁を
// 消す。4桁を超えては入れない。4桁そろったら、そのまま受け取り
// に進む。
$("simple-code-pad").addEventListener("click", event => {
  const key = event.target.closest("[data-digit], [data-del]");
  if (!key || simpleCodeBusy) return;
  if (key.dataset.del) simpleCodeDigits = simpleCodeDigits.slice(0, -1);
  else if (simpleCodeDigits.length < 4) simpleCodeDigits += key.dataset.digit;
  renderSimpleCodeDisplay();
  if (simpleCodeDigits.length === 4) void submitSimpleCode();
});
$("simple-query").addEventListener("input", () => renderSimpleResults());
// 圧縮形式の行き先リンクは解凍が非同期のため、初期化が終わった
// ここで取り込む。取り込めたら かんたんモードを有効にして、
// お知らせつきでホームを描き直す。初期描画（applySimpleMode）より
// 先に仕掛ける：初期描画側で何かあっても、取り込みの約束ごと
// 止まらないようにするため。取り込みの失敗は黙って無視し、
// かんたんホーム自体の描画には一切影響させない。
if (pendingDestLink) {
  void resolvePendingDestLink().then(applied => {
    if (!applied) return;
    simpleDestNotice = destImportNotice;
    simpleHomeNotice = homeImportNotice;
    simpleLineNotice = lineImportNotice;
    applySimpleMode(true, false);
  }).catch(() => { /* 解凍・取り込みの失敗は無視する */ });
}
try {
  applySimpleMode(document.documentElement.dataset.simple === "on", false);
} catch { /* 初期描画の失敗は、データ読み込み後の再描画で回復する */ }
