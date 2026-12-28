"use strict";
const favoriteKey = "kumamoto-bus-favs-v1";
const savedLists = new Map();
let favorites = rememberList(favoriteKey, loadFavorites());

// 回数などをその場で更新しても、読み込み時点の値を比較できるようにする。
function rememberList(key, entries) {
  savedLists.set(key, JSON.stringify(entries));
  return entries;
}

function readList(key) {
  const raw = localStorage.getItem(key);
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

// 前回このタブで見た一覧からの変更だけを、保存直前の一覧に反映する。
function saveList(key, entries, {
  same = (a, b) => a === b,
  update = (item, old, latest) => old === undefined ? latest : item,
  finish = list => list,
} = {}) {
  const snapshot = savedLists.get(key);
  let current = key === favoriteKey ? loadFavorites(true) : readList(key);
  if (key !== favoriteKey && key !== usualKey) current = current.filter(item => typeof item === "string");
  const changed = JSON.stringify(current) !== snapshot;
  let merged = entries;
  if (changed) {
    const base = JSON.parse(snapshot);
    const removed = base.filter(old => !entries.some(item => same(old, item)));
    merged = current.filter(item => !removed.some(old => same(old, item)));
    for (const item of entries) {
      const old = base.find(entry => same(entry, item));
      if (JSON.stringify(old) === JSON.stringify(item)) continue;
      const index = merged.findIndex(entry => same(entry, item));
      if (index >= 0) merged[index] = update(item, old, merged[index]);
      else if (old === undefined) merged.push(item);
    }
  }
  const result = finish(merged, changed);
  localStorage.setItem(key, JSON.stringify(result));
  return rememberList(key, result);
}

function loadFavorites(strict = false) {
  const result = [];
  const keys = [favoriteKey, "favorites", "busFavorites"];
  for (const key of keys) {
    try { result.push(...readList(key)); } catch (error) {
      if (strict) throw error;
    }
  }
  return result;
}

function favoriteSelection(entry) {
  function resolveName(names, name) {
    const index = names?.indexOf(name) ?? -1;
    if (index >= 0) return String(index);
    // busesAtStop は添字と名称の両方を照合する。数字だけの旧名称も区別する。
    let missing = "missing:" + name;
    while (names?.includes(missing)) missing = "missing:" + missing;
    return missing;
  }

  if (typeof entry === "string") {
    return stopsById.has(entry) ? { stopId: entry } : { stopName: entry };
  }
  if (!entry || typeof entry !== "object") return {};
  return {
    stopId: entry.sid ?? entry.stopId ?? entry.stop_id ?? entry.stop?.id ?? entry.id,
    route: entry.rname !== undefined ? resolveName(data?.routes, entry.rname) :
      (entry.rid ?? entry.route ?? entry.routeIndex ?? entry.route_id ?? entry.routeId)?.toString(),
    head: entry.hname !== undefined ? resolveName(data?.heads, entry.hname) :
      (entry.hid ?? entry.head ?? entry.headIndex ?? entry.headsign ?? entry.destination)?.toString(),
  };
}

function sameFavorite(a, b) {
  return a.stopId === b.stopId && a.stopName === b.stopName && a.route === b.route && a.head === b.head;
}

function saveFavorites(entries = favorites) {
  const same = (a, b) => {
    if (a?.t === "my-route" || b?.t === "my-route") {
      return a?.t === b?.t && favoriteOrderId(a) === favoriteOrderId(b);
    }
    return sameFavorite(favoriteSelection(a), favoriteSelection(b));
  };
  favorites = saveList(favoriteKey, entries, { same });
  localStorage.removeItem("favorites");
  localStorage.removeItem("busFavorites");
}

function namedLineFavorite(entry, names = data) {
  if (entry?.t !== "line" || entry.rname !== undefined || entry.hname !== undefined) return entry;
  const { sid, rid, hid } = entry;
  if (rid == null && hid == null) return entry;
  const named = { t: "line", sid };
  if (rid != null) {
    named.rname = names?.routes?.[rid];
    if (typeof named.rname !== "string") return entry;
  }
  if (hid != null) {
    named.hname = names?.heads?.[hid];
    if (typeof named.hname !== "string") return entry;
  }
  return named;
}

// 旧形式（番号）の路線お気に入りの番号は、2026-12-23 に時刻表データの
// 生成方法が変わる前の路線表への番号。路線表はその変更で並びが大きく
// 変わったため、今の表で引くと別の路線の名前で覚え直してしまう。
// 移行は、当時の表（2026-12-09〜12-21 の版で同一だったもの）を凍結した
// legacy-line-names.json でだけ行い、番号形式の登録がある時だけ読み込む。
// 凍結表で引けない番号は、推測で直さず番号のまま残す。
let legacyLineNames = null;
let legacyLineNamesRequested = false;
function loadLegacyLineNames() {
  return getJson("./legacy-line-names.json").then(table => {
    if (Array.isArray(table?.routes) && Array.isArray(table?.heads)) {
      legacyLineNames = table;
    }
    return legacyLineNames;
  }).catch(() => null);
}

function needsLineMigration(entry) {
  return entry?.t === "line" && entry.rname === undefined && entry.hname === undefined &&
    (entry.rid != null || entry.hid != null);
}

let lineFavoritesMigrated = false;
function migrateLineFavorites() {
  if (lineFavoritesMigrated || !data?.routes?.length || !data?.heads?.length) return;
  if (!favorites.some(needsLineMigration)) {
    lineFavoritesMigrated = true;
    return;
  }
  if (!legacyLineNames) {
    // 凍結表が届くまでは移行しない（今の表で引くと誤変換になる）。
    // 届かなかった場合は次に開いた時にやり直す。
    if (!legacyLineNamesRequested) {
      legacyLineNamesRequested = true;
      void loadLegacyLineNames().then(table => { if (table) renderUsual(); });
    }
    return;
  }
  lineFavoritesMigrated = true;
  try {
    const next = favorites.map(entry => namedLineFavorite(entry, legacyLineNames));
    if (next.some((entry, i) => entry !== favorites[i])) {
      saveFavorites(next);
    }
  } catch {
    // 保存できない端末では従来の添字のまま使う。
  }
}

// --- 誤変換された名前形式の路線お気に入りの救済 ---
// 2026-12-23 の生成方法変更から v597 の直しが入るまでの間に開いた端末では、
// 番号形式の登録が今の表で引かれて、別の路線の名前で保存されてしまった。
// その登録だけを、当時の名前へ戻す。判定は保守的に行う：
// ・保存されたバス停を今その路線が通らないものだけを候補にする
// ・間違った名前が 12-23 の表で1つの番号に定まる時だけ戻し先を決める
// ・戻し先の路線が今のデータでそのバス停を通る時だけ書き換える
// 1つでも曖昧なら触らない。正しい登録を誤って書き換えることはしない。
let dec23LineNames = null;
let dec23LineNamesRequested = false;
function loadDec23LineNames() {
  return getJson("./legacy-line-names-20261223.json").then(table => {
    if (Array.isArray(table?.routes)) {
      dec23LineNames = table;
    }
    return dec23LineNames;
  }).catch(() => null);
}

// 路線名がそのバス停を今通るか。true=通る、false=通らない、
// null=まだ判定できない（データ読み込み途中・対象外のバス停）。
function routeNameServesStop(name, sid) {
  const stopIndex = stopIndexById?.get(sid);
  if (stopIndex === undefined) return null;
  const serving = stopRoutes?.[stopIndex];
  if (!serving) return null;
  const serves = serving instanceof Set
    ? index => serving.has(index)
    : index => serving.includes(index);
  return data.routes.some((routeName, index) => routeName === name && serves(index));
}

function rescuedLineFavorite(entry) {
  let found = -1;
  let count = 0;
  dec23LineNames.routes.forEach((name, index) => {
    if (name === entry.rname) {
      found = index;
      count += 1;
    }
  });
  // 12-23 の表で番号が1つに定まらない名前は、推測で直さず触らない。
  if (count !== 1) return entry;
  const fixed = legacyLineNames?.routes?.[found];
  if (typeof fixed !== "string" || fixed === entry.rname) return entry;
  // 戻し先の路線がそのバス停を今通る時だけ書き換える。
  if (routeNameServesStop(fixed, entry.sid) !== true) return entry;
  return { ...entry, rname: fixed };
}

let lineFavoritesRescued = false;
function rescueLineFavorites() {
  if (lineFavoritesRescued || !data?.routes?.length) return;
  let hasCandidate = false;
  let hasPending = false;
  for (const entry of favorites) {
    if (entry?.t !== "line" || typeof entry.rname !== "string" || !entry.sid) continue;
    if (!stopsById.has(entry.sid)) continue;
    const serves = routeNameServesStop(entry.rname, entry.sid);
    if (serves === null) hasPending = true;
    else if (!serves) hasCandidate = true;
  }
  if (!hasCandidate) {
    // 判定できない登録が残っている間は終わりにしない（次に開いた時に続ける）。
    if (!hasPending) lineFavoritesRescued = true;
    return;
  }
  if (!legacyLineNames || !dec23LineNames) {
    // 凍結表が両方そろうまでは直さない。届かなかった場合は次に開いた時にやり直す。
    if (!dec23LineNamesRequested) {
      dec23LineNamesRequested = true;
      void Promise.all([loadLegacyLineNames(), loadDec23LineNames()])
        .then(([legacy, dec23]) => { if (legacy && dec23) renderUsual(); });
    }
    return;
  }
  lineFavoritesRescued = true;
  try {
    const next = favorites.map(entry => {
      if (entry?.t !== "line" || typeof entry.rname !== "string" || !entry.sid) return entry;
      if (!stopsById.has(entry.sid)) return entry;
      if (routeNameServesStop(entry.rname, entry.sid) !== false) return entry;
      return rescuedLineFavorite(entry);
    });
    if (next.some((entry, i) => entry !== favorites[i])) {
      saveFavorites(next);
    }
  } catch {
    // 保存できない端末ではそのまま使う。
  }
}

function toggleFavorite(target) {
  if (favorites.some(entry => sameFavorite(favoriteSelection(entry), target))) {
    favorites = favorites.filter(entry => !sameFavorite(favoriteSelection(entry), target));
  } else {
    const line = { t: "line", sid: target.stopId };
    if (target.route != null && target.route !== "") line.rid = Number(target.route);
    if (target.head != null && target.head !== "") line.hid = Number(target.head);
    if (line.rid !== undefined || line.hid !== undefined) {
      favorites.push(namedLineFavorite(line));
    } else {
      favorites.push(target.stopName ?? target.stopId);
      // ☆ を付けたバス停は当然出す：自動学習の削除記録があれば外す。
      const name = target.stopName ?? (target.stopId ? stopsById.get(target.stopId)?.name : undefined);
      if (name) unhideUsual(name);
    }
  }
  try {
    saveFavorites();
  } catch {
    $("status").hidden = false;
    $("status").textContent = "この端末ではお気に入りを保存できません。";
  }
  renderDepartures();
  renderUsual();
}

// お気に入りのアイコン版：パネル右上に星だけを置く（利用者の案）。
// 登録済みは金色の★になる。
function favoriteIconButton(target) {
  const saved = favorites.some(entry => sameFavorite(favoriteSelection(entry), target));
  const btn = button(saved ? "★" : "☆", event => {
    event.stopPropagation();
    toggleFavorite(target);
  }, saved);
  btn.classList.add("icon-btn", "fav-icon");
  btn.setAttribute("aria-label", saved ? "お気に入りから外す" : "お気に入りに登録");
  return btn;
}

function stopLabel(stop) {
  return `${stop.name}${stop.pf ? " " + stop.pf + "のりば" : ""}`;
}

// --- ローマ字変換ここから ---
// バス停名の読み（ひらがな）からヘボン式ローマ字を作る。長音は
// 「おう・おお→o、うう→u」に寄せ（東京→Tokyo の式）、カタカナの
// 「ー」だけ前の母音を重ねる。促音は次の子音を重ね、ち行は t を
// 重ねる（抹茶→Matcha の式）。撥音は b・m・p の前で m にする。
const kanaRomaji = {
  "あ": "a", "い": "i", "う": "u", "え": "e", "お": "o",
  "か": "ka", "き": "ki", "く": "ku", "け": "ke", "こ": "ko",
  "さ": "sa", "し": "shi", "す": "su", "せ": "se", "そ": "so",
  "た": "ta", "ち": "chi", "つ": "tsu", "て": "te", "と": "to",
  "な": "na", "に": "ni", "ぬ": "nu", "ね": "ne", "の": "no",
  "は": "ha", "ひ": "hi", "ふ": "fu", "へ": "he", "ほ": "ho",
  "ま": "ma", "み": "mi", "む": "mu", "め": "me", "も": "mo",
  "や": "ya", "ゆ": "yu", "よ": "yo",
  "ら": "ra", "り": "ri", "る": "ru", "れ": "re", "ろ": "ro",
  "わ": "wa", "ゐ": "wi", "ゑ": "we", "を": "wo",
  "が": "ga", "ぎ": "gi", "ぐ": "gu", "げ": "ge", "ご": "go",
  "ざ": "za", "じ": "ji", "ず": "zu", "ぜ": "ze", "ぞ": "zo",
  "だ": "da", "ぢ": "ji", "づ": "zu", "で": "de", "ど": "do",
  "ば": "ba", "び": "bi", "ぶ": "bu", "べ": "be", "ぼ": "bo",
  "ぱ": "pa", "ぴ": "pi", "ぷ": "pu", "ぺ": "pe", "ぽ": "po",
  "ぁ": "a", "ぃ": "i", "ぅ": "u", "ぇ": "e", "ぉ": "o",
  "ゃ": "ya", "ゅ": "yu", "ょ": "yo", "ゎ": "wa",
  "ゕ": "ka", "ゖ": "ga", "ゔ": "vu",
};
const kanaYouon = {
  "きゃ": "kya", "きゅ": "kyu", "きょ": "kyo",
  "しゃ": "sha", "しゅ": "shu", "しょ": "sho",
  "ちゃ": "cha", "ちゅ": "chu", "ちょ": "cho",
  "にゃ": "nya", "にゅ": "nyu", "にょ": "nyo",
  "ひゃ": "hya", "ひゅ": "hyu", "ひょ": "hyo",
  "みゃ": "mya", "みゅ": "myu", "みょ": "myo",
  "りゃ": "rya", "りゅ": "ryu", "りょ": "ryo",
  "ぎゃ": "gya", "ぎゅ": "gyu", "ぎょ": "gyo",
  "じゃ": "ja", "じゅ": "ju", "じょ": "jo",
  "ぢゃ": "ja", "ぢゅ": "ju", "ぢょ": "jo",
  "びゃ": "bya", "びゅ": "byu", "びょ": "byo",
  "ぴゃ": "pya", "ぴゅ": "pyu", "ぴょ": "pyo",
  "しぇ": "she", "ちぇ": "che", "じぇ": "je",
  "てぃ": "ti", "でぃ": "di",
  "ふぁ": "fa", "ふぃ": "fi", "ふぇ": "fe", "ふぉ": "fo",
  "うぃ": "wi", "うぇ": "we", "うぉ": "wo",
  "ゔぁ": "va", "ゔぃ": "vi", "ゔぇ": "ve", "ゔぉ": "vo",
};

// position の位置にあるモーラのローマ字を返す（拗音は2文字で読む）。
function romajiMora(chars, position) {
  const pair = chars[position] + (chars[position + 1] ?? "");
  if (kanaYouon[pair]) return { text: kanaYouon[pair], length: 2 };
  const single = kanaRomaji[chars[position]];
  return single ? { text: single, length: 1 } : null;
}

function toRomaji(yomi) {
  if (!yomi) return "";
  const chars = [...yomi.replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))];
  let out = "";
  let lastVowel = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (/[A-Za-z0-9]/.test(ch)) {
      out += ch;
      if (/[aeiouAEIOU]/.test(ch)) lastVowel = ch.toLowerCase();
      continue;
    }
    if (ch === "ー") { out += lastVowel; continue; }
    if (ch === "っ") {
      const next = romajiMora(chars, i + 1);
      if (next) out += next.text.startsWith("ch") ? "t" : next.text[0];
      continue;
    }
    if (ch === "ん") {
      const next = romajiMora(chars, i + 1);
      out += next && /^[bmp]/.test(next.text) ? "m" : "n";
      lastVowel = "";
      continue;
    }
    const mora = romajiMora(chars, i);
    if (!mora) continue;
    i += mora.length - 1;
    // 長音の省略：o の後の「う・お」、u の後の「う」は重ねない。
    if ((mora.text === "u" && (lastVowel === "o" || lastVowel === "u")) ||
        (mora.text === "o" && lastVowel === "o")) continue;
    out += mora.text;
    lastVowel = mora.text.slice(-1);
  }
  return out ? out[0].toUpperCase() + out.slice(1) : "";
}
// --- ローマ字変換ここまで ---

// --- ローマ字→かな変換ここから ---
// 検索欄にローマ字で打たれた時に、ひらがな読みへ直して読み検索に当てる
// ための逆変換。表は読み→ローマ字の表（kanaRomaji / kanaYouon）を反転
// して作り（じ・ず を優先）、訓令式の綴り（si・ti・tu など）も受ける。
// 長音は母音の並びのまま読む（kouen→こうえん、oo→おお）。
const romajiKana = {};
for (const [kana, roma] of Object.entries(kanaRomaji)) {
  if (!romajiKana[roma]) romajiKana[roma] = kana;
}
for (const [kana, roma] of Object.entries(kanaYouon)) {
  if (!romajiKana[roma]) romajiKana[roma] = kana;
}
Object.assign(romajiKana, {
  "si": "し", "ti": "ち", "tu": "つ", "hu": "ふ", "zi": "じ",
  "di": "ぢ", "du": "づ",
  "sya": "しゃ", "syu": "しゅ", "syo": "しょ",
  "tya": "ちゃ", "tyu": "ちゅ", "tyo": "ちょ",
  "zya": "じゃ", "zyu": "じゅ", "zyo": "じょ",
  "jya": "じゃ", "jyu": "じゅ", "jyo": "じょ",
});

// ローマ字文字列をひらがなに変換する。変換できない文字があれば null。
function romajiToKana(text) {
  const source = text.replace(/[\s'-]/g, "");
  let result = "";
  let index = 0;
  while (index < source.length) {
    const ch = source[index];
    const next = source[index + 1] ?? "";
    // 撥音：n の次が母音・y でない時、および m の次が b・m・p の時は「ん」。
    // mm は促音より撥音を優先する（hommachi→ほんまち）。
    if ((ch === "n" && !/[aiueoy]/.test(next)) || (ch === "m" && /[bmp]/.test(next))) {
      result += "ん";
      index += 1;
      continue;
    }
    // 促音：子音の重なり（kk・ss など）と tch（っ+ち）。n の重なりは
    // 撥音として上で処理したのでここでは扱わない。
    if (/[bcdfghjklmpqrstvwxyz]/.test(ch) && ch !== "n" &&
        (next === ch || (ch === "t" && source.slice(index + 1, index + 3) === "ch"))) {
      result += "っ";
      index += 1;
      continue;
    }
    // 長い綴りから順に照合する（拗音3文字→2文字→母音1文字）。
    let consumed = 0;
    for (const length of [3, 2, 1]) {
      const piece = source.slice(index, index + length);
      if (piece.length === length && romajiKana[piece]) {
        result += romajiKana[piece];
        consumed = length;
        break;
      }
    }
    if (!consumed) return null;
    index += consumed;
  }
  return result;
}
// --- ローマ字→かな変換ここまで ---

// ローマ字オンの時だけ、バス停名の下に添える小さなローマ字要素を作る。
function romajiNode(stop) {
  if (!romajiOn || !stop?.yomi) return null;
  const text = toRomaji(stop.yomi);
  return text ? element("small", text, "romaji") : null;
}

// バス停名のボタン（オンの時はローマ字を下に併記する）。
function stopNameButton(stop, label, action) {
  const node = button("", action, undefined);
  node.append(document.createTextNode(label));
  const romaji = romajiNode(stop);
  if (romaji) node.append(romaji);
  return node;
}

function countdownText(predicted, now) {
  if (predicted < now) return "定刻経過・現在位置不明";
  const minutes = Math.ceil((predicted - now) / 60);
  return minutes < 1 ? "まもなく" : minutes < 60 ? `あと${minutes}分`
    : `あと${Math.floor(minutes / 60)}時間${minutes % 60 ? `${minutes % 60}分` : ""}`;
}

// 「いつものバス停」: お気に入り（バス停単位）と、よく開くバス停を
// 覚えておいて、開いた直後に次のバスが見えるようにする。
// ホームのリストはここ1本に統合する（お気に入り専用の一覧は廃止）。
// ☆ のバス停は先頭に固定（ピン留め）し、自動学習分はその後ろに並ぶ。
// 自動学習分の表示は2回以上開いたバス停だけに絞る（1回だけ開いた
// バス停は記録＝count の蓄積は続けるが、ホームには出さない。
// ちょっと調べただけのバス停が残るノイズ対策）。
const usualDisplayMinCount = 2;
const usualKey = "kumamoto-bus-usual";
let usualStops = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(usualKey));
    return Array.isArray(saved) ? saved.filter(e => e && typeof e.name === "string") : [];
  } catch { return []; }
})();
rememberList(usualKey, usualStops);

