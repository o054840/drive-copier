// מצייר את סמלי התוסף (PNG) בלי ספריות חיצוניות.
// הרצה: node tools/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(outDir, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// מלבן מעוגל: מחזיר true אם הנקודה בפנים (קואורדינטות 0..1)
const inRound = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
// חץ למטה
const inArrow = (x, y) =>
  (x >= 0.60 && x <= 0.70 && y >= 0.52 && y <= 0.72) ||
  (y >= 0.68 && y <= 0.84 && Math.abs(x - 0.65) <= (0.84 - y) * 0.95);

function shade(x, y) {
  // רקע: ריבוע מעוגל בגרדיאנט כחול-ירוק
  if (!inRound(x, y, 0.02, 0.02, 0.98, 0.98, 0.22)) return null;
  const t = (x + y) / 2;
  let c = [Math.round(26 + 4 * t), Math.round(115 + 60 * t), Math.round(232 - 110 * t)];
  // מסמך אחורי (שקוף-למחצה)
  if (inRound(x, y, 0.20, 0.16, 0.56, 0.62, 0.06)) c = mix(c, [255, 255, 255], 0.45);
  // מסמך קדמי
  if (inRound(x, y, 0.36, 0.30, 0.78, 0.86, 0.07)) {
    c = [255, 255, 255];
    if (inArrow(x, y)) c = [30, 140, 120];
    else if (x > 0.44 && x < 0.56 && ((y > 0.40 && y < 0.44) || (y > 0.50 && y < 0.54))) c = [170, 200, 230];
  }
  return c;
}
const mix = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));

for (const size of [16, 32, 48, 128]) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = 4;
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const c = shade((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    const i = (py * size + px) * 4;
    if (a) { buf[i] = r / a; buf[i + 1] = g / a; buf[i + 2] = b / a; buf[i + 3] = (255 * a) / (ss * ss); }
  }
  writeFileSync(join(outDir, `icon${size}.png`), png(size, buf));
}
console.log('icons written to', outDir);
