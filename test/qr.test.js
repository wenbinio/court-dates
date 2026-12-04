'use strict';
// The QR maker is checked by reading its output back with a separate reader
// written from the reading side of the standard: find the format bits, undo
// the mask, collect the codewords, check the error correction, parse the text.
const test = require('node:test');
const assert = require('node:assert/strict');
const QR = require('../public/qr.js');

const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const EC = { 1: 10, 2: 16, 3: 26, 4: 18, 5: 24, 6: 16, 7: 18, 8: 22, 9: 22, 10: 26 };
const DATA_BLOCKS = { 1: [16], 2: [28], 3: [44], 4: [32, 32], 5: [43, 43], 6: [27, 27, 27, 27], 7: [31, 31, 31, 31], 8: [38, 38, 39, 39], 9: [36, 36, 36, 37, 37], 10: [43, 43, 43, 43, 44] };
const MASK = [
  (y, x) => (y + x) % 2 === 0, (y) => y % 2 === 0, (y, x) => x % 3 === 0, (y, x) => (y + x) % 3 === 0,
  (y, x) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (y, x) => ((y * x) % 2) + ((y * x) % 3) === 0,
  (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2 === 0, (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2 === 0,
];

// GF(256) arithmetic, built here rather than borrowed from the maker.
const gfExp = [];
const gfLog = [];
for (let i = 0, x = 1; i < 255; i += 1) { gfExp[i] = x; gfLog[x] = i; x = x * 2; if (x > 255) x ^= 0x11d; }
const gfMul = (a, b) => (a && b ? gfExp[(gfLog[a] + gfLog[b]) % 255] : 0);

function syndromesAreZero(codeword, ecLen) {
  for (let s = 0; s < ecLen; s += 1) {
    let acc = 0;
    for (const byte of codeword) acc = gfMul(acc, gfExp[s]) ^ byte;
    if (acc !== 0) return false;
  }
  return true;
}

function formatWord(data5) {
  let rem = data5 << 10;
  for (let i = 14; i >= 10; i -= 1) if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
  return ((data5 << 10) | rem) ^ 0x5412;
}

function isFunction(n, v, x, y) {
  if ((x < 9 && y < 9) || (x >= n - 8 && y < 9) || (x < 9 && y >= n - 8)) return true;
  if (x === 6 || y === 6) return true;
  const a = ALIGN[v];
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < a.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === a.length - 1) || (i === a.length - 1 && j === 0)) continue;
      if (Math.abs(x - a[i]) <= 2 && Math.abs(y - a[j]) <= 2) return true;
    }
  }
  if (v >= 7 && ((x >= n - 11 && x <= n - 9 && y < 6) || (y >= n - 11 && y <= n - 9 && x < 6))) return true;
  return false;
}

function read(m) {
  const n = m.length;
  const v = (n - 17) / 4;
  assert.ok(Number.isInteger(v) && v >= 1 && v <= 10, 'size ' + n);
  for (const row of m) assert.equal(row.length, n);

  // Format bits, first copy around the top-left finder.
  const at = (x, y) => (m[y][x] ? 1 : 0);
  const spots = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  let word = 0;
  spots.forEach(([x, y], i) => { word |= at(x, y) << i; });
  // Second copy: along the bottom of column 8 and the right of row 8.
  let word2 = 0;
  for (let i = 0; i < 8; i += 1) word2 |= at(n - 1 - i, 8) << i;
  for (let i = 8; i < 15; i += 1) word2 |= at(8, n - 15 + i) << i;
  assert.equal(word, word2, 'the two copies of the format bits agree');
  let data5 = -1;
  for (let d = 0; d < 32; d += 1) if (formatWord(d) === word) data5 = d;
  assert.notEqual(data5, -1, 'format bits are a valid word');
  assert.equal(data5 >> 3, 0, 'error-correction level M');
  const mask = data5 & 7;
  assert.equal(at(8, n - 8), 1, 'dark module');

  // Finder centres and timing.
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    assert.equal(at(cx, cy), 1);
    assert.equal(at(cx - 3, cy), 1);
    assert.equal(at(cx - 2, cy), 0);
  }
  for (let i = 8; i < n - 8; i += 1) { assert.equal(at(i, 6), (i + 1) % 2); assert.equal(at(6, i), (i + 1) % 2); }

  // Data bits, in reading order, with the mask undone.
  const bits = [];
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k += 1) {
      const y = upward ? n - 1 - k : k;
      for (const x of [right, right - 1]) {
        if (isFunction(n, v, x, y)) continue;
        bits.push(at(x, y) ^ (MASK[mask](y, x) ? 1 : 0));
      }
    }
    upward = !upward;
  }
  const sizes = DATA_BLOCKS[v];
  const total = sizes.reduce((a, b) => a + b, 0) + sizes.length * EC[v];
  assert.ok(bits.length >= total * 8, 'enough modules for every codeword');
  const words = [];
  for (let i = 0; i < total; i += 1) words.push(parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));

  // Undo the interleaving.
  const blocks = sizes.map(() => []);
  let p = 0;
  for (let i = 0; i < Math.max(...sizes); i += 1) sizes.forEach((size, b) => { if (i < size) blocks[b].push(words[p++]); });
  for (let i = 0; i < EC[v]; i += 1) sizes.forEach((size, b) => { blocks[b].push(words[p++]); });
  blocks.forEach((block, b) => assert.ok(syndromesAreZero(block, EC[v]), 'error correction of block ' + b));

  const data = [];
  blocks.forEach((block, b) => data.push(...block.slice(0, sizes[b])));
  const stream = data.map((x) => x.toString(2).padStart(8, '0')).join('');
  assert.equal(stream.slice(0, 4), '0100', 'byte mode');
  const countBits = v < 10 ? 8 : 16;
  const count = parseInt(stream.slice(4, 4 + countBits), 2);
  const bytes = [];
  for (let i = 0; i < count; i += 1) bytes.push(parseInt(stream.slice(4 + countBits + i * 8, 12 + countBits + i * 8), 2));
  return { text: Buffer.from(bytes).toString('utf8'), version: v, mask };
}

test('a typical demo link reads back exactly', () => {
  const url = 'https://court-dates-demo.onrender.com/s/1a2b3c4d5e/phone';
  const r = read(QR.matrix(url));
  assert.equal(r.text, url);
  assert.equal(r.version, 4);
});

test('every version from 1 to 10 reads back', () => {
  const seen = new Set();
  for (const len of [1, 14, 15, 26, 27, 42, 43, 62, 63, 84, 85, 106, 107, 122, 123, 152, 153, 180, 181, 213]) {
    const text = Array.from({ length: len }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789:/?=&.-'[(i * 7) % 43]).join('');
    const r = read(QR.matrix(text));
    assert.equal(r.text, text, 'length ' + len);
    seen.add(r.version);
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('text outside ASCII is carried as UTF-8', () => {
  const text = 'Défense due · 星期五 11 Dec';
  assert.equal(read(QR.matrix(text)).text, text);
});

test('text that is too long is refused', () => {
  assert.throws(() => QR.matrix('x'.repeat(214)));
});

test('the SVG has a quiet zone and one square per dark module', () => {
  const m = QR.matrix('http://localhost:3000/s/abc123def4/phone');
  const svg = QR.svg('http://localhost:3000/s/abc123def4/phone');
  const dark = m.flat().filter(Boolean).length;
  assert.equal((svg.match(/h1v1h-1z/g) || []).length, dark);
  assert.ok(svg.includes('viewBox="0 0 ' + (m.length + 8) + ' ' + (m.length + 8) + '"'));
});
