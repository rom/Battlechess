// Piece artwork: vector silhouettes lit with gradients, rim light, an inner
// rune and a coloured aura, rendered once per size/colour into offscreen
// canvases (sprites) so drawing hundreds of pieces per frame stays cheap.

import { hexToRgb, rgba, shade, mix } from './util.js';

const PATHS = {};
function path(name, build) { const p = new Path2D(); build(p); PATHS[name] = p; }

// All shapes live in a 100x100 box; the base sits at y = 92.
path('base', (p) => {
  p.moveTo(22, 92); p.lineTo(78, 92); p.quadraticCurveTo(80, 86, 74, 82);
  p.quadraticCurveTo(50, 77, 26, 82); p.quadraticCurveTo(20, 86, 22, 92); p.closePath();
});
path(1, (p) => { // pawn
  p.arc(50, 30, 13, 0, Math.PI * 2);
  p.moveTo(36, 46); p.quadraticCurveTo(50, 40, 64, 46); p.quadraticCurveTo(66, 50, 60, 51);
  p.quadraticCurveTo(64, 66, 72, 80); p.lineTo(28, 80); p.quadraticCurveTo(36, 66, 40, 51); p.quadraticCurveTo(34, 50, 36, 46); p.closePath();
});
path(2, (p) => { // knight
  p.moveTo(30, 80); p.quadraticCurveTo(27, 62, 40, 52); p.quadraticCurveTo(44, 48, 40, 47);
  p.quadraticCurveTo(30, 52, 22, 50); p.quadraticCurveTo(15, 47, 18, 40); p.quadraticCurveTo(24, 30, 32, 22);
  p.lineTo(34, 10); p.lineTo(42, 18); p.quadraticCurveTo(62, 14, 70, 32); p.quadraticCurveTo(78, 52, 72, 80); p.closePath();
});
path(3, (p) => { // bishop
  p.arc(50, 13, 5.5, 0, Math.PI * 2);
  p.moveTo(50, 19); p.bezierCurveTo(68, 28, 68, 46, 59, 53); p.lineTo(41, 53); p.bezierCurveTo(32, 46, 32, 28, 50, 19); p.closePath();
  p.moveTo(36, 55); p.quadraticCurveTo(50, 51, 64, 55); p.quadraticCurveTo(66, 59, 60, 60);
  p.quadraticCurveTo(64, 70, 70, 80); p.lineTo(30, 80); p.quadraticCurveTo(36, 70, 40, 60); p.quadraticCurveTo(34, 59, 36, 55); p.closePath();
});
path(4, (p) => { // rook
  p.moveTo(30, 12); p.lineTo(39, 12); p.lineTo(39, 20); p.lineTo(46, 20); p.lineTo(46, 12); p.lineTo(54, 12); p.lineTo(54, 20);
  p.lineTo(61, 20); p.lineTo(61, 12); p.lineTo(70, 12); p.lineTo(70, 30); p.lineTo(64, 35); p.lineTo(64, 64);
  p.lineTo(72, 80); p.lineTo(28, 80); p.lineTo(36, 64); p.lineTo(36, 35); p.lineTo(30, 30); p.closePath();
});
path(5, (p) => { // queen
  for (const [x, y] of [[26, 21], [38, 14], [50, 10], [62, 14], [74, 21]]) { p.moveTo(x + 4.5, y); p.arc(x, y, 4.5, 0, Math.PI * 2); }
  p.moveTo(33, 50); p.lineTo(26, 26); p.lineTo(38, 40); p.lineTo(38, 19); p.lineTo(46, 38); p.lineTo(50, 15);
  p.lineTo(54, 38); p.lineTo(62, 19); p.lineTo(62, 40); p.lineTo(74, 26); p.lineTo(67, 50); p.closePath();
  p.moveTo(34, 52); p.quadraticCurveTo(50, 48, 66, 52); p.quadraticCurveTo(62, 66, 72, 80); p.lineTo(28, 80); p.quadraticCurveTo(38, 66, 34, 52); p.closePath();
});
path(6, (p) => { // king
  p.rect(46.5, 2, 7, 22); p.rect(40, 7, 20, 7);
  p.moveTo(32, 48); p.bezierCurveTo(26, 34, 30, 24, 40, 25); p.quadraticCurveTo(46, 25, 50, 31); p.quadraticCurveTo(54, 25, 60, 25);
  p.bezierCurveTo(70, 24, 74, 34, 68, 48); p.closePath();
  p.moveTo(33, 51); p.quadraticCurveTo(50, 46, 67, 51); p.quadraticCurveTo(62, 66, 72, 80); p.lineTo(28, 80); p.quadraticCurveTo(38, 66, 33, 51); p.closePath();
});
path('horns', (p) => {
  p.moveTo(34, 30); p.quadraticCurveTo(14, 24, 12, 4); p.quadraticCurveTo(22, 18, 38, 22); p.closePath();
  p.moveTo(66, 30); p.quadraticCurveTo(86, 24, 88, 4); p.quadraticCurveTo(78, 18, 62, 22); p.closePath();
});