function recordUsual(target) {
  const name = target.stopName ?? (target.stopId ? stopsById.get(target.stopId)?.name : undefined);
  if (!name || !stopsByName.has(name)) return;
  const entry = usualStops.find(e => e.name === name);
  if (entry) {
    entry.count = (entry.count ?? 1) + 1;
    entry.last = Date.now();
  } else {
    usualStops.push({ name, count: 1, last: Date.now() });
  }
  saveUsualStops();
}

function saveUsualStops() {
  const rank = list => list.sort((a, b) => (b.count - a.count) || (b.last - a.last)).slice(0, 8);
  try {
    usualStops = saveList(usualKey, usualStops, {
      same: (a, b) => a?.name === b?.name,
      update(item, old, latest) {
        // 同じバス停を別タブでも開いた場合は、このタブで増えた回数だけ足す。
        const delta = item.count - (old ? old.count ?? 1 : 0);
        return { ...latest, count: (latest.count ?? 1) + delta, last: Math.max(item.last, latest.last ?? 0) };
      },
      finish: list => rank(list.filter(e => typeof e?.name === "string")),
    });
  } catch { usualStops = rank(usualStops); }
}

// 自動学習分の表示順。編集モードで手動で並べ替えた順序を名前の列で
// 保持し、以後はその順序を優先する（recordUsual が頻度で usualStops を
// 並べ替えても、表示はこちらで決める）。手動順に無いバス停（新しく
// 表示入りした分など）は、従来の頻度順のまま後ろに付く。
const usualOrderKey = "kumamoto-bus-usual-order";
let usualOrder = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(usualOrderKey));
    return Array.isArray(saved) ? saved.filter(name => typeof name === "string") : [];
  } catch { return []; }
})();

function saveUsualOrder() {
  try { localStorage.setItem(usualOrderKey, JSON.stringify(usualOrder)); } catch {}
}

// 学習カードの「消す」で残す削除の記録（localStorage）。記録した名前は
// 自動学習では二度と出さない（何回開いても表示・内部参照の対象に
// しない。本人が明示的に消した意思なので、表示の絞り込みとは別扱い）。
// ☆ を付けたバス停は当然出すので、☆ 付けの時点で記録から外す。
const usualHiddenKey = "kumamoto-bus-usual-hidden";
let usualHidden = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(usualHiddenKey));
    return Array.isArray(saved) ? saved.filter(name => typeof name === "string") : [];
  } catch { return []; }
})();
rememberList(usualHiddenKey, usualHidden);

function saveUsualHidden() {
  try { usualHidden = saveList(usualHiddenKey, usualHidden); } catch {}
}

function isUsualHidden(name) {
  return usualHidden.includes(name);
}

function hideUsual(name) {
  if (isUsualHidden(name)) return;
  usualHidden.push(name);
  saveUsualHidden();
}

function unhideUsual(name) {
  if (!isUsualHidden(name)) return;
  usualHidden = usualHidden.filter(entryName => entryName !== name);
  saveUsualHidden();
}

// 自動学習分を表示順に並べたもの。手動順にある名前が先（その順序
// どおり）、残りは usualStops の並び（頻度順）のまま後ろに付く。
function orderedUsualStops() {
  const rank = new Map(usualOrder.map((name, index) => [name, index]));
  return usualStops
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (rank.get(a.entry.name) ?? Infinity) - (rank.get(b.entry.name) ?? Infinity) || a.index - b.index)
    .map(({ entry }) => entry);
}

// 表示中の自動学習カードの並べ替え。動かした結果の表示順を手動順
// として保存する（表示されていない分の手動順は後ろに残す）。
function moveUsualStop(displayedNames, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= displayedNames.length) return;
  const next = displayedNames.slice();
  [next[index], next[target]] = [next[target], next[index]];
  for (const name of usualOrder) if (!next.includes(name)) next.push(name);
  usualOrder = next;
  saveUsualOrder();
  renderUsual();
}

// 編集モードで自動学習カードに出す操作（上へ・下へ・消す）。
// お気に入り側の moveControls と並び・文言を揃える。
function usualEditControls(names, index) {
  const row = element("div", undefined, "row");
  const up = button("↑", () => moveUsualStop(names, index, -1));
  up.disabled = index === 0;
  up.setAttribute("aria-label", "上へ移動");
  const down = button("↓", () => moveUsualStop(names, index, 1));
  down.disabled = index === names.length - 1;
  down.setAttribute("aria-label", "下へ移動");
  const del = button("消す", () => removeUsual(names[index]));
  del.setAttribute("aria-label", `${names[index]}を消す`);
  row.append(up, down, del);
  return row;
}

// 「最近見たバス停」: 選択したバス停を新しい順に最大5件だけ覚える。
// 頻度ベースの「いつものバス停」とは別物で、検索欄が空の時に
// 検索結果エリアへ出す（さっき見たバス停へすぐ戻れるように）。
const recentKey = "kumamoto-bus-recent";
let recentStops = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(recentKey));
    return Array.isArray(saved) ? saved.filter(name => typeof name === "string") : [];
  } catch { return []; }
})();
rememberList(recentKey, recentStops);

function recordRecent(target) {
  const name = target.stopName ?? (target.stopId ? stopsById.get(target.stopId)?.name : undefined);
  if (!name || !stopsByName.has(name)) return;
  const prepend = list => [name, ...list.filter(entry => entry !== name)].slice(0, 5);
  try { recentStops = saveList(recentKey, recentStops, { finish: prepend }); }
  catch { recentStops = prepend(recentStops); }
}

function clearRecentStops() {
  recentStops = [];
  try { recentStops = saveList(recentKey, recentStops); } catch {}
  renderRecentStops();
}

function renderRecentStops() {
  const list = $("stop-results");
  list.replaceChildren();
  if (!data) return;
  const names = recentStops.filter(name => stopsByName.has(name));
  if (!names.length) return;
  const headingRow = element("div", undefined, "row");
  const clear = button("履歴を消す", () => clearRecentStops());
  clear.classList.add("recent-clear");
  headingRow.append(element("span", "最近見たバス停", "route-heading"), clear);
  listItem(list, headingRow);
  for (const name of names) {
    listItem(list, button(name, () => selectStop({ stopName: name })));
  }
}

// 「いつものバス停」の名前一覧。お気に入り（バス停単位）は
// 明示登録なので件数上限なしで常に対象。自動学習分は別枠で最大3件、
// displayOnly の時だけ usualDisplayMinCount 回以上開いたバス停に絞る。
function usualNameList(displayOnly) {
  const names = [];
  for (const entry of favorites) {
    const favorite = favoriteSelection(entry);
    if (favorite.route !== undefined || favorite.head !== undefined) continue;
    const name = favorite.stopName ?? (favorite.stopId ? stopsById.get(favorite.stopId)?.name : undefined);
    if (name && stopsByName.has(name) && !names.includes(name)) names.push(name);
  }
  // 自動学習分はお気に入りとは別枠で最大3件。バス停お気に入りは
  // 件数上限なしで全部拾う（自分で☆を付けたものを隠さない）。
  let learned = 0;
  for (const entry of orderedUsualStops()) {
    if (learned >= 3) break;
    // 削除の記録があるバス停は自動学習では二度と出さない（枠も消費しない）。
    if (isUsualHidden(entry.name)) continue;
    if (displayOnly && (entry.count ?? 1) < usualDisplayMinCount) continue;
    if (!names.includes(entry.name) && stopsByName.has(entry.name)) {
      names.push(entry.name);
      learned++;
    }
  }
  return names;
}

// 表示用：ホームのカード・かんたんホーム・リアルタイム収集の対象は
// こちら（自動学習分は2回以上開いたバス停だけ）。
function usualNames() {
  return usualNameList(true);
}

// 内部参照用：自動学習分も記録全体から拾う（表示の絞り込み＝最低回数は
// 混ぜない）。ただし削除の記録は本人の意思なので、こちらでも効かせる。
// かんたんモードの声の行き方の出発地フォールバックなど、画面に出ない
// 参照はこちらを使う。
function usualNamesAll() {
  return usualNameList(false);
}

// --- 「今日の帰り」（一時置き）ここから ---
// 帰りのバスを探したら（案内の「帰りを見る」）、その便をホームに
// 残す。ピン留めではなくその日限りの一時置きで、保存は端末内
// （localStorage）だけ。帰りの発車時刻を過ぎたら自動で消え、
// 翌日に持ち越さない（日付の区切りは検索した日。ただし日付を
// またぐ深夜の帰りだけ、翌日3時までを同じ日の続きとして扱う）。
// 保存するのは帰り検索で決まった便そのもの（候補オブジェクトの
// うち再計算に要る項目だけ）で、「あと何分」は開いた時点の時刻
// から数え直す。通常モード・かんたんモードで同じ1つを共有する。
const returnKeepKey = "kumamoto-bus-return-keep-v1";
let returnKeepPlan = null;

// JST の、その日の0時（絶対秒）。
function returnKeepDayStart(seconds) {
  return Math.floor((seconds + jst) / daySeconds) * daySeconds - jst;
}

// 候補（kind と item、walk 種別は walk も）から、カードに出す
// 発車・到着と乗る／降りるバス停を取り出す。形が足りなければ null。
function returnKeepTimes(kind, item, walk) {
  if (!item) return null;
  if (kind === "direct") {
    return { dep: item.dep, arr: item.arr, fromName: item.originName, toName: item.arrStopName };
  }
  if (kind === "transfer") {
    return { dep: item.dep1, arr: item.destArrival, fromName: item.originName, toName: item.arrStopName };
  }
  if (kind === "walk" && walk) {
    return { dep: item.dep1, arr: walk.total, fromName: item.originName, toName: item.arrStopName };
  }
  return null;
}

// 保存用に候補を複製する。再計算に要らないもの（行き先オブジェクトや
// ID 集合など、JSON にできない・すべきでないもの）は落とす。
function sanitizeReturnKeepItem(item) {
  const copy = {};
  for (const [key, value] of Object.entries(item ?? {})) {
    if (key === "destination" || key === "destIds" || key === "returnKeep") continue;
    if (value === undefined) continue;
    copy[key] = value;
  }
  return copy;
}

// 保存できる形に組み立てる。発車が探し始めた時刻より前だったり、
// 探した日の範囲（翌日3時まで）を超える便は「今日の帰り」には
// しない（終バス後の翌日の便などを残さないため）。
function buildReturnKeepPlan(kind, item, walk, startAt) {
  const times = returnKeepTimes(kind, item, walk);
  if (!times || !Number.isFinite(times.dep) || !Number.isFinite(times.arr) ||
      !times.fromName || !times.toName) return null;
  const dayStart = returnKeepDayStart(startAt);
  if (times.dep <= startAt || times.dep >= dayStart + daySeconds + 3 * 3600) return null;
  return {
    v: 1, kind, item: sanitizeReturnKeepItem(item),
    walk: walk ? { ...walk } : null,
    fromName: times.fromName, toName: times.toName,
    dep: times.dep, arr: times.arr, startAt, dayStart,
  };
}

// 保存済みの予定がまだ生きているか。発車時刻を過ぎたものと、
// 探した日の範囲（翌日3時まで）を過ぎたものは失効。
function returnKeepPlanValid(plan, now) {
  return Boolean(plan && plan.v === 1 &&
    typeof plan.fromName === "string" && typeof plan.toName === "string" &&
    Number.isFinite(plan.dep) && Number.isFinite(plan.dayStart) &&
    plan.dep > now && now < plan.dayStart + daySeconds + 3 * 3600);
}

// 保存済みの予定を読む。失効していたら保存自体を消して null。
function loadReturnKeepPlan(now = Date.now() / 1000) {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(returnKeepKey)); } catch {}
  if (!returnKeepPlanValid(saved, now)) {
    if (saved !== null) {
      try { localStorage.removeItem(returnKeepKey); } catch {}
    }
    returnKeepPlan = null;
    return null;
  }
  returnKeepPlan = saved;
  return saved;
}

// 帰り検索で決まった便を保存し、両モードのホームに反映する。
function saveReturnKeepPlan(kind, item, walk, startAt) {
  const plan = buildReturnKeepPlan(kind, item, walk, startAt ?? Date.now() / 1000);
  if (!plan) return null;
  returnKeepPlan = plan;
  try { localStorage.setItem(returnKeepKey, JSON.stringify(plan)); } catch {}
  renderReturnKeep();
  if (simpleMode) renderSimpleHome();
  return plan;
}

// 予定を取り消す（カードの「消す」）。
function clearReturnKeepPlan() {
  returnKeepPlan = null;
  try { localStorage.removeItem(returnKeepKey); } catch {}
  renderReturnKeep();
  if (simpleMode) renderSimpleHome();
}

// カードを開く：保存した便から案内を組み直して開く（探し直しなし）。
// かんたんモードでは大きな帰り表示（simpleView = "return"）へ。
function openReturnKeepPlan() {
  const plan = loadReturnKeepPlan();
  if (!plan) {
    renderReturnKeep();
    return;
  }
  if (simpleMode) {
    simpleView = "return";
    renderSimpleViews();
    $("simple-return-view").scrollIntoView({ block: "start" });
    return;
  }
  if (!data) return;
  const item = { ...plan.item, destination: itineraryReturnDestination(plan.toName) };
  showItinerary(plan.kind, item, plan.walk ?? null);
}

// 通常モードのホームのカード。かんたんモード入口の下・いつもの
// バス停の上に、金の左帯つきで出す。
function renderReturnKeep() {
  const section = $("return-keep-section");
  const box = $("return-keep");
  if (!section || !box) return;
  const plan = loadReturnKeepPlan();
  section.hidden = !plan;
  box.replaceChildren();
  if (!plan) return;
  const now = Date.now() / 1000;
  const card = element("article", undefined, "bus return-keep-card");
  card.setAttribute("role", "button");
  card.setAttribute("tabindex", "0");
  card.setAttribute("aria-label",
    `今日の帰り、${plan.fromName} ${timeText(plan.dep)}発、${plan.toName}行きの行き方を開く`);
  card.addEventListener("click", openReturnKeepPlan);
  card.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openReturnKeepPlan();
    }
  });
  const head = element("div", undefined, "return-keep-head");
  head.append(
    element("span", "今日の帰り", "return-keep-label"),
    element("span", "今日だけ", "return-keep-only"));
  const clear = button("消す", event => {
    event.stopPropagation();
    clearReturnKeepPlan();
  });
  clear.classList.add("return-keep-clear");
  clear.setAttribute("aria-label", "今日の帰りを消す");
  head.append(clear);
  const main = element("div", undefined, "return-keep-main");
  main.append(
    element("time", `${dayPrefixOf(plan.dep, now)}${timeText(plan.dep)}`),
    element("span", "発", "return-keep-hatsu"),
    element("span", countdownText(plan.dep, now), "return-keep-count"));
  card.append(head, main,
    element("p", `${plan.fromName} → ${plan.toName}行き`, "return-keep-route"),
    element("p", `${timeText(plan.arr)} 着${plan.kind === "transfer" ? "・乗り換え1回" : plan.kind === "walk" ? "・降りて歩く" : "・直通"}`, "muted"),
    element("p", "バスの時刻を過ぎたら自動で消えます", "return-keep-note"));
  box.append(card);
}

// --- 「今日の帰り」（一時置き）ここまで ---

// 路線お気に入り（バス停×路線×行き先）。ホームにも次便を出すために、
// stop 単位のお気に入りとは分けて取り出す。
function lineFavorites() {
  const result = [];
  for (const entry of favorites) {
    const favorite = favoriteSelection(entry);
    if (favorite.route === undefined && favorite.head === undefined) continue;
    if (!favorite.stopId || !stopsById.has(favorite.stopId)) continue;
    if (result.some(other => sameFavorite(other, favorite))) continue;
    result.push(favorite);
  }
  return result;
}

// お気に入りカードの並び順。バス停お気に入りと路線お気に入りを
// 1列に並べた順序を localStorage に保持する（未保存時は従来順＝
// バス停お気に入り→路線お気に入り、それぞれ登録順）。
// 自動学習分（usualStops）は対象外で、お気に入りの後ろに従来どおり出す。
const favOrderKey = "kumamoto-bus-fav-order";
let favOrder = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(favOrderKey));
    return Array.isArray(saved) ? saved.filter(id => typeof id === "string") : [];
  } catch { return []; }
})();
rememberList(favOrderKey, favOrder);
let favOrderEditing = false;

function favoriteOrderId(entry) {
  if (entry?.t === "my-route") {
    const key = [entry.from, entry.to];
    if (Number.isInteger(entry.minute)) key.push(entry.minute);
    return `my-route:${JSON.stringify(key)}`;
  }
  const favorite = favoriteSelection(entry);
  if (favorite.route !== undefined || favorite.head !== undefined) {
    return `line:${favorite.stopId ?? ""}:${favorite.route ?? ""}:${favorite.head ?? ""}`;
  }
  const name = favorite.stopName ?? (favorite.stopId ? stopsById.get(favorite.stopId)?.name : undefined);
  return `stop:${name ?? favorite.stopId ?? ""}`;
}

// ホームに出すお気に入りカード（バス停・路線）の一覧を、保存した
// 並び順で返す。並び順に無いカードは従来順のまま後ろに付く。
function orderedFavoriteCards() {
  const cards = [];
  const seenNames = new Set();
  const seenLines = [];
  for (const entry of favorites) {
    const favorite = favoriteSelection(entry);
    if (favorite.route !== undefined || favorite.head !== undefined) continue;
    const name = favorite.stopName ?? (favorite.stopId ? stopsById.get(favorite.stopId)?.name : undefined);
    if (!name || !stopsByName.has(name) || seenNames.has(name)) continue;
    seenNames.add(name);
    cards.push({ kind: "stop", name, id: favoriteOrderId(entry) });
  }
  for (const entry of favorites) {
    const favorite = favoriteSelection(entry);
    if (favorite.route === undefined && favorite.head === undefined) continue;
    if (!favorite.stopId || !stopsById.has(favorite.stopId)) continue;
    if (seenLines.some(other => sameFavorite(other, favorite))) continue;
    seenLines.push(favorite);
    cards.push({ kind: "line", favorite, id: favoriteOrderId(entry) });
  }
  return sortFavoriteCards(cards);
}

function sortFavoriteCards(cards) {
  const rank = new Map(favOrder.map((id, index) => [id, index]));
  return cards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => (rank.get(a.card.id) ?? Infinity) - (rank.get(b.card.id) ?? Infinity) || a.index - b.index)
    .map(({ card }) => card);
}

function moveFavoriteCard(cards, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= cards.length) return;
  const next = cards.slice();
  [next[index], next[target]] = [next[target], next[index]];
  const ids = next.map(card => card.id);
  // 表示されていないお気に入り（上限で隠れた分など）の順序は後ろに残す。
  for (const id of favOrder) if (!ids.includes(id)) ids.push(id);
  favOrder = ids;
  try {
    favOrder = saveList(favOrderKey, ids, { finish(list, changed) {
      if (!changed) return ids;
      // 別タブの並びを保ち、今回入れ替えた2枚だけを動かす。
      const first = list.indexOf(ids[Math.min(index, target)]);
      const second = list.indexOf(ids[Math.max(index, target)]);
      if (second >= 0 && first > second) [list[first], list[second]] = [list[second], list[first]];
      return list;
    } });
  } catch {}
  renderUsual();
}

function moveControls(cards, index) {
  const row = element("div", undefined, "row");
  const up = button("↑", () => moveFavoriteCard(cards, index, -1));
  up.disabled = index === 0;
  up.setAttribute("aria-label", "上へ移動");
  const down = button("↓", () => moveFavoriteCard(cards, index, 1));
  down.disabled = index === cards.length - 1;
  down.setAttribute("aria-label", "下へ移動");
  row.append(up, down);
  return row;
}

// 編集モードでお気に入りカードに出す操作（上へ・下へ・消す）。
// 並べ替えは moveControls のまま、「消す」はお気に入り解除と同じ
// 結果にする（自動学習の記録・削除の記録には触らない。学習分も
// あるバス停なら、解除後は自動学習分として従来どおり出る）。
function favoriteEditControls(cards, index) {
  const row = moveControls(cards, index);
  const card = cards[index];
  const del = button("消す", () => removeFavoriteCard(card));
  const label = card.kind === "my-route" ? `${card.entry.from} → ${card.entry.to}`
    : card.kind === "stop" ? card.name : stopsById.get(card.favorite.stopId)?.name;
  del.setAttribute("aria-label", label ? `${label}のお気に入りを消す` : "お気に入りを消す");
  row.append(del);
  return row;
}

// お気に入りカードの削除（編集モードの「消す」）。バス停・路線とも
// お気に入りから外し、並び順の記録からもそのカードを落とすだけ。
function removeFavoriteCard(card) {
  if (card.kind === "my-route") {
    if (!storeMyRoutes(favorites.filter(entry => favoriteOrderId(entry) !== card.id))) return;
    myRouteReturns.delete(card.id);
  } else if (card.kind === "stop") {
    favorites = favorites.filter(entry => {
      const favorite = favoriteSelection(entry);
      if (favorite.route !== undefined || favorite.head !== undefined) return true;
      const favName = favorite.stopName ?? (favorite.stopId ? stopsById.get(favorite.stopId)?.name : undefined);
      return favName !== card.name;
    });
  } else {
    favorites = favorites.filter(entry => !sameFavorite(favoriteSelection(entry), card.favorite));
  }
  favOrder = favOrder.filter(id => id !== card.id);
  try { favOrder = saveList(favOrderKey, favOrder); } catch {}
  if (card.kind !== "my-route") {
    try { saveFavorites(); } catch {}
  }
  renderUsual();
}

