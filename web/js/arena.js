// The arena: every capture is decided here in a short real-time fight.
// Two fighters (one per chess piece), crystal pillars that phase in and
// out, weapons and special abilities per piece, boss attack patterns, and an
// AI opponent whose reactions, aim and tactics scale with the difficulty.
//
// The floor takes the colour of the contested square: bright squares favour
// the light fighter, dark squares the dark one (health and damage).

import { clamp, lerp, TAU, rng, angleDiff, hexToRgb, rgba, mix, shade, dist } from './util.js';
import { N_, t } from './i18n.js';
import { FIGHTERS, fighterFor, sideMod } from './fighters.js';
import { sprite } from './pieces.js';
import { Particles, glowSprite as glow } from './fx.js';
import { CHAPTERS } from './levels.js';
import { el } from './util.js';
import { iconURL } from './pieces.js';

const PREFERRED = { blade: 55, lance: 105, orb: 360, boulder: 320, bolt: 420, scepter: 370 };

export class ArenaScene {
  // o: { attacker: {piece, hp}, defender: {piece, hp}, playerSide, lum, mods: {w, b},
  //      boss, skill, chapter, seed, timeLimit, playerCdMul, names }
  constructor(app, o) {
    this.app = app;
    this.o = o;
    this.fx = new Particles(1400);
    this.fx.quality = { high: 1, medium: 0.6, low: 0.3 }[app.store.settings.particles] || 1;
    this.rand = rng(o.seed || 1);
    this.time = 0;
    this.phase = 'intro';
    this.phaseT = 0;
    this.shots = [];
    this.swings = [];
    this.hazards = [];
    this.telegraphs = [];
    this.shake = 0;
    this.hitstop = 0;
    this.slowmo = 1;
    this.mouse = { x: 0, y: 0, active: 0, fire: false };
    this.timeLeft = o.timeLimit || 60;
    this.portrait = false;
    this.setupWorld(app.W, app.H);
    this.buildHud();
  }

  // --- world -----------------------------------------------------------------

  setupWorld(W, H) {
    this.portrait = H > W * 1.15;
    this.WW = this.portrait ? 1000 : 1600;
    this.WH = this.portrait ? 1500 : 1000;
    const o = this.o, r = this.rand;
    // pillars: mirrored pairs so neither side is favoured
    this.pillars = [];
    const n = Math.max(1, Math.floor((o.obstacles || 3) / 2));
    for (let i = 0; i < n; i++) {
      for (let tries = 0; tries < 30; tries++) {
        const x = r.range(0.25, 0.75) * this.WW, y = r.range(0.15, 0.85) * this.WH, rad = r.range(38, 62);
        const mx = this.WW - x, my = this.WH - y;
        const ok = this.pillars.every((p) => dist(p.x, p.y, x, y) > p.r + rad + 120 && dist(p.x, p.y, mx, my) > p.r + rad + 120) && dist(x, y, mx, my) > rad * 2 + 120;
        if (!ok) continue;
        const period = r.range(5, 9), ph = r() * TAU;
        this.pillars.push({ x, y, r: rad, period, ph }, { x: mx, y: my, r: rad, period, ph: ph + Math.PI });
        break;
      }
    }
    if ((o.obstacles || 3) % 2 === 1) this.pillars.push({ x: this.WW / 2, y: this.WH / 2, r: 54, period: 7, ph: 0, center: true });

    const playerIsAttacker = Math.sign(o.attacker.piece) === o.playerSide;
    const a = this.makeFighter(o.attacker, true, playerIsAttacker);
    const d = this.makeFighter(o.defender, false, !playerIsAttacker);
    this.fighters = [a, d];
    this.player = playerIsAttacker ? a : d;
    this.enemy = playerIsAttacker ? d : a;
    if (this.portrait) { a.x = this.WW / 2; a.y = this.WH * 0.82; d.x = this.WW / 2; d.y = this.WH * 0.18; }
    else { a.x = this.WW * 0.16; a.y = this.WH / 2; d.x = this.WW * 0.84; d.y = this.WH / 2; }
    a.face = Math.atan2(d.y - a.y, d.x - a.x); d.face = a.face + Math.PI;
    this.floor = null;
  }

  makeFighter(src, attacker, isPlayer) {
    const o = this.o, side = src.piece > 0 ? 1 : -1;
    const def = fighterFor(src.piece, o.boss);
    const mods = side > 0 ? o.mods.w : o.mods.b;
    const sm = sideMod(side, o.lum);
    const maxHp = def.hp * mods.hp * sm;
    return {
      side, piece: src.piece, type: Math.abs(src.piece), def, attacker, isPlayer,
      boss: def === o.boss ? def : null,
      name: def.name,
      x: 0, y: 0, vx: 0, vy: 0, r: def.radius, face: 0, aim: 0,
      maxHp, hp: Math.max(1, maxHp * clamp(src.hp, 0.05, 1)), startHp: 0,
      dmgMul: mods.dmg * sm, speed: def.speed,
      cd: 0.6, scd: 1.5, scdMax: def.special.cd * (isPlayer ? (o.playerCdMul || 1) : 1),
      dashT: 0, chargeT: 0, chargeHit: false, aegisT: 0, healT: 0, invuln: 0, flash: 0, stun: 0, spawn: 0,
      bob: Math.random() * TAU, trail: [],
      ai: { t: 0, strafe: 1, strafeT: 0, seen: new WeakSet(), dodge: null, wantSpecial: false, aimErr: 0 },
      pat: {}, phaseIdx: 0, lunge: 0,
    };
  }

  // --- HUD (DOM) ----------------------------------------------------------------

  buildHud() {
    const s = this.app.store.settings;
    this.labels = []; // [element, English text], see relabelHud()
    const label = (tag, text) => { const e = el(tag); this.labels.push([e, text]); return e; };
    const card = (f) => {
      const tint = f.side > 0 ? s.lightColor : s.darkColor;
      const icon = el('img', { class: 'fcard-icon', alt: '', src: iconURL(f.type, f.side, tint, f.boss ? f.boss.color : null, 96) });
      const bar = el('div', { class: 'hpbar' }, el('div', { class: 'hpbar-lag' }), el('div', { class: 'hpbar-fill' }));
      const sp = el('div', { class: 'spbar' }, el('div', { class: 'spbar-fill' }));
      const c = el('div', { class: `fcard ${f.isPlayer ? 'me' : 'foe'} ${f.side > 0 ? 'light' : 'dark'}` },
        icon,
        el('div', { class: 'fcard-body' },
          el('div', { class: 'fcard-name' }, label('b', f.name), label('span', f.isPlayer ? N_('YOU') : f.boss ? N_('BOSS') : N_('FOE'))),
          bar,
          el('div', { class: 'fcard-sp' }, label('span', f.def.special.label), sp)));
      f.hud = { card: c, fill: bar.querySelector('.hpbar-fill'), lag: bar.querySelector('.hpbar-lag'), sp: sp.querySelector('.spbar-fill'), lagV: 1 };
      return c;
    };
    const left = this.portrait ? this.player : this.fighters[0];
    const right = left === this.fighters[0] ? this.fighters[1] : this.fighters[0];
    this.timerEl = el('div', { class: 'arena-timer' }, '0');
    this.bannerEl = el('div', { class: 'arena-banner' });
    const lumPct = Math.round(this.o.lum * 100);
    const tide = el('div', { class: 'arena-tide' }, el('span', { class: 'sun' }, '☀'), el('i', { style: { width: lumPct + '%' } }), el('span', { class: 'moon' }, '☾'));
    this.hud = el('div', { class: 'arena-hud' + (this.portrait ? ' portrait' : '') },
      el('div', { class: 'arena-top' }, card(left), el('div', { class: 'arena-mid' }, this.timerEl, tide), card(right)),
      this.bannerEl);
    // touch controls
    this.touch = el('div', { class: 'touch-ctl' + (s.leftHanded ? ' lefty' : '') });
    const stick = el('div', { class: 'stick' }, el('div', { class: 'stick-knob' }));
    const fire = el('button', { class: 'tbtn fire', 'aria-label': t('Attack') }, '⚔');
    const spec = el('button', { class: 'tbtn special', 'aria-label': t('Special') }, '✦');
    this.touch.append(stick, el('div', { class: 'tbtns' }, spec, fire));
    this.bindTouch(stick, fire, spec);
    this.hud.append(this.touch);
    this.app.hudLayer.append(this.hud);
    this.relabelHud();
    this.updateTouchVisibility();
  }

