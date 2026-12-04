'use strict';
// A small QR code maker: byte mode, error-correction level M, versions 1 to 10
// (up to 213 bytes, plenty for a link). QR.matrix(text) gives rows of booleans,
// QR.svg(text) gives an SVG string.

const QR = (() => {
  // Per version: error-correction bytes per block, then the data bytes in each block.
  const BLOCKS = [null,
    [10, [16]], [16, [28]], [26, [44]], [18, [32, 32]], [24, [43, 43]],
    [16, [27, 27, 27, 27]], [18, [31, 31, 31, 31]], [22, [38, 38, 39, 39]],
    [22, [36, 36, 36, 37, 37]], [26, [43, 43, 43, 43, 44]]];
  const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

  // Arithmetic in GF(256) with the QR polynomial 0x11D.
  const EXP = new Array(512);
  const LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

  // Reed-Solomon error-correction bytes for one block.
  function errorBytes(data, count) {
    let gen = [1];
    for (let i = 0; i < count; i += 1) {
      const next = new Array(gen.length + 1).fill(0);
      for (let j = 0; j < gen.length; j += 1) {
        next[j] ^= gen[j];
        next[j + 1] ^= mul(gen[j], EXP[i]);
      }
      gen = next;
    }
    const rem = new Array(count).fill(0);
    for (const byte of data) {
      const factor = byte ^ rem.shift();
      rem.push(0);
      for (let j = 0; j < count; j += 1) rem[j] ^= mul(gen[j + 1], factor);
    }
    return rem;
  }

  function utf8(text) {
    return Array.from(new TextEncoder().encode(text));
  }

  function chooseVersion(length) {
    for (let v = 1; v <= 10; v += 1) {
      const dataBytes = BLOCKS[v][1].reduce((a, b) => a + b, 0);
      const header = 4 + (v < 10 ? 8 : 16);
      if (length * 8 + header <= dataBytes * 8) return v;
    }
    throw new Error('Too long for a QR code here.');
  }

  // The full sequence of bytes to place: data and error correction, interleaved.
  function codewords(bytes, v) {
    const [ecLen, sizes] = BLOCKS[v];
    const total = sizes.reduce((a, b) => a + b, 0);
    const bits = [];
    const push = (value, n) => { for (let i = n - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1); };
    push(4, 4);
    push(bytes.length, v < 10 ? 8 : 16);
    for (const b of bytes) push(b, 8);
    push(0, Math.min(4, total * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let pad = 0xec; data.length < total; pad ^= 0xec ^ 0x11) data.push(pad);

    const blocks = [];
    let at = 0;
    for (const size of sizes) {
      const d = data.slice(at, at + size);
      at += size;
      blocks.push({ d, e: errorBytes(d, ecLen) });
    }
    const out = [];
    const longest = Math.max(...sizes);
    for (let i = 0; i < longest; i += 1) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
    for (let i = 0; i < ecLen; i += 1) for (const b of blocks) out.push(b.e[i]);
    return out;
  }

  const MASKS = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  function penalty(m) {
    const n = m.length;
    let score = 0;
    const lines = [];
    for (let i = 0; i < n; i += 1) {
      lines.push(m[i]);
      lines.push(m.map((row) => row[i]));
    }
    for (const line of lines) {
      let run = 1;
      for (let i = 1; i <= n; i += 1) {
        if (i < n && line[i] === line[i - 1]) { run += 1; continue; }
        if (run >= 5) score += run - 2;
        run = 1;
      }
      const s = line.map((x) => (x ? '1' : '0')).join('');
      for (const pat of ['10111010000', '00001011101']) {
        let from = s.indexOf(pat);
        while (from !== -1) { score += 40; from = s.indexOf(pat, from + 1); }
      }
    }
    let dark = 0;
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (m[r][c]) dark += 1;
        if (r + 1 < n && c + 1 < n && m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
      }
    }
    score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
    return score;
  }

  function build(v, words, mask) {
    const n = 17 + 4 * v;
    const m = Array.from({ length: n }, () => new Array(n).fill(false));
    const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
    const set = (x, y, dark) => { m[y][x] = !!dark; fixed[y][x] = true; };

    // Timing patterns.
    for (let i = 0; i < n; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    // Finder patterns with their light border.
    for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
      for (let dy = -4; dy <= 4; dy += 1) {
        for (let dx = -4; dx <= 4; dx += 1) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= n || y >= n) continue;
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          set(x, y, d !== 2 && d !== 4);
        }
      }
    }
    // Alignment patterns, except where a finder sits.
    const a = ALIGN[v];
    for (let i = 0; i < a.length; i += 1) {
      for (let j = 0; j < a.length; j += 1) {
        if ((i === 0 && j === 0) || (i === 0 && j === a.length - 1) || (i === a.length - 1 && j === 0)) continue;
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) set(a[i] + dx, a[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }

    // Format information: level M (00) and the mask, with its check bits.
    const formatBits = () => {
      const data = mask; // (0b00 << 3) | mask
      let rem = data;
      for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bits = ((data << 10) | rem) ^ 0x5412;
      const bit = (i) => ((bits >>> i) & 1) !== 0;
      for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
      set(8, 7, bit(6));
      set(8, 8, bit(7));
      set(7, 8, bit(8));
      for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i += 1) set(n - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i += 1) set(8, n - 15 + i, bit(i));
      set(8, n - 8, true);
    };
    formatBits();

    // Version information, from version 7 up.
    if (v >= 7) {
      let rem = v;
      for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = (v << 12) | rem;
      for (let i = 0; i < 18; i += 1) {
        const dark = ((bits >>> i) & 1) !== 0;
        const p = n - 11 + (i % 3);
        const q = Math.floor(i / 3);
        set(p, q, dark);
        set(q, p, dark);
      }
    }

    // Data: zigzag up and down in column pairs from the bottom right.
    let i = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert += 1) {
        for (let j = 0; j < 2; j += 1) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? n - 1 - vert : vert;
          if (fixed[y][x]) continue;
          const dark = i < words.length * 8 && ((words[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
          m[y][x] = dark !== MASKS[mask](y, x);
          i += 1;
        }
      }
    }
    return m;
  }

  function matrix(text) {
    const bytes = utf8(text);
    const v = chooseVersion(bytes.length);
    const words = codewords(bytes, v);
    let best = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask += 1) {
      const m = build(v, words, mask);
      const score = penalty(m);
      if (score < bestScore) { best = m; bestScore = score; }
    }
    return best;
  }

  function svg(text) {
    const m = matrix(text);
    const quiet = 4;
    const size = m.length + quiet * 2;
    let path = '';
    for (let y = 0; y < m.length; y += 1) {
      for (let x = 0; x < m.length; x += 1) {
        if (m[y][x]) path += 'M' + (x + quiet) + ' ' + (y + quiet) + 'h1v1h-1z';
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges">' +
      '<rect width="' + size + '" height="' + size + '" fill="#fff"/><path d="' + path + '" fill="#000"/></svg>';
  }

  return { matrix, svg };
})();

if (typeof module !== 'undefined') module.exports = QR;