// Decorative lines drawn over the silhouette (bands, eye, mane, slit).
function details(g, t, ink) {
  g.save();
  g.strokeStyle = ink; g.lineWidth = 2; g.lineCap = 'round';
  g.beginPath();
  if (t === 2) { g.arc(36, 29, 2.6, 0, Math.PI * 2); g.moveTo(47, 22); g.quadraticCurveTo(60, 30, 62, 50); g.moveTo(52, 20); g.quadraticCurveTo(68, 32, 68, 60); g.moveTo(21, 44); g.lineTo(26, 43); }
  if (t === 3) { g.moveTo(57, 28); g.lineTo(48, 40); }
  if (t === 4) { g.moveTo(36, 36); g.lineTo(64, 36); g.moveTo(37, 62); g.lineTo(63, 62); g.moveTo(43, 46); g.lineTo(43, 54); g.moveTo(57, 46); g.lineTo(57, 54); }
  if (t === 5 || t === 6) { g.moveTo(35, 47); g.quadraticCurveTo(50, 43, 65, 47); }
  g.moveTo(31, 79); g.quadraticCurveTo(50, 75, 69, 79);
  g.stroke();
  g.restore();
}

// Palette for a side: light pieces are pearl and gold, dark ones obsidian
// with a coloured inner fire. tint is the user's side colour.
export function palette(side, tint) {
  const c = hexToRgb(tint);
  if (side > 0) {
    return { hi: [255, 253, 246], mid: mix([236, 228, 210], c, 0.35), lo: mix([150, 132, 104], c, 0.3), ink: rgba(shade(c, -0.55), 0.6), rim: rgba([255, 255, 255], 0.9), glow: rgba(c, 0.85), rune: rgba(shade(c, -0.2), 0.95) };
  }
  return { hi: mix([92, 84, 112], c, 0.35), mid: mix([34, 28, 46], c, 0.18), lo: [8, 6, 14], ink: rgba(c, 0.55), rim: rgba(shade(c, 0.35), 0.85), glow: rgba(c, 0.9), rune: rgba(shade(c, 0.4), 1) };
}

const cache = new Map();

// Returns a canvas with the piece drawn into a square of `size` px (plus
// padding for the aura; draw it centred). bossColor turns a king into a boss.
export function sprite(type, side, size, tint, bossColor = null) {
  size = Math.max(8, Math.round(size));
  const key = `${type}|${side}|${size}|${tint}|${bossColor || ''}`;
  let c = cache.get(key);
  if (c) return c;
  if (cache.size > 400) cache.clear();
  const pad = Math.ceil(size * 0.25);
  c = document.createElement('canvas');
  c.width = c.height = size + pad * 2;
  c.pad = pad;
  const g = c.getContext('2d');
  g.translate(pad, pad);
  g.scale(size / 100, size / 100);
  drawPiece(g, type, side, tint, bossColor);
  cache.set(key, c);
  return c;
}

