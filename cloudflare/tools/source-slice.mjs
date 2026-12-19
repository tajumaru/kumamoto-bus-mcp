import assert from "node:assert/strict";
import { Script } from "node:vm";

export function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `開始マーカーが無い: ${startMarker}`);
  if (endMarker === undefined) return source.slice(start);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(end >= 0, `終了マーカーが無い: ${endMarker}`);
  return source.slice(start, end + endMarker.length);
}

export function sliceFunction(source, name, prefix = "function ") {
  const rest = sliceBetween(source, prefix + name + "(");
  // 閉じ波括弧ごとに、関数全体の括弧が対応したかを JS の構文解析で判定する。
  // 文字列、コメント、正規表現内の括弧も扱える。コードは実行しない。
  for (let end = rest.indexOf("}"); end >= 0; end = rest.indexOf("}", end + 1)) {
    const candidate = rest.slice(0, end + 1);
    try {
      new Script(candidate);
      return candidate;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  throw new Error(`${name} の関数末尾が見つからない`);
}
