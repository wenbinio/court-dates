'use strict';
// Draws the app icon and writes it as PNG files in public/.
// Run with: node scripts/make-icons.js
// The icon is a plain calendar sheet: no court or government emblem.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BLUE = [11, 87, 208];
const WHITE = [255, 255, 255];
const INK = [22, 30, 46];
const ORANGE = [224, 134, 0];
const PALE = [198, 206, 220];

// Colour of the icon at (x, y), both from 0 to 1.
function colourAt(x, y) {
  const inRounded = (x0, y0, x1, y1, r) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const cx = Math.min(Math.max(x, x0 + r), x1 - r);
    const cy = Math.min(Math.max(y, y0 + r), y1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  const inCircle = (cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

  // The sheet sits inside the safe middle, so a round or squircle mask never cuts it.
  if (!inRounded(0.22, 0.2, 0.78, 0.8, 0.07)) return BLUE;
  if (y < 0.36) return inRounded(0.22, 0.2, 0.78, 0.5, 0.07) ? INK : WHITE;
  const cols = [0.34, 0.5, 0.66];
  const rows = [0.5, 0.66];
  for (let r = 0; r < rows.length; r += 1) {
    for (let c = 0; c < cols.length; c += 1) {
      if (inCircle(cols[c], rows[r], 0.052)) return r === 1 && c === 1 ? ORANGE : PALE;
    }
  }
  return WHITE;
}

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n += 1) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(size) {
  const SS = 4; // samples per pixel edge, for smooth edges
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let py = 0; py < size; py += 1) {
    raw[py * (size * 3 + 1)] = 0; // filter: none
    for (let px = 0; px < size; px += 1) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const col = colourAt((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size);
          sum[0] += col[0]; sum[1] += col[1]; sum[2] += col[2];
        }
      }
      const at = py * (size * 3 + 1) + 1 + px * 3;
      raw[at] = Math.round(sum[0] / (SS * SS));
      raw[at + 1] = Math.round(sum[1] / (SS * SS));
      raw[at + 2] = Math.round(sum[2] / (SS * SS));
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head[8] = 8;  // bit depth
  head[9] = 2;  // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = path.join(__dirname, '..', 'public');
for (const size of [32, 180, 192, 512]) {
  fs.writeFileSync(path.join(out, 'icon-' + size + '.png'), png(size));
  console.log('icon-' + size + '.png');
}