export function drawPiece(g, type, side, tint, bossColor) {
  const pal = palette(side, bossColor || tint);
  const body = PATHS[type], base = PATHS.base;
  // contact shadow
  g.save();
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.beginPath(); g.ellipse(50, 92, 32, 6, 0, 0, Math.PI * 2); g.fill();
  g.restore();
  // aura
  g.save();
  g.shadowColor = pal.glow; g.shadowBlur = bossColor ? 26 : 14;
  g.fillStyle = rgba(pal.lo, 1);
  g.fill(base); g.fill(body);
  if (bossColor) g.fill(PATHS.horns);
  g.restore();
  // body gradient
  const grad = g.createLinearGradient(20, 10, 80, 90);
  grad.addColorStop(0, rgba(pal.hi)); grad.addColorStop(0.45, rgba(pal.mid)); grad.addColorStop(1, rgba(pal.lo));
  g.fillStyle = grad;
  g.fill(base); g.fill(body);
  if (bossColor) {
    const hg = g.createLinearGradient(10, 0, 90, 30);
    hg.addColorStop(0, rgba(shade(hexToRgb(bossColor), 0.2))); hg.addColorStop(1, rgba([20, 10, 20]));
    g.fillStyle = hg; g.fill(PATHS.horns);
  }
  // specular highlight
  g.save();
  g.clip(body);
  const spec = g.createRadialGradient(38, 26, 2, 38, 26, 42);
  spec.addColorStop(0, side > 0 ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.32)');
  spec.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = spec; g.fillRect(0, 0, 100, 100);
  // inner shading on the right
  const sh = g.createLinearGradient(50, 0, 85, 0);
  sh.addColorStop(0, 'rgba(0,0,0,0)'); sh.addColorStop(1, side > 0 ? 'rgba(60,40,10,0.28)' : 'rgba(0,0,0,0.5)');
  g.fillStyle = sh; g.fillRect(0, 0, 100, 100);
  g.restore();
  // outline and rim light
  g.lineJoin = 'round';
  g.strokeStyle = side > 0 ? 'rgba(70,52,26,0.75)' : 'rgba(0,0,0,0.9)';
  g.lineWidth = 2.4;
  g.stroke(base); g.stroke(body);
  g.save();
  g.translate(-0.8, -0.8);
  g.strokeStyle = pal.rim; g.lineWidth = 1.1; g.globalAlpha = 0.7;
  g.stroke(body);
  g.restore();
  details(g, type, pal.ink);
  // rune
  g.save();
  g.shadowColor = pal.glow; g.shadowBlur = 8;
  g.fillStyle = pal.rune;
  g.beginPath(); g.moveTo(50, 63); g.lineTo(54, 68); g.lineTo(50, 73); g.lineTo(46, 68); g.closePath(); g.fill();
  if (bossColor) { // burning eyes
    g.fillStyle = '#fff';
    g.beginPath(); g.ellipse(43, 38, 3, 1.6, 0.3, 0, Math.PI * 2); g.ellipse(57, 38, 3, 1.6, -0.3, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}

// Draws a sprite centred at (x, y) with height `size` (already cached size).
export function blit(g, spr, x, y, scale = 1) {
  const w = spr.width * scale;
  g.drawImage(spr, x - w / 2, y - w / 2, w, w);
}

// Small icon (data URL) for the DOM, e.g. VS cards and the captured list.
const iconCache = new Map();
export function iconURL(type, side, tint, bossColor = null, size = 96) {
  const key = `${type}|${side}|${tint}|${bossColor}|${size}`;
  if (iconCache.has(key)) return iconCache.get(key);
  const s = sprite(type, side, size, tint, bossColor);
  const url = s.toDataURL('image/png');
  iconCache.set(key, url);
  return url;
}
