import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（他のテストと同方式）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

function sliceFunction(name) {
  let start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  // async 関数は接頭辞ごと切り出す（await が構文エラーになるため）。
  if (html.slice(start - 6, start) === "async ") start -= 6;
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const place = (label, tier, lat = 32.8, lon = 130.7) =>
  ({ name: label, label, display_name: label, lat, lon, matchTier: tier });

// --- 認識後の流れ（startVoiceRoute）：$ と検索・表示をモックする ---
function makeHarness(localResults) {
  const calls = { shown: [], submitted: 0, inputEvents: 0 };
  const elements = {
    "place-query": {
      value: "",
      dispatchEvent(event) { if (event.type === "input") calls.inputEvents++; return true; },
    },
    "place-form": {
      dispatchEvent(event) { if (event.type === "submit") calls.submitted++; return true; },
    },
  };
  const harnessFactory = new Function(
    "$", "searchLocalPlaces", "showNearby", "setTimeout",
    "let placeRequest;\n" +
    sliceFunction("beginPlaceSearch") +
    sliceFunction("withLocalDeadline") +
    sliceFunction("placeShortLabel") +
    sliceFunction("placeLabelOf") +
    sliceFunction("distanceMeters") +
    sliceFunction("dedupePlaces") +
    sliceFunction("placeNameOf") +
    sliceFunction("placeNameKeys") +
    sliceFunction("samePlaceByName") +
    sliceFunction("placePreferredOver") +
    sliceFunction("voiceRoutePick") +
    sliceFunction("startVoiceRoute") +
    "\nreturn { startVoiceRoute, beginPlaceSearch };",
  );
  const { startVoiceRoute: run, beginPlaceSearch } = harnessFactory(
    id => elements[id],
    async query => typeof localResults === "function" ? localResults(query) : localResults,
    placeArg => { calls.shown.push(placeArg); },
    // 検索完了後に残る withLocalDeadline のタイマーだけで終了を待たせない。
    (...args) => setTimeout(...args).unref(),
  );
  return { calls, elements, run, beginPlaceSearch };
}

export { html, pageHtml, sliceFunction, place, makeHarness };
