"use strict";
// QRコードの生成（家族共有の「QRを見せる」専用）。
// バイトモード・誤り訂正レベルM・版1〜22（自動選択）だけに絞った
// 小さな実装。生成は端末の中だけで完結し、サーバーには何も送らない。
// 戻り値は { size, rows }（rows[y][x] が 1 で黒）か、入らない時は
// null。描画は呼び出し側（simple.js）が canvas に行う。

// GF(256)（原始多項式 0x11d）の対数・指数表。
const qrGfExp = new Uint8Array(512);
const qrGfLog = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    qrGfExp[i] = x;
    qrGfLog[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) qrGfExp[i] = qrGfExp[i - 255];
}
function qrGfMul(a, b) {
  return a === 0 || b === 0 ? 0 : qrGfExp[qrGfLog[a] + qrGfLog[b]];
}

// 次数 degree の Reed-Solomon 除数（生成多項式の係数）。
function qrRsDivisor(degree) {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = qrGfMul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = qrGfMul(root, 0x02);
  }
  return result;
}
function qrRsRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift();
    result.push(0);
    divisor.forEach((coef, i) => { result[i] ^= qrGfMul(coef, factor); });
  }
  return result;
}

// 版ごとの表（レベルM）：[誤り訂正符号語数/ブロック,
// 第1グループのブロック数, そのデータ符号語数,
// 第2グループのブロック数, そのデータ符号語数]
const qrEcTableM = [
  null,
  [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0],
  [18, 2, 32, 0, 0], [24, 2, 43, 0, 0], [16, 4, 27, 0, 0],
  [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44], [30, 1, 50, 4, 51], [22, 6, 36, 2, 37],
  [22, 8, 37, 1, 38], [24, 4, 40, 5, 41], [24, 5, 41, 5, 42],
  [28, 7, 45, 3, 46], [28, 10, 46, 1, 47], [26, 9, 43, 4, 44],
  [26, 3, 44, 11, 45], [26, 3, 41, 13, 42], [26, 17, 42, 0, 0],
  [28, 17, 46, 0, 0],
];
// 位置合わせパターンの中心座標（版ごと）。
const qrAlignCoords = [
  null,
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66],
  [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78],
  [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
  [6, 28, 50, 72, 94], [6, 26, 50, 74, 98],
];
const QR_MAX_VERSION = 22;

function qrDataCapacity(version) {
  const [, g1n, g1len, g2n, g2len] = qrEcTableM[version];
  return g1n * g1len + g2n * g2len;
}

// データ符号語列（モード・長さ・データ・終端・パディング済み）。
function qrDataCodewords(bytes, version) {
  const capacity = qrDataCapacity(version);
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // バイトモード
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capBits = capacity * 8;
  push(0, Math.min(4, capBits - bits.length)); // 終端
  while (bits.length % 8 !== 0) bits.push(0);
  const result = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    result.push(v);
  }
  for (let pad = 0xec; result.length < capacity; pad ^= 0xec ^ 0x11) {
    result.push(pad);
  }
  return result;
}

// ブロック分割＋誤り訂正＋インターリーブした最終符号語列。
function qrInterleavedCodewords(bytes, version) {
  const [ecLen, g1n, g1len, g2n, g2len] = qrEcTableM[version];
  const data = qrDataCodewords(bytes, version);
  const divisor = qrRsDivisor(ecLen);
  const blocks = [];
  let offset = 0;
  for (const [count, len] of [[g1n, g1len], [g2n, g2len]]) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + len);
      offset += len;
      blocks.push({ data: block, ec: qrRsRemainder(block, divisor) });
    }
  }
  const result = [];
  const maxData = Math.max(g1len, g2len);
  for (let i = 0; i < maxData; i++) {
    for (const block of blocks) if (i < block.data.length) result.push(block.data[i]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (const block of blocks) result.push(block.ec[i]);
  }
  return result;
}

// 形式情報（15ビット）。レベルM の符号は 00。
function qrFormatBits(mask) {
  const data = mask; // (00 << 3) | mask
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}
// バージョン情報（18ビット、版7以上）。
function qrVersionBits(version) {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
  return (version << 12) | rem;
}

const qrMasks = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

