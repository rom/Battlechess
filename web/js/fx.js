// Particles and floating texts. Glowing particles are drawn additively from
// pre-rendered radial sprites (one per colour), which looks like bloom
// without the cost of shadowBlur per particle.

import { TAU, hexToRgb, rgba } from './util.js';

const glowCache = new Map();
export function glowSprite(color, size = 64) {
  const key = color + size;
  let c = glowCache.get(key);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), rgb = hexToRgb(color), r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, rgba(rgb, 0.95));
  grad.addColorStop(0.45, rgba(rgb, 0.35));
  grad.addColorStop(1, rgba(rgb, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  glowCache.set(key, c);
  return c;
}

export class Particles {
  constructor(max = 1600) {
    this.max = max;
    this.list = [];
    this.texts = [];
    this.quality = 1; // 0.3 .. 1
  }
  clear() { this.list.length = 0; this.texts.length = 0; }

  // kind: glow | spark | shard | smoke | ring
  emit(x, y, o = {}) {
    const n = Math.max(1, Math.round((o.count || 1) * this.quality));
    for (let i = 0; i < n; i++) {
      if (this.list.length >= this.max) this.list.shift();
      const a = o.angle != null ? o.angle + (Math.random() - 0.5) * (o.spread ?? TAU) : Math.random() * TAU;
      const sp = (o.speed || 100) * (0.35 + Math.random() * 0.65);
      const life = (o.life || 0.6) * (0.6 + Math.random() * 0.4);
      this.list.push({
        x: x + (Math.random() - 0.5) * (o.jitter || 0), y: y + (Math.random() - 0.5) * (o.jitter || 0),
        vx: Math.cos(a) * sp + (o.vx || 0), vy: Math.sin(a) * sp + (o.vy || 0),
        life, max: life, size: (o.size || 6) * (0.6 + Math.random() * 0.6), grow: o.grow || 0,
        color: o.color || '#ffffff', kind: o.kind || 'glow', drag: o.drag ?? 2, grav: o.grav || 0,
        rot: Math.random() * TAU, vr: (Math.random() - 0.5) * (o.spin || 8),
      });
    }
  }
  ring(x, y, color, radius = 120, life = 0.5, width = 6) {
    this.list.push({ x, y, vx: 0, vy: 0, life, max: life, size: radius, grow: 0, color, kind: 'ring', drag: 0, grav: 0, rot: 0, vr: 0, width });
  }
  text(x, y, str, color = '#fff', size = 28) {
    this.texts.push({ x, y, str, color, size, life: 0.9, max: 0.9 });
  }

  update(dt) {
    const L = this.list;
    let w = 0;
    for (let i = 0; i < L.length; i++) {
      const p = L[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      const d = Math.exp(-p.drag * dt);
      p.vx *= d; p.vy = p.vy * d + p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.rot += p.vr * dt;
      p.size += p.grow * dt;
      L[w++] = p;
    }
    L.length = w;
    for (const t of this.texts) { t.life -= dt; t.y -= 60 * dt; }
    this.texts = this.texts.filter((t) => t.life > 0);
  }

  draw(g) {
    g.save();
    for (const p of this.list) {
      const k = p.life / p.max;
      if (p.kind === 'smoke') {
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = k * 0.35;
        g.fillStyle = p.color;
        g.beginPath(); g.arc(p.x, p.y, p.size * (1.6 - k), 0, TAU); g.fill();
      }
    }
    g.globalCompositeOperation = 'lighter';
    for (const p of this.list) {
      const k = p.life / p.max;
      if (p.kind === 'glow' || p.kind === 'spark') {
        const s = p.size * (p.kind === 'spark' ? 1 : 0.6 + 0.4 * k) * 2;
        g.globalAlpha = Math.min(1, k * 1.4);
        if (p.kind === 'spark') {
          g.strokeStyle = p.color; g.lineWidth = Math.max(1, p.size * 0.35);
          g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035); g.stroke();
        }
        g.drawImage(glowSprite(p.color), p.x - s / 2, p.y - s / 2, s, s);
      } else if (p.kind === 'ring') {
        const r = p.size * (1 - k * k);
        g.globalAlpha = k;
        g.strokeStyle = p.color; g.lineWidth = (p.width || 6) * k + 1;
        g.beginPath(); g.arc(p.x, p.y, Math.max(1, r), 0, TAU); g.stroke();
      }
    }
    g.globalCompositeOperation = 'source-over';
    for (const p of this.list) {
      if (p.kind !== 'shard') continue;
      const k = p.life / p.max;
      g.globalAlpha = Math.min(1, k * 2);
      g.fillStyle = p.color;
      g.save(); g.translate(p.x, p.y); g.rotate(p.rot);
      g.beginPath(); g.moveTo(-p.size, -p.size * 0.4); g.lineTo(p.size, 0); g.lineTo(-p.size * 0.3, p.size * 0.6); g.closePath(); g.fill();
      g.restore();
    }
    g.globalAlpha = 1;
    for (const t of this.texts) {
      const k = t.life / t.max;
      g.globalAlpha = Math.min(1, k * 2);
      g.font = `800 ${t.size}px "Trebuchet MS", system-ui, sans-serif`;
      g.textAlign = 'center';
      g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,0.7)';
      g.strokeText(t.str, t.x, t.y);
      g.fillStyle = t.color;
      g.fillText(t.str, t.x, t.y);
    }
    g.restore();
  }
}