const myRouteReturns = new Set();
const myRouteTimetables = new Map();
let myRouteEditing = false;
let myRouteFrom = null;
let myRouteDestinations = null;
let myRouteDraft = null;
let myRouteListSignature = "";
let myRoutePaints = [];

function myRouteFavorites() {
  const cards = new Map();
  for (const entry of favorites) {
    if (entry?.t !== "my-route" || typeof entry.from !== "string" ||
        typeof entry.to !== "string" || !entry.from || !entry.to || entry.from === entry.to) continue;
    const id = favoriteOrderId(entry);
    cards.set(id, { kind: "my-route", entry, id });
  }
  return sortFavoriteCards([...cards.values()]);
}

function myRouteDirection(card) {
  const { from, to } = card.entry;
  return myRouteReturns.has(card.id) ? { from: to, to: from } : { from, to };
}

function storeMyRoutes(next) {
  const status = $("my-route-view").hidden ? $("favorites-edit-status") : $("my-route-status");
  const previous = favorites;
  favorites = next;
  try {
    saveFavorites();
    status.textContent = "";
    return true;
  } catch {
    favorites = previous;
    status.textContent = "この端末ではお気に入りを保存できません。";
    return false;
  }
}

// 時刻選択と定刻の照合では、すでに出た便も含む一日分を使う。
function myRouteBuses(from, to, now, scheduleStart = null) {
  const originIds = stopsByName.get(from) ?? [];
  const destinations = new Set(stopsByName.get(to) ?? []);
  if (!originIds.length || !destinations.size) return [];
  const isTimetable = scheduleStart !== null;
  const midnight = scheduleStart ?? (Math.floor((now + jst) / daySeconds) * daySeconds - jst);
  const days = [serviceDay(midnight - daySeconds), serviceDay(midnight)];
  const ridesByKey = new Map();
  // 同じ便に複数の乗車候補がある場合、これから乗れる最も早い候補を優先する。
  function shouldKeepRide(bus, existing) {
    if (!existing) return true;
    return (existing.bus.predicted < now && bus.predicted >= now) ||
      (bus.predicted >= now && bus.predicted < existing.bus.predicted);
  }
  for (const originId of originIds) {
    for (const bus of busesAtStop(originId, { destinations }, days)) {
      if (bus.scheduled >= midnight + daySeconds ||
          (isTimetable ? bus.scheduled < midnight :
            bus.predicted < now && !unconfirmedDeparture(bus, now) && !recentRtDeparture(bus, now))) continue;
      const alightPosition = data.trips[bus.index].findIndex(([index, , noDrop], position) =>
        position > bus.position && noDrop !== 1 && destinations.has(data.stops[index].id));
      if (alightPosition < 0 || (!isTimetable && vehiclePassedStop(bus))) continue;
      const rideKey = `${bus.day.start}|${bus.index}` + (isTimetable ? `|${bus.scheduled}` : "");
      const existing = ridesByKey.get(rideKey);
      if (shouldKeepRide(bus, existing)) {
        ridesByKey.set(rideKey, { bus, alightPosition });
      }
    }
  }
  return [...ridesByKey.values()].sort((a, b) =>
    a.bus.predicted - b.bus.predicted || a.bus.scheduled - b.bus.scheduled);
}

function myRouteTimetable(from) {
  const ids = stopsByName?.get(from);
  if (!fullLoaded || fullLoadFailed) return fullLoadFailed ? "failed" : "loading";
  if (!ids) return "ready";
  const existing = myRouteTimetables.get(from);
  if (existing?.source === data) return existing.status;
  const pending = ensureStopDepartures(ids);
  const entry = { source: data, status: pending ? "loading" : "ready" };
  myRouteTimetables.set(from, entry);
  if (pending) {
    const finish = ok => {
      entry.status = ok && routeInfoReady ? "ready" : "failed";
      if ($("favorites-view").hidden && $("my-route-view").hidden) return;
      renderFavoritesView();
      if (entry.status === "ready") void refreshRealtime();
    };
    pending.then(finish, () => finish(false));
  }
  return entry.status;
}

function hasMyRouteTime(card) {
  return Number.isInteger(card.entry.minute) && !myRouteReturns.has(card.id);
}

function myRouteUsual(card, now) {
  const { from, to, minute, routeHint } = card.entry;
  if (!hasMyRouteTime(card)) return null;
  const start = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const target = start + minute * 60;
  // 同じ差なら時刻以降を優先し、同時刻の便だけ路線で選ぶ。
  const rank = ({ bus }) => Math.abs(bus.scheduled - target) * 4 +
    (bus.scheduled < target ? 2 : 0) + (data.routes[bus.route] === routeHint ? 0 : 1);
  return myRouteBuses(from, to, now, start)
    .filter(({ bus }) => Math.abs(bus.scheduled - target) <= 60 * 60)
    .reduce((best, ride) => !best || rank(ride) < rank(best) ? ride : best, null);
}

function myRouteDeparted(ride, now) {
  return ride.bus.predicted < now || vehiclePassedStop(ride.bus);
}

function myRouteRealtimeBuses(now) {
  if (!$("my-route-cards") || $("favorites-view").hidden) return [];
  return myRouteFavorites().flatMap(card => {
    const { from, to } = myRouteDirection(card);
    const timetable = myRouteTimetables.get(from);
    if (!timetable || timetable.source !== data || timetable.status !== "ready") return [];
    const rides = myRouteBuses(from, to, now);
    const upcoming = rides.filter(({ bus }) => bus.predicted >= now).slice(0, 4);
    const recent = rides.filter(({ bus }) => bus.predicted < now);
    const tracked = [...upcoming, ...recent];
    const usual = myRouteUsual(card, now);
    if (usual && !myRouteDeparted(usual, now) && !tracked.some(({ bus }) =>
      bus.day.start === usual.bus.day.start && bus.index === usual.bus.index)) tracked.push(usual);
    return tracked.map(({ bus }) => bus);
  });
}

function myRouteNumber(route) {
  return data.routes[route]?.match(/^([A-Za-z]\d+(?:-\d+)*(?:\/[A-Za-z]\d+(?:-\d+)*)*)：/)?.[1] ?? "";
}

function myRouteBadge(number) {
  return element("span", number, "my-route-number");
}

function appendMyRouteCard(box, cards, index) {
  const card = cards[index];
  const article = element("article", undefined, "my-route-card");
  const title = element("h3");
  const times = element("div");

  const reverse = button("⇅ 帰りを見る", event => {
    event.stopPropagation();
    if (myRouteReturns.has(card.id)) myRouteReturns.delete(card.id);
    else myRouteReturns.add(card.id);
    const { from } = myRouteDirection(card);
    if (myRouteTimetables.get(from)?.status === "failed") myRouteTimetables.delete(from);
    paint(Date.now() / 1000);
    void refreshRealtime();
  });
  reverse.classList.add("my-route-reverse");
  let departed = false;
  function canOpen(from, to) {
    return !departed && !myRouteEditing && stopsByName?.has(from) && stopsByName.has(to);
  }
  function openDetails() {
    const { from, to } = myRouteDirection(card);
    if (!canOpen(from, to)) return;
    const now = Date.now() / 1000;
    let ride;
    if (myRouteTimetable(from) === "ready") {
      const usual = myRouteUsual(card, now);
      if (usual && myRouteDeparted(usual, now)) return;
      ride = usual || myRouteBuses(from, to, now).find(({ bus }) => bus.predicted >= now);
    }
    openMyRouteDetails(from, to, ride);
  }
  article.addEventListener("click", openDetails);
  title.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openDetails();
  });
  article.append(title, times);
  if (!hasMyRouteTime(card)) {
    const actions = element("div", undefined, "my-route-actions");
    actions.append(reverse);
    article.append(actions);
  }
  if (myRouteEditing) article.append(favoriteEditControls(cards, index));
  box.append(article);
  const badgeRow = element("div");
  badgeRow.style.marginBottom = ".4rem";
  let timingSignature;
  function paint(now) {
    const { from, to } = myRouteDirection(card);
    title.textContent = `${from} → ${to}`;
    reverse.textContent = myRouteReturns.has(card.id) ? "⇅ 行きを見る" : "⇅ 帰りを見る";
    const status = myRouteTimetable(from);
    const upcoming = status === "ready"
      ? myRouteBuses(from, to, now).filter(({ bus }) => bus.predicted >= now) : [];
    const usual = status === "ready" ? myRouteUsual(card, now) : null;
    departed = Boolean(usual && myRouteDeparted(usual, now));
    article.classList.toggle("is-departed", departed);
    const next = usual || upcoming[0];
    const following = usual ? upcoming.find(({ bus }) => departed || bus.predicted > usual.bus.predicted) : upcoming[1];
    const enabled = Boolean(canOpen(from, to));
    article.classList.toggle("is-clickable", enabled);
    title.tabIndex = enabled ? 0 : -1;
    title.setAttribute("role", enabled ? "button" : "heading");
    const message = status === "failed" ? "発車時刻のデータを読み込めませんでした。"
      : status === "loading" ? "発車時刻のデータを読み込んでいます…"
      : "本日の残りの便はありません。";
    const countdown = next ? countdownText(next.bus.predicted, now).replace(/^あと(\d+)分$/, "あと $1 分") : "";
    const format = ({ bus }) => `${dayPrefixOf(bus.predicted, now)}${timeText(bus.predicted)} 発`;
    const departure = usual ? `${timeText(usual.bus.scheduled)} 発` : next ? format(next) : "";
    const delay = next?.bus.live && next.bus.delay !== null && next.bus.delay >= 0 ? `（${delayText(next.bus.delay)}）` : "";
    const later = following ? `${usual ? "次のバス" : "その次"} ${format(following)}` : "";
    const label = departed && unconfirmedDeparture(usual.bus, now) ? "定刻経過・現在位置不明"
      : departed ? "今日のいつもの便は出ました" : usual ? "いつもの便"
      : status === "ready" && hasMyRouteTime(card) ? "今日はいつもの便はありません" : "";
    const number = next ? myRouteNumber(next.bus.route) : "";
    const laterNumber = following ? myRouteNumber(following.bus.route) : "";
    const signature = JSON.stringify([message, label, countdown, departure, delay, later, number, laterNumber]);
    if (signature === timingSignature) return;
    timingSignature = signature;
    if (!departed && number) {
      badgeRow.replaceChildren(myRouteBadge(number));
      if (!badgeRow.parentNode) article.prepend(badgeRow);
    } else {
      badgeRow.remove();
    }
    times.replaceChildren();
    if (label) times.append(element("p", label));
    if (!next) {
      times.append(element("p", message, "muted"));
      return;
    }
    const row = element("p", undefined, "my-route-time");
    row.append(element("strong", countdown), element("span", departure + delay));
    if (!departed) times.append(row);
    if (later) {
      const laterRow = element("p", later, usual ? "my-route-next" : "");
      if (laterNumber) laterRow.append(myRouteBadge(laterNumber));
      times.append(laterRow);
    }
  }
  return paint;
}

function renderFavoritesView() {
  if ($("my-route-view")?.hidden === false) {
    if (myRouteFrom && !myRouteDestinations && !myRouteDraft) showMyRouteStops();
    if (myRouteDraft && !myRouteDraft.ready) showMyRouteChoices(Date.now() / 1000);
    return;
  }
  const box = $("my-route-cards");
  if (!box || $("favorites-view").hidden) return;
  const routes = myRouteFavorites();
  const stops = data ? orderedFavoriteCards().filter(card => card.kind === "stop") : [];
  if (!routes.length && !stops.length) myRouteEditing = false;
  const edit = $("my-route-edit");
  edit.hidden = !routes.length && !stops.length;
  edit.textContent = myRouteEditing ? "完了" : "編集";
  edit.setAttribute("aria-pressed", String(myRouteEditing));
  $("my-route-add").disabled = !data;
  const now = Date.now() / 1000;
  const signature = JSON.stringify([myRouteEditing, routes.map(card => card.id)]);
  if (signature !== myRouteListSignature) {
    myRouteListSignature = signature;
    box.replaceChildren();
    myRoutePaints = routes.map((_, index) => appendMyRouteCard(box, routes, index));
  }
  for (const paint of myRoutePaints) paint(now);
  const legacy = $("favorites-stops");
  legacy.replaceChildren();
  stops.forEach((card, index) => {
    const editControls = myRouteEditing ? favoriteEditControls(stops, index) : null;
    appendStopCard(legacy, card.name, now, myRouteEditing, editControls, () => {
      selectStop({ stopName: card.name });
    }, false);
  });
}

function resetMyRouteForm(open = false) {
  const form = $("my-route-form");
  if (!form) return;
  myRouteFrom = null;
  myRouteDestinations = null;
  myRouteDraft = null;
  $("my-route-search").hidden = false;
  $("my-route-picker").hidden = true;
  $("my-route-query").disabled = false;
  form.hidden = !open;
  $("my-route-query").value = "";
  $("my-route-query-label").textContent = "乗るバス停名を入力";
  $("my-route-search-results").replaceChildren();
  $("my-route-clear").hidden = true;
  $("my-route-more").textContent = "";
  $("my-route-status").textContent = "";
}

$("my-route-add")?.addEventListener("click", () => {
  resetMyRouteForm(true);
  openBottomView("my-route-view", "bottom-favorites", "my-route-query");
});
$("my-route-cancel")?.addEventListener("click", () => {
  openFavoritesView();
  $("my-route-add").focus();
});
$("my-route-edit")?.addEventListener("click", () => {
  myRouteEditing = !myRouteEditing;
  renderFavoritesView();
});
$("my-route-form")?.addEventListener("submit", event => {
  event.preventDefault();
  const first = $("my-route-search-results").querySelector("button");
  if (!first) return;
  first.focus({ preventScroll: true });
  first.scrollIntoView({ block: "nearest" });
});
$("my-route-clear")?.addEventListener("click", () => {
  $("my-route-query").value = "";
  $("my-route-query").focus();
  showMyRouteStops();
});
$("my-route-query")?.addEventListener("input", showMyRouteStops);

// 全曜日の発車行から、乗車位置より後で降車できる停留所を集める。
function myRouteDirectStops(from) {
  const names = new Set();
  for (const id of stopsByName.get(from) ?? []) {
    for (const rows of Object.values(data.times[id] ?? {})) {
      for (const [minutes, , , index] of rows) {
        const calls = data.trips[index];
        if (!calls) continue;
        const position = calls.findIndex(([stop, time]) =>
          data.stops[stop].id === id && time === minutes);
        if (position < 0) continue;
        for (let i = position + 1; i < calls.length; i++) {
          const [stop, , noDrop] = calls[i];
          if (noDrop !== 1) names.add(data.stops[stop].name);
        }
      }
    }
  }
  names.delete(from);
  return names;
}

