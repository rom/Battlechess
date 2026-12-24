// DOM user interface: menus, campaign map, board HUD, fight cards, results,
// the top-10 lists, settings and help. Every screen works with mouse,
// touch, keyboard and gamepad (spatial focus navigation).

import { el, fmt, formatTime, clamp } from './util.js';
import { N_, t, locale, onLang } from './i18n.js';
import { DIFFICULTIES, LEVELS, CHAPTERS, difficulty } from './levels.js';
import { FIGHTERS, BOSSES, fighterFor, sideMod } from './fighters.js';
import { iconURL } from './pieces.js';
import { ACTIONS, THEMES, keyLabel } from './store.js';
import { PIECE_NAMES, K } from './chess.js';

const WEAPONS = { blade: N_('blade'), lance: N_('lance'), orb: N_('orb'), boulder: N_('boulder'), bolt: N_('bolt'), scepter: N_('scepter') };
const TABS = { Game: N_('Game'), Audio: N_('Audio'), Video: N_('Video'), Controls: N_('Controls') };
const pct = (n) => t('{n}%', { n });
const mult = (n) => '×' + n.toLocaleString(locale());
// Server messages can have a prefix: "invalid submission: unknown difficulty".
const serverText = (s) => s.split(': ').map((x) => t(x)).join(': ');
// Moves are stored in English notation; Swedish writes K D T L S.
const sanText = (m) => m.replace(/[KQRBN]/g, (c) => t('KQRBN')['KQRBN'.indexOf(c)]);

const PIECE_GLYPH = ['', '♟', '♞', '♝', '♜', '♛', '♚'];

export class UI {
  constructor(app) {
    this.app = app;
    this.root = document.getElementById('ui');
    this.stack = [];
    app.input.on((a, rep) => this.onAction(a, rep));
    this.root.addEventListener('pointerover', (e) => {
      const b = e.target.closest('button');
      if (b && !b.disabled && e.pointerType === 'mouse' && b !== this.lastHover) { this.lastHover = b; }
    });
    this.toastBox = el('div', { class: 'toasts', 'aria-live': 'polite' });
    document.body.append(this.toastBox);
    onLang(() => this.refresh());
  }

  // Builds the open screens and the HUD again after a language change.
  refresh() {
    for (const s of this.stack) {
      const old = s.node, at = this.focusables(old).indexOf(document.activeElement);
      const scroll = [...old.querySelectorAll('.scroll, .settings-body')].map((e) => e.scrollTop);
      s.node = s.make();
      s.node.classList.add('in');
      old.replaceWith(s.node);
      s.node.querySelectorAll('.scroll, .settings-body').forEach((e, i) => { e.scrollTop = scroll[i]; });
      if (at >= 0) this.focusables(s.node)[at]?.focus({ preventScroll: true });
    }
    const { game, arena, mode } = this.app;
    if (mode !== 'menu' && game.hud) game.relabelHud();
    if (arena) arena.relabelHud();
  }

  get top() { return this.stack[this.stack.length - 1] || null; }

  // Replace every screen with a new base screen.
  setScreen(make, opts = {}) {
    for (const s of this.stack) s.node.remove();
    this.stack = [];
    return this.push(make, opts);
  }
  // Open a screen above the current one (modal). make() builds it, and
  // builds it again when the language changes.
  push(make, opts = {}) {
    const node = make(), entry = { make, node, ...opts };
    this.stack.push(entry);
    this.root.append(node);
    requestAnimationFrame(() => node.classList.add('in'));
    this.focusFirst(node);
    this.app.updateInteractive();
    return entry;
  }
  pop() {
    const e = this.stack.pop();
    if (e) { e.node.remove(); if (e.onClose) e.onClose(); }
    if (this.top) this.focusFirst(this.top.node, this.top.lastFocus);
    this.app.updateInteractive();
  }
  clear() { while (this.stack.length) this.pop(); }
  get modalOpen() { return this.stack.length > 0; }

  focusFirst(node, prefer) {
    const target = prefer && node.contains(prefer) ? prefer : node.querySelector('[data-autofocus]') || this.focusables(node)[0];
    if (target) setTimeout(() => target.focus({ preventScroll: false }), 30);
  }
  focusables(node) {
    return [...node.querySelectorAll('button:not([disabled]), input, [tabindex="0"]')].filter((e) => e.offsetParent !== null || e === document.activeElement);
  }

