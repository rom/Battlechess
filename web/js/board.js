// Board scene: the 8x8 battlefield with its shifting light/dark tide,
// animated pieces, move hints, fight odds and the zoom into a capture.

import { clamp, lerp, TAU, mix, rgba, hexToRgb, shade, easeInOutCubic, easeOutCubic, rng } from './util.js';
import { sprite, blit } from './pieces.js';
import { Particles } from './fx.js';
import { mFrom, mTo, mFlags, F_CAP, F_EP, F_CASTLE, K } from './chess.js';
import { CHAPTERS } from './levels.js';
import { THEMES } from './store.js';

export class BoardScene {
  constructor(app) {
    this.app = app;
    this.fx = new Particles(900);
    this.pos = null;
    this.lum = new Float32Array(64).fill(0.5);
    this.disp = new Float32Array(64).fill(0.5); // displayed (smoothed) luminance
    this.sel = -1;
    this.cursor = 12;
    this.hover = -1;
    this.moves = [];
    this.lastMove = null;
    this.hidden = new Set();
    this.movers = [];
    this.holds = [];
    this.flashes = [];
    this.interactive = false;
    this.cursorVisible = false;
    this.time = 0;
    this.cam = { s: 1, x: 0, y: 0 };
    this.chapter = 0;
    this.boss = null;
    this.odds = null; // fn(m) -> probability
    this.motes = [];
    this.rect = { x: 0, y: 0, size: 100 };
    this.setChapter(0, 1);
  }

  setChapter(ch, seed) {
    this.chapter = ch;
    this.seed = seed;
    this.bg = null; // rebuilt lazily at the right size
    const r = rng(seed);
    this.motes = Array.from({ length: 70 }, () => ({ x: r(), y: r(), z: r.range(0.3, 1), ph: r() * TAU, sp: r.range(0.01, 0.04) }));
  }

  setPosition(pos, lum) {
    this.pos = pos;
    if (lum) { this.lum.set(lum); }
  }
  snapLum() { this.disp.set(this.lum); }

  // --- layout ----------------------------------------------------------------

  layout(W, H) {
    const slot = document.getElementById('board-slot');
    let x, y, size;
    if (slot && slot.offsetParent !== null && this.app.mode === 'board') {
      const r = slot.getBoundingClientRect();
      size = Math.floor(Math.min(r.width, r.height) * 0.94 / 8) * 8;
      x = r.left + (r.width - size) / 2; y = r.top + (r.height - size) / 2;
    } else {
      size = Math.min(W, H) * 0.82;
      x = (W - size) / 2; y = (H - size) / 2;
    }
    this.rect = { x, y, size: Math.max(64, size) };
    if (!this.bg || this.bg.width !== Math.round(W) || this.bg.height !== Math.round(H)) this.bg = this.buildBackground(W, H);
  }

  sqRect(sq) {
    const s = this.rect.size / 8;
    return { x: this.rect.x + (sq & 7) * s, y: this.rect.y + (7 - (sq >> 3)) * s, s };
  }
  sqCenter(sq) { const r = this.sqRect(sq); return { x: r.x + r.s / 2, y: r.y + r.s / 2 }; }
  sqAt(px, py) {
    const { x, y, size } = this.rect, s = size / 8;
    // undo camera
    const c = this.cam;
    const wx = (px - this.W / 2) / c.s + this.W / 2 - c.x, wy = (py - this.H / 2) / c.s + this.H / 2 - c.y;
    const f = Math.floor((wx - x) / s), rr = 7 - Math.floor((wy - y) / s);
    return f >= 0 && f < 8 && rr >= 0 && rr < 8 ? rr * 8 + f : -1;
  }

  // --- background --------------------------------------------------------------