// 同じ名前の乗り場は、最もよく一致する読みで順位を決める。
function searchMyRouteStops(query, destinations) {
  const q = normalize(query);
  const byName = new Map();
  if (q && stopSearch) {
    for (const { stop, nameKey, yomiKey } of stopSearch) {
      const name = stop.name;
      if (destinations && !destinations.has(name)) continue;
      if (!nameKey.includes(q) && !yomiKey.includes(q)) continue;
      const rank = nameKey === q || yomiKey === q ? 0
        : nameKey.startsWith(q) || yomiKey.startsWith(q) ? 1 : 2;
      const previous = byName.get(name);
      if (previous) {
        previous.rank = Math.min(previous.rank, rank);
        if (stop.district) previous.districts.add(stop.district);
        continue;
      }
      const base = name.split(/[（(]/, 1)[0];
      const districts = new Set(stop.district ? [stop.district] : []);
      byName.set(name, { name, base, rank, districts });
    }
  }
  // 同順位では最初に現れた順を保ち、括弧の前が同じものをまとめる。
  const groups = [new Map(), new Map(), new Map()];
  for (const item of byName.values()) {
    const group = groups[item.rank];
    if (!group.has(item.base)) group.set(item.base, []);
    group.get(item.base).push(item);
  }
  const matches = [];
  for (const group of groups) {
    for (const items of group.values()) {
      matches.push(...items);
      if (matches.length >= 8) return { matches: matches.slice(0, 8), more: byName.size > 8 };
    }
  }
  return { matches, more: false };
}

function positionMyRouteResults() {
  const input = $("my-route-query");
  if (document.activeElement !== input) return;
  const row = $("my-route-search-results").children[2] || $("my-route-search-results").lastElementChild;
  if (!row) return;
  const viewport = window.visualViewport;
  const top = viewport ? viewport.offsetTop : 0;
  const bottom = Math.min(top + (viewport ? viewport.height : window.innerHeight),
    $("bottom-bar").getBoundingClientRect().top);
  const bar = input.parentNode;
  const rect = bar.getBoundingClientRect();
  const rowBottom = row.getBoundingClientRect().bottom;
  // 入力のたびに scrollIntoView を呼ぶと iOS で入力欄のフォーカスが
  // 外れることがあるため、ウィンドウのスクロール量だけをずらす。
  if (rect.top < top) window.scrollBy(0, rect.top - top);
  else if (rowBottom > bottom) window.scrollBy(0, rowBottom - bottom);
}
window.visualViewport?.addEventListener("resize", positionMyRouteResults);

function showMyRouteStops() {
  const results = $("my-route-search-results");
  results.replaceChildren();
  const query = $("my-route-query").value;
  $("my-route-clear").hidden = !query;
  $("my-route-more").textContent = "";
  if (myRouteFrom && !myRouteDestinations) {
    const status = myRouteTimetable(myRouteFrom);
    if (status !== "ready") {
      if (query.trim()) listItem(results, status === "loading"
        ? "時刻表を読み込んでいます…" : "時刻表を読み込めませんでした。");
      return;
    }
    myRouteDestinations = myRouteDirectStops(myRouteFrom);
  }
  if (!query.trim()) return;
  const { matches, more } = searchMyRouteStops(query, myRouteFrom ? myRouteDestinations : null);
  if (more) $("my-route-more").textContent = "先頭8件を表示中。続きを入力すると絞れます";
  if (!matches.length) listItem(results, "該当するバス停が見つかりませんでした。");
  for (const { name, base, districts } of matches) {
    const choice = button(base, () => {
      if (!myRouteFrom) {
        myRouteFrom = name;
        $("my-route-query-label").textContent = `降りるバス停名を入力（${name}から）`;
        $("my-route-query").value = "";
        $("my-route-query").focus();
        showMyRouteStops();
        return;
      }
      myRouteDraft = { from: myRouteFrom, to: name };
      $("my-route-search").hidden = true;
      $("my-route-query").disabled = true;
      $("my-route-picker").hidden = false;
      $("my-route-pair").textContent = `${myRouteFrom} → ${name}`;
      $("my-route-pair").focus();
      showMyRouteChoices(Date.now() / 1000);
    });
    if (base !== name) choice.append(element("strong", name.slice(base.length)));
    if (districts.size > 1) choice.append(element("small", " " + [...districts].join("・")));
    listItem(results, choice);
  }
  positionMyRouteResults();
}

function myRouteClock(minute) {
  return `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
}

function selectMyRouteTime(rides, selected) {
  const list = $("my-route-rides");
  list.replaceChildren();
  for (const node of $("my-route-minutes").children) node.setAttribute("aria-pressed", String(node === selected));
  $("my-route-no-time").setAttribute("aria-pressed", String(!rides));
  $("my-route-status").textContent = "";

  function choose(ride, pressed) {
    myRouteDraft.choice = ride;
    for (const node of list.children) node.setAttribute("aria-pressed", String(node === pressed));
    $("my-route-save").disabled = Boolean(rides && !ride);
    $("my-route-selection").textContent = ride ? ride.label : rides ? "便を選んでください" : "";
  }
  if (rides && rides.length > 1) {
    for (const ride of rides) {
      const node = button(ride.label, () => choose(ride, node), false);
      list.append(node);
    }
    choose(null);
  } else {
    choose(rides ? rides[0] : null);
  }
}

function showMyRouteChoices(now) {
  const { from, to } = myRouteDraft;
  const hours = $("my-route-hours");
  const minutes = $("my-route-minutes");
  const count = $("my-route-count");
  $("my-route-hour").textContent = "";
  hours.replaceChildren();
  minutes.replaceChildren();
  selectMyRouteTime(null);
  const status = myRouteTimetable(from);
  if (status === "loading") {
    count.textContent = "発車時刻を読み込んでいます…";
    return;
  }
  myRouteDraft.ready = true;
  if (status === "failed") {
    count.textContent = "発車時刻を読み込めませんでした。";
    return;
  }
  const today = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const byMinute = new Map();
  for (let offset = 0; offset < 7 && !byMinute.size; offset++) {
    const start = today + offset * daySeconds;
    const day = serviceDay(start);
    if (day.weekday >= 5 || jpHolidays.has(day.key)) continue;
    for (const { bus } of myRouteBuses(from, to, now, start)) {
      const minute = (bus.scheduled - start) / 60;
      const routeHint = data.routes[bus.route];
      const label = `${myRouteClock(minute)}　${myRouteNumber(bus.route) || routeHint}　${data.heads[bus.head]}行き`;
      if (!byMinute.has(minute)) byMinute.set(minute, []);
      byMinute.get(minute).push({ minute, routeHint, label });
    }
  }
  if (!byMinute.size) {
    count.textContent = "平日の便が見つかりませんでした。";
    return;
  }
  const choices = [...byMinute.keys()].sort((a, b) => a - b);
  const available = [...new Set(choices.map(minute => Math.floor(minute / 60)))];
  const current = Math.floor((now - today) / 3600);
  const initial = available.reduce((a, b) => Math.abs(a - current) <= Math.abs(b - current) ? a : b);
  function chooseHour(hour) {
    minutes.replaceChildren();
    available.forEach((value, index) => hours.children[index].setAttribute("aria-pressed", String(value === hour)));
    if ($("my-route-save").disabled) selectMyRouteTime(null);
    else $("my-route-rides").replaceChildren();
    const group = choices.filter(minute => Math.floor(minute / 60) === hour);
    count.textContent = `② いつもの便（${hour}時台）`;
    $("my-route-hour").textContent = String(hour);
    for (const minute of group) {
      const rides = byMinute.get(minute);
      const node = button(String(minute % 60).padStart(2, "0"),
        () => selectMyRouteTime(rides, node), rides.includes(myRouteDraft.choice));
      node.setAttribute("aria-label", `${myRouteClock(minute)}発、${rides.length}本`);
      minutes.append(node);
    }
  }
  for (const hour of available) hours.append(button(`${hour}時台`, () => chooseHour(hour)));
  chooseHour(initial);
}

$("my-route-no-time")?.addEventListener("click", () => selectMyRouteTime(null));
$("my-route-save")?.addEventListener("click", () => {
  if (!myRouteDraft || $("my-route-save").disabled) return;
  const { from, to, choice } = myRouteDraft;
  const entry = { t: "my-route", from, to };
  if (choice) Object.assign(entry, { minute: choice.minute, routeHint: choice.routeHint });
  const id = favoriteOrderId(entry);
  if (myRouteFavorites().some(card => card.id === id)) {
    $("my-route-status").textContent = "この組み合わせは登録済みです。";
    return;
  }
  if (!storeMyRoutes([...favorites, entry])) return;
  openFavoritesView();
  $("my-route-cards").lastElementChild?.scrollIntoView({ block: "center" });
});

function removeUsual(name) {
  usualStops = usualStops.filter(e => e.name !== name);
  saveUsualStops();
  usualOrder = usualOrder.filter(entryName => entryName !== name);
  saveUsualOrder();
  // 消したバス停は自動学習で再び出さないよう、削除の記録を残す。
  hideUsual(name);
  favorites = favorites.filter(entry => {
    const favorite = favoriteSelection(entry);
    if (favorite.route !== undefined || favorite.head !== undefined) return true;
    const favName = favorite.stopName ?? (favorite.stopId ? stopsById.get(favorite.stopId)?.name : undefined);
    return favName !== name;
  });
  try { saveFavorites(); } catch {}
  renderUsual();
}

function appendStopCard(box, name, now, editing = false, move = null, onOpen = () => selectStop({ stopName: name }), showRemove = true) {
  const card = element("article", undefined, "bus");
  const titleRow = element("div", undefined, "row");
  const nameStop = stopsById.get(stopsByName.get(name)?.[0]);
  // 編集モードではタップでバス停を開かない。
  const title = stopNameButton(nameStop, name, editing ? () => {} : onOpen);
  title.classList.add("usual-title");
  titleRow.append(title);
  if (!editing && showRemove) titleRow.append(button("消す", () => removeUsual(name)));
  card.append(titleRow);
  if (move) card.append(move);
  // 初回の転送を抑えるため、ホームは先行分だけで表示し、全便分はバス停を開いた時に読む。
  const pending = fullLoaded && !fullLoadFailed && ensureStopDeparturesFirst(stopsByName.get(name) ?? [], true);
  if (!fullLoaded || fullLoadFailed || pending) {
    if (!fullLoadFailed) card.append(skeletonRows(2));
    card.append(element("p", fullLoadFailed
      ? "発車時刻のデータを読み込めませんでした。"
      : "発車時刻のデータを読み込んでいます…", "muted"));
    if (pending) pending.then(() => { if (card.isConnected) {
      renderUsual();
      void refreshRealtime();
    } });
    box.append(card);
    return;
  }
  const { matches, midnight } = matchingBuses({ stopName: name }, now);
  const remaining = matches.filter(bus => keepDeparture(bus, now));
  const upcoming = remaining
    .sort((a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled).slice(0, 3);
  // 終バス警告：今日の残り便が終バスだけ、または最後の便まで30分以内なら出す。
  const todayRemaining = remaining.filter(bus => bus.day.start <= midnight && bus.predicted >= now);
  if (todayRemaining.length) {
    const last = lastDepartures(todayRemaining);
    const onlyLastLeft = todayRemaining.every(bus => isLastDeparture(bus, last));
    const lastDeparture = Math.max(...todayRemaining.map(bus => bus.predicted));
    if (onlyLastLeft || lastDeparture - now <= 30 * 60) {
      card.append(element("p", "終バス間近", "last-soon"));
    }
  }
  if (!upcoming.length) card.append(element("p", "本日の残りの便はありません。", "muted"));
  let pendingGroup = false;
  for (const bus of upcoming) {
    const pending = bus.predicted < now;
    if (pending && !pendingGroup) card.append(element("p", "定刻経過・現在位置不明", "muted"));
    pendingGroup = pending;
    const row = element("div", undefined, "row");
    // あと○分は時刻のそばに置き、行き先はその後ろに1回だけ出す
    // （承認済みプレビュー 2026-12-06）。
    row.append(
      element("time", nextDayPrefix(bus, midnight) + timeText(bus.predicted)),
      ...(pending ? [] : [element("span", countdownText(bus.predicted, now), "cd")]),
      element("span", `${data.heads[bus.head]}行き`, "dest"),
    );
    // 「予測」ラベルは出さない（本人決定 2026-12-09：このカードは次の
    // バスの時刻が分かればよく、予測かどうかの区別は定刻と見比べる
    // 詳細画面の役目。時刻そのものは予測時刻のまま）。
    card.append(row);
  }
  box.append(card);
}

function appendLineCard(box, favorite, now, editing = false, move = null) {
  const stop = stopsById.get(favorite.stopId);
  const card = element("article", undefined, "bus");
  const titleRow = element("div", undefined, "row");
  // 編集モードではタップでバス停を開かない。
  const title = stopNameButton(stop, stopLabel(stop), editing ? () => {} : () => selectStop({ ...favorite }));
  title.classList.add("usual-title");
  titleRow.append(title);
  card.append(titleRow);
  if (move) card.append(move);
  // 初回の転送を抑えるため、ホームは先行分だけで表示し、全便分はバス停を開いた時に読む。
  const pending = fullLoaded && !fullLoadFailed && ensureStopDeparturesFirst(targetStopIds(favorite) ?? [], true);
  // 路線名・行き先名は路線情報の到着後にだけ出す（未着の間に
  // 欠けたラベルを出さない。到着は pending 側で待って描き直す）。
  if (!pending && fullLoaded && !fullLoadFailed) {
    const rawRoute = String(data.routes[favorite.route] ?? "");
    const [routeName, ...viaParts] = rawRoute.split("：");
    const chainOnly = !viaParts.length && rawRoute.includes("→");
    const headName = favorite.head !== undefined ? data.heads[favorite.head] : undefined;
    const line = headName
      ? (!routeName || chainOnly ? `${headName}行き` : `${routeName} ／ ${headName}行き`)
      : routeName;
    if (line) card.append(element("p", line, "line"));
  }
  if (!fullLoaded || fullLoadFailed || pending) {
    if (!fullLoadFailed) card.append(skeletonRows(2));
    card.append(element("p", fullLoadFailed
      ? "発車時刻のデータを読み込めませんでした。"
      : "発車時刻のデータを読み込んでいます…", "muted"));
    if (pending) pending.then(() => { if (card.isConnected) {
      renderUsual();
      void refreshRealtime();
    } });
    box.append(card);
    return;
  }
  const { matches, midnight } = matchingBuses(favorite, now);
  const upcoming = matches.filter(bus => keepDeparture(bus, now))
    .sort((a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled).slice(0, 3);
  if (!upcoming.length) card.append(element("p", "本日の残りの便はありません。", "muted"));
  let pendingGroup = false;
  for (const bus of upcoming) {
    const pending = bus.predicted < now;
    if (pending && !pendingGroup) card.append(element("p", "定刻経過・現在位置不明", "muted"));
    pendingGroup = pending;
    const row = element("div", undefined, "row");
    // 行き先は上の系統行（.line）に1回だけ出す。時刻行では繰り返さず、
    // あと○分を時刻のそばに置く（承認済みプレビュー 2026-12-06）。
    row.append(
      element("time", nextDayPrefix(bus, midnight) + timeText(bus.predicted)),
      ...(pending ? [] : [element("span", countdownText(bus.predicted, now), "cd")]),
    );
    // 「予測」ラベルは出さない（appendStopCard と同じ。本人決定 2026-12-09）。
    card.append(row);
  }
  box.append(card);
}

const homeSettingsGuard = makeGenerationGuard();

async function paintHomeSettings() {
  const edit = $("settings-home-edit");
  if (!edit) return;
  const gen = homeSettingsGuard.next();
  const registered = Boolean(await loadHomePlace());
  if (!homeSettingsGuard.isCurrent(gen)) return;
  $("settings-home-status").textContent = registered ? "登録済み" : "未登録";
  edit.textContent = registered ? "自宅を変更する" : "自宅を登録する";
  edit.disabled = false;
}

async function returnHome() {
  if (simpleMode) {
    if (loadReturnKeepPlan()) return applySimpleMode(true, false, "return");
    simpleVoicePhase = "searching";
    simpleVoiceMessage = "自宅を確認しています…";
    simpleVoiceResult = { goingHome: true };
    applySimpleMode(true, false, "voice");
    const request = simpleVoiceRequest;
    const home = await loadHomePlace();
    if (!simpleMode || request !== simpleVoiceRequest || simpleView !== "voice") return;
    if (!home) return applySimpleMode(true, false, "return");
    return simpleVoiceShowPlace({ label: "自宅", lat: home.lat, lon: home.lon }, request, null, true);
  }
  const tab = $("bottom-return");
  selectBottomTab(tab);
  const home = await loadHomePlace();
  if (tab.getAttribute("aria-current") !== "true") return;
  if (!home) {
    openSettingsView("settings-home-title");
    return;
  }
  showHomeView();
  if (!data) return;
  restoreBeforeReturn = saveRouteBeforeReturn();
  // 帰るだけの画面に、前に探した施設の候補は残さない（本人の指摘
  // 2026-12-13「自宅に帰りたいんだから」）。候補は #places に残った
  // まま showNearby が上書きしないため、ここで消す。
  $("places")?.replaceChildren();
  // 帰る画面ではホームの入口類（当番医・防災・運行情報・かんたん
  // モード・いつものバス停）は出さない（本人の指摘 2026-12-14）。
  // 隠す対象は style.css の #home-view.gohome ルール側で持つ。
  $("home-view")?.classList.add("gohome");
  showNearby({ label: home.name, lat: home.lat, lon: home.lon }, { privateHome: true });
  $("route-panel").scrollIntoView({ block: "start" });
}

$("bottom-return")?.addEventListener("click", returnHome);
$("settings-home-edit")?.addEventListener("click", openHomePlaceModal);

const homePlaceGuard = makeGenerationGuard();

function openHomePlaceModal(source) {
  const modal = $("home-place-modal");
  if (!modal.hidden) return;
  modal.hidden = false;
  lockBodyScroll();
  $("home-place-close").focus();
  void renderHomePlace(source === "simple-home-stop");
}

function closeHomePlaceModal() {
  const modal = $("home-place-modal");
  if (modal.hidden) return;
  modal.hidden = true;
  homePlaceGuard.invalidate();
  $("home-place-content").replaceChildren();
  unlockBodyScroll();
  $("settings-home-edit").focus();
}

$("home-place-close").addEventListener("click", closeHomePlaceModal);

// 表示を選ぶまでは自宅の最寄りバス停名を DOM に置かない。
function homeNearestStopLine(nearest) {
  const line = element("p", "最寄りバス停：", "family-note");
  let nameVisible = false;
  const veil = button("", () => {
    nameVisible = !nameVisible;
    veil.textContent = nameVisible ? nearest.name : "";
    veil.setAttribute("data-shown", nameVisible ? "true" : "false");
    veil.setAttribute("aria-expanded", nameVisible ? "true" : "false");
  });
  veil.className = "home-nearest-veil";
  veil.setAttribute("data-shown", "false");
  veil.setAttribute("aria-expanded", "false");
  veil.setAttribute("aria-label", "最寄りバス停の名前を表示");
  line.append(veil);
  return line;
}

function showHomeStopEditor(box, status) {
  const results = element("div", undefined, "family-board-results");
  const showStops = stops => {
    results.replaceChildren();
    status.textContent = !stops ? "現在地を使えませんでした。名前で探してください。"
      : stops.length ? "自宅のバス停を選んでください。" : "該当するバス停が見つかりませんでした。";
    for (const stop of stops || []) {
      const stopButton = button(familyStopButtonLabel(stop), () => {
        if (!saveSimpleHomeStop(stop)) {
          status.textContent = "バス停を保存できませんでした。";
          return;
        }
        paintSimpleHomeStop();
        closeHomePlaceModal();
      });
      stopButton.className = "family-board-result-btn";
      results.append(stopButton);
    }
  };
  const form = familyStopSearchForm({
    placeholder: "例：帯山中学前",
    ariaLabel: "自宅のバス停の名前",
    guard: homePlaceGuard,
    onSearch: query => showStops(familySearchBoardStops(query)),
    onNearby: showStops,
  });
  box.replaceChildren(form, status, results, button("変更をやめる", () => renderHomePlace(true)));
}

async function renderHomePlace(editStop = false) {
  const box = $("home-place-content");
  if (!box) return;
  const generation = homePlaceGuard.next();
  box.replaceChildren(element("p", "読み込んでいます…", "muted"));
  // 家族から受け取ったバス停と、本人が登録した自宅の位置は別々に保存する。
  const home = editStop ? loadSimpleHomeStop() : await loadHomePlace();
  if (!homePlaceGuard.isCurrent(generation)) return;
  box.replaceChildren();
  if (!home) {
    showHomePlaceEditor(box);
    return;
  }
  const panel = element("div", undefined, "route-group");
  // 見出しはモーダルの題（自宅）と重なるので置かない。
  const nearest = editStop ? home : data?.stops ? nearestHomeStop(home) : null;
  if (nearest?.name) panel.append(homeNearestStopLine(nearest));
  const status = element("p", "", "family-board-none home-place-delete-status");
  status.setAttribute("role", "status");
  const remove = button("削除", async () => {
    change.disabled = true;
    remove.disabled = true;
    try {
      if (editStop) {
        if (!saveSimpleHomeStop(null)) throw new Error("自宅のバス停を削除できませんでした");
        paintSimpleHomeStop();
        closeHomePlaceModal();
        return;
      }
      await clearHomePlace();
      refreshHomeReturnButtons();
      if (homePlaceGuard.isCurrent(generation)) void renderHomePlace();
    } catch {
      status.textContent = "自宅を削除できませんでした。";
      change.disabled = false;
      remove.disabled = false;
    }
  });
  const change = button("変更", () => {
    if (!editStop) return showHomePlaceEditor(box, home);
    showHomeStopEditor(box, status);
  });
  change.className = "row home-place-method";
  remove.className = "family-board-clear";
  panel.append(change);
  box.append(panel, remove, status);
}

function refreshHomeReturnButtons() {
  void paintHomeSettings();
}

function showHomePlaceEditor(box, home = null) {
  let position = home;
  const panel = element("div", undefined, "route-group");
  const status = element("p", "", "family-note");
  status.setAttribute("role", "status");
  const results = element("div");
  const selectHomePosition = place => {
    position = place;
    results.replaceChildren();
    status.textContent = "場所を選びました。保存してください。";
    save.disabled = false;
  };
  const form = element("form");
  const bar = element("div", undefined, "bar");
  bar.innerHTML = '<svg class="bar-icon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>';
  const query = element("input");
  query.id = "home-place-query";
  query.type = "search";
  query.placeholder = "地名・施設名";
  query.setAttribute("aria-label", "自宅を探す地名・施設名");
  const search = element("button", "検索", "bar-go");
  search.type = "submit";
  bar.append(query, search);
  form.append(bar);
  const beginHomeAction = message => {
    results.replaceChildren();
    status.textContent = message;
    return homePlaceGuard.next();
  };
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const text = query.value.trim();
    if (!text) return;
    const generation = beginHomeAction("探しています…");
    const matches = await withLocalDeadline(searchLocalPlaces(text)).catch(() => []) ?? [];
    if (!homePlaceGuard.isCurrent(generation)) return;
    const places = dedupePlaces(matches).slice(0, 8);
    status.textContent = places.length ? "自宅にする場所を選んでください。" : "場所が見つかりませんでした。";
    for (const place of places) {
      const item = button(placeLabelOf(place), () => selectHomePosition({ lat: Number(place.lat), lon: Number(place.lon) }));
      item.classList.add("family-board-result-btn");
      results.append(item);
    }
  });
  const map = button("地図から選ぶ", () => {
    const generation = beginHomeAction("");
    void openMapPick(map, undefined, place => {
      if (homePlaceGuard.isCurrent(generation)) selectHomePosition(place);
    });
  });
  map.setAttribute("aria-haspopup", "dialog");
  map.className = "row home-place-method";
  map.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="var(--accent)" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg>';
  map.append(element("span", "地図から選ぶ"), element("small", "名前が分からないとき"));
  const gps = button("今いる場所を自宅にする", async () => {
    const generation = beginHomeAction("現在地を探しています…");
    const found = await currentPosition().catch(() => null);
    if (!homePlaceGuard.isCurrent(generation)) return;
    if (found) selectHomePosition(found);
    else status.textContent = "現在地を取得できませんでした。";
  });
  gps.className = "row home-place-method";
  gps.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/></svg>';
  gps.append(element("span", "今いる場所を自宅にする"));
  function setControlsDisabled(disabled) {
    for (const control of [query, search, map, gps, save, cancel]) control.disabled = disabled;
  }
  const save = button("保存", async () => {
    const generation = beginHomeAction("保存しています…");
    setControlsDisabled(true);
    const saved = await saveHomePlace(position);
    if (saved) {
      if (homePlaceGuard.isCurrent(generation)) closeHomePlaceModal();
      refreshHomeReturnButtons();
    } else if (homePlaceGuard.isCurrent(generation)) {
      status.textContent = "自宅を保存できませんでした。もう一度お試しください。";
      setControlsDisabled(false);
    }
  });
  save.className = "home-place-save";
  save.disabled = !position;
  const cancel = button("変更をやめる", () => { void renderHomePlace(); });
  cancel.className = "home-place-cancel";
  const actions = element("div", undefined, "home-place-actions");
  if (home) actions.append(cancel);
  actions.append(save);
  panel.append(form, results, map, gps, status);
  box.replaceChildren(panel, actions);
}

function renderUsual() {
  migrateLineFavorites();
  rescueLineFavorites();
  if ($("my-route-cards")) renderFavoritesView();
  const section = $("usual-section");
  if (!section) return;
  renderReturnKeep();
  void renderNearbyHome();
  const cards = data ? orderedFavoriteCards() : [];
  // バス停カードの表示名：お気に入り（並び替え後の順）は件数上限なしで
  // 全部出し、自動学習分はお気に入りとは別枠で最大3件を後ろに足す
  // （usualNames と同じ拾い方）。路線カードは全件出す。
  const stopFavNames = cards.filter(card => card.kind === "stop").map(card => card.name);
  const learnedNames = [];
  if (data) {
    for (const entry of orderedUsualStops()) {
      if (learnedNames.length >= 3) break;
      // 表示は2回以上開いたバス停だけ（usualNames と同じ絞り）。
      // ここに入らないバス停はカードも時刻表の読み込みも発生しない。
      if ((entry.count ?? 1) < usualDisplayMinCount) continue;
      // 削除の記録があるバス停は自動学習分として出さない。
      if (isUsualHidden(entry.name)) continue;
      if (!stopFavNames.includes(entry.name) && !learnedNames.includes(entry.name) &&
          stopsByName.has(entry.name)) {
        learnedNames.push(entry.name);
      }
    }
  }
  const displayNames = [...stopFavNames, ...learnedNames];
  const shownCards = cards.filter(card => card.kind === "line" || displayNames.includes(card.name));
  // 編集ボタンは、「いつものバス停」にカードが1件でもあれば出す
  // （☆ だけの時も、カードが1枚だけの時も、消す・並べ替える対象が
  // あることに変わりはない）。
  const canEdit = shownCards.length >= 1 || learnedNames.length >= 1;
  section.hidden = !canEdit;
  if (favOrderEditing && !canEdit) favOrderEditing = false;
  const toggle = $("fav-order-toggle");
  if (toggle) {
    toggle.hidden = !canEdit;
    toggle.textContent = favOrderEditing ? "完了" : "編集";
    toggle.setAttribute("aria-pressed", String(favOrderEditing));
  }
  const box = $("usual-stops");
  box.replaceChildren();
  if (!canEdit) return;
  const now = Date.now() / 1000;
  shownCards.forEach((card, index) => {
    const move = favOrderEditing ? favoriteEditControls(shownCards, index) : null;
    if (card.kind === "stop") appendStopCard(box, card.name, now, favOrderEditing, move);
    else appendLineCard(box, card.favorite, now, favOrderEditing, move);
  });
  // 自動学習分はお気に入りの後ろに出す。編集モードでは移動・削除の
  // 操作を付け（手動順は usualOrder に保存）、タップでは開かない。
  learnedNames.forEach((name, index) => {
    const controls = favOrderEditing ? usualEditControls(learnedNames, index) : null;
    appendStopCard(box, name, now, favOrderEditing, controls);
  });
}

$("fav-order-toggle")?.addEventListener("click", () => {
  favOrderEditing = !favOrderEditing;
  renderUsual();
});


// ===== 防災の帯（気象庁の警報・注意報、熊本市） =====
// 設計書：~/workspace/your_files/busdoko-bousai/design.md。
// データは Worker の /api/bousai（気象庁の現在状態を整形したもの）
// だけから取る。文言は公式の発表文言そのまま（警報名・見出し文・
// 発表時刻・発表元）で、独自の判断文は書かない。取得に失敗した時と
// 取得から30分を超えた古いデータでは帯を出さない（古い警報を
// 見せ続けるくらいなら出さない方が正しい、という設計書の鮮度
// ルール）。避難情報はデータとして持たず、帯から熊本市防災情報
// ポータルへのリンクで誘導する。
const bousaiJmaUrl = "https://www.jma.go.jp/bosai/warning/#area_type=class20&area_code=4310000";
const bousaiPortalUrl = "https://city-kumamoto.my.salesforce-sites.com/";
const bousaiStaleMs = 30 * 60 * 1000;
let bousaiData = null;

// 表示してよい警報・注意報。データが無い・古い時は空（＝帯なし）。
function bousaiVisibleWarnings(payload, nowMs = Date.now()) {
  if (!payload || !Array.isArray(payload.warnings)) return [];
  if (!Number.isFinite(payload.fetchedAt)) return [];
  if (payload.fetchedAt > nowMs + 60 * 1000) return [];
  if (nowMs - payload.fetchedAt > bousaiStaleMs) return [];
  return payload.warnings;
}

// 発表時刻の表示（JST）。今日の発表なら「20:06」、別日なら
// 「12月5日 21:43」。発表時刻は必ず併記する（設計書4章）。
function bousaiTimeLabel(reportDatetime, nowMs = Date.now()) {
  const parsed = Date.parse(reportDatetime);
  if (!Number.isFinite(parsed)) return "";
  const jstOffsetMs = 9 * 3600 * 1000;
  const then = new Date(parsed + jstOffsetMs);
  const now = new Date(nowMs + jstOffsetMs);
  const hh = String(then.getUTCHours()).padStart(2, "0");
  const mm = String(then.getUTCMinutes()).padStart(2, "0");
  const sameDay = then.getUTCFullYear() === now.getUTCFullYear()
    && then.getUTCMonth() === now.getUTCMonth()
    && then.getUTCDate() === now.getUTCDate();
  return sameDay ? `${hh}:${mm}` : `${then.getUTCMonth() + 1}月${then.getUTCDate()}日 ${hh}:${mm}`;
}

// 読み上げ用の文（警報名と見出し文は公式文言そのまま）。
// buildSpeechText（departures.js）の先頭に付けて、既存の読み上げの
// 仕組みに乗せる。警報が無い・古い時は空文字。
function bousaiSpeechSentence(warnings) {
  if (!Array.isArray(warnings) || !warnings.length) return "";
  const names = warnings.map(warning => warning.name);
  let sentence = `${names[0]}が出ています。`;
  if (names.length > 1) sentence += `${names.slice(1).join("と、")}も出ています。`;
  if (warnings[0].headlineText) sentence += warnings[0].headlineText;
  return sentence;
}

function bousaiSpeechText() {
  return bousaiSpeechSentence(bousaiVisibleWarnings(bousaiData));
}

function updateNoticeShelf() {
  $("notice-shelf").hidden = $("bousai-banner").hidden && $("alerts").hidden && $("event-pop").hidden;
}

// 通常モードの帯：一番深刻な1件を大きく、残りは「ほか ○○・○○」。
// 全体が気象庁公式へのリンクで、下に避難情報ポータルへの小さな
// リンクを置く。
function paintBousaiBanner() {
  const box = $("bousai-banner");
  if (!box) return;
  const warnings = bousaiVisibleWarnings(bousaiData);
  if (!warnings.length) {
    box.hidden = true;
    updateNoticeShelf();
    box.replaceChildren();
    return;
  }
  const main = warnings[0];
  // 注意報だけの時は1行に縮める（かんたんモードと同じ決めを通常
  // モードにも広げる。本人の承認 2026-12-22）。警報・特別警報が
  // 1つでもあれば従来どおり大きく出す。
  if (bousaiAdvisoryOnly(warnings)) {
    box.className = "bousai-banner bousai-advisory bousai-compact";
    box.replaceChildren();
    const link = element("a", undefined, "bousai-main");
    link.href = bousaiJmaUrl;
    link.target = "_blank";
    link.rel = "noopener";
    link.append(element("span", bousaiCompactLine(warnings), "bousai-name"));
    box.append(link);
    box.hidden = false;
    updateNoticeShelf();
    return;
  }
  box.className = `bousai-banner bousai-${main.level}`;
  box.replaceChildren();
  const link = element("a", undefined, "bousai-main");
  link.href = bousaiJmaUrl;
  link.target = "_blank";
  link.rel = "noopener";
  link.append(element("span", main.name, "bousai-name"));
  if (warnings.length > 1) {
    link.append(element("span", `ほか ${warnings.slice(1).map(warning => warning.name).join("・")}`, "bousai-others"));
  }
  if (main.headlineText) link.append(element("span", main.headlineText, "bousai-headline"));
  const time = bousaiTimeLabel(main.reportDatetime);
  link.append(element("span", `${time ? `${time} ` : ""}${main.office || "気象庁"} 発表`, "bousai-meta"));
  box.append(link);
  const portal = element("a", "避難情報は熊本市防災情報ポータルへ", "bousai-portal");
  portal.href = bousaiPortalUrl;
  portal.target = "_blank";
  portal.rel = "noopener";
  box.append(portal);
  box.hidden = false;
  updateNoticeShelf();
}

// かんたんモードの帯の出し分け：出ているのが注意報だけの時は
// 小さい1行の帯に落とし、警報・特別警報が1つでもあれば大きな
// 表示にする（本人の決め 2026-12-08「注意報は小さく、警報以上
// だけ大きくする」）。注意報が画面の大半を占めて、行き先ボタン
// 等を押し下げてしまわないための形。読み上げ文は出し分けに
// かかわらず従来どおり（bousaiSpeechSentence）。
function bousaiAdvisoryOnly(warnings) {
  return Array.isArray(warnings) && warnings.length > 0
    && warnings.every(warning => warning.level === "advisory");
}

// 小さい帯の1行文：注意報が複数あっても名前を「・」でつないで
// 1行にまとめ、帯が何本も積み上がらないようにする。
function bousaiCompactLine(warnings) {
  if (!Array.isArray(warnings) || !warnings.length) return "";
  return `${warnings.map(warning => warning.name).join("・")} が出ています`;
}

// かんたんモードの帯：行き先ボタン等より上に置く。警報以上は
// 大きな文字で警報名＋見出し文＋発表時刻・発表元を出し、注意報
// だけの時は小さい1行の帯（名前＋発表時刻・発表元）にする。
// どちらの形でも帯全体が気象庁公式へのリンク。
function paintSimpleBousai() {
  const box = $("simple-bousai");
  if (!box) return;
  const warnings = bousaiVisibleWarnings(bousaiData);
  if (!warnings.length) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const main = warnings[0];
  const compact = bousaiAdvisoryOnly(warnings);
  box.className = `simple-bousai bousai-${main.level}${compact ? " simple-bousai-compact" : ""}`;
  box.replaceChildren();
  const link = element("a", undefined, "simple-bousai-main");
  link.href = bousaiJmaUrl;
  link.target = "_blank";
  link.rel = "noopener";
  if (compact) {
    link.append(element("span", bousaiCompactLine(warnings), "simple-bousai-name"));
  } else {
    link.append(element("span", `${main.name} が出ています`, "simple-bousai-name"));
    if (main.headlineText) link.append(element("span", main.headlineText, "simple-bousai-headline"));
    if (warnings.length > 1) {
      link.append(element("span", `${warnings.slice(1).map(warning => warning.name).join("と、")}も出ています`, "simple-bousai-others"));
    }
  }
  const time = bousaiTimeLabel(main.reportDatetime);
  link.append(element("span", `（${time ? `${time} ` : ""}${main.office || "気象庁"} 発表）`, "simple-bousai-meta"));
  box.append(link);
  box.hidden = false;
}

async function loadBousai() {
  try {
    bousaiData = await getJson("/api/bousai");
    saveBousaiCache();
  } catch {
    // 取得に失敗したら前のデータのままにする。鮮度ルール
    // （bousaiVisibleWarnings）が古いデータを帯に出さない。
  }
  paintBousaiBanner();
  if (simpleMode) paintSimpleBousai();
  // 避難所は帯が出ている時だけ取りに行く（普段は通信も入口も
  // 無し）。帯が消えたら入口も消す。
  if (bousaiVisibleWarnings(bousaiData).length) {
    void loadShelters();
  } else {
    paintShelterEntry();
    if (simpleMode) paintSimpleShelter();
  }
  // 冠水の入口は雨系の警報が出ている時だけ（loadKansui が遅れて
  // 届いたら描き直す）。警報が消えたら入口も行き方の一言も消す。
  if (kansuiActive(bousaiData)) {
    void loadKansui();
  } else {
    paintKansuiEntry();
    if (simpleMode) paintSimpleKansui();
  }
  paintItineraryKansuiNote();
}

function weatherMarksFor(code) {
  if (typeof code !== "string" || !/^[1-4]\d{2}$/.test(code)) return null;
  const marks = { 1: "☀️", 2: "☁️", 3: "☔", 4: "❄️" };
  // 気象庁の予報ページの TELOPS に基づく。丸一日の「一時」「時々」は主天気だけ。
  const transitions = {
    110: 2, 111: 2,
    112: 3, 113: 3, 114: 3, 118: 3, 119: 3, 125: 3, 126: 3, 127: 3, 128: 3,
    115: 4, 116: 4, 117: 4, 181: 4,
    210: 1, 211: 1,
    212: 3, 213: 3, 214: 3, 218: 3, 219: 3, 224: 3, 225: 3, 226: 3,
    215: 4, 216: 4, 217: 4, 228: 4, 229: 4, 230: 4, 281: 4,
    311: 1, 316: 1, 320: 1, 323: 1, 324: 1, 325: 1,
    313: 2, 317: 2, 321: 2,
    314: 4, 315: 4, 326: 4, 327: 4,
    411: 1, 420: 1,
    413: 2, 421: 2,
    414: 3, 422: 3, 423: 3,
  };
  // 361 と 371 は「雪か雨」で始まる。
  if (code === "361") return "❄️→☀️";
  if (code === "371") return "❄️→☁️";
  const first = marks[code[0]];
  const next = marks[transitions[code]];
  return next ? `${first}→${next}` : first;
}

async function loadWeather() {
  const line = $("weather-line");
  if (!line) return;
  let data;
  try {
    data = await getJson("/api/weather", { cache: "no-store" });
  } catch {
    // 取得に失敗したら前回の予報も隠す。
  }
  const marks = weatherMarksFor(data?.weatherCode);
  line.hidden = !marks;
  if (!marks) {
    line.firstElementChild.textContent = "";
    return;
  }
  const parts = [marks];
  const labels = [`今日の天気 ${marks}`];
  if (Number.isFinite(data.pop)) {
    const pop = `降水確率${data.pop}%`;
    parts.push(pop);
    labels.push(pop);
  }
  const tomorrow = weatherMarksFor(data.tomorrowCode);
  if (tomorrow) {
    parts.push(`明日${tomorrow}`);
    labels.push(`明日の天気 ${tomorrow}`);
  }
  line.firstElementChild.textContent = parts.join(" ");
  line.setAttribute("aria-label", `${labels.join("、")}（気象庁）`);
}

// 戻ってきた時に注意報の帯が遅れて出て「ちらつく」のを防ぐため、
// 前回取れた防災データを覚えておき、起動直後にまずそれで描く。
// 鮮度は bousaiVisibleWarnings が fetchedAt で判定するので、古い
// 警報はそのまま出ない。新しいデータが届いたら loadBousai が描き直す。
const bousaiCacheKey = "kumamoto-bus-bousai-cache";
function saveBousaiCache() {
  try {
    if (bousaiData) localStorage.setItem(bousaiCacheKey, JSON.stringify(bousaiData));
  } catch { /* 保存できなくても表示は続ける */ }
}
function paintCachedBousai() {
  try {
    const raw = localStorage.getItem(bousaiCacheKey);
    if (!raw) return;
    const cached = JSON.parse(raw);
    if (!cached || !Array.isArray(cached.warnings)) return;
    bousaiData = cached;
    paintBousaiBanner();
    if (simpleMode) paintSimpleBousai();
  } catch { /* 読めなければ初回表示なしで通常どおり */ }
}

function refreshBousai() {
  paintCachedBousai();
  loadBousai();
}

// 初回は全スクリプトが読み終わってから（getJson は data.js の定義）。
document.addEventListener("DOMContentLoaded", refreshBousai);
// 表示中は5分ごとに取り直す。隠れている間は通信しない（リアル
// タイムの電池方針＝PR #248 と同じ）。
setInterval(() => {
  if (document.hidden) return;
  refreshBousai();
  if (homeVisible()) void loadWeather();
}, 5 * 60 * 1000);


// ===== 出かける前の確認ゾーン（現在地付近のバス＋雨の印） =====
// 並びは承認済みプレビュー（2026-12-07）：防災の帯→現在地付近の
// バス→その下は従来どおり。雨の知らせは独立した行・文では出さない
// （本人の指摘：文言は場所を取る）。地図のレーダーボタンと同じ傘の
// 印（☂）だけを、見出しの脇に小さく添える（本人の決め 2026-12-07）。
// 位置が取れない・雨でない・判定できない時は、どちらも出さない
// （無言が正解）。

// RainViewer のタイル（ズーム7。無料タイルの上限）の中で、緯度経度が
// どのタイルのどの画素に当たるか。雨の判定はこの画素の周りを見る。
function rainTilePoint(lat, lon, zoom = 7) {
  const scale = 2 ** zoom;
  const x = (lon + 180) / 360 * scale;
  const latRad = lat * Math.PI / 180;
  const y = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * scale;
  const tileX = Math.floor(x);
  const tileY = Math.floor(y);
  return {
    tileX, tileY,
    px: Math.floor((x - tileX) * 256),
    py: Math.floor((y - tileY) * 256),
  };
}

// 画素（RGBA の並び）から「この辺で雨が降っているか」を判定する。
// レーダーのタイルは降水のない所が透明なので、不透明な画素が
// 1つでもあれば雨。画素が読めない時は null（＝判定できない）。
function rainPixelsRaining(pixels, width, cx, cy, radius = 3) {
  if (!pixels || !width) return null;
  const height = Math.floor(pixels.length / (width * 4));
  let seen = false;
  for (let y = Math.max(0, cy - radius); y <= Math.min(height - 1, cy + radius); y++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(width - 1, cx + radius); x++) {
      const alpha = pixels[(y * width + x) * 4 + 3];
      if (alpha === undefined) continue;
      seen = true;
      if (alpha >= 32) return true;
    }
  }
  return seen ? false : null;
}

// 最新フレームのタイルを読み、今いる場所の画素を調べる。読み込みや
// 画素取得に失敗したら null（印は出さない）。
async function sampleRainFrame(frame, lat, lon) {
  const { tileX, tileY, px, py } = rainTilePoint(lat, lon);
  const url = rainRadarTileUrl(frame)
    .replace("{z}", "7").replace("{x}", String(tileX)).replace("{y}", String(tileY));
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 256;
        canvas.height = 256;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(img, 0, 0, 256, 256);
        const pixels = context.getImageData(0, 0, 256, 256).data;
        resolve(rainPixelsRaining(pixels, 256, px, py));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

const rainMarkIntervalMs = 10 * 60 * 1000;
let rainMarkCheckedAt = 0;
let rainMarkBusy = false;
let rainMarkRaining = false;

// 雨の印の付け外し。判定は10分に1回まで。失敗・判定不能の時は
// 前の判定を変えない（出ていた印を根拠なく消したりしない）。
async function updateRainMark(position) {
  const mark = $("rain-mark");
  if (!mark) return;
  if (rainMarkBusy) return;
  if (Date.now() - rainMarkCheckedAt < rainMarkIntervalMs) {
    mark.hidden = !rainMarkRaining;
    return;
  }
  rainMarkBusy = true;
  try {
    const frame = await fetchLatestRainFrame();
    const raining = frame ? await sampleRainFrame(frame, position.lat, position.lon) : null;
    if (raining !== null) {
      rainMarkRaining = raining;
      rainMarkCheckedAt = Date.now();
    }
  } finally {
    rainMarkBusy = false;
    mark.hidden = !rainMarkRaining;
  }
}

let nearbyPositionAsked = false;

// ホームから位置を取るのは、許可が既に出ている時だけ。未許可の
// 人にホームを開くたび催促はしない（従来の入口は「現在地から
// すぐ来るバス」）。一度でも位置を使えば lastPosition に残り、
// 次からはその場で出せる。
async function nearbyHomePosition() {
  if (lastPosition) return lastPosition;
  if (nearbyPositionAsked) return null;
  nearbyPositionAsked = true;
  try {
    if (!navigator.permissions?.query) return null;
    const status = await navigator.permissions.query({ name: "geolocation" });
    if (status.state !== "granted") return null;
  } catch {
    return null;
  }
  return currentPosition();
}

// 今いる場所から一番近いバス停（名前単位。同名のバス停は1つ）。
function nearestHomeStop(position) {
  let best = null;
  for (const stop of data.stops) {
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) continue;
    const distance = distanceMeters(position.lat, position.lon, stop);
    if (!best || distance < best.distance) best = { name: stop.name, distance };
  }
  return best;
}

// 現在地付近のバスのカード：最寄りのバス停の次の1本だけを、
// いつものバス停カードと同じ見た目で出す。
function paintNearbyHomeCard(name) {
  const body = $("nearby-home-body");
  if (!body) return;
  body.replaceChildren();
  const now = Date.now() / 1000;
  const card = element("article", undefined, "bus");
  // 初回の転送を抑えるため、ホームは先行分だけで表示し、全便分はバス停を開いた時に読む。
  const pending = fullLoaded && !fullLoadFailed && ensureStopDeparturesFirst(stopsByName.get(name) ?? [], true);
  if (!fullLoaded || fullLoadFailed || pending) {
    if (!fullLoadFailed) card.append(skeletonRows(1));
    card.append(element("p", fullLoadFailed
      ? "発車時刻のデータを読み込めませんでした。"
      : "発車時刻のデータを読み込んでいます…", "muted"));
    if (pending) pending.then(() => { if (card.isConnected) renderUsual(); });
    body.append(card);
    return;
  }
  const { matches, midnight } = matchingBuses({ stopName: name }, now);
  const candidates = matches.filter(bus => keepDeparture(bus, now))
    .sort((a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled);
  const next = candidates.find(bus => bus.predicted >= now) ?? candidates[0];
  if (!next) {
    card.append(element("p", "本日の残りの便はありません。", "muted"));
    body.append(card);
    return;
  }
  const rawRoute = String(data.routes[next.route] ?? "");
  const [routeName, ...viaParts] = rawRoute.split("：");
  const chainOnly = !viaParts.length && rawRoute.includes("→");
  const headName = data.heads[next.head];
  card.append(element("p", headName
    ? (chainOnly ? `${headName}行き` : `${routeName} ／ ${headName}行き`)
    : routeName, "line"));
  const row = element("div", undefined, "row");
  row.append(
    element("time", nextDayPrefix(next, midnight) + timeText(next.predicted)),
    element("span", countdownText(next.predicted, now), "cd"),
  );
  card.append(row);
  body.append(card);
}

let nearbyHomeBusy = false;
let nearbyHomeAgain = false;

let homeReady = false;
function homeVisible() {
  return homeReady && !document.hidden && !simpleMode
    && !$("home-view").hidden && $("departures").hidden;
}

// 共有リンクの復元後に開始。別画面から戻った時も同じ判定で再開する。
function watchHomeVisibility() {
  if (homeReady) return;
  homeReady = true;
  let visible = false;
  let previewStarted = false;
  function sync() {
    const active = homeVisible();
    if (active === visible) return;
    visible = active;
    if (!active) return;
    void renderNearbyHome();
    void paintEventPop();
    void paintTempLine();
    if (!previewStarted) {
      previewStarted = true;
      void loadWeather();
      void refreshDelayMapEntry();
    }
  }
  const observer = new MutationObserver(sync);
  for (const id of ["home-view", "departures"]) {
    observer.observe($(id), { attributeFilter: ["hidden"] });
  }
  observer.observe(document.documentElement, { attributeFilter: ["data-simple"] });
  document.addEventListener("visibilitychange", sync);
  sync();
}

// 確認ゾーン本体。位置が取れない・近くにバス停が無い時は
// セクションごと出さない。renderUsual のたびに呼ばれ、
// カードの時刻・あと○分もその流れで更新される。
async function renderNearbyHome() {
  void paintHomeSettings();
  if (!homeVisible()) return;
  const section = $("nearby-home-section");
  if (!section) return;
  if (nearbyHomeBusy) {
    nearbyHomeAgain = true;
    return;
  }
  nearbyHomeBusy = true;
  try {
    if (!data) {
      section.hidden = true;
      return;
    }
    const position = await nearbyHomePosition();
    if (!homeVisible()) return;
    if (!position) {
      section.hidden = true;
      return;
    }
    // 測位が先に終わった時は、起動時に開始済みの停留所座標を待つ。
    if (!geoReady) await geoPromise;
    if (!homeVisible()) return;
    const nearest = nearestHomeStop(position);
    if (!nearest) {
      section.hidden = true;
      return;
    }
    const nameBox = $("nearby-home-stop");
    nameBox.replaceChildren(stopNameButton(
      stopsById.get(stopsByName.get(nearest.name)?.[0]), nearest.name,
      () => selectStop({ stopName: nearest.name })));
    section.hidden = false;
    paintNearbyHomeCard(nearest.name);
    void updateRainMark(position);
  } finally {
    nearbyHomeBusy = false;
    if (nearbyHomeAgain) {
      nearbyHomeAgain = false;
      void renderNearbyHome();
    }
  }
}

// ===== 避難所（熊本県防災ポータル「防災情報くまもと」） =====
// Worker の /api/shelters が、県ポータルの公開データから熊本市分
// の開設判定まで済ませて返す。入口は「いま開設されている避難所」
// が1件以上ある時だけ出す。開設中が無い時に指定避難所の一覧を
// 出すと、開いていると誤解されるため出さない（2026-12-07 本人
// の指摘で変更。それまでは指定の一覧に倒していた）。
// 入口は防災の帯が出ている時だけ出し、データもその時だけ取りに
// 行く（普段の初回読み込みには足さない）。鮮度ルールは帯と同じ
// 30分：古いデータでは「開設中」を言わない。
const shelterStaleMs = 30 * 60 * 1000;
const shelterListLimit = 10;
const shelterMapLimit = 100;
let shelterData = null;
let shelterPanelOpen = false;
let simpleShelterPanelOpen = false;
let shelterPosition = null;

// 表示してよい避難所データ。取得できていない・古い時は null。
function shelterVisibleData(payload, nowMs = Date.now()) {
  if (!payload || !Number.isFinite(payload.fetchedAt)) return null;
  if (payload.fetchedAt > nowMs + 60 * 1000) return null;
  if (nowMs - payload.fetchedAt > shelterStaleMs) return null;
  if (!Array.isArray(payload.open) || !Array.isArray(payload.shelters)) return null;
  return payload;
}

// 開設中の避難所がある時だけ、その一覧を返す。開設中が無ければ
// null（入口を出さない）。指定避難所の一覧には倒さない。
function shelterEntryModel(payload, nowMs = Date.now()) {
  const data = shelterVisibleData(payload, nowMs);
  if (!data) return null;
  if (data.open.length) return { mode: "open", list: data.open, total: data.open.length };
  return null;
}

// 現在地が分かれば近い順（距離つき）、分からなければ元の順のまま。
function shelterSorted(list, position) {
  if (!position) return list.map(item => ({ ...item, distance: null }));
  return list
    .map(item => ({ ...item, distance: distanceMeters(position.lat, position.lon, item) }))
    .sort((a, b) => a.distance - b.distance);
}

function shelterDistanceLabel(distance) {
  if (!Number.isFinite(distance)) return "";
  if (distance < 1000) return `約${Math.max(10, Math.round(distance / 10) * 10)}m`;
  return `約${(distance / 1000).toFixed(1)}km`;
}

// 開設時刻の表示（帯の発表時刻と同じ流儀：今日なら HH:MM、別日は
// 月日つき）。
function shelterStartedLabel(startedAt, nowMs = Date.now()) {
  if (!Number.isFinite(startedAt)) return "";
  return bousaiTimeLabel(new Date(startedAt).toISOString(), nowMs);
}

// 距離計算用の現在地。直近の既知位置があればそれを使い、無ければ
// 一度だけ取りに行って、取れたら描き直す。
function ensureShelterPosition() {
  if (shelterPosition) return;
  if (typeof lastPosition !== "undefined" && lastPosition && Date.now() - lastPosition.at < 300000) {
    shelterPosition = { lat: lastPosition.lat, lon: lastPosition.lon };
    paintShelterEntry();
    if (simpleMode) paintSimpleShelter();
    return;
  }
  void currentPosition().then(position => {
    if (!position || shelterPosition) return;
    shelterPosition = { lat: position.lat, lon: position.lon };
    paintShelterEntry();
    if (simpleMode) paintSimpleShelter();
  });
}

// 避難所の一覧（通常・かんたん共通の組み立て）。開始時刻と混雑を
// 併記する（情報を落とさない）。各カードには地図バッチ（☆と同格
// の .icon-btn）を置き、その避難所を中心に地図を開ける（一覧の
// 下の「地図で見る」は全体表示のまま）。座標が無い施設には
// バッチを置かない。
function shelterListElement(sorted, simple) {
  const list = element("div", undefined, simple ? "simple-shelter-list" : "shelter-list");
  const shown = sorted.slice(0, shelterListLimit);
  for (const item of shown) {
    const card = element("div", undefined, simple ? "simple-shelter-card" : "shelter-card");
    const main = element("div", undefined, simple ? "simple-shelter-main" : "shelter-main");
    main.append(element("p", item.name, simple ? "simple-shelter-name" : "shelter-name"));
    const meta = [];
    if (item.distance != null) meta.push(shelterDistanceLabel(item.distance));
    const started = shelterStartedLabel(item.startedAt);
    if (started) meta.push(`${started}から開設`);
    if (item.crowded) meta.push(`混雑：${item.crowded}`);
    if (meta.length) main.append(element("p", meta.join("　"), simple ? "simple-shelter-meta" : "shelter-meta"));
    main.append(element("p", item.address, simple ? "simple-shelter-address" : "shelter-address"));
    card.append(main);
    if (Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
      const mapBtn = button("", () =>
        openShelterMap(shelterMapItems(sorted), item));
      mapBtn.classList.add("icon-btn", "shelter-map-icon-btn");
      mapBtn.setAttribute("aria-label", `${item.name}を地図で見る`);
      mapBtn.innerHTML = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 0 1 14 0c0 5.4-7 11-7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>';
      card.append(mapBtn);
    }
    list.append(card);
  }
  if (sorted.length > shown.length) {
    list.append(element("p", `ほか${sorted.length - shown.length}件は地図で見られます`, simple ? "simple-shelter-meta" : "shelter-more"));
  }
  return list;
}

// 注意書きと出典（通常・かんたん共通）。
function shelterNoteElements(simple) {
  const note = element("p",
    "開設の状況は変わります。行く前に、熊本県防災ポータルで最新の情報を確認してください。",
    simple ? "simple-shelter-note" : "shelter-note");
  const source = element("p", undefined, simple ? "simple-shelter-note" : "shelter-note");
  source.append(document.createTextNode("出典：熊本県防災ポータル「防災情報くまもと」　"));
  const link = element("a", "開設状況をポータルで見る", "shelter-portal-link");
  link.href = shelterData?.portalUrl ?? "https://portal.bousai.pref.kumamoto.jp/";
  link.target = "_blank";
  link.rel = "noopener";
  source.append(link);
  return [note, source];
}

function shelterMapItems(sorted) {
  return sorted.slice(0, shelterMapLimit);
}

function shelterEntryLabel({ name, distance }) {
  return Number.isFinite(distance) ? `近いところ：${name}（${shelterDistanceLabel(distance)}）` : name;
}

// 通常モードの入口と一覧。帯の直下に出す。
function paintShelterEntry() {
  const entry = $("shelter-entry");
  const panel = $("shelter-panel");
  if (!entry || !panel) return;
  const model = bousaiVisibleWarnings(bousaiData).length ? shelterEntryModel(shelterData) : null;
  if (!model) {
    entry.hidden = true;
    entry.replaceChildren();
    panel.hidden = true;
    panel.replaceChildren();
    return;
  }
  const sorted = shelterSorted(model.list, shelterPosition);
  entry.replaceChildren();
  const toggle = element("button", undefined, "shelter-entry-card");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(shelterPanelOpen));
  toggle.append(element("span", `開設中の避難所（${model.total}件）`, "shelter-entry-title"));
  toggle.append(element("span", shelterEntryLabel(sorted[0]), "shelter-entry-sub"));
  toggle.addEventListener("click", () => {
    shelterPanelOpen = !shelterPanelOpen;
    if (shelterPanelOpen) ensureShelterPosition();
    paintShelterEntry();
  });
  entry.append(toggle);
  entry.hidden = false;
  panel.replaceChildren();
  if (!shelterPanelOpen) {
    panel.hidden = true;
    return;
  }
  panel.append(shelterListElement(sorted, false));
  const mapButton = button("地図で見る", () => openShelterMap(shelterMapItems(sorted)));
  mapButton.classList.add("shelter-map-btn");
  panel.append(mapButton, ...shelterNoteElements(false));
  panel.hidden = false;
}

// かんたんモードの入口と一覧。帯の下に大きなボタンで出す。
function paintSimpleShelter() {
  const box = $("simple-shelter");
  const panel = $("simple-shelter-panel");
  if (!box || !panel) return;
  const model = bousaiVisibleWarnings(bousaiData).length ? shelterEntryModel(shelterData) : null;
  if (!model) {
    box.hidden = true;
    box.replaceChildren();
    panel.hidden = true;
    panel.replaceChildren();
    return;
  }
  const sorted = shelterSorted(model.list, shelterPosition);
  box.replaceChildren();
  const toggle = element("button",
    `開設中の避難所（${model.total}件）`,
    "simple-duty-btn");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(simpleShelterPanelOpen));
  toggle.addEventListener("click", () => {
    simpleShelterPanelOpen = !simpleShelterPanelOpen;
    if (simpleShelterPanelOpen) ensureShelterPosition();
    paintSimpleShelter();
  });
  box.append(toggle);
  box.hidden = false;
  panel.replaceChildren();
  if (!simpleShelterPanelOpen) {
    panel.hidden = true;
    return;
  }
  panel.append(shelterListElement(sorted, true));
  const mapButton = element("button", "地図で見る", "simple-duty-btn");
  mapButton.type = "button";
  mapButton.addEventListener("click", () => openShelterMap(shelterMapItems(sorted)));
  panel.append(mapButton, ...shelterNoteElements(true));
  panel.hidden = false;
}

async function loadShelters() {
  try {
    shelterData = await getJson("/api/shelters");
  } catch {
    // 取得に失敗したら前のデータのままにする。鮮度ルール
    // （shelterVisibleData）が古いデータを入口に出さない。
  }
  paintShelterEntry();
  if (simpleMode) paintSimpleShelter();
}


// ===== 冠水に注意の場所 =====
// 設計書：~/workspace/your_files/busdoko-kansui/design.md。
// 出すのは防災の帯が出ていて、雨・水に関係する警報（warning 以上）
// がある時だけ。出すのは公式の「冠水想定箇所」（熊本市内）の想定
// だけで、実況ではない（いま水が溜まっている、という言い方はしない）。
// 一覧のデータは同梱の kansui.json（公式一覧で照合済みの座標）。
// 地図の一帯はハザードマップポータルの洪水浸水想定区域タイルを
// 実行時に重ねる（places.js の openKansuiMap）。読み上げには足さない。
const kansuiRainCodes = ["03", "04", "33", "49"];
// 行き方の一言の判定範囲（想定箇所の座標からの一帯の目安）。
// 一番近いバス停が想定箇所から約120mの場所にある実測に合わせ、
// バス停・徒歩の地点が一帯に入る広さとして 300m にした。
const kansuiRadiusM = 300;
let kansuiData = null;
let kansuiLoading = false;

// 雨系の警報が出ているか。土台は帯と同じ鮮度ルール
// （bousaiVisibleWarnings）で、その上に警報コードと level を見る。
// 注意報だけの時は false（入口を出さない）。
function kansuiActive(payload, nowMs = Date.now()) {
  return bousaiVisibleWarnings(payload, nowMs)
    .some(warning => kansuiRainCodes.includes(warning.code) && warning.level !== "advisory");
}

function kansuiSpots() {
  return kansuiData && Array.isArray(kansuiData.spots) && kansuiData.spots.length
    ? kansuiData.spots : null;
}

async function loadKansui() {
  if (kansuiData || kansuiLoading) return;
  kansuiLoading = true;
  try {
    kansuiData = await getJson("./kansui.json");
  } catch {
    // 取れなければ入口は出さないままにする（次の警報取得では
    // 帯側の条件が続く限り取り直す）。
  }
  kansuiLoading = false;
  paintKansuiEntry();
  if (simpleMode) paintSimpleKansui();
  paintItineraryKansuiNote();
}

// 通常モードの入口：帯・避難所の入口の下に独立したカードを置く
// （帯の中には入れない。帯全体が気象庁へのリンクのため）。
let kansuiOpen = false;

function paintKansuiEntry() {
  const entry = $("kansui-entry");
  if (!entry) return;
  const spots = kansuiActive(bousaiData) ? kansuiSpots() : null;
  if (!spots) {
    entry.hidden = true;
    entry.replaceChildren();
    return;
  }
  entry.replaceChildren();
  const card = element("div", undefined, "kansui-entry-card");
  const toggle = button(`⚠ 冠水に注意の場所（熊本市内 ${spots.length}件）`, () => {
    kansuiOpen = !kansuiOpen;
    card.hidden = !kansuiOpen;
    toggle.setAttribute("aria-expanded", String(kansuiOpen));
  });
  toggle.classList.add("notice-toggle");
  toggle.setAttribute("aria-expanded", String(kansuiOpen));
  entry.append(toggle);
  card.hidden = !kansuiOpen;
  card.append(element("p",
    "大雨のときに水が溜まりやすい場所（アンダーパスなど）です。いま冠水している、という情報ではありません。",
    "kansui-note-text"));
  card.append(element("p", "冠水した道・アンダーパスには入らないでください。", "kansui-note-text"));
  card.append(element("p", "地図では、洪水で浸水が想定される区域を重ねて出します。", "kansui-note-text"));
  const mapButton = button(`地図で見る（熊本市内 ${spots.length}件）`, () => openKansuiMap(spots));
  mapButton.classList.add("kansui-map-btn");
  card.append(mapButton);
  entry.append(card);
  entry.hidden = false;
}

// かんたんモードの入口：大きな文字のボタンだけを置く（地図は
// 通常と同じものが開く）。
function paintSimpleKansui() {
  const box = $("simple-kansui");
  if (!box) return;
  const spots = kansuiActive(bousaiData) ? kansuiSpots() : null;
  if (!spots) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.replaceChildren();
  const open = element("button", "冠水に注意の場所を見る", "simple-duty-btn");
  open.type = "button";
  open.addEventListener("click", () => openKansuiMap(spots));
  box.append(open);
  box.hidden = false;
}

// 行き方の一言の判定（純粋関数）。行き先そのものが想定箇所の
// 近くなら strong、道順の地点が近くを通るだけなら weak（近い
// 箇所の名前つき）。どちらでもなければ null。判定の土台は
// 想定箇所の座標で、表示（公式タイルの区域）とは土台が違うため、
// 文言は「冠水しやすい場所」にそろえ、区域の内・外は断定しない。
function kansuiNoteLevel(spots, points, dest) {
  if (!Array.isArray(spots) || !spots.length) return null;
  if (dest && Number.isFinite(dest.lat) && Number.isFinite(dest.lon)) {
    for (const spot of spots) {
      if (distanceMeters(dest.lat, dest.lon, spot) <= kansuiRadiusM) {
        return { level: "strong", spot };
      }
    }
  }
  let best = null;
  for (const point of points ?? []) {
    if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) continue;
    for (const spot of spots) {
      const distance = distanceMeters(point.lat, point.lon, spot);
      if (distance <= kansuiRadiusM && (!best || distance < best.distance)) {
        best = { level: "weak", spot, distance };
      }
    }
  }
  return best;
}

// 開いている行き方に一言を添える（route.js の showItinerary からも
// 呼ばれる）。冠水表示が出ていない時・データが無い時は消す。
// 道順そのものは変えない。
function paintItineraryKansuiNote() {
  const noteEl = $("itinerary-kansui-note");
  if (!noteEl) return;
  const clear = () => {
    noteEl.hidden = true;
    noteEl.textContent = "";
    noteEl.classList.remove("kansui-note-strong");
  };
  const spots = kansuiActive(bousaiData) ? kansuiSpots() : null;
  if (!spots || typeof currentItinerary === "undefined" || !currentItinerary
    || typeof itineraryMapModel !== "function") {
    clear();
    return;
  }
  const { kind, item, walk } = currentItinerary;
  const model = itineraryMapModel(kind, item, walk, Date.now() / 1000);
  const points = [];
  for (const pin of model.pins) points.push({ lat: pin.lat, lon: pin.lon });
  for (const line of model.busLines) {
    for (const [lat, lon] of line) points.push({ lat, lon });
  }
  for (const tramLine of model.tramLines ?? []) {
    for (const [lat, lon] of tramLine.points) points.push({ lat, lon });
  }
  for (const seg of model.walks) {
    if (seg.from) points.push({ lat: seg.from[0], lon: seg.from[1] });
    if (seg.to) points.push({ lat: seg.to[0], lon: seg.to[1] });
  }
  const place = typeof itineraryDestinationOf === "function"
    ? itineraryDestinationOf(item)?.place : null;
  const destLat = Number(place?.lat);
  const destLon = Number(place?.lon);
  const destPin = model.pins.find(pin => pin.role === "dest");
  const dest = Number.isFinite(destLat) && Number.isFinite(destLon)
    ? { lat: destLat, lon: destLon }
    : destPin ? { lat: destPin.lat, lon: destPin.lon } : null;
  const note = kansuiNoteLevel(spots, points, dest);
  if (!note) {
    clear();
    return;
  }
  noteEl.textContent = note.level === "strong"
    ? "行き先は冠水しやすい場所です。様子を見て、無理をしないでください"
    : `冠水しやすい場所（${note.spot.name}の一帯）を通ります`;
  noteEl.classList.toggle("kansui-note-strong", note.level === "strong");
  noteEl.hidden = false;
}


function isRoassoWinDay(result, nowMs) {
  if (result?.result !== "win" || typeof result.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(result.date) || !Number.isFinite(nowMs)) return false;
  const matchDay = Date.parse(result.date);
  if (!Number.isFinite(matchDay) || new Date(matchDay).toISOString().slice(0, 10) !== result.date) return false;
  const elapsed = nowMs + jst * 1000 - matchDay;
  return elapsed >= 0 && elapsed < 2 * daySeconds * 1000;
}

let norukumaRefreshTimer;
let roassoResult = null;

// ヘッダーのキャラクターのつぶやきは廃止した（2026-12-22 本人指示）。
// ここでは気温の表示と、ロアッソ勝利日の背景の切り替えだけを行う。
function paintNorukumaHitokoto() {
  void paintTempLine();
  clearTimeout(norukumaRefreshTimer);
  const nowMs = Date.now();
  const win = !simpleMode &&
    isRoassoWinDay(roassoResult, nowMs) &&
    typeof roassoResult.opponent === "string" && !!roassoResult.opponent.trim() &&
    Number.isSafeInteger(roassoResult.scoreFor) && Number.isSafeInteger(roassoResult.scoreAgainst) &&
    roassoResult.scoreFor > roassoResult.scoreAgainst && roassoResult.scoreAgainst >= 0;
  document.body.classList.toggle("roasso-win", win);

  const elapsedToday = (nowMs + jst * 1000) % (daySeconds * 1000);
  const nextBoundary = [5, 10, 24].map(hour => hour * 3600000)
    .find(time => time > elapsedToday);
  norukumaRefreshTimer = setTimeout(paintNorukumaHitokoto, nextBoundary - elapsedToday);
}

function tempLineLocation(position) {
  const { lat, lon } = position ?? { lat: 32.8032, lon: 130.7058 };
  return {
    latitude: lat.toFixed(1),
    longitude: lon.toFixed(1),
    label: position ? "現在地付近" : "熊本市",
  };
}

function tempLineText(data, label) {
  const current = data?.current?.temperature_2m;
  if (!Number.isFinite(current)) return "";

  // Open-Meteo の時刻はリクエストで指定した日本時間。
  const date = data.current.time?.slice(0, 10);
  const times = data.hourly?.time;
  const temperatures = data.hourly?.temperature_2m;
  const parts = [`いま ${Math.round(current)}℃`];
  for (const [name, hour] of [["朝", "07:00"], ["夜", "19:00"]]) {
    const index = times?.indexOf(`${date}T${hour}`);
    const temperature = temperatures?.[index];
    if (Number.isFinite(temperature)) parts.push(`${name} ${Math.round(temperature)}℃`);
  }
  parts.push(`（${label}）`);
  return parts.join("　");
}

let tempLineRequest;

async function loadTempLine(position) {
  try {
    const { latitude, longitude, label } = tempLineLocation(position);
    const params = new URLSearchParams({
      latitude, longitude,
      hourly: "temperature_2m",
      current: "temperature_2m",
      timezone: "Asia/Tokyo",
      forecast_days: "2",
    });
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
      referrerPolicy: "no-referrer",
    });
    if (response.ok) return tempLineText(await response.json(), label);
  } catch {
    // オフラインや応答の読み取り失敗時は行を隠したままにする。
  }
  return "";
}

async function paintTempLine() {
  const box = $("temp-line");
  if (!box) return;
  if (simpleMode) {
    box.hidden = true;
    return;
  }
  if (!homeVisible()) return;
  if (!tempLineRequest) {
    tempLineRequest = loadTempLine(typeof lastPosition !== "undefined" ? lastPosition : null);
  }
  const line = await tempLineRequest;
  box.textContent = line;
  box.hidden = simpleMode || !line;
}

// ===== 期間限定のイベントポップ =====
// 期間・曜日・時間帯の条件を満たす時だけ、ホームに小さく出す
// お知らせ。条件を外れたら自動で消える。イベントの定義は同梱の
// events.json に分離し、次のイベント（正月ダイヤ等）も同じ仕組みで
// 載せられるようにする。常設のブロックにはしない（本人の希望：
// ごちゃごちゃさせない）。閉じる操作は「その日は出さない」で、
// 日付が変わればまた出る。
// 第1弾は深夜バス（2026年12月の金曜・土曜のみ運行、運賃は通常の
// 2倍。各社の公式案内が根拠）。熊本都市バスの三山荘行きだけは
// 時刻表データに便が無いため、タップでつながない案内文として載せる。
// 第2弾は城下まちナイトライン（kind: "notice"）。深夜バスのあとに
// 通町筋から出る乗合タクシーで、時刻表データとは別のサービスのため
// 便にはつながず、入り口ボタンから案内だけを開く形にする。条件を
// 満たすイベントは複数同時に並べて出す。
let eventsData = null;
let eventsLoading = false;
let lastEventFetchAt = -Infinity;
const eventFetchCooldownMs = 30 * 1000;
// 入り口ボタンで開く案内の開閉状態（イベントごと）。
const eventOpenById = {};
const eventDismissKey = "kumamoto-bus-event-dismissed";
const eventDismissedInMemory = Object.create(null);

function eventIsOpen(event) {
  return Boolean(event && eventOpenById[event.id]);
}

function setEventOpen(event, open) {
  if (event) eventOpenById[event.id] = open;
}

// マッチデーの「くわしく見る」の開閉は、かんたん側の入口の開閉と
// 混ざらないよう別のキーで持つ（通常側で詳細を開いても、かんたん側の
// 入口は閉じたままにする）。
function eventDetailsOpen(event) {
  return Boolean(event && eventOpenById[`${event.id}#details`]);
}

function setEventDetailsOpen(event, open) {
  if (event) eventOpenById[`${event.id}#details`] = open;
}

// 「いま」をサービス日で表す。深夜0時〜3時前は前日のサービス日
// として扱う（24時以降の便は前日サービス分のため）。minutes は
// サービス日の0時からの分数で、24:15発は 1455 になる。
function eventNowParts(nowMs = Date.now()) {
  const now = nowMs / 1000;
  let midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  let minutes = Math.floor((now - midnight) / 60);
  if (minutes < 180) {
    midnight -= daySeconds;
    minutes += 1440;
  }
  const day = serviceDay(midnight);
  return { key: day.key, weekday: day.weekday, minutes, start: midnight };
}

// イベントを出す条件：期間内（サービス日の日付）・曜日の一致・
// 時間帯（showFromMin 以上 showToMin 未満）。
function eventInWindow(event, parts) {
  if (!event || !parts) return false;
  const fromKey = String(event.from ?? "").replaceAll("-", "");
  const toKey = String(event.to ?? "").replaceAll("-", "");
  if (!fromKey || !toKey || parts.key < fromKey || parts.key > toKey) return false;
  if (!Array.isArray(event.weekdays) || !event.weekdays.includes(parts.weekday)) return false;
  return parts.minutes >= event.showFromMin && parts.minutes < event.showToMin;
}

// 「今日は出さない」の記録とサービス日が一致するか（純粋関数）。
function eventDismissedOn(dismissed, event, dayKey) {
  return Boolean(event && dismissed && dismissed[event.id] === dayKey);
}

function loadEventDismissed() {
  try {
    const parsed = JSON.parse(localStorage.getItem(eventDismissKey) || "{}");
    const stored = parsed && typeof parsed === "object" ? parsed : {};
    return { ...stored, ...eventDismissedInMemory };
  } catch {
    return { ...eventDismissedInMemory };
  }
}

function dismissEventToday(event, parts) {
  eventDismissedInMemory[event.id] = parts.key;
  const dismissed = loadEventDismissed();
  try { localStorage.setItem(eventDismissKey, JSON.stringify(dismissed)); } catch {}
  setEventOpen(event, false);
  paintEventPop();
}

// いま出すべきイベント（条件を満たし、閉じていないもの全部）と、
// そのサービス日情報。並びは events.json の定義順。
function currentEventPops(nowMs = Date.now()) {
  const events = eventsData && Array.isArray(eventsData.events) ? eventsData.events : [];
  if (!events.length) return [];
  const parts = eventNowParts(nowMs);
  const retained = events.filter(event =>
    !event?.expiresOn || event.expiresOn.replaceAll("-", "") >= parts.key);
  if (retained.length !== events.length) eventsData.events = retained;
  const dismissed = loadEventDismissed();
  return retained
    .filter(candidate =>
      eventInWindow(candidate, parts) && !eventDismissedOn(dismissed, candidate, parts.key))
    .map(event => ({ event, parts }));
}

async function loadEventPop() {
  const now = Date.now();
  if (eventsLoading || now - lastEventFetchAt < eventFetchCooldownMs) return;
  eventsLoading = true;
  lastEventFetchAt = now;
  const resultRequest = simpleMode ? null : getJson("./roasso-result.json", { cache: "no-cache" }).catch(() => null);
  let eventsFetched = false;
  try {
    eventsData = await getJson("./events.json");
    eventsFetched = true;
  } catch {
    // 最後に取得できた定義を使い、次の更新機会に再試行する。
  }
  try {
    if (eventsFetched) paintEventPops();
  } finally {
    if (resultRequest) roassoResult = await resultRequest;
    eventsLoading = false;
    paintNorukumaHitokoto();
  }
}

// イベントの行タップの世代（共通部品 core.js の世代管理）。
// 時刻表の読み込みを待つ間に別の行を押したり、別の場所へ移ったり、
// モードを切り替えたりしたら、前の結果は捨てて後からの操作を
// 優先する（監査第9弾・中5）。
const eventTripGuard = makeGenerationGuard();

// イベントの行が指す便を時刻表から探す。時刻表（発車行と便の
// 停車順）はバス停ごとの塊で遅れて届くため、そのバス停分を先に
// 読み込んでから、サービス日の発車時刻と行き先で照合する。
// 見つからなければ null。
async function findEventBus(item, target) {
  if (!data) return null;
  const parts = eventNowParts();
  const day = serviceDay(parts.start);
  const ids = targetStopIds(target) ?? [];
  const loaded = ensureStopDepartures(ids, true);
  if (loaded) { try { await loaded; } catch { /* 読めなければ見つからない扱い */ } }
  const buses = ids.flatMap(id => busesAtStop(id, target, [day]));
  return buses.find(candidate =>
    candidate.scheduled === day.start + item.minutes * 60 &&
    data.heads[candidate.head] === item.head) ?? null;
}

// 便の行タップ：時刻表にある便は、その便の案内につなぐ。通常
// モードはバス停を開いてから便そのものを開き（見つからなければ
// バス停の発車案内のまま）、かんたんモードも便そのものを開く
// （バス停全体の発車案内だけでは、選んだ便が次の3本に入らない
// 時間帯があるため。見つからなければバス停の発車案内のまま）。
// 案内文だけの行（infoOnly）は何もしない。
async function openEventTrip(item) {
  if (!item || item.infoOnly || !item.stopName) return;
  const gen = eventTripGuard.next();
  if (simpleMode) {
    // 乗るバス停の状態を通常の開き方で揃えてから便を探す。
    // 開けなかった場合（データ未読込など）は、前の選択を対象と
    // 誤認しないよう、選択が差し替わった時だけ先へ進む。
    const before = selection;
    simpleOpenStop(item.stopName);
    if (!data || selection === before) return;
    const target = selection;
    const bus = await findEventBus(item, target);
    if (!eventTripGuard.isCurrent(gen) || !simpleMode || selection !== target) return;
    if (bus) await simpleOpenBus(bus);
    return;
  }
  const target = { stopName: item.stopName };
  selectStop(target);
  if (!data) return;
  const bus = await findEventBus(item, target);
  // 読み込みの間に別の行を押した・選んだ対象そのものが開かれて
  // いない・かんたんモードに切り替えた場合は、後からの操作を
  // 優先して開かない（バス停名だけの照合では、同じバス停の
  // 先に押した行と後から押した行を取り違える）。
  if (!eventTripGuard.isCurrent(gen) || simpleMode || selection !== target) return;
  if (bus) await showBus(bus);
}

function eventPopRow(item, onSelect) {
  const main = `${item.dep} ${item.fromLabel}発 ${item.head}行き`;
  if (item.infoOnly) {
    const row = element("div", undefined, "event-pop-row event-pop-row-info");
    row.append(element("span", main, "event-pop-row-main"));
    row.append(element("span", item.company, "event-pop-row-sub"));
    if (item.note) row.append(element("span", item.note, "event-pop-row-sub"));
    return row;
  }
  const row = button(main, () => {
    if (onSelect) onSelect(item);
    else void openEventTrip(item);
  });
  row.classList.add("event-pop-row");
  const sub = element("span", item.company, "event-pop-row-sub");
  row.append(sub);
  return row;
}

const eventPopSignatures = new WeakMap();

// バスの運行日ではなく端末の暦日で判定する。
function dutyCardLabel(now) {
  const monthDay = (now.getMonth() + 1) * 100 + now.getDate();
  if (monthDay >= 1229 || monthDay <= 103) return "年末年始の当番医";
  const day = now.getDay();
  if (day === 0 || day === 6 || (day === 5 && now.getHours() >= 17)) return "週末の当番医";
  const key = String(now.getFullYear() * 10000 + monthDay);
  return jpHolidays.has(key) ? "当番医" : "";
}

let dutyCardTimer;
function currentDutyCardLabel() {
  const now = new Date();
  const next = new Date(now);
  next.setHours(now.getDay() === 5 && now.getHours() < 17 ? 17 : 24, 0, 0, 0);
  clearTimeout(dutyCardTimer);
  dutyCardTimer = setTimeout(paintEventPop, next - now);
  return dutyCardLabel(now);
}

function prepareEventPop(box, currents, openKey = false) {
  // 閉じる操作が記録する日は署名に含め、同じ日の時刻の変化は無視する。
  // 開閉状態は、その画面で開閉するイベント分だけ署名に含める
  // （かんたん側で開いても通常側のカードは作り直さない）。
  const signature = currents.length
    ? JSON.stringify([currents.map(({ event, parts }) => [event, parts.key]), openKey])
    : null;
  if (eventPopSignatures.get(box) === signature) return false;
  eventPopSignatures.set(box, signature);
  box.replaceChildren();
  return true;
}

let eventListOpen = false;

let dutyCardDay = "";
let eventPopRefresh = 0;

async function paintEventPop() {
  const refresh = ++eventPopRefresh;
  const label = currentDutyCardLabel();
  const day = dutyDayKeys().today;
  // お知らせの開閉は通信を待たず、確認済みの当番医は日付が変われば外す。
  renderEventPop(label && dutyCardDay === day ? label : "");
  if (!label || !homeVisible()) return;
  const duty = await availableDutyData();
  if (refresh !== eventPopRefresh || day !== dutyDayKeys().today) return;
  dutyCardDay = duty ? day : "";
  renderEventPop(duty ? label : "");
}

function renderEventPop(dutyLabel) {
  const entry = $("header-duty");
  entry.hidden = !dutyLabel;
  if (dutyLabel) {
    entry.textContent = "＋ " + dutyLabel.replace("の当番医", "の\n当番医");
    entry.setAttribute("aria-label", dutyLabel);
    entry.onclick = openDutyEntry;
  }

  const box = $("event-pop");
  if (!box) return;
  const currents = currentEventPops();
  // 通常側で開閉する案内イベントだけを署名に含める
  // （matchday の「くわしく見る」も開閉するので含める）。
  const openKey = currents
    .filter(({ event }) => event.kind === "notice")
    .map(({ event }) => event.style === "matchday" ? eventDetailsOpen(event) : eventIsOpen(event));
  if (currents.length > 1) openKey.push(eventListOpen);
  if (!prepareEventPop(box, currents, openKey)) return;
  box.hidden = !currents.length;
  updateNoticeShelf();
  if (currents.length > 1) {
    const toggle = button(`お知らせ ${currents.length}件`, () => {
      eventListOpen = !eventListOpen;
      paintEventPop();
      box.firstElementChild?.focus();
    });
    toggle.classList.add("notice-toggle");
    toggle.setAttribute("aria-expanded", String(eventListOpen));
    box.append(toggle);
  }
  const visible = currents.length > 1 && !eventListOpen ? [] : currents;
  for (const { event, parts } of visible) {
    box.append(event.kind === "notice"
      ? (event.style === "matchday" ? eventMatchdayCard(event, parts) : eventNoticeCard(event, parts))
      : eventTripCard(event, parts));
  }
}

// イベント定義にチームカラー等の差し色（accent）があれば、カードに
// CSS変数として渡す。色は事実の範囲（チームカラー）だけに使い、
// ロゴや公式の絵は使わない。
function applyEventAccent(card, event) {
  if (event.accent) card.style.setProperty("--event-accent", event.accent);
}

// 便の一覧を持つイベント（深夜バス）のカード。顔は夜空の帯だけに
// 絞り（ロアッソのマッチデーと同じ考え方）、便の一覧は帯を押した
// 時のポップアップに出す。
function eventTripCard(event, parts) {
  const card = element("div", undefined, "event-pop-card event-night");
  applyEventAccent(card, event);
  const band = button(undefined, () => openNightBus(event, band));
  band.classList.add("event-night-band");
  band.append(element("span", `${event.icon ?? "🌙"} ${event.title}`, "event-night-title"));
  if (event.lead) band.append(element("span", event.lead, "event-night-lead"));
  band.append(element("span", "タップで便の一覧を見る", "event-night-chip"));
  card.append(band);
  const close = button("今日は出さない", () => dismissEventToday(event, parts));
  close.classList.add("event-pop-close");
  close.classList.add("event-night-close");
  card.append(close);
  return card;
}

let nightBusOpener = null;

function openNightBus(event, opener) {
  const modal = $("nightbus-modal");
  if (!modal.hidden) return;
  nightBusOpener = opener ?? null;
  $("nightbus-title").textContent = `${event.icon ?? "🌙"} ${event.title}`;
  const content = $("nightbus-content");
  const list = element("div", undefined, "event-pop-list");
  for (const item of event.items ?? []) {
    list.append(eventPopRow(item, selected => {
      closeNightBus();
      void openEventTrip(selected);
    }));
  }
  content.replaceChildren();
  content.append(list);
  for (const note of event.notes ?? []) {
    content.append(element("p", note, "event-pop-note"));
  }
  modal.hidden = false;
  lockBodyScroll();
  $("nightbus-close").focus?.();
}

function closeNightBus() {
  const modal = $("nightbus-modal");
  if (modal.hidden) return;
  modal.hidden = true;
  $("nightbus-content").replaceChildren();
  unlockBodyScroll();
  nightBusOpener?.focus?.();
  nightBusOpener = null;
}

$("nightbus-close").addEventListener("click", closeNightBus);

// 案内だけのイベント（城下まちナイトライン）のカード。入り口の
// ボタンを押すと黄色い案内枠が開く。時刻表の便にはつながない。
function eventNoticeCard(event, parts) {
  const card = element("div", undefined, "event-pop-card");
  if (event.style === "christmas") card.classList.add("event-christmas");
  applyEventAccent(card, event);
  const head = element("div", undefined, "event-pop-head");
  const entry = button(
    `${event.icon ?? ""} ${event.entryLabel ?? event.title}`.trim(),
    () => {
      setEventOpen(event, !eventIsOpen(event));
      paintEventPop();
    });
  entry.classList.add("event-notice-entry");
  entry.setAttribute("aria-expanded", String(eventIsOpen(event)));
  head.append(entry);
  const close = button("今日は出さない", () => dismissEventToday(event, parts));
  close.classList.add("event-pop-close");
  head.append(close);
  card.append(head);
  if (eventIsOpen(event)) card.append(eventNoticePanel(event));
  return card;
}

// ナイトラインの案内枠（黄色地＋濃い枠。冠水の注意書きと同じ
// 流儀で、タップで便につながる行とは見た目で区別する）。
function eventNoticePanel(event) {
  const panel = element("div", undefined, "event-notice-panel");
  if (event.heading) {
    panel.append(element("p",
      `${event.icon ?? ""} ${event.heading}`.trim(), "event-notice-heading"));
  }
  for (const line of event.lines ?? []) {
    panel.append(element("p", line.text,
      line.strong ? "event-notice-line event-notice-line-strong" : "event-notice-line"));
  }
  for (const note of event.notes ?? []) {
    panel.append(element("p", note, "event-notice-note"));
  }
  if (event.destination) panel.append(eventDirectionsButton(event.destination));
  appendEventOfficialLink(panel, event.officialUrl, "event-notice-line");
  return panel;
}

// マッチデーのカードは顔が命：出すのは開催ラベル・対戦カード・
// キックオフ・会場・行き方チップだけに絞る（承認済み試作A）。
// シャトルや当日の注意などの詳細は「くわしく見る」を開いた時だけ
// 小さく出す。詳細を顔に全部並べると文字の壁になる。
function eventMatchdayCard(event, parts) {
  const card = element("div", undefined, "event-pop-card event-matchday");
  const destination = event.destination;
  const main = destination?.name
    ? button(undefined, () => openEventDirections(destination, event))
    : element("div");
  main.classList.add("event-matchday-main");
  const content = element("span", undefined, "event-matchday-content");
  content.append(element("span", "ホームゲーム開催！", "event-matchday-label"));
  const heading = event.heading || event.title;
  if (heading) content.append(element("span", heading, "event-matchday-heading"));

  const [kickoff, venueFallback] = (event.lines?.[0]?.text ?? "").split("｜");
  if (kickoff?.trim()) content.append(element("span", kickoff.trim(), "event-matchday-kickoff"));
  const venue = destination?.name || venueFallback?.trim();
  if (venue) content.append(element("span", venue, "event-matchday-venue"));

  main.append(content);
  if (destination?.name) {
    main.append(element("span", "タップで行き方を調べる", "event-matchday-chip"));
  }
  card.append(main);

  const detailLines = (event.lines ?? []).slice(1).filter(line => line?.text);
  const detailNotes = (event.notes ?? []).filter(Boolean);
  const hasDetails = detailLines.length > 0 || detailNotes.length > 0
    || Boolean(event.officialUrl?.startsWith("https://"));
  const open = hasDetails && eventDetailsOpen(event);
  if (open) {
    const details = element("div", undefined, "event-matchday-details");
    for (const line of detailLines) {
      details.append(element("p", line.text,
        line.strong ? "event-matchday-detail event-matchday-detail-strong" : "event-matchday-detail"));
    }
    for (const note of detailNotes) {
      details.append(element("p", note, "event-matchday-detail"));
    }
    appendEventOfficialLink(details, event.officialUrl, "event-matchday-official");
    card.append(details);
  }

  const foot = element("div", undefined, "event-matchday-foot");
  if (hasDetails) {
    const more = button(open ? "閉じる" : "くわしく見る", () => {
      setEventDetailsOpen(event, !eventDetailsOpen(event));
      paintEventPop();
    });
    more.classList.add("event-matchday-more");
    more.setAttribute("aria-expanded", String(open));
    foot.append(more);
  }
  const close = button("今日は出さない", click => {
    click.stopPropagation();
    dismissEventToday(event, parts);
  });
  close.classList.add("event-matchday-close");
  foot.append(close);
  card.append(foot);
  return card;
}

function appendEventOfficialLink(panel, url, rowClass) {
  if (!url?.startsWith("https://")) return;
  const link = element("a", "公式サイトで試合情報を見る");
  link.href = url;
  const row = element("p", undefined, rowClass);
  row.append(link);
  panel.append(row);
}

function eventDirectionsButton(destination) {
  const action = button("通常のバスでの行き方を検索", () => openEventDirections(destination));
  action.classList.add("event-directions");
  return action;
}

function matchdayKickoff(event) {
  let kickoff = typeof event?.kickoffAt === "string" ? Date.parse(event.kickoffAt) / 1000 : NaN;
  if (!Number.isFinite(kickoff)) {
    const text = event?.lines?.[0]?.text ?? "";
    const date = text.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    const time = text.match(/(\d{1,2}):(\d{2})キックオフ/);
    if (!date || !time) return null;
    kickoff = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3])) / 1000
      + Number(time[1]) * 3600 + Number(time[2]) * 60 - jst;
  }
  return kickoff;
}

