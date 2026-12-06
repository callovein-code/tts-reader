// Generates the PNG app icons in public/icons from the same geometry as icon.svg.
// No dependencies: rasterises with 4×4 supersampling and writes PNGs with zlib.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const BG = [0x2b, 0x59, 0xc3];
const FG = [255, 255, 255];

const speaker = [[133, 215], [174, 215], [240, 161], [240, 351], [174, 297], [133, 297]];
const arcs = [
  { cx: 229.8, cy: 256, r: 85, maxAngle: Math.asin(60 / 85), alpha: 1 },
  { cx: 229.9, cy: 256, r: 150, maxAngle: Math.asin(106 / 150), alpha: 0.75 },
];
const STROKE = 15;

function inPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inArc(x, y, a) {
  const dx = x - a.cx;
  const dy = y - a.cy;
  const d = Math.hypot(dx, dy);
  const ang = Math.atan2(dy, dx);
  if (Math.abs(ang) <= a.maxAngle && Math.abs(d - a.r) <= STROKE) return true;
  // round caps
  for (const s of [-1, 1]) {
    const ex = a.cx + a.r * Math.cos(s * a.maxAngle);
    const ey = a.cy + a.r * Math.sin(s * a.maxAngle);
    if (Math.hypot(x - ex, y - ey) <= STROKE) return true;
  }
  return false;
}

function inRoundRect(x, y, r) {
  if (r <= 0) return x >= 0 && x <= 512 && y >= 0 && y <= 512;
  const cx = Math.min(Math.max(x, r), 512 - r);
  const cy = Math.min(Math.max(y, r), 512 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

/** Returns [bgCoverage, fgAlpha] for a point in 512-space. */
function sample(x, y, radius) {
  if (!inRoundRect(x, y, radius)) return [0, 0];
  if (inPolygon(x, y, speaker)) return [1, 1];
  let fg = 0;
  for (const a of arcs) if (inArc(x, y, a)) fg = Math.max(fg, a.alpha);
  return [1, fg];
}

function render(size, radius) {
  const ss = 4;
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cov = 0, fgSum = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const ux = ((x + (sx + 0.5) / ss) / size) * 512;
          const uy = ((y + (sy + 0.5) / ss) / size) * 512;
          const [c, f] = sample(ux, uy, radius);
          cov += c;
          fgSum += f;
        }
      }
      const n = ss * ss;
      const alpha = cov / n;
      const fg = cov ? fgSum / cov : 0;
      const i = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) px[i + k] = Math.round(BG[k] * (1 - fg) + FG[k] * fg);
      px[i + 3] = Math.round(alpha * 255);
    }
  }
  return px;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync('public/icons', { recursive: true });
const out = [
  ['icon-192.png', 192, 112],
  ['icon-512.png', 512, 112],
  ['maskable-512.png', 512, 0],
  ['apple-touch-icon.png', 180, 0],
];
for (const [name, size, radius] of out) {
  writeFileSync(`public/icons/${name}`, png(size, render(size, radius)));
  console.log('wrote', name);
}