  relabelHud() { for (const [e, text] of this.labels) e.textContent = t(text); }

  updateTouchVisibility() {
    this.touch.classList.toggle('on', this.app.input.touchActive);
  }

  bindTouch(stick, fire, spec) {
    const input = this.app.input, knob = stick.firstChild;
    let id = null, cx = 0, cy = 0;
    const set = (e) => {
      const r = stick.getBoundingClientRect(), max = r.width / 2;
      let dx = e.clientX - cx, dy = e.clientY - cy;
      const l = Math.hypot(dx, dy);
      if (l > max) { dx *= max / l; dy *= max / l; }
      input.virtual.x = dx / max; input.virtual.y = dy / max;
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    stick.addEventListener('pointerdown', (e) => {
      e.preventDefault(); id = e.pointerId; stick.setPointerCapture(id);
      const r = stick.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; set(e);
    });
    stick.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e); });
    const end = (e) => { if (e.pointerId !== id) return; id = null; input.virtual.x = input.virtual.y = 0; knob.style.transform = ''; };
    stick.addEventListener('pointerup', end); stick.addEventListener('pointercancel', end);
    const hold = (btn, key) => {
      btn.addEventListener('pointerdown', (e) => { e.preventDefault(); btn.setPointerCapture(e.pointerId); input.virtual[key] = true; if (key === 'special') this.specialPressed = true; btn.classList.add('down'); });
      const up = () => { input.virtual[key] = false; btn.classList.remove('down'); };
      btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up); btn.addEventListener('lostpointercapture', up);
    };
    hold(fire, 'fire'); hold(spec, 'special');
  }

  destroy() {
    this.hud.remove();
    const v = this.app.input.virtual; v.x = v.y = 0; v.fire = v.special = false;
  }

  banner(text, cls = '', ms = 900) {
    const b = this.bannerEl;
    b.className = 'arena-banner show ' + cls;
    b.textContent = text;
    clearTimeout(this.bannerT);
    if (ms) this.bannerT = setTimeout(() => { b.className = 'arena-banner'; }, ms);
  }

  // --- control ----------------------------------------------------------------------

  // Resolves with { attackerWon, winnerHp, playerWon, flawless, seconds }.
  run() {
    return new Promise((resolve) => { this.resolve = resolve; this.app.audio.sfx('clash'); });
  }

  action(a) {
    if (a === 'special') this.specialPressed = true;
    return a === 'special' || a === 'fire';
  }

  pointerDown(px, py, e) {
    if (e.pointerType !== 'mouse') return;
    this.pointerMove(px, py, e);
    if (e.button === 0) this.mouse.fire = true;
    if (e.button === 2) this.specialPressed = true;
  }
  pointerUp(px, py, e) { if (e.button === 0) this.mouse.fire = false; }
  pointerMove(px, py, e) {
    if (e && e.pointerType !== 'mouse') return;
    const v = this.view;
    if (!v) return;
    this.mouse.x = (px - v.ox) / v.s; this.mouse.y = (py - v.oy) / v.s;
    this.mouse.active = 1.6;
  }

  resize(W, H) {
    const portrait = H > W * 1.15;
    if (portrait !== this.portrait) {
      // rotate the world with the screen
      const sx = (portrait ? 1000 : 1600) / this.WW, sy = (portrait ? 1500 : 1000) / this.WH;
      for (const f of this.fighters) { const x = f.x, y = f.y; f.x = portrait ? y * (1000 / this.WH) : x * sx; f.y = portrait ? (this.WW - x) * (1500 / this.WW) : y * sy; }
      for (const p of this.pillars) { const x = p.x, y = p.y; p.x = portrait ? y * (1000 / this.WH) : x * sx; p.y = portrait ? (this.WW - x) * (1500 / this.WW) : y * sy; }
      this.portrait = portrait; this.WW = portrait ? 1000 : 1600; this.WH = portrait ? 1500 : 1000;
      this.shots.length = 0; this.hazards.length = 0;
      this.hud.classList.toggle('portrait', portrait);
    }
    this.floor = null;
  }

  // --- simulation -----------------------------------------------------------------------

  pillarSolid(p) { return Math.sin(this.time * TAU / p.period + p.ph) > -0.35; }
  pillarAlpha(p) { return clamp((Math.sin(this.time * TAU / p.period + p.ph) + 0.6) / 1.2, 0.12, 1); }

  update(dt) {
    this.updateTouchVisibility();
    if (this.app.paused) return;
    if (this.hitstop > 0) { this.hitstop -= dt; dt *= 0.08; }
    dt *= this.slowmo;
    this.time += dt;
    this.phaseT += dt;
    this.shake = Math.max(0, this.shake - dt * 30);
    this.mouse.active -= dt;

    if (this.phase === 'intro') {
      const n = 3 - Math.floor(this.phaseT / 0.6);
      if (n !== this.lastCount && n > 0) { this.lastCount = n; this.banner(String(n), 'count', 550); this.app.audio.sfx('countdown'); }
      for (const f of this.fighters) f.spawn = clamp(this.phaseT / 1.2, 0, 1);
      if (this.phaseT >= 1.8) {
        this.phase = 'fight'; this.phaseT = 0;
        this.banner(this.enemy.boss ? t('SURVIVE!') : t('FIGHT!'), 'go', 700); this.app.audio.sfx('go');
        if (this.enemy.boss) this.app.audio.sfx('roar');
        for (const f of this.fighters) f.startHp = f.hp;
      }
    } else if (this.phase === 'fight') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 10 && Math.ceil(this.timeLeft) !== this.lastTick && this.timeLeft > 0) { this.lastTick = Math.ceil(this.timeLeft); this.app.audio.sfx('countdown'); }
      if (this.timeLeft <= 0) this.finish(null);
    } else if (this.phase === 'ko') {
      this.slowmo = lerp(this.slowmo, 1, dt * 2);
      if (this.phaseT > 1.3) this.end();
    }

    for (const f of this.fighters) this.updateFighter(f, dt);
    this.collideFighters();
    this.updateShots(dt);
    this.updateHazards(dt);
    for (const s of this.swings) s.life -= dt;
    this.swings = this.swings.filter((s) => s.life > 0);
    this.fx.update(dt);
    this.specialPressed = false;
    this.updateHud(dt);
  }

  updateHud(dt) {
    this.timerEl.textContent = this.phase === 'intro' ? Math.ceil(this.o.timeLimit) : Math.max(0, Math.ceil(this.timeLeft));
    this.timerEl.classList.toggle('warn', this.timeLeft <= 10);
    for (const f of this.fighters) {
      const h = f.hud, v = clamp(f.hp / f.maxHp, 0, 1);
      h.lagV = Math.max(v, h.lagV - dt * 0.5);
      h.fill.style.transform = `scaleX(${v})`;
      h.lag.style.transform = `scaleX(${h.lagV})`;
      h.sp.style.transform = `scaleX(${clamp(1 - f.scd / f.scdMax, 0, 1)})`;
      h.card.classList.toggle('ready', f.scd <= 0);
      h.card.classList.toggle('low', v < 0.3);
    }
  }

  updateFighter(f, dt) {
    const other = f === this.player ? this.enemy : this.player;
    f.cd -= dt; f.scd -= dt; f.invuln -= dt; f.flash -= dt; f.stun -= dt; f.lunge = Math.max(0, f.lunge - dt * 5);
    f.aegisT -= dt; f.bob += dt * 6;
    if (f.healT > 0) {
      f.healT -= dt;
      f.hp = Math.min(f.maxHp, f.hp + f.maxHp * (f.def.special.amount || 0.25) * dt);
      if (Math.random() < 0.6) this.fx.emit(f.x + (Math.random() - 0.5) * f.r * 2, f.y + f.r, { count: 1, speed: 40, angle: -Math.PI / 2, spread: 0.5, life: 0.8, size: 7, color: '#7dffb0', vy: -90 });
    }
    if (f.dead) { f.vx *= 0.9; f.vy *= 0.9; return; }
    const fighting = this.phase === 'fight';

    let mx = 0, my = 0, fire = false, special = false;
    if (fighting && f.stun <= 0) {
      if (f.isPlayer) ({ mx, my, fire, special } = this.playerControl(f, other));
      else ({ mx, my, fire, special } = this.aiControl(f, other, dt));
    }
    // movement
    if (f.dashT > 0) {
      f.dashT -= dt;
      if (Math.random() < 0.9) f.trail.push({ x: f.x, y: f.y, life: 0.25 });
    } else if (f.chargeT > 0) {
      f.chargeT -= dt;
      f.vx = Math.cos(f.face) * 780; f.vy = Math.sin(f.face) * 780;
      f.trail.push({ x: f.x, y: f.y, life: 0.3 });
      if (!f.chargeHit && dist(f.x, f.y, other.x, other.y) < f.r + other.r + 10) {
        f.chargeHit = true; f.chargeT = 0;
        this.hurt(other, f.def.special.dmg * f.dmgMul, f, 520);
      }
    } else {
      const sp = f.speed * (f.boss && f.pullT > 0 ? 0.6 : 1);
      const k = 1 - Math.exp(-dt * 14);
      f.vx += (mx * sp - f.vx) * k; f.vy += (my * sp - f.vy) * k;
      if (Math.hypot(mx, my) > 0.2 && !(f.isPlayer && this.mouse.active > 0)) f.face = Math.atan2(my, mx);
    }
    f.x += f.vx * dt; f.y += f.vy * dt;
    for (const t of f.trail) t.life -= dt;
    f.trail = f.trail.filter((t) => t.life > 0);
    this.keepInside(f);

    if (fire && f.cd <= 0) this.attack(f, other);
    if (special && f.scd <= 0) this.special(f, other);
    if (f.boss && fighting) this.bossPatterns(f, other, dt);
  }

  aimAt(f, other) {
    return Math.atan2(other.y - f.y, other.x - f.x);
  }

  playerControl(f, other) {
    const inp = this.app.input, s = this.app.store.settings;
    const ax = inp.axis();
    let aim = f.face;
    if (this.mouse.active > 0 && inp.lastDevice === 'mouse') {
      aim = Math.atan2(this.mouse.y - f.y, this.mouse.x - f.x);
      f.face = aim;
    } else {
      const toEnemy = this.aimAt(f, other);
      if (inp.lastDevice === 'touch' || (s.aimAssist && Math.abs(angleDiff(f.face, toEnemy)) < 1.25)) aim = toEnemy;
      else if (s.aimAssist && Math.hypot(ax.x, ax.y) < 0.2) aim = toEnemy;
    }
    f.aim = aim;
    return { mx: ax.x, my: ax.y, fire: inp.down('fire') || this.mouse.fire, special: this.specialPressed };
  }

  aiControl(f, other, dt) {
    const ai = f.ai, o = this.o;
    const skill = clamp(o.skill ?? 0.5, 0, 1);
    const reaction = lerp(0.42, 0.07, skill);
    ai.t -= dt; ai.strafeT -= dt;
    if (ai.strafeT <= 0) { ai.strafe = Math.random() < 0.5 ? -1 : 1; ai.strafeT = lerp(2.2, 0.8, skill) * (0.6 + Math.random()); }
    const d = dist(f.x, f.y, other.x, other.y);
    const toO = Math.atan2(other.y - f.y, other.x - f.x);
    const w = f.def.weapon;
    let pref = f.boss ? 380 : PREFERRED[w.kind] || 300;
    if (f.hp / f.maxHp < 0.3 && (w.kind === 'orb' || w.kind === 'bolt' || w.kind === 'scepter')) pref += 120;
    // approach / retreat + strafe
    let mx = 0, my = 0;
    const radial = clamp((d - pref) / 150, -1, 1);
    mx += Math.cos(toO) * radial; my += Math.sin(toO) * radial;
    const strafeAmt = w.kind === 'blade' || w.kind === 'lance' ? 0.35 : 0.8;
    mx += Math.cos(toO + Math.PI / 2) * ai.strafe * strafeAmt; my += Math.sin(toO + Math.PI / 2) * ai.strafe * strafeAmt;
    // keep away from walls and pillars
    const m = 120;
    if (f.x < m) mx += (m - f.x) / m * 1.5;
    if (f.x > this.WW - m) mx -= (f.x - this.WW + m) / m * 1.5;
    if (f.y < m) my += (m - f.y) / m * 1.5;
    if (f.y > this.WH - m) my -= (f.y - this.WH + m) / m * 1.5;
    for (const p of this.pillars) {
      if (!this.pillarSolid(p)) continue;
      const pd = dist(f.x, f.y, p.x, p.y);
      if (pd < p.r + f.r + 70) { mx += (f.x - p.x) / pd * 1.2; my += (f.y - p.y) / pd * 1.2; }
    }
    // dodge incoming shots (after a reaction delay, with a skill-based chance)
    let threat = null;
    for (const s of this.shots) {
      if (s.owner === f.side) continue;
      if (!ai.seen.has(s)) { if (s.age > reaction) { ai.seen.add(s); s['dodge' + f.side] = Math.random() < lerp(0.15, 0.95, skill); } else continue; }
      if (!s['dodge' + f.side]) continue;
      const rx = f.x - s.x, ry = f.y - s.y, sv = Math.hypot(s.vx, s.vy) || 1;
      const along = (rx * s.vx + ry * s.vy) / sv;
      if (along < 0 || along > 420) continue;
      const perp = (rx * s.vy - ry * s.vx) / sv;
      if (Math.abs(perp) < f.r + s.r + 26) { threat = { s, perp, eta: along / sv }; break; }
    }
    if (threat) {
      const s = threat.s, sv = Math.hypot(s.vx, s.vy) || 1, side = threat.perp >= 0 ? 1 : -1;
      mx += (s.vy / sv) * side * 2.4; my += (-s.vx / sv) * side * 2.4;
    }
    const l = Math.hypot(mx, my);
    if (l > 1) { mx /= l; my /= l; }

    // aim with lead, worse with low skill
    if (ai.t <= 0) { ai.t = reaction; ai.aimErr = (Math.random() - 0.5) * lerp(0.7, 0.04, skill); }
    const ps = w.speed || 900;
    const tt = d / ps * lerp(0.2, 1, skill);
    const px = other.x + other.vx * tt, py = other.y + other.vy * tt;
    f.aim = Math.atan2(py - f.y, px - f.x) + ai.aimErr;
    f.face = f.aim;
    const melee = w.kind === 'blade' || w.kind === 'lance';
    const inRange = melee ? d < w.range + other.r + 8 : d < 900;
    const aggression = lerp(0.35, 1, skill);
    const fire = inRange && Math.random() < aggression * (melee ? 1 : 0.9);
    // specials
    let special = false;
    const hpf = f.hp / f.maxHp, sk = f.def.special.kind;
    if (f.scd <= 0 && Math.random() < lerp(0.2, 1, skill) * dt * 6) {
      if (sk === 'heal') special = hpf < 0.55;
      else if (sk === 'aegis') special = !!threat && threat.eta < 0.35 || (d < 160 && hpf < 0.8);
      else if (sk === 'dash') special = !!threat || (d > 220 && d < 480);
      else if (sk === 'charge') special = d > 150 && d < 520;
      else if (sk === 'quake') special = d < (f.def.special.radius || 220) * 0.8;
      else if (sk === 'blink') special = (d < 170 && hpf < 0.6) || (!!threat && threat.eta < 0.3) || Math.random() < 0.08;
    }
    return { mx, my, fire, special };
  }

  keepInside(f) {
    const m = f.r + 6;
    if (f.x < m) { f.x = m; f.vx = Math.abs(f.vx) * 0.3; }
    if (f.x > this.WW - m) { f.x = this.WW - m; f.vx = -Math.abs(f.vx) * 0.3; }
    if (f.y < m) { f.y = m; f.vy = Math.abs(f.vy) * 0.3; }
    if (f.y > this.WH - m) { f.y = this.WH - m; f.vy = -Math.abs(f.vy) * 0.3; }
    for (const p of this.pillars) {
      if (!this.pillarSolid(p)) continue;
      const d = dist(f.x, f.y, p.x, p.y), min = p.r + f.r;
      if (d < min && d > 0.01) { f.x = p.x + (f.x - p.x) / d * min; f.y = p.y + (f.y - p.y) / d * min; }
    }
  }

  collideFighters() {
    const [a, b] = this.fighters;
    if (a.dead || b.dead) return;
    const d = dist(a.x, a.y, b.x, b.y), min = a.r + b.r;
    if (d < min && d > 0.01) {
      const push = (min - d) / 2, nx = (b.x - a.x) / d, ny = (b.y - a.y) / d;
      a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
    }
  }

  pan(f) { return clamp((f.x / this.WW) * 2 - 1, -1, 1) * 0.6; }

  attack(f, other) {
    const w = f.def.weapon, a = f.aim;
    f.cd = w.cd;
    const col = this.color(f);
    this.app.audio.sfx(w.kind, { pan: this.pan(f), gap: 0.05 });
    if (w.kind === 'blade' || w.kind === 'lance') {
      f.lunge = 1;
      if (w.kind === 'lance') { f.vx += Math.cos(a) * 260; f.vy += Math.sin(a) * 260; }
      this.swings.push({ x: f.x, y: f.y, a, arc: w.arc, range: w.range + f.r, life: 0.18, max: 0.18, color: col, kind: w.kind, owner: f });
      const d = dist(f.x, f.y, other.x, other.y);
      const da = Math.abs(angleDiff(a, Math.atan2(other.y - f.y, other.x - f.x)));
      if (d < w.range + f.r + other.r * 0.6 && da < w.arc / 2 + 0.25) this.hurt(other, w.dmg * f.dmgMul, f, w.kind === 'lance' ? 360 : 220);
      return;
    }
    const sx = f.x + Math.cos(a) * (f.r + 6), sy = f.y + Math.sin(a) * (f.r + 6);
    this.shots.push({ x: sx, y: sy, vx: Math.cos(a) * w.speed, vy: Math.sin(a) * w.speed, r: w.size, dmg: w.dmg * f.dmgMul,
      owner: f.side, kind: w.kind, life: w.life || 2, homing: w.homing || 0, color: col, age: 0, spin: 0, knock: w.kind === 'boulder' ? 420 : 140 });
    this.fx.emit(sx, sy, { count: 4, speed: 120, angle: a, spread: 0.8, life: 0.25, size: 6, color: col });
  }

  special(f, other) {
    const sp = f.def.special;
    f.scd = f.scdMax;
    const col = this.color(f);
    this.app.audio.sfx(sp.kind, { pan: this.pan(f) });
    switch (sp.kind) {
      case 'dash': {
        let ax = f.vx, ay = f.vy;
        if (Math.hypot(ax, ay) < 30) { ax = Math.cos(f.face); ay = Math.sin(f.face); }
        const l = Math.hypot(ax, ay);
        f.vx = ax / l * 950; f.vy = ay / l * 950; f.dashT = 0.2; f.invuln = 0.28;
        this.fx.emit(f.x, f.y, { count: 14, speed: 200, life: 0.4, size: 8, color: col });
        break;
      }
      case 'charge':
        f.face = f.aim; f.chargeT = 0.55; f.chargeHit = false; f.invuln = 0.1;
        this.fx.ring(f.x, f.y, col, 90, 0.35, 6);
        break;
      case 'heal':
        f.healT = 1;
        this.fx.ring(f.x, f.y, '#7dffb0', 120, 0.6, 5);
        break;
      case 'quake': {
        const R = sp.radius || 220;
        this.fx.ring(f.x, f.y, col, R, 0.55, 12);
        this.fx.ring(f.x, f.y, '#ffffff', R * 0.7, 0.4, 4);
        this.fx.emit(f.x, f.y, { count: 40, speed: R * 2.2, life: 0.6, size: 9, color: col, kind: 'smoke', drag: 4 });
        this.shake = Math.max(this.shake, 14);
        if (dist(f.x, f.y, other.x, other.y) < R + other.r) this.hurt(other, sp.dmg * f.dmgMul, f, 600);
        // quakes also shatter shots in the radius
        this.shots = this.shots.filter((s) => s.owner === f.side || dist(s.x, s.y, f.x, f.y) > R);
        break;
      }
      case 'blink': {
        const a = f.isPlayer ? (Math.hypot(this.app.input.axis().x, this.app.input.axis().y) > 0.2 ? Math.atan2(this.app.input.axis().y, this.app.input.axis().x) : f.aim)
          : (dist(f.x, f.y, other.x, other.y) < 200 ? Math.atan2(f.y - other.y, f.x - other.x) + (Math.random() - 0.5) : Math.atan2(other.y - f.y, other.x - f.x) + Math.PI / 2 * (Math.random() < 0.5 ? 1 : -1));
        this.fx.emit(f.x, f.y, { count: 20, speed: 160, life: 0.5, size: 9, color: col });
        f.trail.push({ x: f.x, y: f.y, life: 0.4 });
        f.x += Math.cos(a) * (sp.dist || 300); f.y += Math.sin(a) * (sp.dist || 300);
        this.keepInside(f);
        f.invuln = 0.25;
        this.fx.ring(f.x, f.y, col, 130, 0.4, 8);
        this.fx.emit(f.x, f.y, { count: 24, speed: 260, life: 0.5, size: 8, color: col });
        this.app.audio.sfx('nova');
        if (dist(f.x, f.y, other.x, other.y) < 130 + other.r) this.hurt(other, (sp.dmg || 14) * f.dmgMul, f, 380);
        break;
      }
      case 'aegis':
        f.aegisT = sp.time || 2.2;
        this.fx.ring(f.x, f.y, '#fff6c8', 80, 0.4, 6);
        break;
    }
  }

  bossPatterns(f, other, dt) {
    const hpf = f.hp / f.maxHp;
    const phases = f.boss.phases;
    let idx = 0;
    for (let i = 0; i < phases.length; i++) if (hpf <= phases[i].at) idx = i;
    if (idx > f.phaseIdx) {
      f.phaseIdx = idx;
      this.banner(idx === phases.length - 1 && f.boss.mega ? t('FINAL FORM') : t('ENRAGED'), 'boss', 1100);
      this.app.audio.sfx('roar');
      this.fx.ring(f.x, f.y, f.boss.color, 400, 0.8, 14);
      this.shake = 18;
      this.app.audio.setIntensity(2);
    }
    const P = f.pat, col = f.boss.color, dm = f.dmgMul;
    const every = (key, period, fn) => { P[key] = (P[key] ?? period * (0.4 + Math.random() * 0.5)) - dt; if (P[key] <= 0) { P[key] = period; fn(); } };
    const toO = Math.atan2(other.y - f.y, other.x - f.x);
    const shot = (a, speed, dmg, o = {}) => this.shots.push({ x: f.x + Math.cos(a) * f.r, y: f.y + Math.sin(a) * f.r, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed,
      r: o.r || 9, dmg: dmg * dm, owner: f.side, kind: o.kind || 'orb', life: o.life || 3.2, homing: o.homing || 0, color: o.color || col, age: 0, knock: 120, wave: o.wave || 0, wph: o.wph || 0 });
    const enraged = 1 - 0.25 * f.phaseIdx;
    for (const p of phases[idx].patterns) {
      if (p === 'fan') every('fan', 2.3 * enraged, () => { for (let i = -2; i <= 2; i++) shot(toO + i * 0.22, 380, 9); this.app.audio.sfx('orb', { pan: this.pan(f) }); });
      if (p === 'ring') every('ring', 3.6 * enraged, () => { const n = 14 + f.phaseIdx * 4, o = Math.random(); for (let i = 0; i < n; i++) shot((i + o) / n * TAU, 290, 8, { r: 10 }); this.app.audio.sfx('nova'); });
      if (p === 'spiral') {
        P.spT = (P.spT ?? 0) + dt;
        const on = P.spT % 5 < 3;
        if (on) every('spiral', 0.1, () => { P.spA = (P.spA || 0) + 0.31; for (let k = 0; k < 2 + f.phaseIdx; k++) shot(P.spA + k * TAU / (2 + f.phaseIdx), 300, 6, { r: 8, kind: 'bolt' }); });
      }
      if (p === 'wave') every('wave', 3.1 * enraged, () => { for (let i = -3; i <= 3; i++) shot(toO + i * 0.08, 330, 8, { wave: 140, wph: i, r: 9 }); this.app.audio.sfx('scepter'); });
      if (p === 'homing') every('homing', 4.6 * enraged, () => { for (const s of [-1, 1]) shot(toO + s * 1.2, 220, 12, { homing: 2.2, life: 5, r: 14, kind: 'orb', color: '#ff4fd8' }); });
      if (p === 'pool') every('pool', 3.3 * enraged, () => {
        const x = other.x, y = other.y;
        this.telegraphs.push({ x, y, r: 95, t: 0, dur: 0.75, color: col, then: () => this.hazards.push({ kind: 'pool', x, y, r: 95, life: 3.6, max: 3.6, dps: 15 * dm, owner: f.side, color: col }) });
      });
      if (p === 'pull') every('pull', 6.5 * enraged, () => {
        this.hazards.push({ kind: 'pull', x: f.x, y: f.y, r: 600, life: 1.9, max: 1.9, force: 300, owner: f.side, color: col, src: f });
        this.app.audio.sfx('charge');
      });
    }
    if (f.boss.key === 'thorn' && Math.random() < dt * 0.6) this.fx.emit(f.x, f.y, { count: 1, speed: 60, life: 1, size: 6, color: '#5dff9a' });
  }

  updateShots(dt) {
    for (const s of this.shots) {
      s.life -= dt; s.age += dt;
      const target = s.owner === this.player.side ? this.enemy : this.player;
      if (s.homing && !target.dead) {
        const want = Math.atan2(target.y - s.y, target.x - s.x), cur = Math.atan2(s.vy, s.vx), sp = Math.hypot(s.vx, s.vy);
        const na = cur + clamp(angleDiff(cur, want), -s.homing * dt, s.homing * dt);
        s.vx = Math.cos(na) * sp; s.vy = Math.sin(na) * sp;
      }
      let ox = 0, oy = 0;
      if (s.wave) {
        const sp = Math.hypot(s.vx, s.vy) || 1, w = Math.cos(s.age * 7 + s.wph) * s.wave * 7 * dt;
        ox = -s.vy / sp * w; oy = s.vx / sp * w;
      }
      s.x += s.vx * dt + ox; s.y += s.vy * dt + oy;
      s.spin += dt * 8;
      if (s.x < -50 || s.y < -50 || s.x > this.WW + 50 || s.y > this.WH + 50) s.life = 0;
      for (const p of this.pillars) {
        if (this.pillarSolid(p) && dist(s.x, s.y, p.x, p.y) < p.r + s.r) {
          s.life = 0;
          this.fx.emit(s.x, s.y, { count: 8, speed: 180, life: 0.3, size: 6, color: s.color });
        }
      }
      if (s.life > 0 && !target.dead && dist(s.x, s.y, target.x, target.y) < target.r + s.r) {
        s.life = 0;
        const shooter = this.fighters.find((f) => f.side === s.owner);
        this.hurt(target, s.dmg, { x: s.x - s.vx * 0.05, y: s.y - s.vy * 0.05, side: s.owner, ref: shooter }, s.knock || 140);
      }
      if (s.life > 0 && Math.random() < 0.5) this.fx.emit(s.x, s.y, { count: 1, speed: 20, life: 0.25, size: s.r * 0.7, color: s.color });
    }
    this.shots = this.shots.filter((s) => s.life > 0);
  }

  updateHazards(dt) {
    for (const t of this.telegraphs) { t.t += dt; if (t.t >= t.dur && !t.done) { t.done = true; t.then(); } }
    this.telegraphs = this.telegraphs.filter((t) => !t.done);
    for (const h of this.hazards) {
      h.life -= dt;
      const target = h.owner === this.player.side ? this.enemy : this.player;
      if (target.dead || this.phase !== 'fight') continue;
      const d = dist(h.x, h.y, target.x, target.y);
      if (h.kind === 'pool' && d < h.r + target.r * 0.5) {
        h.tick = (h.tick || 0) - dt;
        if (h.tick <= 0) { h.tick = 0.33; this.hurt(target, h.dps * 0.33, { x: h.x, y: h.y, side: h.owner }, 40, true); }
        if (Math.random() < 0.3) this.fx.emit(target.x, target.y + target.r, { count: 1, speed: 50, angle: -Math.PI / 2, spread: 1, life: 0.5, size: 8, color: h.color });
      }
      if (h.kind === 'pull' && d < h.r) {
        h.x = h.src.x; h.y = h.src.y;
        target.vx += (h.x - target.x) / d * h.force * dt * 3;
        target.vy += (h.y - target.y) / d * h.force * dt * 3;
      }
    }
    this.hazards = this.hazards.filter((h) => h.life > 0);
  }

  // src: the attacking fighter, or {x, y, side} for shots and hazards.
  hurt(target, dmg, src, knock = 150, quiet = false) {
    if (target.dead || this.phase !== 'fight') return;
    const pan = this.pan(target);
    if (target.invuln > 0) return;
    if (target.aegisT > 0) {
      this.app.audio.sfx('block', { pan });
      this.fx.ring(target.x, target.y, '#fff6c8', target.r * 2.2, 0.3, 4);
      return;
    }
    target.hp -= dmg;
    target.flash = 0.12;
    const a = Math.atan2(target.y - src.y, target.x - src.x);
    target.vx += Math.cos(a) * knock; target.vy += Math.sin(a) * knock;
    if (knock > 300) target.stun = 0.15;
    const col = target.isPlayer ? '#ff6b6b' : '#ffe27a';
    if (!quiet || Math.random() < 0.4) {
      this.fx.emit(target.x, target.y, { count: 10, speed: 320, angle: a, spread: 1.4, life: 0.35, size: 6, color: this.color(target), kind: 'spark' });
      this.fx.emit(target.x, target.y, { count: 6, speed: 120, life: 0.3, size: 12, color: '#ffffff' });
    }
    this.fx.text(target.x, target.y - target.r - 14, String(Math.max(1, Math.round(dmg))), col, quiet ? 20 : 30);
    this.app.audio.sfx(target.isPlayer ? 'hurt' : 'hit', { pan, power: clamp(dmg / 20, 0.5, 1.5), gap: 0.04 });
    if (this.app.store.settings.shake) this.shake = Math.max(this.shake, clamp(dmg * 0.6, 3, 16));
    if (!quiet) this.hitstop = Math.max(this.hitstop, clamp(dmg / 300, 0.02, 0.07));
    if (target.hp <= 0) this.finish(target);
  }

  finish(loser) {
    if (this.phase !== 'fight') return;
    if (!loser) {
      // time up: the healthier fighter (relative) wins; the defender wins ties
      const [a, d] = this.fighters;
      loser = a.hp / a.maxHp > d.hp / d.maxHp + 0.001 ? d : a;
      this.banner(t('TIME!'), 'go', 900);
    }
    loser.dead = true;
    loser.hp = Math.max(0, loser.hp);
    this.loser = loser;
    this.phase = 'ko'; this.phaseT = 0;
    this.slowmo = this.app.store.settings.reducedMotion ? 1 : 0.25;
    this.shots.length = 0; this.hazards.length = 0;
    const col = this.color(loser);
    this.fx.emit(loser.x, loser.y, { count: 60, speed: 520, life: 1.1, size: 10, color: col });
    this.fx.emit(loser.x, loser.y, { count: 30, speed: 420, life: 1.2, size: 9, color: loser.side > 0 ? '#fff4d6' : '#22162e', kind: 'shard', grav: 300, drag: 1.5 });
    this.fx.ring(loser.x, loser.y, col, 260, 0.8, 14);
    this.fx.ring(loser.x, loser.y, '#ffffff', 160, 0.5, 6);
    this.shake = 22;
    this.app.audio.sfx('ko');
    const winner = loser === this.player ? this.enemy : this.player;
    setTimeout(() => this.banner(winner.isPlayer ? t('VICTORY') : t('DEFEATED'), winner.isPlayer ? 'win' : 'lose', 0), 250);
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    const winner = this.loser === this.player ? this.enemy : this.player;
    const attackerWon = winner.attacker;
    this.resolve({
      attackerWon,
      winnerHp: clamp(winner.hp / winner.maxHp, 0.05, 1),
      playerWon: winner.isPlayer,
      flawless: winner.isPlayer && winner.hp >= winner.startHp - 0.5,
      seconds: (this.o.timeLimit || 60) - Math.max(0, this.timeLeft),
    });
  }

  color(f) {
    if (f.boss) return f.boss.color;
    const s = this.app.store.settings;
    return f.side > 0 ? s.lightColor : s.darkColor;
  }

  // --- rendering --------------------------------------------------------------------------

  computeView(W, H) {
    const hudTop = this.portrait ? Math.max(70, H * 0.12) : Math.max(64, Math.min(150, H * 0.13));
    const bottom = this.portrait && this.app.input.touchActive ? H * 0.24 : 8;
    const availW = W - 16, availH = H - hudTop - bottom;
    const s = Math.min(availW / this.WW, availH / this.WH);
    return { s, ox: (W - this.WW * s) / 2, oy: hudTop + (availH - this.WH * s) / 2 };
  }

  buildFloor(v) {
    const ch = CHAPTERS[this.o.chapter || 0], lum = this.o.lum;
    const w = Math.max(16, Math.round(this.WW * v.s * this.app.renderScale)), h = Math.max(16, Math.round(this.WH * v.s * this.app.renderScale));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    const k = w / this.WW;
    g.scale(k, k);
    const base = mix(hexToRgb(ch.floorDark), hexToRgb(ch.floorLight), lum);
    const gr = g.createRadialGradient(this.WW / 2, this.WH / 2, 50, this.WW / 2, this.WH / 2, Math.max(this.WW, this.WH) * 0.7);
    gr.addColorStop(0, rgba(shade(base, 0.12))); gr.addColorStop(1, rgba(shade(base, -0.45)));
    g.fillStyle = gr; g.fillRect(0, 0, this.WW, this.WH);
    // flagstones
    const r = rng((this.o.seed || 1) + 99);
    const tile = 125;
    for (let y = 0; y < this.WH; y += tile) {
      for (let x = (y / tile) % 2 ? -tile / 2 : 0; x < this.WW; x += tile) {
        g.fillStyle = `rgba(${lum > 0.5 ? '255,255,255' : '0,0,0'},${r.range(0.02, 0.08)})`;
        g.fillRect(x + 3, y + 3, tile - 6, tile - 6);
        g.strokeStyle = `rgba(0,0,0,${0.12 + (1 - lum) * 0.15})`; g.lineWidth = 3;
        g.strokeRect(x + 1.5, y + 1.5, tile - 3, tile - 3);
      }
    }
    // rune circle
    const acc = hexToRgb(ch.accent);
    g.save();
    g.translate(this.WW / 2, this.WH / 2);
    g.strokeStyle = rgba(acc, 0.28); g.lineWidth = 4;
    for (const rad of [170, 240]) { g.beginPath(); g.arc(0, 0, rad, 0, TAU); g.stroke(); }
    g.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * TAU;
      g.beginPath(); g.moveTo(Math.cos(a) * 170, Math.sin(a) * 170); g.lineTo(Math.cos(a + 0.26) * 240, Math.sin(a + 0.26) * 240); g.stroke();
    }
    g.restore();
    // light or shadow wash
    const wash = g.createLinearGradient(0, 0, this.WW, this.WH);
    if (lum >= 0.5) { wash.addColorStop(0, `rgba(255,250,220,${(lum - 0.5) * 0.3})`); wash.addColorStop(1, 'rgba(255,250,220,0)'); }
    else { wash.addColorStop(0, 'rgba(10,0,30,0)'); wash.addColorStop(1, `rgba(10,0,30,${(0.5 - lum) * 0.9})`); }
    g.fillStyle = wash; g.fillRect(0, 0, this.WW, this.WH);
    // walls
    g.strokeStyle = rgba(acc, 0.7); g.lineWidth = 8;
    g.shadowColor = ch.accent; g.shadowBlur = 24;
    g.strokeRect(4, 4, this.WW - 8, this.WH - 8);
    return c;
  }

  draw(g, W, H) {
    const v = this.view = this.computeView(W, H);
    if (!this.floor || this.floorKey !== `${W}x${H}x${this.portrait}`) { this.floor = this.buildFloor(v); this.floorKey = `${W}x${H}x${this.portrait}`; }
    const ch = CHAPTERS[this.o.chapter || 0];
    // backdrop
    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, ch.sky[0]); bg.addColorStop(0.5, ch.sky[1]); bg.addColorStop(1, ch.sky[0]);
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.save();
    if (this.shake > 0 && this.app.store.settings.shake) g.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
    g.translate(v.ox, v.oy);
    g.scale(v.s, v.s);
    g.drawImage(this.floor, 0, 0, this.WW, this.WH);

    // hazards and telegraphs
    for (const t of this.telegraphs) {
      const k = t.t / t.dur;
      g.strokeStyle = rgba(hexToRgb(t.color), 0.4 + 0.5 * k); g.lineWidth = 4;
      g.setLineDash([12, 10]); g.beginPath(); g.arc(t.x, t.y, t.r, 0, TAU); g.stroke(); g.setLineDash([]);
      g.fillStyle = rgba(hexToRgb(t.color), 0.15 * k); g.fill();
    }
    for (const h of this.hazards) {
      const k = clamp(h.life / h.max * 3, 0, 1);
      if (h.kind === 'pool') {
        g.save(); g.globalCompositeOperation = 'lighter'; g.globalAlpha = 0.7 * k;
        g.drawImage(glow(h.color), h.x - h.r * 1.4, h.y - h.r * 1.4, h.r * 2.8, h.r * 2.8);
        g.restore();
      } else if (h.kind === 'pull') {
        g.save(); g.strokeStyle = rgba(hexToRgb(h.color), 0.35 * k); g.lineWidth = 5;
        for (let i = 0; i < 4; i++) {
          const rr = ((this.time * 260 + i * 150) % 600);
          g.beginPath(); g.arc(h.x, h.y, 600 - rr, 0, TAU); g.stroke();
        }
        g.restore();
      }
    }

    // pillars
    for (const p of this.pillars) this.drawPillar(g, p, ch);
    // swings
    for (const s of this.swings) {
      const k = s.life / s.max;
      g.save(); g.globalCompositeOperation = 'lighter';
      g.strokeStyle = rgba(hexToRgb(s.color), 0.85 * k);
      g.lineWidth = s.kind === 'lance' ? 14 * k + 4 : 22 * k + 3; g.lineCap = 'round';
      g.beginPath();
      if (s.kind === 'lance') {
        g.moveTo(s.owner.x, s.owner.y); g.lineTo(s.owner.x + Math.cos(s.a) * s.range, s.owner.y + Math.sin(s.a) * s.range);
      } else {
        const sweep = (1 - k) * 0.6;
        g.arc(s.owner.x, s.owner.y, s.range * 0.85, s.a - s.arc / 2 + sweep, s.a + s.arc / 2 + sweep);
      }
      g.stroke();
      g.restore();
    }
    // fighters (back to front)
    const order = [...this.fighters].sort((a, b) => a.y - b.y);
    for (const f of order) this.drawFighter(g, f);
    // shots
    g.save(); g.globalCompositeOperation = 'lighter';
    for (const s of this.shots) {
      const sp = Math.hypot(s.vx, s.vy) || 1, nx = s.vx / sp, ny = s.vy / sp;
      const len = s.kind === 'bolt' ? 34 : s.r * 2;
      g.strokeStyle = rgba(hexToRgb(s.color), 0.5); g.lineWidth = s.r * 1.2; g.lineCap = 'round';
      g.beginPath(); g.moveTo(s.x - nx * len, s.y - ny * len); g.lineTo(s.x, s.y); g.stroke();
      const R = s.r * (s.kind === 'boulder' ? 2.2 : 3.2);
      g.drawImage(glow(s.color), s.x - R, s.y - R, R * 2, R * 2);
    }
    g.restore();
    for (const s of this.shots) {
      if (s.kind === 'boulder') {
        g.save(); g.translate(s.x, s.y); g.rotate(s.spin);
        g.fillStyle = '#6b5a4a'; g.strokeStyle = '#2a2018'; g.lineWidth = 3;
        g.beginPath();
        for (let i = 0; i < 7; i++) { const a = i / 7 * TAU, rr = s.r * (0.85 + 0.15 * Math.sin(i * 3.1)); g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
        g.closePath(); g.fill(); g.stroke();
        g.restore();
      } else {
        g.fillStyle = '#ffffff';
        g.beginPath(); g.arc(s.x, s.y, s.r * 0.45, 0, TAU); g.fill();
      }
    }
    this.fx.draw(g);
    g.restore();

    // vignette tinted by the tide
    const lum = this.o.lum;
    const vg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, lum >= 0.5 ? 'rgba(40,30,0,0.45)' : 'rgba(20,0,40,0.65)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
    if (this.player.hp / this.player.maxHp < 0.25 && !this.player.dead) {
      g.fillStyle = `rgba(255,0,40,${0.08 + 0.06 * Math.sin(this.time * 8)})`; g.fillRect(0, 0, W, H);
    }
  }

  drawPillar(g, p, ch) {
    const a = this.pillarAlpha(p), solid = this.pillarSolid(p);
    const acc = hexToRgb(ch.accent);
    g.save();
    g.globalAlpha = 0.35 + 0.65 * a;
    // shadow
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.beginPath(); g.ellipse(p.x + 8, p.y + p.r * 0.55, p.r * 1.05, p.r * 0.45, 0, 0, TAU); g.fill();
    // crystal body
    const gr = g.createLinearGradient(p.x - p.r, p.y - p.r * 2, p.x + p.r, p.y + p.r);
    gr.addColorStop(0, rgba(shade(acc, 0.7), 0.95)); gr.addColorStop(0.5, rgba(acc, 0.75)); gr.addColorStop(1, rgba(shade(acc, -0.6), 0.9));
    g.fillStyle = gr;
    g.beginPath();
    g.moveTo(p.x, p.y - p.r * 2.1);
    g.lineTo(p.x + p.r, p.y - p.r * 0.9); g.lineTo(p.x + p.r * 0.8, p.y + p.r * 0.6);
    g.lineTo(p.x, p.y + p.r); g.lineTo(p.x - p.r * 0.8, p.y + p.r * 0.6); g.lineTo(p.x - p.r, p.y - p.r * 0.9);
    g.closePath(); g.fill();
    g.strokeStyle = rgba(shade(acc, 0.8), 0.9); g.lineWidth = 3; g.stroke();
    g.beginPath(); g.moveTo(p.x, p.y - p.r * 2.1); g.lineTo(p.x, p.y + p.r); g.stroke();
    g.restore();
    g.save(); g.globalCompositeOperation = 'lighter';
    g.globalAlpha = solid ? 0.35 : 0.15;
    g.drawImage(glow(ch.accent), p.x - p.r * 2.2, p.y - p.r * 2.6, p.r * 4.4, p.r * 4.4);
    g.restore();
  }

  drawFighter(g, f) {
    const s = this.app.store.settings;
    const col = this.color(f), rgb = hexToRgb(col);
    const spawn = f.spawn ?? 1;
    const deadK = f.dead ? clamp(1 - this.phaseT * 1.5, 0, 1) : 1;
    if (deadK <= 0) return;
    // after-images
    for (const t of f.trail) {
      g.save(); g.globalCompositeOperation = 'lighter'; g.globalAlpha = t.life * 1.5;
      g.drawImage(glow(col), t.x - f.r * 1.6, t.y - f.r * 1.6, f.r * 3.2, f.r * 3.2);
      g.restore();
    }
    // team ring
    g.save();
    g.globalAlpha = spawn * deadK;
    g.strokeStyle = rgba(rgb, 0.8); g.lineWidth = 4;
    g.beginPath(); g.ellipse(f.x, f.y + f.r * 0.7, f.r * 1.25, f.r * 0.5, 0, 0, TAU); g.stroke();
    if (f.isPlayer) {
      // aim indicator
      g.fillStyle = rgba(rgb, 0.9);
      const ax = f.x + Math.cos(f.aim) * (f.r + 26), ay = f.y + Math.sin(f.aim) * (f.r + 26);
      g.save(); g.translate(ax, ay); g.rotate(f.aim);
      g.beginPath(); g.moveTo(10, 0); g.lineTo(-6, -8); g.lineTo(-2, 0); g.lineTo(-6, 8); g.closePath(); g.fill();
      g.restore();
    }
    g.restore();
    // sprite
    const size = f.r * 3.7;
    const spr = sprite(f.type, f.side, size * this.view.s * this.app.renderScale * 1.15, f.side > 0 ? s.lightColor : s.darkColor, f.boss ? f.boss.color : null);
    const scale = size / (spr.width - spr.pad * 2);
    const bob = Math.sin(f.bob) * 3 * (f.dead ? 0 : 1);
    const lean = clamp(f.vx / 1600, -0.18, 0.18);
    const lunge = f.lunge * 14;
    g.save();
    g.translate(f.x + Math.cos(f.aim) * lunge, f.y - f.r * 0.45 + bob + Math.sin(f.aim) * lunge);
    g.rotate(lean + (f.dead ? (1 - deadK) * 1.2 : 0));
    g.globalAlpha = spawn * deadK;
    const sc = (0.3 + 0.7 * spawn) * (f.dead ? 1 + (1 - deadK) * 0.4 : 1);
    const w = spr.width * scale * sc;
    g.drawImage(spr, -w / 2, -w / 2, w, w);
    if (f.flash > 0 || (f.invuln > 0 && Math.floor(this.time * 30) % 2)) {
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.8;
      g.drawImage(spr, -w / 2, -w / 2, w, w);
    }
    g.restore();
    if (spawn < 1) {
      g.save(); g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 - spawn;
      g.drawImage(glow(col), f.x - f.r * 3, f.y - f.r * 4, f.r * 6, f.r * 6);
      g.restore();
    }
    if (f.aegisT > 0) {
      g.save(); g.globalCompositeOperation = 'lighter';
      g.strokeStyle = `rgba(255,246,200,${0.6 + 0.3 * Math.sin(this.time * 12)})`; g.lineWidth = 5;
      g.beginPath(); g.arc(f.x, f.y - f.r * 0.3, f.r * 1.7, 0, TAU); g.stroke();
      g.globalAlpha = 0.25; g.drawImage(glow('#fff6c8'), f.x - f.r * 2, f.y - f.r * 2.3, f.r * 4, f.r * 4);
      g.restore();
    }
    // small health bar over the enemy (and the player in portrait)
    if (!f.dead && this.phase !== 'intro') {
      const bw = f.r * 2.2, bh = 7, bx = f.x - bw / 2, by = f.y - f.r * 2.4;
      g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(bx - 2, by - 2, bw + 4, bh + 4);
      g.fillStyle = rgba(mix([255, 60, 60], [90, 255, 130], f.hp / f.maxHp));
      g.fillRect(bx, by, bw * clamp(f.hp / f.maxHp, 0, 1), bh);
    }
  }
}

export { FIGHTERS };