  buildBackground(W, H) {
    const c = document.createElement('canvas');
    const q = Math.min(1, 1400 / Math.max(W, H)); // backgrounds are soft, render small
    c.width = Math.round(W); c.height = Math.round(H);
    const bw = Math.max(64, Math.round(W * q)), bh = Math.max(64, Math.round(H * q));
    const off = document.createElement('canvas'); off.width = bw; off.height = bh;
    const g = off.getContext('2d');
    const ch = CHAPTERS[this.chapter];
    const sky = g.createLinearGradient(0, 0, bw * 0.3, bh);
    sky.addColorStop(0, ch.sky[0]); sky.addColorStop(0.55, ch.sky[1]); sky.addColorStop(1, ch.sky[0]);
    g.fillStyle = sky; g.fillRect(0, 0, bw, bh);
    const r = rng(this.seed || 7);
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 9; i++) {
      const x = r() * bw, y = r() * bh, rad = r.range(0.2, 0.55) * Math.max(bw, bh);
      const col = hexToRgb(r.pick([ch.sky[2], ch.accent, ch.sky[1]]));
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, rgba(col, r.range(0.08, 0.2))); gr.addColorStop(1, rgba(col, 0));
      g.fillStyle = gr; g.fillRect(0, 0, bw, bh);
    }
    for (let i = 0; i < 260; i++) {
      const x = r() * bw, y = r() * bh, s = r() < 0.92 ? r.range(0.3, 1.1) : r.range(1.2, 2.2);
      g.fillStyle = `rgba(255,255,255,${r.range(0.2, 0.9)})`;
      g.beginPath(); g.arc(x, y, s * Math.max(1, q * 1.4), 0, TAU); g.fill();
    }
    g.globalCompositeOperation = 'source-over';
    const vg = g.createRadialGradient(bw / 2, bh / 2, Math.min(bw, bh) * 0.3, bw / 2, bh / 2, Math.max(bw, bh) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.65)');
    g.fillStyle = vg; g.fillRect(0, 0, bw, bh);
    const cg = c.getContext('2d');
    cg.imageSmoothingQuality = 'high';
    cg.drawImage(off, 0, 0, c.width, c.height);
    return c;
  }

  // --- interaction ---------------------------------------------------------------

  setInteractive(on, moves = []) {
    this.interactive = on;
    this.moves = moves;
    if (!on) this.sel = -1;
  }
  targetsOf(sq) { return this.moves.filter((m) => mFrom(m) === sq); }

  pointerDown(px, py) {
    if (!this.interactive) return;
    const sq = this.sqAt(px, py);
    this.cursorVisible = false;
    this.clickSquare(sq);
  }
  pointerMove(px, py) { this.hover = this.sqAt(px, py); }

  clickSquare(sq) {
    if (sq < 0) { this.deselect(); return; }
    const pc = this.pos.b[sq];
    if (this.sel >= 0) {
      const ms = this.targetsOf(this.sel).filter((m) => mTo(m) === sq);
      if (ms.length) { const from = this.sel; this.sel = -1; this.onMove && this.onMove(ms, from, sq); return; }
    }
    if (pc > 0 && this.targetsOf(sq).length) { this.sel = sq; this.app.audio.sfx('select'); }
    else if (pc > 0) { this.sel = sq; this.app.audio.sfx('deny'); }
    else this.deselect();
  }
  deselect() { if (this.sel >= 0) this.app.audio.sfx('back'); this.sel = -1; }

  action(a) {
    if (!this.interactive) return false;
    const f = this.cursor & 7, r = this.cursor >> 3;
    const move = (df, dr) => { this.cursorVisible = true; this.cursor = clamp(r + dr, 0, 7) * 8 + clamp(f + df, 0, 7); this.app.audio.sfx('hover'); };
    switch (a) {
      case 'up': move(0, 1); return true;
      case 'down': move(0, -1); return true;
      case 'left': move(-1, 0); return true;
      case 'right': move(1, 0); return true;
      case 'fire': case 'confirm':
        if (!this.cursorVisible) { this.cursorVisible = true; this.cursor = this.sel >= 0 ? this.sel : this.cursor; return true; }
        this.clickSquare(this.cursor); return true;
      case 'back':
        if (this.sel >= 0) { this.deselect(); return true; }
        return false;
    }
    return false;
  }

  // --- animations ------------------------------------------------------------------

  // Glide a piece from one square to another; resolves when it lands.
  animateMove(m, piece, opts = {}) {
    const from = mFrom(m), to = mTo(m);
    const speed = this.app.store.settings.animSpeed || 1;
    return new Promise((resolve) => {
      const a = this.sqCenter(from), b = this.sqCenter(to);
      const d = Math.hypot(b.x - a.x, b.y - a.y) / (this.rect.size / 8);
      const dur = (opts.dur || 0.22 + 0.06 * d) / speed;
      this.hidden.add(from);
      const mv = { piece, from, to, t: 0, dur, a, b, arc: opts.arc ?? (Math.abs(piece) === 2 ? 0.6 : 0.18), stopShort: opts.stopShort || 0,
        done: () => {
          if (opts.hold) {
            const e = 1 - mv.stopShort;
            this.holds.push({ piece, from, x: lerp(a.x, b.x, e), y: lerp(a.y, b.y, e) });
          } else this.hidden.delete(from);
          resolve();
        } };
      this.movers.push(mv);
      if (mFlags(m) & F_CASTLE) {
        const rf = to > from ? to + 1 : to - 2, rt = to > from ? to - 1 : to + 1;
        const ra = this.sqCenter(rf), rb = this.sqCenter(rt);
        this.hidden.add(rf);
        this.movers.push({ piece: this.pos.b[rf], from: rf, to: rt, t: 0, dur, a: ra, b: rb, arc: 0.1, done: () => this.hidden.delete(rf) });
      }
    });
  }

  clearHolds() {
    for (const h of this.holds) this.hidden.delete(h.from);
    this.holds = [];
  }

  landingDust(sq, color) {
    const c = this.sqCenter(sq), s = this.rect.size / 8;
    this.fx.emit(c.x, c.y + s * 0.3, { count: 10, speed: s * 1.4, life: 0.45, size: s * 0.06, color, kind: 'glow', drag: 5 });
  }

  shatter(sq, piece) {
    const c = this.sqCenter(sq), s = this.rect.size / 8;
    const tint = piece > 0 ? this.app.store.settings.lightColor : this.app.store.settings.darkColor;
    this.fx.emit(c.x, c.y, { count: 26, speed: s * 4, life: 0.9, size: s * 0.07, color: piece > 0 ? '#fff6dd' : '#2a1f3a', kind: 'shard', drag: 2.5, grav: s * 6, spin: 14 });
    this.fx.emit(c.x, c.y, { count: 30, speed: s * 3, life: 0.8, size: s * 0.08, color: tint, kind: 'glow', drag: 3 });
    this.fx.ring(c.x, c.y, tint, s * 1.2, 0.5, 5);
  }

  flash(sq, color, dur = 0.6) { this.flashes.push({ sq, color, t: 0, dur }); }

  // Camera: zoom into a square (fight transition) and back.
  zoomTo(sq, scale = 6, dur = 0.55) {
    const c = this.sqCenter(sq);
    return this.tweenCam({ s: scale, x: this.W / 2 - c.x, y: this.H / 2 - c.y }, dur);
  }
  zoomOut(dur = 0.5) { return this.tweenCam({ s: 1, x: 0, y: 0 }, dur); }
  tweenCam(target, dur) {
    return new Promise((resolve) => {
      if (this.app.store.settings.reducedMotion) { Object.assign(this.cam, target); resolve(); return; }
      this.camTween = { from: { ...this.cam }, to: target, t: 0, dur, resolve };
    });
  }

  // --- frame ----------------------------------------------------------------------

  update(dt) {
    this.time += dt;
    const k = 1 - Math.exp(-dt * 2.2);
    for (let i = 0; i < 64; i++) this.disp[i] += (this.lum[i] - this.disp[i]) * k;
    for (const mv of this.movers) {
      mv.t += dt / mv.dur;
      if (mv.t >= 1 && !mv.finished) { mv.finished = true; mv.done(); }
    }
    this.movers = this.movers.filter((m) => !m.finished);
    for (const f of this.flashes) f.t += dt;
    this.flashes = this.flashes.filter((f) => f.t < f.dur);
    if (this.camTween) {
      const tw = this.camTween;
      tw.t += dt / tw.dur;
      const e = easeInOutCubic(clamp(tw.t, 0, 1));
      // zoom in log space for a smooth feel
      this.cam.s = Math.exp(lerp(Math.log(tw.from.s), Math.log(tw.to.s), e));
      this.cam.x = lerp(tw.from.x, tw.to.x, e); this.cam.y = lerp(tw.from.y, tw.to.y, e);
      if (tw.t >= 1) { this.camTween = null; tw.resolve(); }
    }
    this.fx.update(dt);
  }

  palette() {
    const s = this.app.store.settings, th = THEMES[s.theme] || THEMES.aurora, ch = CHAPTERS[this.chapter];
    const tint = th.chapterTint;
    return {
      light: mix(hexToRgb(th.board.light), hexToRgb(ch.floorLight), tint),
      dark: mix(hexToRgb(th.board.dark), hexToRgb(ch.floorDark), tint),
      frame: hexToRgb(th.board.frame), glow: th.board.glow, accent: ch.accent,
      ui: th.ui, lightTint: s.lightColor, darkTint: s.darkColor,
    };
  }

  draw(g, W, H) {
    this.W = W; this.H = H;
    this.layout(W, H);
    if (this.bg) g.drawImage(this.bg, 0, 0, W, H);
    this.drawMotes(g, W, H);
    g.save();
    const c = this.cam;
    g.translate(W / 2, H / 2); g.scale(c.s, c.s); g.translate(-W / 2 + c.x, -H / 2 + c.y);
    const pal = this.palette();
    this.drawFrame(g, pal);
    this.drawSquares(g, pal);
    this.drawHighlights(g, pal);
    this.drawPieces(g, pal);
    this.drawTargets(g, pal);
    this.fx.draw(g);
    g.restore();
  }

  drawMotes(g, W, H) {
    const ch = CHAPTERS[this.chapter];
    g.save();
    g.globalCompositeOperation = 'lighter';
    const t = this.time;
    for (const m of this.motes) {
      const x = ((m.x + Math.sin(t * m.sp * 6 + m.ph) * 0.02 + t * m.sp * 0.3) % 1) * W;
      const y = ((m.y - t * m.sp * 0.5 + 10) % 1) * H;
      const s = 2 + m.z * 5;
      g.globalAlpha = 0.25 + 0.35 * Math.sin(t * 1.3 + m.ph) ** 2;
      g.drawImage(glow(ch.mote), x - s * 2, y - s * 2, s * 4, s * 4);
    }
    g.restore();
  }

  drawFrame(g, pal) {
    const { x, y, size } = this.rect, s = size / 8, m = s * 0.38;
    g.save();
    // outer glow
    g.shadowColor = pal.accent; g.shadowBlur = s * 0.6;
    roundRect(g, x - m, y - m, size + m * 2, size + m * 2, s * 0.25);
    const fg = g.createLinearGradient(x, y - m, x + size, y + size + m);
    fg.addColorStop(0, rgba(shade(pal.frame, 0.25))); fg.addColorStop(0.5, rgba(pal.frame)); fg.addColorStop(1, rgba(shade(pal.frame, 0.15)));
    g.fillStyle = fg; g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = rgba(hexToRgb(pal.accent), 0.55); g.lineWidth = Math.max(1, s * 0.03);
    roundRect(g, x - m * 0.55, y - m * 0.55, size + m * 1.1, size + m * 1.1, s * 0.15); g.stroke();
    // corner gems
    for (const [cx, cy] of [[x - m * 0.55, y - m * 0.55], [x + size + m * 0.55, y - m * 0.55], [x - m * 0.55, y + size + m * 0.55], [x + size + m * 0.55, y + size + m * 0.55]]) {
      g.fillStyle = pal.accent;
      g.beginPath(); g.moveTo(cx, cy - s * 0.12); g.lineTo(cx + s * 0.12, cy); g.lineTo(cx, cy + s * 0.12); g.lineTo(cx - s * 0.12, cy); g.closePath(); g.fill();
    }
    // coordinates
    g.fillStyle = rgba(hexToRgb(pal.ui.dim), 0.95);
    g.font = `700 ${Math.max(9, s * 0.2)}px system-ui, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let i = 0; i < 8; i++) {
      g.fillText('abcdefgh'[i], x + s * (i + 0.5), y + size + m * 0.62);
      g.fillText(String(8 - i), x - m * 0.62, y + s * (i + 0.5));
    }
    g.restore();
  }

  drawSquares(g, pal) {
    const { x, y, size } = this.rect, s = size / 8, t = this.time;
    g.save();
    for (let sq = 0; sq < 64; sq++) {
      const r = this.sqRect(sq), l = this.disp[sq];
      const base = mix(pal.dark, pal.light, l);
      const gr = g.createLinearGradient(r.x, r.y, r.x + s, r.y + s);
      gr.addColorStop(0, rgba(shade(base, 0.08)));
      gr.addColorStop(1, rgba(shade(base, -0.12)));
      g.fillStyle = gr;
      g.fillRect(r.x, r.y, s + 0.5, s + 0.5);
    }
    // bevel lines
    g.strokeStyle = 'rgba(0,0,0,0.18)'; g.lineWidth = 1;
    g.beginPath();
    for (let i = 1; i < 8; i++) { g.moveTo(x + i * s, y); g.lineTo(x + i * s, y + size); g.moveTo(x, y + i * s); g.lineTo(x + size, y + i * s); }
    g.stroke();
    // light glow on bright squares and a slow shimmer band
    g.beginPath(); g.rect(x, y, size, size); g.clip();
    g.globalCompositeOperation = 'lighter';
    const glowRgb = hexToRgb(pal.lightTint);
    for (let sq = 0; sq < 64; sq++) {
      const l = this.disp[sq];
      if (l < 0.62) continue;
      const c = this.sqCenter(sq);
      g.globalAlpha = (l - 0.62) * 0.55;
      g.drawImage(glow(pal.lightTint), c.x - s, c.y - s, s * 2, s * 2);
    }
    g.globalAlpha = 1;
    const band = ((t * 0.07) % 1.6 - 0.3) * size;
    const sg = g.createLinearGradient(x + band - s * 2, y, x + band + s * 2, y + size * 0.4);
    sg.addColorStop(0, rgba(glowRgb, 0)); sg.addColorStop(0.5, rgba(glowRgb, 0.07)); sg.addColorStop(1, rgba(glowRgb, 0));
    g.fillStyle = sg; g.fillRect(x, y, size, size);
    // dark squares breathe with the dark side's colour
    const darkRgb = hexToRgb(pal.darkTint);
    for (let sq = 0; sq < 64; sq++) {
      const l = this.disp[sq];
      if (l > 0.3) continue;
      const r = this.sqRect(sq);
      g.globalAlpha = (0.3 - l) * (0.35 + 0.15 * Math.sin(t * 1.5 + sq));
      g.fillStyle = rgba(darkRgb, 1);
      g.fillRect(r.x, r.y, s, s);
    }
    g.restore();
  }

  drawHighlights(g, pal) {
    if (!this.pos) return;
    const s = this.rect.size / 8, t = this.time;
    const acc = hexToRgb(pal.glow);
    g.save();
    if (this.lastMove) {
      for (const sq of [this.lastMove.from, this.lastMove.to]) {
        const r = this.sqRect(sq);
        g.fillStyle = rgba(acc, 0.22); g.fillRect(r.x, r.y, s, s);
      }
    }
    for (const f of this.flashes) {
      const r = this.sqRect(f.sq), k = 1 - f.t / f.dur;
      g.fillStyle = rgba(hexToRgb(f.color), 0.6 * k); g.fillRect(r.x, r.y, s, s);
    }
    // check glow
    for (const side of [1, -1]) {
      const k = this.pos.kings[side > 0 ? 0 : 1];
      if (k >= 0 && this.pos.isAttacked(k, -side)) {
        const c = this.sqCenter(k);
        const gr = g.createRadialGradient(c.x, c.y, 0, c.x, c.y, s * 0.75);
        gr.addColorStop(0, `rgba(255,40,40,${0.75 + 0.2 * Math.sin(t * 8)})`); gr.addColorStop(1, 'rgba(255,40,40,0)');
        g.fillStyle = gr; g.fillRect(c.x - s, c.y - s, s * 2, s * 2);
      }
    }
    if (this.sel >= 0) {
      const r = this.sqRect(this.sel);
      g.strokeStyle = rgba(acc, 0.85 + 0.15 * Math.sin(t * 6)); g.lineWidth = Math.max(2, s * 0.06);
      g.shadowColor = pal.glow; g.shadowBlur = s * 0.3;
      roundRect(g, r.x + s * 0.06, r.y + s * 0.06, s * 0.88, s * 0.88, s * 0.12); g.stroke();
      g.shadowBlur = 0;
    }
    if (this.interactive && this.hover >= 0 && this.hover !== this.sel) {
      const r = this.sqRect(this.hover);
      g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = Math.max(1, s * 0.03);
      g.strokeRect(r.x + 2, r.y + 2, s - 4, s - 4);
    }
    if (this.interactive && this.cursorVisible) {
      const r = this.sqRect(this.cursor);
      g.strokeStyle = pal.ui.accent2; g.lineWidth = Math.max(2, s * 0.05);
      g.setLineDash([s * 0.18, s * 0.1]); g.lineDashOffset = -t * s * 0.6;
      g.strokeRect(r.x + s * 0.05, r.y + s * 0.05, s * 0.9, s * 0.9);
      g.setLineDash([]);
    }
    g.restore();
  }

  drawTargets(g, pal) {
    if (!this.interactive || this.sel < 0 || !this.app.store.settings.moveHints) return;
    const s = this.rect.size / 8, t = this.time;
    const st = this.app.store.settings;
    g.save();
    const seen = new Set();
    for (const m of this.targetsOf(this.sel)) {
      const to = mTo(m);
      if (seen.has(to)) continue;
      seen.add(to);
      const c = this.sqCenter(to);
      if (mFlags(m) & F_CAP) {
        const p = this.odds ? this.odds(m) : null;
        const col = p == null ? [255, 80, 80] : mix([255, 70, 70], [90, 255, 140], clamp((p - 0.25) / 0.5, 0, 1));
        g.strokeStyle = rgba(col, 0.9); g.lineWidth = Math.max(2, s * 0.06);
        const o = s * 0.42, l = s * 0.18, pulse = 1 + 0.04 * Math.sin(t * 7);
        for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          g.beginPath();
          g.moveTo(c.x + sx * o * pulse, c.y + sy * (o - l) * pulse); g.lineTo(c.x + sx * o * pulse, c.y + sy * o * pulse); g.lineTo(c.x + sx * (o - l) * pulse, c.y + sy * o * pulse);
          g.stroke();
        }
        if (p != null && st.showOdds) {
          const fs = Math.max(10, s * 0.22);
          g.font = `800 ${fs}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
          const txt = Math.round(p * 100) + '%';
          g.fillStyle = 'rgba(0,0,0,0.65)';
          roundRect(g, c.x - fs * 1.4, c.y - s * 0.5 - fs * 0.1, fs * 2.8, fs * 1.2, fs * 0.4); g.fill();
          g.fillStyle = rgba(col, 1); g.fillText(txt, c.x, c.y - s * 0.5 + fs * 0.5);
        }
      } else {
        g.globalCompositeOperation = 'lighter';
        const rr = s * (0.32 + 0.03 * Math.sin(t * 5 + to));
        g.drawImage(glow(pal.glow), c.x - rr, c.y - rr, rr * 2, rr * 2);
        g.globalCompositeOperation = 'source-over';
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.beginPath(); g.arc(c.x, c.y, s * 0.07, 0, TAU); g.fill();
      }
    }
    g.restore();
  }

  drawPieces(g, pal) {
    if (!this.pos) return;
    const s = this.rect.size / 8, t = this.time;
    const size = s * 0.86 * Math.min(2, this.app.renderScale) ;
    const scale = (s * 0.86) / size;
    const boss = this.boss;
    const drawOne = (pc, x, y, lift = 0, hp = 1, alpha = 1) => {
      const type = Math.abs(pc), side = pc > 0 ? 1 : -1;
      const isBoss = boss && type === K && side < 0;
      const spr = sprite(type, side, size * (isBoss ? 1.08 : 1), side > 0 ? pal.lightTint : pal.darkTint, isBoss ? boss.color : null);
      g.globalAlpha = alpha;
      if (isBoss) {
        g.save(); g.globalCompositeOperation = 'lighter';
        g.globalAlpha = 0.5 + 0.2 * Math.sin(t * 3);
        g.drawImage(glow(boss.color), x - s, y - s, s * 2, s * 2);
        g.restore();
      }
      blit(g, spr, x, y - s * 0.04 - lift, scale);
      g.globalAlpha = 1;
      if (hp < 0.985) {
        const w = s * 0.62, h = Math.max(3, s * 0.07), bx = x - w / 2, by = y + s * 0.4;
        g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(bx - 1, by - 1, w + 2, h + 2);
        g.fillStyle = rgba(mix([255, 60, 60], [80, 255, 120], hp), 1);
        g.fillRect(bx, by, w * clamp(hp, 0, 1), h);
      }
    };
    // pieces from back rank to front so overlaps look right
    for (let row = 7; row >= 0; row--) {
      for (let f = 0; f < 8; f++) {
        const sq = row * 8 + f;
        const pc = this.pos.b[sq];
        if (!pc || this.hidden.has(sq)) continue;
        const c = this.sqCenter(sq);
        const lift = sq === this.sel ? s * (0.08 + 0.03 * Math.sin(t * 6)) : 0;
        drawOne(pc, c.x, c.y, lift, this.pos.hp[sq]);
      }
    }
    for (const h of this.holds) drawOne(h.piece, h.x, h.y + Math.sin(t * 20) * s * 0.01, s * 0.05, this.pos.hp[h.from] ?? 1);
    for (const mv of this.movers) {
      const e = easeInOutCubic(clamp(mv.t, 0, 1)) * (1 - (mv.stopShort || 0));
      const x = lerp(mv.a.x, mv.b.x, e), y = lerp(mv.a.y, mv.b.y, e);
      const lift = Math.sin(Math.PI * clamp(mv.t, 0, 1)) * s * mv.arc;
      // trail
      g.save(); g.globalCompositeOperation = 'lighter'; g.globalAlpha = 0.35;
      g.drawImage(glow(mv.piece > 0 ? pal.lightTint : pal.darkTint), x - s * 0.5, y - s * 0.5 - lift, s, s);
      g.restore();
      drawOne(mv.piece, x, y, lift, this.pos.hp[mv.from] ?? 1);
    }
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
export { roundRect };

import { glowSprite as glow } from './fx.js';
