// 家族共有の「QRを見せる」のテスト（2026-12-08 本人決定：渡し方は
// QRと番号の2本にし、リンクを送る方式はやめる）。
// - QR の中身はリンクと同じ URL で、行列から独立した手順で
//   読み戻すと元の URL に一致し、既存の #d= 取り込みで行き先が
//   そのまま戻る（受け取り側の互換）。
// - QR 生成（qr.js）は端末内で完結し、通信しない。
// - 版・サイズ・ファインダ等の構造と、容量を超えたら null。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const qrJs = await readFile(new URL("../public/js/qr.js", import.meta.url), "utf8");
const coreJs = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const swJs = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

function sliceFunctionFrom(src, name) {
  let start = src.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  if (src.slice(start - 6, start) === "async ") start -= 6;
  return src.slice(start, src.indexOf("\n}\n", start) + 3);
}
function sliceConstFrom(src, name) {
  const start = src.indexOf(`const ${name} =`);
  assert.ok(start >= 0, `${name} が無い`);
  return src.slice(start, src.indexOf("\n", start) + 1);
}
function sliceTableFrom(src, name) {
  const start = src.indexOf(`const ${name} = [`);
  assert.ok(start >= 0, `${name} が無い`);
  return src.slice(start, src.indexOf("];", start) + 2);
}

// --- qr.js の部品を取り出して評価する ---
const qrFactory = new Function(
  qrJs.slice(qrJs.indexOf("const qrGfExp"), qrJs.indexOf("function qrGfMul")) +
  sliceFunctionFrom(qrJs, "qrGfMul") +
  sliceFunctionFrom(qrJs, "qrRsDivisor") +
  sliceFunctionFrom(qrJs, "qrRsRemainder") +
  sliceTableFrom(qrJs, "qrEcTableM") +
  sliceTableFrom(qrJs, "qrAlignCoords") +
  sliceConstFrom(qrJs, "QR_MAX_VERSION") +
  sliceFunctionFrom(qrJs, "qrDataCapacity") +
  sliceFunctionFrom(qrJs, "qrDataCodewords") +
  sliceFunctionFrom(qrJs, "qrInterleavedCodewords") +
  sliceFunctionFrom(qrJs, "qrFormatBits") +
  sliceFunctionFrom(qrJs, "qrVersionBits") +
  sliceTableFrom(qrJs, "qrMasks") +
  sliceFunctionFrom(qrJs, "qrBaseMatrix") +
  sliceFunctionFrom(qrJs, "qrDrawFormat") +
  sliceFunctionFrom(qrJs, "qrPenalty") +
  sliceFunctionFrom(qrJs, "qrMatrixForText") +
  "\nreturn { qrMatrixForText, qrBaseMatrix, qrEcTableM, qrMasks, qrRsDivisor, qrRsRemainder };",
);
const qrApi = qrFactory();
const { qrMatrixForText, qrBaseMatrix, qrEcTableM, qrMasks, qrRsDivisor, qrRsRemainder } = qrApi;

// --- core.js の行き先リンク部品（test-simpledests と同じ流儀） ---
const coreFactory = new Function(
  "location", "CompressionStream", "DecompressionStream",
  sliceConstFrom(coreJs, "simpleDestsKey") +
  sliceConstFrom(coreJs, "simpleHomeKey") +
  sliceConstFrom(coreJs, "SIMPLE_DESTS_MAX") +
  sliceConstFrom(coreJs, "destLinkCompressedPrefix") +
  sliceFunctionFrom(coreJs, "encodeSettingsText") +
  sliceFunctionFrom(coreJs, "decodeSettingsText") +
  sliceFunctionFrom(coreJs, "bytesToBase64Url") +
  sliceFunctionFrom(coreJs, "base64UrlToBytes") +
  sliceFunctionFrom(coreJs, "pipeBytesThroughStream") +
  sliceFunctionFrom(coreJs, "encodeDestLinkText") +
  sliceFunctionFrom(coreJs, "decodeDestLinkText") +
  sliceFunctionFrom(coreJs, "validateSimpleDest") +
  sliceFunctionFrom(coreJs, "parseSimpleDests") +
  sliceFunctionFrom(coreJs, "validateSimpleHomeStop") +
  sliceFunctionFrom(coreJs, "buildDestPayload") +
  sliceFunctionFrom(coreJs, "buildDestLinkUrl") +
  sliceFunctionFrom(coreJs, "destLinkParts") +
  sliceFunctionFrom(coreJs, "parseDestLinkDecoded") +
  "\nreturn { buildDestLinkUrl, parseDestLinkDecoded };",
);
const location = { hash: "", href: "https://norukuma.com/", pathname: "/", search: "" };
const core = coreFactory(location, globalThis.CompressionStream, globalThis.DecompressionStream);