// 機能パターンを置いた土台を作る。modules は -1 が未確定
// （データ領域）、0/1 が確定。データ配置後に形式情報を埋める。
function qrBaseMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const set = (x, y, v) => { modules[y][x] = v; };
  // タイミング
  for (let i = 0; i < size; i++) {
    set(i, 6, i % 2 === 0 ? 1 : 0);
    set(6, i, i % 2 === 0 ? 1 : 0);
  }
  // ファインダ＋セパレータ
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || x >= size || y < 0 || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, dist !== 2 && dist !== 4 ? 1 : 0);
      }
    }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  // 位置合わせ
  const coords = qrAlignCoords[version];
  for (const cy of coords) {
    for (const cx of coords) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) ||
          (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          set(cx + dx, cy + dy, dist !== 1 ? 1 : 0);
        }
      }
    }
  }
  // 暗モジュール
  set(8, size - 8, 1);
  // 形式情報の場所を予約（値は後で）
  const reserveFormat = () => {
    for (let i = 0; i < 9; i++) {
      if (i !== 6) { set(8, i, 0); set(i, 8, 0); }
    }
    for (let i = 0; i < 8; i++) {
      set(8, size - 1 - i, 0);
      set(size - 1 - i, 8, 0);
    }
  };
  reserveFormat();
  // バージョン情報（版7以上）
  if (version >= 7) {
    const bits = qrVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const v = (bits >>> i) & 1;
      set(Math.floor(i / 3), size - 11 + (i % 3), v);
      set(size - 11 + (i % 3), Math.floor(i / 3), v);
    }
  }
  return { size, modules };
}

function qrDrawFormat(modules, size, mask) {
  const bits = qrFormatBits(mask);
  const get = i => (bits >>> i) & 1;
  for (let i = 0; i <= 5; i++) modules[i][8] = get(i);
  modules[7][8] = get(6);
  modules[8][8] = get(7);
  modules[8][7] = get(8);
  for (let i = 9; i < 15; i++) modules[8][14 - i] = get(i);
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = get(i);
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = get(i);
  modules[size - 8][8] = 1;
}

// ペナルティ（マスク選択用、規格の4規則）。
function qrPenalty(modules, size) {
  let score = 0;
  const at = (x, y) => modules[y][x];
  // 規則1：同色の連続5以上
  for (let y = 0; y < size; y++) {
    for (const horizontal of [true, false]) {
      let run = 1;
      for (let i = 1; i < size; i++) {
        const cur = horizontal ? at(i, y) : at(y, i);
        const prev = horizontal ? at(i - 1, y) : at(y, i - 1);
        if (cur === prev) { run++; continue; }
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
      if (run >= 5) score += 3 + (run - 5);
    }
  }
  // 規則2：同色の 2x2 ブロック
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      if (at(x, y) === at(x + 1, y) && at(x, y) === at(x, y + 1) &&
          at(x, y) === at(x + 1, y + 1)) score += 3;
    }
  }
  // 規則3：ファインダ似のパターン
  for (let y = 0; y < size; y++) {
    for (const horizontal of [true, false]) {
      const line = [];
      for (let i = 0; i < size; i++) line.push(horizontal ? at(i, y) : at(y, i));
      for (let i = 0; i + 7 <= size; i++) {
        if ("1011101" !== line.slice(i, i + 7).join("")) continue;
        const before = i >= 4 && line.slice(i - 4, i).every(v => v === 0);
        const after = i + 11 <= size && line.slice(i + 7, i + 11).every(v => v === 0);
        if (before || after) score += 40;
      }
    }
  }
  // 規則4：黒の割合
  let dark = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) dark += at(x, y);
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  if (k > 0) score += k * 10;
  return score;
}

// テキストから QR のモジュール行列を作る。入らなければ null。
function qrMatrixForText(text) {
  const bytes = new TextEncoder().encode(text);
  let version = 0;
  for (let v = 1; v <= QR_MAX_VERSION; v++) {
    const capBits = qrDataCapacity(v) * 8;
    const needBits = 4 + (v <= 9 ? 8 : 16) + bytes.length * 8;
    if (needBits <= capBits) { version = v; break; }
  }
  if (!version) return null;
  const codewords = qrInterleavedCodewords(bytes, version);
  const bits = [];
  for (const b of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((b >>> i) & 1);
  }
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const { size, modules } = qrBaseMatrix(version);
    let bitIndex = 0;
    // データ配置（右下からジグザグ、6列目は飛ばす）
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (modules[y][x] !== -1) continue;
          let v = bitIndex < bits.length ? bits[bitIndex++] : 0;
          if (qrMasks[mask](x, y)) v ^= 1;
          modules[y][x] = v;
        }
      }
    }
    qrDrawFormat(modules, size, mask);
    const penalty = qrPenalty(modules, size);
    if (!best || penalty < best.penalty) best = { penalty, modules, size };
  }
  return { size: best.size, rows: best.modules.map(row => Array.from(row)) };
}