// 試合カードから行き方を開く時は、キックオフの1時間前を「着きたい
// 時間」の既定にする（2026-12-12 本人の希望）。締切が今日か明日で、
// まだ過ぎていない時だけ入れる。それ以外（3日以上先・締切を過ぎた後）
// は null を返し、今までどおり「いまから探す」にする。キックオフは
// kickoffAt を優先し、読めなければ定義の1行目から読む。
function matchdayArrivalPreset(event, now = Date.now() / 1000) {
  const kickoff = matchdayKickoff(event);
  if (kickoff === null) return null;
  const deadline = kickoff - 3600;
  if (deadline <= now) return null;
  const dayOf = value => Math.floor((value + jst) / daySeconds);
  const diff = dayOf(deadline) - dayOf(now);
  if (diff !== 0 && diff !== 1) return null;
  return { value: timeText(deadline), tomorrow: diff === 1 };
}

async function openEventDirections(destination, event) {
  const input = $("place-query");
  if (simpleMode) applySimpleMode(false, false);
  input.value = destination.name;
  input.dispatchEvent(new Event("input"));
  input.scrollIntoView({ block: "center" });
  input.focus({ preventScroll: true });
  const status = $("place-status");
  if (!data) {
    showStatusError(status, "バスのデータを読み込み中です。読み込み後にもう一度お試しください。", true);
    return;
  }
  const request = beginPlaceSearch();
  await ensureGeo();
  if (request.signal.aborted || simpleMode || input.value !== destination.name) return;
  if (event?.style === "matchday") {
    const preset = matchdayArrivalPreset(event);
    if (preset) {
      setTimeDay(preset.tomorrow);
      const timeInput = $("arrive-by-time");
      timeInput.value = preset.value;
      setTimeMode(true);
      timeInput.dispatchEvent(new Event("change"));
    }
  }
  showNearby(destination);
}