// --- QR 行列から独立した手順で文字列を読み戻す ---
// 形式情報は使わず、マスクを総当たりし、RS の照合が通ったものを
// 正とする（生成とは別の経路で検証する）。
function extractTextFromQr(qr) {
  const { size, rows } = qr;
  const version = (size - 17) / 4;
  const { modules: base } = qrBaseMatrix(version);
  const [ecLen, g1n, g1len, g2n, g2len] = qrEcTableM[version];
  const blockLens = [...Array(g1n).fill(g1len), ...Array(g2n).fill(g2len)];
  const totalCw = blockLens.reduce((a, b) => a + b, 0) + ecLen * blockLens.length;
  for (let mask = 0; mask < 8; mask++) {
    const bits = [];
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (base[y][x] !== -1) continue;
          let v = rows[y][x];
          if (qrMasks[mask](x, y)) v ^= 1;
          bits.push(v);
        }
      }
    }
    const cws = [];
    for (let i = 0; i + 8 <= bits.length && cws.length < totalCw; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      cws.push(v);
    }
    if (cws.length < totalCw) continue;
    const blocks = blockLens.map(len => ({ data: new Array(len), ec: new Array(ecLen) }));
    let p = 0;
    const maxLen = Math.max(...blockLens);
    for (let i = 0; i < maxLen; i++) {
      for (let b = 0; b < blocks.length; b++) {
        if (i < blockLens[b]) blocks[b].data[i] = cws[p++];
      }
    }
    for (let i = 0; i < ecLen; i++) {
      for (let b = 0; b < blocks.length; b++) blocks[b].ec[i] = cws[p++];
    }
    const divisor = qrRsDivisor(ecLen);
    const rsOk = blocks.every(bl =>
      qrRsRemainder(bl.data, divisor).every((v, i) => v === bl.ec[i]));
    if (!rsOk) continue;
    const bitStr = blocks.flatMap(bl => bl.data)
      .map(b => b.toString(2).padStart(8, "0")).join("");
    if (bitStr.slice(0, 4) !== "0100") continue;
    const lenBits = version <= 9 ? 8 : 16;
    const len = parseInt(bitStr.slice(4, 4 + lenBits), 2);
    const out = [];
    for (let i = 0; i < len; i++) {
      out.push(parseInt(bitStr.slice(4 + lenBits + i * 8, 4 + lenBits + (i + 1) * 8), 2));
    }
    return new TextDecoder().decode(new Uint8Array(out));
  }
  return null;
}

// --- 構造の固定（最小の版） ---
{
  const qr = qrMatrixForText("A");
  assert.equal(qr.size, 21, "版1のサイズは21");
  // ファインダ（左上）の角と中心は黒、セパレータは白。
  assert.equal(qr.rows[0][0], 1, "ファインダの角が黒でない");
  assert.equal(qr.rows[3][3], 1, "ファインダの中心が黒でない");
  assert.equal(qr.rows[7][7], 0, "セパレータが白でない");
  assert.equal(extractTextFromQr(qr), "A", "短い文字列が読み戻せない");
}