  onAction(a, repeat) {
    const top = this.top;
    if (!top) return;
    if (this.app.input.capture) return;
    const node = top.node;
    const active = document.activeElement && node.contains(document.activeElement) ? document.activeElement : null;
    if (a === 'up' || a === 'down' || a === 'left' || a === 'right') {
      if (active && active.type === 'range' && (a === 'left' || a === 'right')) {
        if (this.app.input.lastDevice === 'gamepad') {
          active.value = clamp(Number(active.value) + (a === 'left' ? -1 : 1) * Number(active.step || 1), Number(active.min), Number(active.max));
          active.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }
      if (active && active.tagName === 'INPUT' && active.type === 'text' && (a === 'left' || a === 'right')) return;
      this.moveFocus(node, active, a);
      return;
    }
    if (a === 'confirm' || a === 'fire') {
      if (active && active.tagName === 'BUTTON') active.click();
      else if (top.onConfirm) top.onConfirm();
      return;
    }
    if (a === 'back' || a === 'pause') {
      if (active && active.tagName === 'INPUT' && active.type === 'text' && a === 'back') return;
      if (top.onBack) { this.app.audio.sfx('back'); top.onBack(); }
    }
  }

  moveFocus(node, from, dir) {
    const list = this.focusables(node);
    if (!list.length) return;
    if (!from) { list[0].focus(); return; }
    const r0 = from.getBoundingClientRect();
    const c0 = { x: r0.left + r0.width / 2, y: r0.top + r0.height / 2 };
    let best = null, bestScore = Infinity;
    for (const e of list) {
      if (e === from) continue;
      const r = e.getBoundingClientRect(), c = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      const dx = c.x - c0.x, dy = c.y - c0.y;
      let main, cross;
      if (dir === 'up') { if (dy >= -2) continue; main = -dy; cross = Math.abs(dx); }
      if (dir === 'down') { if (dy <= 2) continue; main = dy; cross = Math.abs(dx); }
      if (dir === 'left') { if (dx >= -2) continue; main = -dx; cross = Math.abs(dy); }
      if (dir === 'right') { if (dx <= 2) continue; main = dx; cross = Math.abs(dy); }
      const score = main + cross * 2.2;
      if (score < bestScore) { bestScore = score; best = e; }
    }
    if (!best && (dir === 'down' || dir === 'right')) best = list[(list.indexOf(from) + 1) % list.length];
    if (!best && (dir === 'up' || dir === 'left')) best = list[(list.indexOf(from) - 1 + list.length) % list.length];
    if (best) { best.focus(); best.scrollIntoView({ block: 'nearest', inline: 'nearest' }); this.app.audio.sfx('hover'); }
  }

  btn(label, onclick, o = {}) {
    const b = el('button', { class: 'btn ' + (o.class || ''), type: 'button', 'data-autofocus': o.autofocus || null, disabled: o.disabled || null, title: o.title || null },
      o.icon ? el('span', { class: 'ico', 'aria-hidden': 'true' }, o.icon) : null, el('span', { class: 'lbl' }, label), o.sub ? el('small', {}, o.sub) : null);
    b.addEventListener('click', (e) => { e.preventDefault(); this.app.audio.unlock(); this.app.audio.sfx('ui'); onclick(e); });
    return b;
  }

  screen(cls, ...children) { return el('section', { class: 'screen ' + cls, role: 'dialog' }, ...children); }

  toast(msg, kind = '') {
    const box = el('div', { class: 'toast ' + kind }, msg);
    this.toastBox.append(box);
    setTimeout(() => box.classList.add('out'), 2200);
    setTimeout(() => box.remove(), 2700);
  }

  // texts() returns the title, the question and the label of the yes button.
  confirm(texts) {
    return new Promise((resolve) => {
      const done = (v) => { this.pop(); resolve(v); };
      const make = () => {
        const [title, text, yes] = texts();
        return this.screen('modal confirm',
          el('div', { class: 'panel' }, el('h2', {}, title), el('p', {}, text),
            el('div', { class: 'row' }, this.btn(t('Cancel'), () => done(false), { autofocus: true }), this.btn(yes, () => done(true), { class: 'danger' }))));
      };
      this.push(make, { onBack: () => done(false) });
    });
  }

  // --- title ---------------------------------------------------------------------------

  showTitle() {
    const app = this.app;
    app.setMode('menu');
    app.audio.playSong({ root: 57, mode: 'dorian', tempo: 92, seed: 1234, wave: 'triangle', lead: 'sine', menu: true }, 0);
    this.setScreen(() => this.titleScreen(), { onBack: () => { if (app.canExit) app.exit(); } });
  }

  titleScreen() {
    const app = this.app, run = app.store.run;
    const items = [];
    if (run) {
      const d = difficulty(run.difficulty);
      items.push(this.btn(t('Continue'), () => this.showMap(), { class: 'primary', autofocus: true, icon: '▶', sub: `${t('Level {n}', { n: run.level })} · ${t(d.name)} · ${t('{n} pts', { n: fmt(run.score) })}` }));
    }
    items.push(this.btn(t('New Campaign'), () => this.showNewRun(), { class: run ? '' : 'primary', autofocus: !run, icon: '♔' }));
    items.push(this.btn(t('Practice'), () => this.showPractice(), { icon: '⚔' }));
    items.push(this.btn(t('Top 10'), () => this.showScores(), { icon: '🏆' }));
    items.push(this.btn(t('Settings'), () => this.showSettings(), { icon: '⚙' }));
    items.push(this.btn(t('How to Play'), () => this.showHelp(), { icon: '?' }));
    if (app.canExit) items.push(this.btn(app.framed ? t('Exit to Arcade') : t('Exit'), () => app.exit(), { icon: '⏏' }));
    return this.screen('title',
      el('div', { class: 'logo' },
        el('div', { class: 'logo-crown', 'aria-hidden': 'true' }, '♚'),
        el('h1', {}, el('span', { class: 'l1' }, 'BATTLE'), el('span', { class: 'l2' }, 'CHESS')),
        el('p', { class: 'tagline' }, t('Every capture is a duel. The tide of light decides who is strong.'))),
      el('nav', { class: 'menu' }, items),
      el('footer', { class: 'foot' }, el('span', {}, 'v' + (app.server.version || 'dev')), el('span', {}, app.framed ? t('Hold Esc to leave the arcade') : t('Esc / P: pause · F: fullscreen'))));
  }

  showNewRun() {
    const app = this.app, s = app.store.settings;
    let chosen = s.difficulty, name, cards;
    const make = () => {
      name = el('input', { type: 'text', maxlength: '16', value: name ? name.value : s.name || '', placeholder: t('Your name'), autocomplete: 'nickname', spellcheck: 'false', 'aria-label': t('Player name') });
      cards = DIFFICULTIES.map((d) => {
        const b = el('button', { type: 'button', class: 'diff-card' + (d.id === chosen ? ' on' : ''), style: { '--dc': d.color } },
          el('b', {}, t(d.name)), el('span', { class: 'mult' }, t('{x} score', { x: mult(d.mult) })), el('small', {}, t(d.blurb)));
        b.addEventListener('click', () => { chosen = d.id; app.audio.sfx('select'); cards.forEach((c) => c.classList.toggle('on', c === b)); });
        return b;
      });
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); start(); } });
      return this.screen('newrun',
        el('div', { class: 'panel wide' },
          el('h2', {}, t('New Campaign')),
          el('label', { class: 'field' }, el('span', {}, t('Name for the top 10')), name),
          el('h3', {}, t('Difficulty')),
          el('div', { class: 'diff-grid' }, cards),
          el('p', { class: 'note' }, t('{n} levels · bosses on 10, 20 and 30 · the Eclipse King awaits on 40 · {lives} lives', { n: LEVELS.length, lives: app.server.lives || 3 })),
          el('div', { class: 'row' }, this.btn(t('Back'), () => this.showTitle()), this.btn(t('Begin'), start, { class: 'primary', icon: '⚔' }))));
    };
    const start = async () => {
      const nm = name.value.trim().replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 16) || 'Player';
      if (app.store.run && !(await this.confirm(() => [t('Start over?'), t('Your current campaign will be lost.'), t('Start new')]))) return;
      app.game.newRun(chosen, nm);
      this.showMap();
    };
    this.setScreen(make, { onBack: () => this.showTitle() });
    setTimeout(() => (s.name ? cards.find((c) => c.classList.contains('on')) : name).focus(), 60);
  }

  // --- campaign map ------------------------------------------------------------------------

  statsBar(run) {
    const d = difficulty(run.difficulty);
    const hearts = el('span', { class: 'hearts', title: t('{n} lives', { n: run.lives }) }, '♥'.repeat(Math.max(0, run.lives)));
    return el('div', { class: 'stats-bar' },
      el('div', { class: 'stat' }, el('small', {}, t('Commander')), el('b', {}, run.name || 'Player'), el('span', { class: 'rank' }, t(this.app.game.rank(run.xp)))),
      el('div', { class: 'stat' }, el('small', {}, t('Difficulty')), el('b', { style: { color: d.color } }, t(d.name))),
      el('div', { class: 'stat' }, el('small', {}, t('Lives')), hearts),
      el('div', { class: 'stat' }, el('small', {}, t('Score')), el('b', {}, fmt(run.score))),
      el('div', { class: 'stat' }, el('small', {}, 'XP'), el('b', {}, fmt(run.xp))),
      el('div', { class: 'stat' }, el('small', {}, t('Strength')), el('b', {}, t('+{n}% dmg', { n: run.strength * 3 }))),
      el('div', { class: 'stat' }, el('small', {}, t('Stamina')), el('b', {}, t('+{n}% hp', { n: run.stamina * 3 }))),
      el('div', { class: 'stat' }, el('small', {}, t('Time')), el('b', {}, formatTime(run.seconds))));
  }

  showMap() {
    const app = this.app, run = app.store.run;
    if (!run) return this.showTitle();
    app.setMode('menu');
    const cur = LEVELS[run.level - 1];
    app.board.setChapter(cur.chapter, cur.seed);
    app.audio.playSong({ ...CHAPTERS[cur.chapter].music, seed: 77 + cur.chapter, menu: true, tempo: CHAPTERS[cur.chapter].music.tempo - 10 }, 0);
    this.setScreen(() => this.mapScreen(run, cur), { onBack: () => this.showTitle() });
  }

  mapScreen(run, cur) {
    const app = this.app;
    const info = el('div', { class: 'level-info' });
    const showInfo = (lv) => {
      info.replaceChildren(
        el('small', {}, `${t('Chapter {n}', { n: lv.chapter + 1 })} · ${t(CHAPTERS[lv.chapter].name)}`),
        el('h3', {}, `${lv.n}. ${t(lv.name)}`),
        el('p', {}, lv.boss ? t('Boss: {name}, {title}', { name: t(lv.boss.name), title: t(lv.boss.title) }) : t('Foe: {name}', { name: t(lv.foe) })),
        lv.boss ? el('p', { class: 'power' }, t(lv.boss.boardPower)) : '');
    };
    const chapters = CHAPTERS.map((ch, ci) => {
      const nodes = LEVELS.filter((l) => l.chapter === ci).map((lv) => {
        const done = lv.n < run.level, current = lv.n === run.level;
        const b = el('button', { type: 'button', class: `node${done ? ' done' : ''}${current ? ' current' : ''}${lv.boss ? ' boss' : ''}${lv.n === 40 ? ' mega' : ''}`,
          disabled: !done && !current ? true : null, 'aria-label': `${t('Level {n}', { n: lv.n })}: ${t(lv.name)}`, 'data-autofocus': current || null, style: { '--acc': ch.accent } },
        el('span', {}, lv.boss ? (lv.n === 40 ? '☀' : '♚') : done ? '✓' : String(lv.n)));
        b.addEventListener('focus', () => showInfo(lv));
        b.addEventListener('pointerenter', () => showInfo(lv));
        b.addEventListener('click', () => { if (current) this.beginLevel(lv.n); });
        return b;
      });
      return el('div', { class: 'chapter' + (ci === cur.chapter ? ' here' : ''), style: { '--acc': ch.accent } },
        el('div', { class: 'chapter-name' }, el('small', {}, t('Chapter {n}', { n: ci + 1 })), el('b', {}, t(ch.name))),
        el('div', { class: 'path' }, nodes));
    });
    showInfo(cur);
    return this.screen('map',
      el('div', { class: 'panel full' },
        this.statsBar(run),
        el('div', { class: 'chapters' }, chapters),
        el('div', { class: 'map-bottom' }, info,
          el('div', { class: 'row' },
            this.btn(t('Menu'), () => this.showTitle(), { icon: '☰' }),
            this.btn(t('End Campaign'), async () => {
              if (await this.confirm(() => [t('End this campaign?'), t('Your score of {n} goes to the top 10.', { n: fmt(run.score) }), t('End campaign')])) app.game.endRun(false);
            }, { icon: '⚑' }),
            this.btn(t('Battle: Level {n}', { n: run.level }), () => this.beginLevel(run.level), { class: 'primary', icon: '⚔' })))));
  }

  beginLevel(n, practice = false) {
    this.clear();
    this.app.game.startLevel(n, practice);
  }

  showPractice() {
    const app = this.app, s = app.store.settings;
    app.setMode('menu');
    let diff = s.difficulty;
    const grid = el('div', { class: 'practice-grid' });
    const tabs = el('div', { class: 'seg' });
    const render = () => {
      const reached = app.server.unlockAll ? LEVELS.length : app.store.reached(diff);
      grid.replaceChildren(...LEVELS.map((lv) => {
        const locked = lv.n > reached;
        const b = el('button', { type: 'button', class: 'pcard' + (lv.boss ? ' boss' : '') + (locked ? ' locked' : ''), disabled: locked || null, style: { '--acc': CHAPTERS[lv.chapter].accent } },
          el('b', {}, lv.n), el('span', {}, t(lv.name)), el('small', {}, locked ? '🔒 ' + t('locked') : lv.boss ? t('BOSS') : t(CHAPTERS[lv.chapter].short)));
        b.addEventListener('click', () => { app.store.set({ difficulty: diff }); this.beginLevel(lv.n, true); });
        return b;
      }));
      tabs.replaceChildren(...DIFFICULTIES.map((d) => {
        const b = el('button', { type: 'button', class: 'seg-btn' + (d.id === diff ? ' on' : '') }, t(d.name));
        b.addEventListener('click', () => { diff = d.id; app.audio.sfx('select'); render(); });
        return b;
      }));
    };
    const make = () => {
      render();
      return this.screen('practice',
      el('div', { class: 'panel full' },
        el('h2', {}, t('Practice')),
        el('p', { class: 'note' }, t('Replay any level you have reached. Practice does not change your campaign or the top 10.')),
        tabs, grid,
        el('div', { class: 'row' }, this.btn(t('Back'), () => this.showTitle(), { autofocus: true }))));
    };
    this.setScreen(make, { onBack: () => this.showTitle() });
  }

  // --- in-level overlays ---------------------------------------------------------------------

  levelIntro(lv, diff, practice) {
    return new Promise((resolve) => {
      const ch = CHAPTERS[lv.chapter];
      const done = () => { this.pop(); resolve(); };
      const boss = lv.boss;
      const make = () => this.screen('modal intro' + (boss ? ' boss' : ''),
        el('div', { class: 'intro-card', style: { '--acc': boss ? boss.color : ch.accent } },
          el('small', {}, `${t('Chapter {n}', { n: lv.chapter + 1 })} · ${t(ch.name)}`),
          el('div', { class: 'lvnum' }, (practice ? t('Practice') + ' · ' : '') + t('Level {n}', { n: lv.n })),
          el('h2', {}, t(lv.name)),
          boss ? el('div', { class: 'boss-art' }, el('img', { alt: '', src: iconURL(6, -1, this.app.store.settings.darkColor, boss.color, 192) })) : null,
          boss ? el('p', { class: 'boss-name' }, el('b', {}, t(boss.name)), el('br'), t(boss.title)) : el('p', {}, t('You face the {foe}.', { foe: t(lv.foe) })),
          boss ? el('p', { class: 'power' }, t(boss.boardPower)) : null,
          el('p', { class: 'note' }, `${t(diff.name)} · ${lv.tideBias > 0.02 ? t('The tide favours the light.') : lv.tideBias < -0.05 ? t('The tide favours the darkness.') : t('The tide is balanced.')}`),
          this.btn(boss ? t('Face the boss') : t('Begin'), done, { class: 'primary', autofocus: true, icon: '⚔' })));
      this.push(make, { onBack: done, onConfirm: done });
      this.app.audio.sfx(boss ? 'roar' : 'select');
    });
  }

  versus({ attacker, defender, hpA, hpD, lum, odds, boss, ctx }) {
    return new Promise((resolve) => {
      const s = this.app.store.settings;
      const card = (pc, hp, who) => {
        const side = pc > 0 ? 1 : -1, f = fighterFor(pc, boss), isBoss = boss && Math.abs(pc) === K && side < 0;
        const tint = side > 0 ? s.lightColor : s.darkColor;
        const mod = Math.round((sideMod(side, lum) - 1) * 100);
        return el('div', { class: `vs-card ${side > 0 ? 'light' : 'dark'}` },
          el('img', { alt: '', src: iconURL(Math.abs(pc), side, tint, isBoss ? boss.color : null, 192) }),
          el('small', {}, who + (side > 0 ? ' · ' + t('You') : '')),
          el('b', {}, t(f.name)),
          el('span', {}, `${t(PIECE_NAMES[Math.abs(pc)])} · ${t('{n}% health', { n: Math.round(hp * 100) })}`),
          el('span', { class: mod >= 0 ? 'up' : 'down' }, `${side > 0 ? '☀' : '☾'} ${t('tide {n}%', { n: (mod >= 0 ? '+' : '') + mod })}`),
          el('em', {}, t(f.blurb || '')));
      };
      const pl = attacker > 0 ? odds : 1 - odds;
      const node = this.screen('modal versus',
        el('div', { class: 'vs' }, card(attacker, hpA, t('Attacker')), el('div', { class: 'vs-mid' }, el('b', {}, 'VS'), s.showOdds ? el('small', {}, t('Your odds ≈ {n}%', { n: Math.round(pl * 100) })) : null), card(defender, hpD, t('Defender'))));
      let closed = false;
      const done = () => { if (closed) return; closed = true; this.pop(); resolve(); };
      this.push(() => node, { onConfirm: done, onBack: done, play: true });
      node.addEventListener('click', done);
      setTimeout(done, 1900 / (s.animSpeed || 1));
    });
  }

  pickPromotion(tint) {
    return new Promise((resolve) => {
      const done = (type) => { this.pop(); resolve(type); };
      const make = () => this.screen('modal promo',
        el('div', { class: 'panel' }, el('h2', {}, t('Promote your pawn')),
          el('div', { class: 'row promo-row' }, [5, 4, 3, 2].map((type, i) => {
            const b = el('button', { type: 'button', class: 'promo-btn', 'data-autofocus': i === 0 || null, 'aria-label': t(PIECE_NAMES[type]) },
              el('img', { alt: '', src: iconURL(type, 1, tint, null, 128) }), el('span', {}, t(FIGHTERS[type].name)));
            b.addEventListener('click', () => { this.app.audio.sfx('promote'); done(type); });
            return b;
          }))));
      this.push(make, { onBack: () => done(5) });
    });
  }

  // --- board HUD --------------------------------------------------------------------------------

  boardHud(game) {
    const app = this.app;
    app.hudLayer.replaceChildren();
    const lvTitle = el('div', { class: 'hud-level' });
    const tideFill = el('i');
    const tideLbl = el('span', { class: 'tide-lbl' });
    const turn = el('div', { class: 'hud-turn' });
    const stats = el('div', { class: 'hud-stats' });
    const capW = el('div', { class: 'captured' }), capB = el('div', { class: 'captured' });
    const log = el('ol', { class: 'movelog' });
    const pauseBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Pause menu'), title: t('Pause (Esc / P)') }, '❚❚');
    pauseBtn.addEventListener('click', () => app.pause());
    const muteBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Toggle sound'), title: t('Sound') }, app.store.settings.muted ? '🔇' : '🔊');
    muteBtn.addEventListener('click', () => { app.store.set({ muted: !app.store.settings.muted }); muteBtn.textContent = app.store.settings.muted ? '🔇' : '🔊'; });
    const left = el('aside', { class: 'hud-panel left' }, lvTitle,
      el('div', { class: 'tide' }, el('div', { class: 'tide-bar' }, el('span', { class: 'sun' }, '☀'), el('div', { class: 'tide-track' }, tideFill), el('span', { class: 'moon' }, '☾')), tideLbl),
      turn, el('div', { class: 'cap-wrap' }, el('small', {}, t('Taken by you')), capW), el('div', { class: 'cap-wrap' }, el('small', {}, t('Lost')), capB));
    const right = el('aside', { class: 'hud-panel right' }, el('div', { class: 'hud-buttons' }, muteBtn, pauseBtn), stats, el('div', { class: 'log-wrap' }, el('small', {}, t('Moves')), log));
    const slot = el('div', { id: 'board-slot' });
    const hud = el('div', { class: 'board-hud' }, left, slot, right);
    app.hudLayer.append(hud);
    const s = app.store.settings;
    const pieceImgs = (list, side) => list.map((pc) => el('img', { alt: t(PIECE_NAMES[Math.abs(pc)]), src: iconURL(Math.abs(pc), pc > 0 ? 1 : -1, pc > 0 ? s.lightColor : s.darkColor, null, 64) }));
    return {
      update: (d) => {
        lvTitle.replaceChildren(el('small', {}, (d.practice ? t('Practice') + ' · ' : '') + `${t('Chapter {n}', { n: d.level.chapter + 1 })} · ${t(CHAPTERS[d.level.chapter].short)}`),
          el('b', {}, `${d.level.n}. ${t(d.level.name)}`), el('span', { class: 'foe' }, d.level.boss ? '☠ ' + t(d.level.boss.name) : t(d.level.foe)));
        const light = Math.round((d.tide + 1) * 50);
        tideFill.style.width = light + '%';
        tideLbl.textContent = d.tide > 0.05 ? t('Light rising ({n}%)', { n: light }) : d.tide < -0.05 ? t('Darkness rising ({n}%)', { n: 100 - light }) : t('Tide balanced');
        turn.className = 'hud-turn ' + (d.turn > 0 ? 'you' : 'foe') + (d.check ? ' check' : '');
        turn.textContent = d.check ? (d.turn > 0 ? t('Your king is in check!') : t('Check!')) : d.turn > 0 ? t('Your move') : t('The enemy moves…');
        capW.replaceChildren(...pieceImgs(d.captured.w.slice(-15)));
        capB.replaceChildren(...pieceImgs(d.captured.b.slice(-15)));
        if (d.run) {
          stats.replaceChildren(
            el('div', {}, el('small', {}, t('Score')), el('b', {}, fmt(d.run.score))),
            el('div', {}, el('small', {}, t('Lives')), el('b', { class: 'hearts' }, '♥'.repeat(Math.max(0, d.run.lives)))),
            el('div', {}, el('small', {}, 'XP · ' + t(d.rank)), el('b', {}, fmt(d.run.xp))),
            el('div', {}, el('small', {}, t('STR / STA')), el('b', {}, `${d.run.strength} / ${d.run.stamina}`)),
            el('div', {}, el('small', {}, t('Difficulty')), el('b', { style: { color: d.diff.color } }, t(d.diff.name))),
            el('div', {}, el('small', {}, t('Moves')), el('b', {}, String(d.moves))));
        } else {
          stats.replaceChildren(el('div', {}, el('small', {}, t('Practice')), el('b', { style: { color: d.diff.color } }, t(d.diff.name))), el('div', {}, el('small', {}, t('Moves')), el('b', {}, String(d.moves))));
        }
        log.replaceChildren(...d.log.slice(-10).map((m, i, a) => el('li', { class: (d.log.length - a.length + i) % 2 ? 'b' : 'w' }, sanText(m))));
        log.scrollTop = log.scrollHeight;
      },
      setThinking: (on) => { hud.classList.toggle('thinking', on); },
    };
  }

  // --- results --------------------------------------------------------------------------------

  levelResult(r) {
    return new Promise((resolve) => {
      const done = () => { this.pop(); resolve(); };
      let first = true; // count up the points only once
      const make = () => {
        const title = r.outcome === 'win' ? t('Victory') : r.outcome === 'lose' ? t('Defeat') : t('Draw');
        const body = [el('p', { class: 'reason' }, r.reason())];
        if (r.outcome === 'win' && r.score) {
          const rows = r.score.parts.map(([k, v]) => el('div', { class: 'tally-row' }, el('span', {}, t(k)), el('b', { 'data-v': v }, first ? '0' : fmt(v))));
          body.push(el('div', { class: 'tally' }, rows,
            el('div', { class: 'tally-row sum' }, el('span', {}, t('Level score (cap {n}) {x}', { n: fmt(r.score.raw), x: mult(r.score.mult) })), el('b', { 'data-v': r.score.total }, first ? '0' : fmt(r.score.total)))));
          const g = r.gain;
          body.push(el('div', { class: 'levelup' },
            el('div', { class: 'lu' }, el('small', {}, 'XP'), el('b', {}, `${fmt(r.before.xp)} → ${fmt(r.run.xp)}`), el('em', {}, '+' + g.xp)),
            el('div', { class: 'lu' }, el('small', {}, t('Strength')), el('b', {}, `${r.before.strength} → ${r.run.strength}`), el('em', {}, '+' + g.strength)),
            el('div', { class: 'lu' }, el('small', {}, t('Stamina')), el('b', {}, `${r.before.stamina} → ${r.run.stamina}`), el('em', {}, '+' + g.stamina)),
            r.bossLife ? el('div', { class: 'lu' }, el('small', {}, t('Boss reward')), el('b', {}, '♥ ' + t('+1 life')), el('em', {}, '')) : null));
          body.push(el('p', { class: 'total' }, t('Campaign score') + ' ', el('b', {}, fmt(r.run.score))));
        }
        if (r.outcome === 'lose' && r.run) {
          body.push(el('p', { class: 'lives' }, r.run.lives > 0 ? `${'♥'.repeat(r.run.lives)} ${r.run.lives === 1 ? t('1 life left. Try again!') : t('{n} lives left. Try again!', { n: r.run.lives })}` : t('No lives left.')));
        }
        if (r.outcome === 'draw') body.push(el('p', {}, t('No life lost. Fight this battle again.')));
        if (r.practice) body.push(el('p', { class: 'note' }, t('Practice battle')));
        first = false;
        return this.screen('modal result ' + r.outcome,
          el('div', { class: 'panel' }, el('h2', { class: 'big' }, title), el('small', {}, `${t('Level {n}', { n: r.level.n })} · ${t(r.level.name)}`), body,
            el('div', { class: 'row' }, this.btn(t('Continue'), done, { class: 'primary', autofocus: true }))));
      };
      const { node } = this.push(make, { onBack: done });
      if (r.outcome === 'win' && r.score) this.tally(node);
      if (r.outcome === 'win' && !r.practice) setTimeout(() => this.app.audio.sfx('levelup'), 900);
    });
  }

  tally(node) {
    const cells = [...node.querySelectorAll('[data-v]')];
    cells.forEach((c, i) => {
      const v = Number(c.dataset.v), t0 = performance.now() + i * 180;
      const step = (now) => {
        const k = clamp((now - t0) / 600, 0, 1);
        c.textContent = fmt(v * k);
        if (k < 1) requestAnimationFrame(step);
        else if (i < cells.length) this.app.audio.sfx('hover');
      };
      requestAnimationFrame(step);
    });
  }

  runOver({ won, run, submit, rank }) {
    return new Promise((resolve) => {
      const d = difficulty(run.difficulty);
      const done = () => { this.pop(); resolve(); this.showTitle(); };
      const make = () => this.screen('modal runover ' + (won ? 'won' : 'lost'),
        el('div', { class: 'panel wide' },
          el('h2', { class: 'big' }, won ? t('The Eclipse is broken!') : t('Game Over')),
          el('p', {}, won ? t('Light returns to the realm. You are a legend.') : t('Your campaign ended on level {n}.', { n: run.level })),
          el('div', { class: 'final' },
            el('div', {}, el('small', {}, t('Final score')), el('b', {}, fmt(run.score))),
            el('div', {}, el('small', {}, t('Rank')), el('b', {}, t(rank))),
            el('div', {}, el('small', {}, t('Difficulty')), el('b', { style: { color: d.color } }, t(d.name))),
            el('div', {}, el('small', {}, t('Fights won')), el('b', {}, `${run.fightsWon} / ${run.fightsWon + run.fightsLost}`)),
            el('div', {}, el('small', {}, t('Time')), el('b', {}, formatTime(run.seconds)))),
          submit && submit.rank ? el('p', { class: 'newrecord' }, '🏆 ' + t('You placed #{n} on the {difficulty} top 10!', { n: submit.rank, difficulty: t(d.name) })) : submit && submit.error ? el('p', { class: 'note' }, t('Score not saved: {error}', { error: serverText(submit.error) })) : submit ? el('p', { class: 'note' }, t('Not quite enough for the top 10 this time.')) : null,
          submit && submit.entries ? this.scoreTable(submit.entries, submit.rank) : null,
          el('div', { class: 'row' }, this.btn(t('Top 10'), () => { this.pop(); resolve(); this.showScores(run.difficulty); }), this.btn(t('Main Menu'), done, { class: 'primary', autofocus: true }))));
      this.setScreen(make, { onBack: done });
      if (won) this.app.audio.sfx('fanfare');
    });
  }

  scoreTable(entries, highlight = 0) {
    if (!entries.length) return el('p', { class: 'empty' }, t('No scores yet. Be the first!'));
    return el('table', { class: 'scores' },
      el('thead', {}, el('tr', {}, el('th', {}, '#'), el('th', {}, t('Name')), el('th', {}, t('Score')), el('th', {}, t('Level')), el('th', { class: 'hide-s' }, t('Difficulty')), el('th', { class: 'hide-s' }, t('Date')))),
      el('tbody', {}, entries.map((e, i) => el('tr', { class: i + 1 === highlight ? 'me' : '' },
        el('td', {}, i < 3 ? ['🥇', '🥈', '🥉'][i] : String(i + 1)), el('td', {}, e.name), el('td', {}, fmt(e.score)),
        el('td', {}, e.won ? '👑 40' : String(e.level)), el('td', { class: 'hide-s' }, t(difficulty(e.difficulty).name)),
        el('td', { class: 'hide-s' }, new Date(e.date).toLocaleDateString(locale()))))));
  }

  async showScores(initial = 'all') {
    const app = this.app;
    let cur = initial;
    const body = el('div', { class: 'scores-body' }), tabs = el('div', { class: 'seg' });
    const load = async () => {
      tabs.replaceChildren(...[{ id: 'all', name: N_('All') }, ...DIFFICULTIES].map((d) => {
        const b = el('button', { type: 'button', class: 'seg-btn' + (d.id === cur ? ' on' : '') }, t(d.name));
        b.addEventListener('click', () => { cur = d.id; app.audio.sfx('select'); load(); });
        return b;
      }));
      if (!body.firstChild) body.append(el('p', { class: 'empty' }, t('Loading…')));
      try {
        const r = await fetch('api/scores?difficulty=' + encodeURIComponent(cur), { cache: 'no-store' });
        const j = await r.json();
        body.replaceChildren(j.enabled === false ? el('p', { class: 'empty' }, t('The top 10 is disabled on this server.')) : this.scoreTable(j.entries || []));
      } catch {
        body.replaceChildren(el('p', { class: 'empty' }, t('The top 10 is not available offline.')));
      }
    };
    const back = () => { if (app.mode === 'menu') this.showTitle(); else this.pop(); };
    const make = () => {
      load();
      return this.screen('scores',
      el('div', { class: 'panel wide' }, el('h2', {}, '🏆 ' + t('Top 10')), tabs, body,
        el('div', { class: 'row' }, this.btn(t('Back'), back, { autofocus: true }))));
    };
    if (app.mode === 'menu') this.setScreen(make, { onBack: back }); else this.push(make, { onBack: back });
  }

  // --- pause ------------------------------------------------------------------------------------

  showPause() {
    const app = this.app, game = app.game;
    const resume = () => app.resume();
    const make = () => {
      const items = [
        this.btn(t('Resume'), resume, { class: 'primary', autofocus: true, icon: '▶' }),
        this.btn(t('Settings'), () => this.showSettings(true), { icon: '⚙' }),
        this.btn(t('How to Play'), () => this.showHelp(true), { icon: '?' }),
      ];
      if (game.L && !game.L.over && app.mode === 'board') {
        items.push(this.btn(game.L.practice ? t('Leave practice') : t('Forfeit level'), async () => {
          if (game.L.practice) { game.abandonLevel(); app.resume(); this.showPractice(); return; }
          if (await this.confirm(() => [t('Forfeit this level?'), t('You will lose a life.'), t('Forfeit')])) game.forfeit();
        }, { icon: '⚑' }));
      }
      items.push(this.btn(t('Save & quit to title'), async () => {
        if (app.mode === 'arena' && !(await this.confirm(() => [t('Leave the fight?'), t('The level restarts next time you play it. No life is lost.'), t('Quit')]))) return;
        game.abandonLevel(); app.leaveArena(); app.resume(); this.showTitle();
      }, { icon: '⌂' }));
      if (app.canExit) items.push(this.btn(app.framed ? t('Exit to Arcade') : t('Exit'), () => { game.abandonLevel(); app.exit(); }, { icon: '⏏' }));
      return this.screen('modal pause', el('div', { class: 'panel' }, el('h2', {}, t('Paused')), el('nav', { class: 'menu' }, items)));
    };
    return this.push(make, { onBack: resume, pause: true });
  }

  // --- settings --------------------------------------------------------------------------------------

  showSettings(modal = false) {
    const app = this.app, store = app.store;
    const s = () => store.settings;
    const close = () => { if (modal) this.pop(); else this.showTitle(); };
    const toggle = (key, label, hint) => {
      const b = el('button', { type: 'button', class: 'toggle', 'aria-pressed': String(!!s()[key]) }, el('span', { class: 'tg-lbl' }, label, hint ? el('small', {}, hint) : null), el('i', {}));
      b.addEventListener('click', () => { store.set({ [key]: !s()[key] }); b.setAttribute('aria-pressed', String(!!s()[key])); app.audio.sfx('select'); });
      return b;
    };
    const seg = (key, label, opts) => {
      const wrap = el('div', { class: 'seg' });
      const render = () => wrap.replaceChildren(...opts.map(([v, l]) => {
        const b = el('button', { type: 'button', class: 'seg-btn' + (s()[key] === v ? ' on' : '') }, l);
        b.addEventListener('click', () => { store.set({ [key]: v }); app.audio.sfx('select'); render(); wrap.querySelector('.on')?.focus(); });
        return b;
      }));
      render();
      return el('div', { class: 'setting' }, el('span', { class: 'set-lbl' }, label), wrap);
    };
    const slider = (key, label, min, max, step, fmtv = (v) => pct(Math.round(v * 100))) => {
      const out = el('output', {}, fmtv(s()[key]));
      const r = el('input', { type: 'range', min, max, step, value: s()[key], 'aria-label': label });
      r.addEventListener('input', () => { store.set({ [key]: Number(r.value) }); out.textContent = fmtv(Number(r.value)); });
      return el('label', { class: 'setting' }, el('span', { class: 'set-lbl' }, label), r, out);
    };
    const color = (key, label, presets) => {
      const inp = el('input', { type: 'color', value: s()[key], 'aria-label': label });
      inp.addEventListener('input', () => store.set({ [key]: inp.value }));
      return el('div', { class: 'setting' }, el('span', { class: 'set-lbl' }, label),
        el('div', { class: 'swatches' }, presets.map((c) => {
          const b = el('button', { type: 'button', class: 'swatch', style: { background: c }, 'aria-label': c });
          b.addEventListener('click', () => { store.set({ [key]: c }); inp.value = c; app.audio.sfx('select'); });
          return b;
        }), inp));
    };

    const panes = {
      Game: () => [
        seg('difficulty', t('Default difficulty'), DIFFICULTIES.map((d) => [d.id, t(d.name)])),
        toggle('quickFights', t('Quick fights'), t('Resolve captures instantly by the odds instead of an arena fight')),
        toggle('aimAssist', t('Aim assist'), t('Attacks snap toward the enemy')),
        toggle('moveHints', t('Move hints'), t('Show where the selected piece can go')),
        toggle('showOdds', t('Show fight odds'), t('Estimated chance to win each capture')),
        seg('animSpeed', t('Animation speed'), [[0.75, t('Slow')], [1, t('Normal')], [1.5, t('Fast')], [2.5, t('Turbo')]]),
      ],
      Audio: () => [
        toggle('muted', t('Mute all')),
        slider('music', t('Music'), 0, 1, 0.05),
        slider('sfx', t('Sound effects'), 0, 1, 0.05),
      ],
      Video: () => [
        el('div', { class: 'setting' }, el('span', { class: 'set-lbl' }, t('Theme')),
          el('div', { class: 'themes' }, Object.entries(THEMES).map(([id, th]) => {
            const b = el('button', { type: 'button', class: 'theme-card' + (s().theme === id ? ' on' : ''), style: { '--a': th.ui.accent, '--b': th.board.light, '--c': th.board.dark, '--bg': th.ui.bg } }, el('i'), el('span', {}, t(th.name)));
            b.addEventListener('click', () => { store.set({ theme: id }); b.parentNode.querySelectorAll('.theme-card').forEach((x) => x.classList.toggle('on', x === b)); app.audio.sfx('select'); });
            return b;
          }))),
        color('lightColor', t('Light army colour'), ['#ffd27a', '#ffffff', '#7fe8ff', '#9dff8a', '#ff9ed1']),
        color('darkColor', t('Dark army colour'), ['#a66bff', '#ff4b4b', '#3d7dff', '#00d1a0', '#ff8a00']),
        seg('particles', t('Particles'), [['low', t('Low')], ['medium', t('Medium')], ['high', t('High')]]),
        seg('resolution', t('Render resolution'), [['auto', t('Auto')], ['low', t('Low')], ['medium', t('Medium')], ['high', t('High')], ['max', t('Max (4K)')]]),
        toggle('shake', t('Screen shake')),
        toggle('reducedMotion', t('Reduced motion'), t('Fewer camera moves and slow-motion effects')),
        toggle('showFps', t('Show FPS')),
      ],
      Controls: () => {
        const rows = ACTIONS.map(([action, label]) => {
          const slot = (i) => {
            const b = el('button', { type: 'button', class: 'keycap' }, keyLabel(s().keys[action][i]));
            b.addEventListener('click', () => {
              b.textContent = t('Press a key…'); b.classList.add('wait');
              app.input.captureKey((code) => {
                const keys = structuredClone(s().keys);
                // a key belongs to one action only
                for (const a of Object.keys(keys)) keys[a] = keys[a].map((k) => (k === code ? '' : k));
                keys[action][i] = code;
                store.set({ keys });
                rerender();
              });
            });
            b.addEventListener('contextmenu', (e) => { e.preventDefault(); const keys = structuredClone(s().keys); keys[action][i] = ''; store.set({ keys }); rerender(); });
            return b;
          };
          return el('div', { class: 'keyrow' }, el('span', {}, t(label)), slot(0), slot(1));
        });
        return [
          el('div', { class: 'keys' }, rows),
          el('p', { class: 'note' }, t('Click a key slot, then press the new key. Right-click a slot to clear it. Mouse: click to select and move; in fights, aim with the mouse, left button attacks, right button uses the special.')),
          el('p', { class: 'note' }, t('Gamepad: stick or D-pad moves, A attacks / selects, B or X special, B back, Start pauses.')),
          this.btn(t('Reset keys to defaults'), () => { store.resetKeys(); rerender(); }),
          seg('touchControls', t('Touch controls in fights'), [['auto', t('Auto')], ['on', t('Always')], ['off', t('Off')]]),
          toggle('leftHanded', t('Left-handed touch layout')),
        ];
      },
    };
    let current = this.settingsTab || 'Game';
    const body = el('div', { class: 'settings-body' });
    const tabs = el('div', { class: 'tabs', role: 'tablist' });
    const rerender = () => {
      tabs.replaceChildren(...Object.keys(panes).map((k) => {
        const b = el('button', { type: 'button', role: 'tab', class: 'tab' + (k === current ? ' on' : ''), 'aria-selected': String(k === current) }, t(TABS[k]));
        b.addEventListener('click', () => { current = this.settingsTab = k; app.audio.sfx('select'); rerender(); tabs.querySelector('.on').focus(); });
        return b;
      }));
      body.replaceChildren(...panes[current]());
    };
    const make = () => {
      app.input.capture = null;
      rerender();
      return this.screen((modal ? 'modal ' : '') + 'settings',
      el('div', { class: 'panel wide' }, el('h2', {}, t('Settings')), tabs, body,
        el('div', { class: 'row' },
          this.btn(t('Reset all'), async () => { if (await this.confirm(() => [t('Reset all settings?'), t('Keys, colours, audio and video go back to their defaults.'), t('Reset')])) { store.resetAll(); rerender(); } }),
          this.btn(t('Done'), close, { class: 'primary', autofocus: true }))));
    };
    if (modal) this.push(make, { onBack: close }); else this.setScreen(make, { onBack: close });
  }

  // --- help ----------------------------------------------------------------------------------------------

  showHelp(modal = false) {
    const app = this.app, s = app.store.settings;
    const close = () => { if (modal) this.pop(); else this.showTitle(); };
    const k = (a) => s.keys[a].filter(Boolean).map(keyLabel).join(' / ');
    const make = () => {
      const keys = Object.fromEntries(Object.keys(s.keys).map((a) => [a, k(a)]));
      const fighters = Object.entries(FIGHTERS).map(([type, f]) => el('div', { class: 'fighter' },
        el('img', { alt: '', src: iconURL(Number(type), 1, s.lightColor, null, 96) }),
        el('div', {}, el('b', {}, `${t(f.name)} (${t(PIECE_NAMES[type])})`), el('span', {}, t('{hp} HP · {weapon} · special: {special}', { hp: f.hp, weapon: t(WEAPONS[f.weapon.kind]), special: t(f.special.label) })), el('small', {}, t(f.blurb)))));
      return this.screen((modal ? 'modal ' : '') + 'help',
        el('div', { class: 'panel wide scroll' },
          el('h2', {}, t('How to Play')),
          el('h3', {}, t('Chess, with blood in it')),
          el('p', {}, t('You command the light army (white) and move by the normal rules of chess. But a capture is never certain: every capture is decided by a short real-time duel in the arena. Win and you take the square. Lose and your piece is destroyed while the defender stays, wounded.')),
          el('p', {}, t('Wounds stay with a piece after a fight (the bar under it). Checkmate the dark king, or slay him in a duel, to win the level. If a failed attack leaves your own king exposed, the enemy may strike at him directly.')),
          el('h3', {}, t('The tide of light')),
          el('p', {}, t('The squares are not fixed. A tide of light and darkness sweeps across the board every turn. A light fighter on a bright square gets up to +25% health and damage, a dark fighter on a dark square the same. Watch the tide meter and strike where the light is with you. Selecting a piece shows your estimated odds for each capture.')),
          el('h3', {}, t('Fighters')),
          el('div', { class: 'fighters' }, fighters),
          el('h3', {}, t('Controls')),
          el('ul', {},
            el('li', {}, t('Board: click/tap a piece then a square, or move the cursor with {up}, {down}, {left}, {right} and select with {fire}.', keys)),
            el('li', {}, t('Arena: move with {up} {left} {down} {right} or the left stick, attack with {fire}, special ability with {special}. With a mouse, aim at the pointer.', keys)),
            el('li', {}, t('Pause with {pause}.', keys) + ' ' + (app.framed ? t('Hold Esc to return to the arcade.') : t('F toggles full screen.'))),
            el('li', {}, t('Touch screens get a virtual joystick and buttons in fights.'))),
          el('h3', {}, t('Campaign')),
          el('p', {}, t('40 levels in four chapters. Every 10th level is guarded by a boss with its own powers on the board and in the arena; the Eclipse King waits on level 40. Each victory raises your XP, Strength (+3% damage) and Stamina (+3% health, faster specials) and banks your level score. Bosses give double stats and an extra life. Lose a level and you lose a life; with no lives left your campaign ends and your score goes to the top 10.')),
          el('div', { class: 'row' }, this.btn(t('Got it'), close, { class: 'primary', autofocus: true }))));
    };
    if (modal) this.push(make, { onBack: close }); else this.setScreen(make, { onBack: close });
  }
}

export { BOSSES, PIECE_GLYPH };