let delayMapEntryBusy = false;
let delayMapEntryState = "";

function paintDelayMapEntry(cells) {
  const top = cells.filter(cell => cell.avgMin >= 3)
    .sort((a, b) => b.avgMin - a.avgMin).slice(0, 3);
  let total = 0;
  let count = 0;
  for (const cell of cells) {
    total += cell.avgMin * cell.count;
    count += cell.count;
  }
  const average = Math.floor(total / count);
  const cityAvg = Number.isFinite(average) && average > 0 ? average : 0;
  const state = JSON.stringify([top, cityAvg]);
  if (state === delayMapEntryState) return;
  const entry = $("delay-map-entry");
  const hidden = cityAvg < 8;
  const percent = ratio => Math.max(0, Math.min(100, ratio * 100)) + "%";
  const blobs = top.map(({ s, w, n, e, avgMin }) => {
    const blob = element("span");
    blob.style.left = percent(((w + e) / 2 - 130.55) / (130.86 - 130.55));
    blob.style.top = percent((32.92 - (s + n) / 2) / (32.92 - 32.68));
    blob.style.width = Math.min(58, 34 + avgMin * 2) + "px";
    blob.style.setProperty("--heat", avgMin >= 8 ? "#d43a2f" : avgMin >= 5 ? "#ef8a2a" : "#f2c230");
    return blob;
  });
  $("delay-map-blobs").replaceChildren(...blobs);
  const summary = top.length && cityAvg ? `いま市内で平均約${cityAvg}分の遅れ` : "";
  $("delay-map-summary").textContent = summary || "今、遅れているエリアを地図で見る";
  entry.setAttribute("aria-label", summary ? "遅れマップ " + summary : "遅れマップ");
  if (entry.hidden !== hidden) entry.hidden = hidden;
  delayMapEntryState = state;
}