// --- 実物の URL で往復（作る→QR→読み戻す→取り込む） ---
{
  const dests = [
    { label: "市民病院へ行く", name: "市民病院", lat: 32.8, lon: 130.7, boardName: "桜町バスターミナル", boardLat: 32.8039, boardLon: 130.7079 },
    { label: "スーパーへ行く", name: "ゆめタウンはません", lat: 32.79, lon: 130.75 },
    { label: "おばあちゃん家", name: "帯山中学校前", lat: 32.81, lon: 130.74 },
  ];
  const home = { name: "保田窪一丁目", lat: 32.82, lon: 130.76 };
  const url = await core.buildDestLinkUrl(dests, home);
  assert.ok(url && url.includes("#d="), "URLが作れない");
  const qr = qrMatrixForText(url);
  assert.ok(qr, "実物の URL が QR に入らない");
  // 実際の読み取り用ライブラリにも、余白込みの白黒画像を渡す。
  const source = await readFile(new URL("../public/vendor/jsQR-1.4.0.min.js", import.meta.url), "utf8");
  const reader = new Function("self", source + "\nreturn self.jsQR;")({});
  const side = (qr.size + 8) * 5;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      if (qr.rows[Math.floor(y / 5) - 4]?.[Math.floor(x / 5) - 4] !== 1) continue;
      const offset = (y * side + x) * 4;
      pixels.fill(0, offset, offset + 3);
    }
  }
  const readFamilyQr = new Function("location", "parseDestLinkDecoded",
    sliceFunctionFrom(simpleJs, "readFamilyQr") + "return readFamilyQr;",
  )(new URL(location.href), core.parseDestLinkDecoded);
  const scanned = reader(pixels, side, side).data;
  assert.deepEqual(await readFamilyQr(scanned), { dests, home });
  assert.equal(await readFamilyQr(scanned.replace("norukuma.com", "example.org")), null);
  assert.equal(await readFamilyQr("関係のないQR"), null);
  assert.equal(await readFamilyQr(location.href + "#d=broken"), null);

  const extracted = extractTextFromQr(qr);
  assert.equal(extracted, url, "QR から読み戻した文字列が元の URL と一致しない");
  const encoded = extracted.slice(extracted.indexOf("#d=") + 3);
  const parts = await core.parseDestLinkDecoded(encoded);
  assert.ok(parts && parts.dests, "QR 経由の材料が取り込めない");
  assert.deepEqual(parts.dests, dests, "QR を経由しても行き先がそのまま戻らない");
  assert.deepEqual(parts.home, home, "QR を経由しても自宅のバス停が戻らない");
}

// --- 容量を超えたら null（画面側は番号への誘導を出す） ---
assert.equal(qrMatrixForText("A".repeat(800)), null, "容量超えでも null にならない");

// --- 生成は端末内で完結する（通信しない） ---
assert.ok(!qrJs.includes("fetch("), "qr.js が通信している");
assert.ok(!qrJs.includes("XMLHttpRequest"), "qr.js が通信している");

// --- 配線の固定 ---
{
  const coreAt = pageHtml.indexOf('<script src="/js/core.js"></script>');
  const qrAt = pageHtml.indexOf('<script src="/js/qr.js"></script>');
  const simpleAt = pageHtml.indexOf('<script src="/js/simple.js"></script>');
  assert.ok(coreAt >= 0 && qrAt > coreAt && simpleAt > qrAt,
    "qr.js が core.js の後・simple.js の前に読み込まれていない");
  assert.ok(!swJs.includes('"/js/qr.js"'), "qr.js は install 時に先読みしない");
  assert.ok(pageHtml.includes('id="family-qr-canvas"'), "QR の canvas が無い");
  assert.ok(!pageHtml.includes("family-show-qr"));
  assert.match(simpleJs, /family-prepare-handoff[^]*?await buildDestLinkUrl[^]*?drawFamilyQr\(qr\);/);
  assert.ok(simpleJs.includes("function drawFamilyQr"), "QR の描画が無い");
  assert.ok(simpleJs.includes("qrMatrixForText(familyQrUrl)"),
    "QR の中身が作った URL になっていない");
}

console.log("test-familyqr: OK（QRの中身＝リンクと同じURL・読み戻し・取り込みの往復を確認）");