async function refreshDelayMapEntry() {
  if (!homeVisible() || delayMapEntryBusy) return;
  delayMapEntryBusy = true;
  const key = "kumamoto-bus-delaymap-entry-cache";
  try {
    const cached = JSON.parse(localStorage.getItem(key));
    const age = Date.now() - cached?.at;
    if (age >= 0 && age < 180000) paintDelayMapEntry(cached.payload.cells);
  } catch { /* 保存データが読めなくても取得する */ }
  try {
    const payload = await getJson("/api/delay-map");
    paintDelayMapEntry(payload.cells);
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), payload }));
  } catch { /* 通信・保存失敗時は表示を維持 */ }
  finally { delayMapEntryBusy = false; }
}

window.addEventListener("pageshow", event => {
  if (event?.persisted) void refreshDelayMapEntry();
});

function paintEventPops() {
  paintEventPop();
}

function refreshEventPops() {
  if (document.hidden) return;
  paintNorukumaHitokoto();
  // 取得を待たず、手元の定義で現在の時間帯の表示に揃える。
  paintEventPops();
  void loadEventPop();
}

document.addEventListener("DOMContentLoaded", refreshEventPops);
document.addEventListener("visibilitychange", refreshEventPops);
window.addEventListener("pageshow", refreshEventPops);
setInterval(refreshEventPops, 5 * 60 * 1000);

let pickupNearbyGuard;

function resetPickupNearby() {
  if (!pickupNearbyGuard) return;
  pickupNearbyGuard.invalidate();
  const nearby = $("pickup-nearby");
  nearby.disabled = false;
  nearby.querySelector("span").textContent = "近くのバス停から選ぶ";
}

function closePickup() {
  resetPickupNearby();
  pickup = null;
}

function openPickup() {
  openPickupSearch(false);
}

function openPickupSearch(sending) {
  if (simpleMode) return;
  closePickup();
  if (!pickupNearbyGuard) pickupNearbyGuard = makeGenerationGuard();
  $("send-menu").hidden = true;
  const pickupTitle = $("pickup-title");
  pickupTitle.textContent = sending ? "乗ったよ！" : "待つココ";
  // 見出しは全画面で見せない（本人の判断 2026-12-19）。下タブや中身で分かるため不要。
  // 読み上げ用の名前とフォーカス先としては残すため、文字自体は消さず見た目だけ隠す。
  pickupTitle.classList.add("visually-hidden");
  openBottomView("pickup-view", sending ? "bottom-create" : "bottom-home", "pickup-title");
  $("pickup-search").hidden = false;
  $("pickup-result").hidden = true;
  const codeForm = $("pickup-code-form");
  codeForm.hidden = sending;
  $("pickup-code").value = "";
  codeForm.onsubmit = sending ? null : submitPickupCode;
  const query = $("pickup-query");
  query.placeholder = sending ? "乗ったバス停" : "待つバス停";
  query.setAttribute("aria-label", query.placeholder);
  query.value = "";
  const list = $("pickup-stops");
  function appendStop(results, name, label) {
    const button = element("button", label);
    button.onclick = () => sending ? selectSendStop(name) : selectPickupStop(name);
    listItem(results, button);
  }
  const nearby = $("pickup-nearby");
  nearby.onclick = async () => {
    const gen = pickupNearbyGuard.next();
    nearby.disabled = true;
    nearby.querySelector("span").textContent = "探しています…";
    try {
      await ensureGeo();
      if (!pickupNearbyGuard.isCurrent(gen)) return;
      const stops = await familyLocateNearbyStops();
      if (!pickupNearbyGuard.isCurrent(gen) || $("pickup-search").hidden) return;
      if (!stops || !stops.length) {
        list.textContent = stops
          ? "近くにバス停が見つかりません。名前で探してください。"
          : "現在地を使えませんでした。名前で探してください。";
        return;
      }
      const results = element("ul", undefined, "results");
      list.replaceChildren(results);
      for (const stop of stops) appendStop(results, stop.name, familyStopButtonLabel(stop));
    } catch {
      if (pickupNearbyGuard.isCurrent(gen)) {
        list.textContent = "現在地を使えませんでした。名前で探してください。";
      }
    } finally {
      if (pickupNearbyGuard.isCurrent(gen)) resetPickupNearby();
    }
  };
  function search() {
    resetPickupNearby();
    list.replaceChildren();
    const term = query.value.trim();
    if (!data || !stopSearch) {
      list.textContent = "バス停を読み込んでいます。少し待ってから検索してください。";
      return;
    }
    const names = term ? searchMyRouteStops(term).matches.map(item => item.name) : usualNames();
    if (!term && names.length) list.append(element("h3", "いつものバス停"));
    if (term && !names.length) list.textContent = "バス停が見つかりません。";
    if (!names.length) return;
    const results = element("ul", undefined, "results");
    list.append(results);
    for (const name of names) appendStop(results, name, name);
  }
  query.oninput = search;
  $("pickup-form").onsubmit = event => {
    event.preventDefault();
    query.blur();
    search();
  };
  search();
}

async function selectPickupStop(name) {
  const state = { name, buses: [], done: false };
  pickup = state;
  $("pickup-search").hidden = true;
  const panel = $("pickup-result");
  panel.hidden = false;
  panel.className = "";
  const message = element("p", "着くバスを調べています…");
  const again = element("button", "バス停を選び直す", "bar-go");
  again.onclick = openPickup;
  panel.replaceChildren(message, again);
  window.scrollTo({ top: 0 });
  const calls = fullLoaded && !fullLoadFailed && await loadPickupCalls(name).catch(() => null);
  if (!calls) {
    if (pickup === state) message.textContent = "時刻表を読み込めませんでした";
    return;
  }
  if (pickup !== state) return;
  state.calls = calls;
  renderPickup();
  syncRtPolling();
  await ensureTripMap();
  if (pickup === state) void refreshRealtime();
}

async function submitPickupCode(event) {
  event.preventDefault();
  const input = $("pickup-code");
  const code = input.value.trim();
  input.blur();
  resetPickupNearby();
  const gen = pickupNearbyGuard.next();
  const list = $("pickup-stops");
  const message = element("p", "番号を確認しています…");
  message.setAttribute("role", "status");
  list.querySelector('[role="status"]')?.remove();
  list.prepend(message);
  const result = /^\d{4}$/.test(code) ? await claimPickupCode(code) : { reason: "not_found" };
  if (!pickupNearbyGuard.isCurrent(gen) || $("pickup-search").hidden) return;
  if (!result.ok) {
    message.textContent = ({
      not_found: "番号がちがうようです。確かめてください。",
      used: "使用済みです。新しい番号を作ってもらってください",
      expired: "番号の期限が切れています。もう一度作ってもらってください。",
      limited: "何度もまちがえたので、しばらく使えません。少し待ってください。",
      destination: "この番号は行き先の番号です。行き先の取り込みは、かんたんモードの番号入力で使ってください。",
    })[result.reason] || "つながりませんでした。もう一度押してください。";
    return;
  }
  input.value = "";
  const { stop, bus, day, time, route, head, alight, alightTime } = result.payload;
  const params = new URLSearchParams({ stop, bus, day, time, route, head, alight, alightTime, pickup: "1" });
  const link = { stopId: stop, index: bus, minutes: time, dayKey: day,
    route: params.get("route"), head: params.get("head") };
  await restorePickup(link, params, "そのバスは見つかりませんでした（運行が終わったか、日付が変わった可能性があります）。");
}

async function restorePickup(link, params, failureMessage) {
  closePickup();
  $("send-menu").hidden = true;
  $("pickup-title").textContent = "待つココ";
  $("pickup-title").classList.add("visually-hidden");
  openBottomView("pickup-view", "bottom-home", "pickup-title");
  $("pickup-search").hidden = true;
  const panel = $("pickup-result");
  panel.hidden = false;
  panel.className = "";
  panel.textContent = "着くバスを調べています…";
  const state = { buses: [] };
  pickup = state;
  let bus;
  if (stopsById.has(link.stopId)) {
    try {
      await ensureStopDepartures([link.stopId]);
      bus = sharedPickupFromLink(link, params, Date.now() / 1000);
    } catch { /* 読み込めない場合もバス停を選び直せるようにする */ }
  }
  if (pickup !== state) return;
  if (!bus) {
    openPickup();
    $("pickup-stops").prepend(element("p", failureMessage || "リンクのバスは見つかりませんでした（運行が終わったか、日付が変わった可能性があります）。"));
    return;
  }
  state.name = stopsById.get(bus.stopId).name;
  state.fixed = true;
  state.bus = bus;
  // 遅れた便を定刻だけで終了扱いにする前に、初回の運行情報を待つ。
  state.loading = true;
  renderPickup();
  syncRtPolling();
  await ensureTripMap();
  if (pickup !== state) return;
  await refreshRealtime();
  if (pickup !== state) return;
  state.loading = false;
  renderPickup();
}

function renderPickup() {
  if (!pickup || simpleMode || (!pickup.fixed && !pickup.calls)) return;
  const panel = $("pickup-result");
  const now = Date.now() / 1000;
  if (pickup.fixed) {
    if (pickup.done) return;
    const tracked = pickupTracked(now);
    pickup.done = !pickup.loading && tracked.ended;
    pickup.buses = pickup.done ? [] : [tracked];
  } else {
    pickup.buses = pickupCandidates(pickup.calls, now);
    pickup.done = pickup.buses.length === 0;
    if (!pickup.done) pickup.bus = pickup.buses[0];
    else if (pickup.bus) pickup.bus = pickupTiming(pickup.bus, now);
  }
  const bus = pickup.bus;
  panel.replaceChildren(element("h2", pickup.name));
  panel.className = bus ? "route-group pickup-track" : "";
  if (bus) {
    const head = data.heads[bus.head];
    panel.append(element("small", pickupLabel(bus) + (head ? "　" + head + "ゆき" : "")));
    const main = element("strong", pickupMessage(bus));
    if (!bus.status && bus.remaining >= 60) {
      main.replaceChildren("あと", element("b", Math.ceil(bus.remaining / 60)), "分");
      main.className = "pickup-minutes";
    }
    panel.append(main);
    if (!bus.status && !bus.live) panel.append(element("p", pickupTimeNote(bus)));
    if (bus.live && !bus.status && bus.remaining >= 0) {
      panel.append(element("h3", timeText(bus.predicted) + " ごろ着きます"));
      if (bus.delay >= 60) panel.append(element("p", "約" + Math.round(bus.delay / 60) + "分おくれています", "pickup-delay"));
      else if (Math.abs(bus.delay) < 60) panel.append(element("p", "定刻通り", "pickup-delay"));
    }
    if (pickup.fixed) panel.append(element("small", "送ってもらったバスを見ています"));
    if (!bus.ended) panel.append(element("small", "自動で更新しています"));
  } else {
    panel.append(element("p", "3時間以内に着くバスは見つかりません。"));
  }
  const again = element("button", "バス停を選び直す", "bar-go");
  again.onclick = openPickup;
  panel.append(again);
}

// 発車直後にも選べるよう、まだ終点に着いていない出発済みの便も並べる。
async function selectSendStop(name) {
  resetPickupNearby();
  const state = { name, buses: [], done: true };
  pickup = state;
  $("pickup-search").hidden = true;
  const panel = $("pickup-result");
  panel.hidden = false;
  panel.className = "route-group send-list";
  const back = button("バス停を選び直す", () => openPickupSearch(true));
  panel.replaceChildren(element("p", "発車時刻を調べています…"), back);
  window.scrollTo({ top: 0 });
  const target = { stopName: name };
  const ok = await ensureStopDepartures(targetStopIds(target));
  if (pickup !== state) return;
  panel.replaceChildren(element("h2", name), back);
  if (ok === false) {
    panel.append(element("p", "時刻表を読み込めませんでした。"));
    return;
  }
  const now = Date.now() / 1000;
  const { matches, midnight } = matchingBuses(target, now);
  const buses = matches.filter(bus => {
    const calls = data.trips[bus.index];
    return calls && calls.slice(bus.position + 1).some(callAllowsDrop) &&
      estimate(bus, calls.length - 1).predicted >= now;
  }).sort((a, b) => a.predicted - b.predicted);
  if (!buses.length) panel.append(element("p", "発車する便が見つかりません。"));
  const past = buses.filter(bus => bus.predicted < now).reverse();
  const future = buses.filter(bus => bus.predicted >= now);
  function sendVia(items, index, fallback) {
    const bus = items[index];
    const neighbors = [items[index - 1], items[index + 1]]
      .filter(other => other && data.heads[other.head] === data.heads[bus.head]);
    if (!neighbors.length) return fallback;
    // 路線名の略記ではなく、乗車後の実際の途中停留所を比較する。
    const stops = item => data.trips[item.index].slice(item.position + 1, -1)
      .map(([id]) => data.stops[id].name);
    const others = neighbors.map(item => new Set(stops(item)));
    const via = stops(bus);
    return via.find(stop => others.every(set => !set.has(stop)))
      || via.find(stop => others.some(set => !set.has(stop)))
      || fallback;
  }

  function appendBuses(items, label) {
    if (!items.length) return;
    const section = element("section");
    section.append(element("h3", label));
    const more = button("もっと見る", appendPage);
    let offset = 0;
    function appendPage() {
      more.remove();
      const end = Math.min(offset + 16, items.length);
      for (; offset < end; offset++) {
        const bus = items[offset];
        const { routeName, chainOnly, cardVia } = routeParts(bus);
        const via = sendVia(items, offset, cardVia);
        const card = button("", () => selectSendBus(bus, name, via));
        card.className = "bus fd-card";
        const row = element("div", undefined, "row");
        const dest = (chainOnly ? "" : routeName + " ／ ") + data.heads[bus.head] + "行き";
        const prefix = bus.predicted >= midnight + daySeconds ? "翌日 " : "";
        row.append(element("time", (bus.live ? "" : "定刻 ") + prefix + timeText(bus.predicted)));
        if (bus.live) row.append(element("small", "予測（定刻 " + timeText(bus.scheduled) + "）"));
        row.append(element("span", dest, "dest"));
        card.append(row);
        if (via) card.append(element("small", "経由：" + via));
        section.append(card);
      }
      if (offset < items.length) section.append(more);
    }
    appendPage();
    panel.append(section);
  }
  appendBuses(past, "発車時刻を過ぎた便");
  appendBuses(future, "これからの便");
}

function pickupPaperButton(label, accessibleName, path, action) {
  const node = button(label, action);
  node.setAttribute("aria-label", accessibleName);
  const icon = element("span");
  icon.innerHTML = `<svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`;
  node.prepend(icon);
  return node;
}

function selectSendBus(bus, name, via) {
  const state = { buses: [bus] };
  pickup = state;
  const panel = $("pickup-result");
  const list = element("ul", undefined, "results");
  const status = element("p");
  status.setAttribute("role", "status");
  const preset = alightTargetOf(bus);
  const live = currentTrip(bus);
  const at = eventPosition(bus, live);
  panel.replaceChildren(element("h2", "降りるバス停を選ぶ"),
    element("p", timeText(bus.scheduled) + "発　" + (via ? "経由：" + via + "　" : "") + data.heads[bus.head] + "行き"),
    button("便を選び直す", () => selectSendStop(name)), list);
  data.trips[bus.index].forEach((call, position) => {
    if (!alightSettable(bus, position, at) || !callAllowsDrop(call)) return;
    const row = button("", async () => {
      if (state.issuing) return;
      state.issuing = true;
      for (const choice of list.querySelectorAll("button")) {
        choice.setAttribute("aria-pressed", String(choice === row));
      }
      status.textContent = "番号を作っています…";
      row.after(status);
      const info = shareInfoFor(bus, position);
      info.url = pickupShareUrl(bus, position);
      const text = "この便に乗ったよ！\n" + buildShareText(info);
      const payload = {
        v: 1, kind: "pickup", stop: bus.stopId, bus: bus.index, day: bus.day.key,
        time: data.trips[bus.index][bus.position][1], route: bus.route, head: bus.head,
        alight: data.stops[call[0]].id, alightTime: call[1],
      };
      const issued = await createPickupCode(payload, bus.day.start);
      if (pickup !== state) return;
      state.issuing = false;
      if (!issued) {
        status.textContent = "番号は作れませんでした。リンクで送ってください";
        const feedback = element("span");
        status.append(feedback);
        void shareTextOrCopy(text, feedback);
        return;
      }
      const { code, expiresAt } = issued;
      const until = timeText(expiresAt / 1000);
      const share = text + `\nアプリ「くまもとバスどこ？」の通常モードの「待つココ」で、番号 ${code} を入れてね（${until}まで有効）。`;
      status.textContent = "";
      panel.className = "";
      const paper = element("div", undefined, "pickup-paper");
      const top = element("div", undefined, "paper-top");
      const actions = element("div", undefined, "paper-actions");
      top.append(element("h2", "待つココの番号"),
        element("strong", code, "pickup-code-number"),
        element("p", until.replace(":", "時") + "分まで有効"));
      actions.append(
        pickupPaperButton("送る", "送る", "M5 13v8h14v-8M12 15V3m-6 6 6-6 6 6",
          () => shareTextOrCopy(share, status)),
        pickupPaperButton("コピー", "番号をコピー", "M6 15H3V3h12v3M9 9h12v12H9z", async () => {
          try {
            await navigator.clipboard.writeText(code);
            status.textContent = "番号をコピーしました。";
          } catch {
            status.textContent = "コピーできませんでした。番号を直接伝えてください。";
          }
        }),
        pickupPaperButton("番号を取り消す", "番号を取り消して便を選び直す", "M10 5 4 11l6 6M4 11h9q7 0 7 8", tearOff));

      function tearOff() {
        if (paper.classList.contains("torn")) return;
        paper.classList.add("torn");
        for (const control of actions.children) control.disabled = true;
        void revokePickupCode(code);
        setTimeout(() => {
          if (pickup === state && paper.isConnected) selectSendStop(name);
        }, 600);
      }

      paper.append(top, actions);
      panel.replaceChildren(paper, status);
      window.scrollTo({ top: 0 });
    }, position === preset);
    row.className = "row";
    row.append(element("time", timeText(estimate(bus, position, false, live).predicted)),
      element("span", undefined, "tl-dot"), element("span", data.stops[call[0]].name, "tl-name"));
    if (position === preset) row.append(element("span", "降車予定", "tl-chip"));
    listItem(list, row);
  });
  if (!list.children.length) panel.append(element("p", "この先に降りられるバス停がありません。"));
  window.scrollTo({ top: 0 });
  void ensureTripMap().then(() => {
    if (pickup === state) void refreshRealtime();
  });
}

// 遅れマップの入口。表示に使う上位3件だけを比較して描き直す。
