// DOM user interface: menus, campaign map, board HUD, fight cards, results,
// the top-10 lists, settings and help. Every screen works with mouse,
// touch, keyboard and gamepad (spatial focus navigation).

import { el, fmt, formatTime, clamp } from './util.js';
import { DIFFICULTIES, LEVELS, CHAPTERS, difficulty } from './levels.js';
import { FIGHTERS, BOSSES, fighterFor, sideMod } from './fighters.js';
import { iconURL } from './pieces.js';
import { ACTIONS, THEMES, keyLabel } from './store.js';
import { PIECE_NAMES, K } from './chess.js';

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
  }

  get top() { return this.stack[this.stack.length - 1] || null; }

  // Replace every screen with a new base screen.
  setScreen(node, opts = {}) {
    for (const s of this.stack) s.node.remove();
    this.stack = [];
    return this.push(node, opts);
  }
  // Open a screen above the current one (modal).
  push(node, opts = {}) {
    const entry = { node, ...opts };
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
    const t = prefer && node.contains(prefer) ? prefer : node.querySelector('[data-autofocus]') || this.focusables(node)[0];
    if (t) setTimeout(() => t.focus({ preventScroll: false }), 30);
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
    const t = el('div', { class: 'toast ' + kind }, msg);
    this.toastBox.append(t);
    setTimeout(() => t.classList.add('out'), 2200);
    setTimeout(() => t.remove(), 2700);
  }

  confirm(title, text, yes = 'Yes', no = 'Cancel') {
    return new Promise((resolve) => {
      const done = (v) => { this.pop(); resolve(v); };
      const node = this.screen('modal confirm',
        el('div', { class: 'panel' }, el('h2', {}, title), el('p', {}, text),
          el('div', { class: 'row' }, this.btn(no, () => done(false), { autofocus: true }), this.btn(yes, () => done(true), { class: 'danger' }))));
      this.push(node, { onBack: () => done(false) });
    });
  }

  // --- title ---------------------------------------------------------------------------

  showTitle() {
    const app = this.app;
    app.setMode('menu');
    app.audio.playSong({ root: 57, mode: 'dorian', tempo: 92, seed: 1234, wave: 'triangle', lead: 'sine', menu: true }, 0);
    const run = app.store.run;
    const items = [];
    if (run) {
      const d = difficulty(run.difficulty);
      items.push(this.btn('Continue', () => this.showMap(), { class: 'primary', autofocus: true, icon: '▶', sub: `Level ${run.level} · ${d.name} · ${fmt(run.score)} pts` }));
    }
    items.push(this.btn('New Campaign', () => this.showNewRun(), { class: run ? '' : 'primary', autofocus: !run, icon: '♔' }));
    items.push(this.btn('Practice', () => this.showPractice(), { icon: '⚔' }));
    items.push(this.btn('Top 10', () => this.showScores(), { icon: '🏆' }));
    items.push(this.btn('Settings', () => this.showSettings(), { icon: '⚙' }));
    items.push(this.btn('How to Play', () => this.showHelp(), { icon: '?' }));
    if (app.canExit) items.push(this.btn(app.framed ? 'Exit to Arcade' : 'Exit', () => app.exit(), { icon: '⏏' }));
    const node = this.screen('title',
      el('div', { class: 'logo' },
        el('div', { class: 'logo-crown', 'aria-hidden': 'true' }, '♚'),
        el('h1', {}, el('span', { class: 'l1' }, 'BATTLE'), el('span', { class: 'l2' }, 'CHESS')),
        el('p', { class: 'tagline' }, 'Every capture is a duel. The tide of light decides who is strong.')),
      el('nav', { class: 'menu' }, items),
      el('footer', { class: 'foot' }, el('span', {}, 'v' + (app.server.version || 'dev')), el('span', {}, app.framed ? 'Hold Esc to leave the arcade' : 'Esc / P: pause · F: fullscreen')));
    this.setScreen(node, { onBack: () => { if (app.canExit) app.exit(); } });
  }

  showNewRun() {
    const app = this.app, s = app.store.settings;
    let chosen = s.difficulty;
    const name = el('input', { type: 'text', maxlength: '16', value: s.name || '', placeholder: 'Your name', autocomplete: 'nickname', spellcheck: 'false', 'aria-label': 'Player name' });
    const cards = DIFFICULTIES.map((d) => {
      const b = el('button', { type: 'button', class: 'diff-card' + (d.id === chosen ? ' on' : ''), style: { '--dc': d.color } },
        el('b', {}, d.name), el('span', { class: 'mult' }, '×' + d.mult + ' score'), el('small', {}, d.blurb));
      b.addEventListener('click', () => { chosen = d.id; app.audio.sfx('select'); cards.forEach((c) => c.classList.toggle('on', c === b)); });
      return b;
    });
    const start = async () => {
      const nm = name.value.trim().replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 16) || 'Player';
      if (app.store.run && !(await this.confirm('Start over?', 'Your current campaign will be lost.', 'Start new'))) return;
      app.game.newRun(chosen, nm);
      this.showMap();
    };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); start(); } });
    const node = this.screen('newrun',
      el('div', { class: 'panel wide' },
        el('h2', {}, 'New Campaign'),
        el('label', { class: 'field' }, el('span', {}, 'Name for the top 10'), name),
        el('h3', {}, 'Difficulty'),
        el('div', { class: 'diff-grid' }, cards),
        el('p', { class: 'note' }, `${LEVELS.length} levels · bosses on 10, 20 and 30 · the Eclipse King awaits on 40 · ${app.server.lives || 3} lives`),
        el('div', { class: 'row' }, this.btn('Back', () => this.showTitle()), this.btn('Begin', start, { class: 'primary', icon: '⚔' }))));
    this.setScreen(node, { onBack: () => this.showTitle() });
    setTimeout(() => (s.name ? cards.find((c) => c.classList.contains('on')) : name).focus(), 60);
  }

  // --- campaign map ------------------------------------------------------------------------

  statsBar(run) {
    const d = difficulty(run.difficulty);
    const hearts = el('span', { class: 'hearts', title: run.lives + ' lives' }, '♥'.repeat(Math.max(0, run.lives)));
    return el('div', { class: 'stats-bar' },
      el('div', { class: 'stat' }, el('small', {}, 'Commander'), el('b', {}, run.name || 'Player'), el('span', { class: 'rank' }, this.app.game.rank(run.xp))),
      el('div', { class: 'stat' }, el('small', {}, 'Difficulty'), el('b', { style: { color: d.color } }, d.name)),
      el('div', { class: 'stat' }, el('small', {}, 'Lives'), hearts),
      el('div', { class: 'stat' }, el('small', {}, 'Score'), el('b', {}, fmt(run.score))),
      el('div', { class: 'stat' }, el('small', {}, 'XP'), el('b', {}, fmt(run.xp))),
      el('div', { class: 'stat' }, el('small', {}, 'Strength'), el('b', {}, '+' + run.strength * 3 + '% dmg')),
      el('div', { class: 'stat' }, el('small', {}, 'Stamina'), el('b', {}, '+' + run.stamina * 3 + '% hp')),
      el('div', { class: 'stat' }, el('small', {}, 'Time'), el('b', {}, formatTime(run.seconds))));
  }

  showMap() {
    const app = this.app, run = app.store.run;
    if (!run) return this.showTitle();
    app.setMode('menu');
    const cur = LEVELS[run.level - 1];
    app.board.setChapter(cur.chapter, cur.seed);
    app.audio.playSong({ ...CHAPTERS[cur.chapter].music, seed: 77 + cur.chapter, menu: true, tempo: CHAPTERS[cur.chapter].music.tempo - 10 }, 0);
    const info = el('div', { class: 'level-info' });
    const showInfo = (lv) => {
      info.replaceChildren(
        el('small', {}, `Chapter ${lv.chapter + 1} · ${CHAPTERS[lv.chapter].name}`),
        el('h3', {}, `${lv.n}. ${lv.name}`),
        el('p', {}, lv.boss ? `Boss: ${lv.boss.name}, ${lv.boss.title}` : `Foe: ${lv.foe}`),
        lv.boss ? el('p', { class: 'power' }, lv.boss.boardPower) : null);
    };
    const chapters = CHAPTERS.map((ch, ci) => {
      const nodes = LEVELS.filter((l) => l.chapter === ci).map((lv) => {
        const done = lv.n < run.level, current = lv.n === run.level;
        const b = el('button', { type: 'button', class: `node${done ? ' done' : ''}${current ? ' current' : ''}${lv.boss ? ' boss' : ''}${lv.n === 40 ? ' mega' : ''}`,
          disabled: !done && !current ? true : null, 'aria-label': `Level ${lv.n}: ${lv.name}`, 'data-autofocus': current || null, style: { '--acc': ch.accent } },
        el('span', {}, lv.boss ? (lv.n === 40 ? '☀' : '♚') : done ? '✓' : String(lv.n)));
        b.addEventListener('focus', () => showInfo(lv));
        b.addEventListener('pointerenter', () => showInfo(lv));
        b.addEventListener('click', () => { if (current) this.beginLevel(lv.n); });
        return b;
      });
      return el('div', { class: 'chapter' + (ci === cur.chapter ? ' here' : ''), style: { '--acc': ch.accent } },
        el('div', { class: 'chapter-name' }, el('small', {}, 'Chapter ' + (ci + 1)), el('b', {}, ch.name)),
        el('div', { class: 'path' }, nodes));
    });
    showInfo(cur);
    const node = this.screen('map',
      el('div', { class: 'panel full' },
        this.statsBar(run),
        el('div', { class: 'chapters' }, chapters),
        el('div', { class: 'map-bottom' }, info,
          el('div', { class: 'row' },
            this.btn('Menu', () => this.showTitle(), { icon: '☰' }),
            this.btn('End Campaign', async () => {
              if (await this.confirm('End this campaign?', `Your score of ${fmt(run.score)} goes to the top 10.`, 'End campaign')) app.game.endRun(false);
            }, { icon: '⚑' }),
            this.btn(`Battle: Level ${run.level}`, () => this.beginLevel(run.level), { class: 'primary', icon: '⚔' })))));
    this.setScreen(node, { onBack: () => this.showTitle() });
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
          el('b', {}, lv.n), el('span', {}, lv.name), el('small', {}, locked ? '🔒 locked' : lv.boss ? 'BOSS' : CHAPTERS[lv.chapter].short));
        b.addEventListener('click', () => { app.store.set({ difficulty: diff }); this.beginLevel(lv.n, true); });
        return b;
      }));
      tabs.replaceChildren(...DIFFICULTIES.map((d) => {
        const b = el('button', { type: 'button', class: 'seg-btn' + (d.id === diff ? ' on' : '') }, d.name);
        b.addEventListener('click', () => { diff = d.id; app.audio.sfx('select'); render(); });
        return b;
      }));
    };
    render();
    const node = this.screen('practice',
      el('div', { class: 'panel full' },
        el('h2', {}, 'Practice'),
        el('p', { class: 'note' }, 'Replay any level you have reached. Practice does not change your campaign or the top 10.'),
        tabs, grid,
        el('div', { class: 'row' }, this.btn('Back', () => this.showTitle(), { autofocus: true }))));
    this.setScreen(node, { onBack: () => this.showTitle() });
  }

  // --- in-level overlays ---------------------------------------------------------------------

  levelIntro(lv, diff, practice) {
    return new Promise((resolve) => {
      const ch = CHAPTERS[lv.chapter];
      const done = () => { this.pop(); resolve(); };
      const boss = lv.boss;
      const node = this.screen('modal intro' + (boss ? ' boss' : ''),
        el('div', { class: 'intro-card', style: { '--acc': boss ? boss.color : ch.accent } },
          el('small', {}, `Chapter ${lv.chapter + 1} · ${ch.name}`),
          el('div', { class: 'lvnum' }, practice ? 'Practice · Level ' + lv.n : 'Level ' + lv.n),
          el('h2', {}, lv.name),
          boss ? el('div', { class: 'boss-art' }, el('img', { alt: '', src: iconURL(6, -1, this.app.store.settings.darkColor, boss.color, 192) })) : null,
          boss ? el('p', { class: 'boss-name' }, el('b', {}, boss.name), el('br'), boss.title) : el('p', {}, 'You face the ' + lv.foe + '.'),
          boss ? el('p', { class: 'power' }, boss.boardPower) : null,
          el('p', { class: 'note' }, `${diff.name} · The tide ${lv.tideBias > 0.02 ? 'favours the light' : lv.tideBias < -0.05 ? 'favours the darkness' : 'is balanced'}.`),
          this.btn(boss ? 'Face the boss' : 'Begin', done, { class: 'primary', autofocus: true, icon: '⚔' })));
      this.push(node, { onBack: done, onConfirm: done });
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
          el('small', {}, who + (side > 0 ? ' · You' : '')),
          el('b', {}, f.name),
          el('span', {}, `${PIECE_NAMES[Math.abs(pc)]} · ${Math.round(hp * 100)}% health`),
          el('span', { class: mod >= 0 ? 'up' : 'down' }, `${side > 0 ? '☀' : '☾'} tide ${mod >= 0 ? '+' : ''}${mod}%`),
          el('em', {}, f.blurb || ''));
      };
      const pl = attacker > 0 ? odds : 1 - odds;
      const node = this.screen('modal versus',
        el('div', { class: 'vs' }, card(attacker, hpA, 'Attacker'), el('div', { class: 'vs-mid' }, el('b', {}, 'VS'), s.showOdds ? el('small', {}, `Your odds ≈ ${Math.round(pl * 100)}%`) : null), card(defender, hpD, 'Defender')));
      let closed = false;
      const done = () => { if (closed) return; closed = true; this.pop(); resolve(); };
      this.push(node, { onConfirm: done, onBack: done });
      node.addEventListener('click', done);
      setTimeout(done, 1900 / (s.animSpeed || 1));
    });
  }

  pickPromotion(tint) {
    return new Promise((resolve) => {
      const done = (t) => { this.pop(); resolve(t); };
      const node = this.screen('modal promo',
        el('div', { class: 'panel' }, el('h2', {}, 'Promote your pawn'),
          el('div', { class: 'row promo-row' }, [5, 4, 3, 2].map((t, i) => {
            const b = el('button', { type: 'button', class: 'promo-btn', 'data-autofocus': i === 0 || null, 'aria-label': PIECE_NAMES[t] },
              el('img', { alt: '', src: iconURL(t, 1, tint, null, 128) }), el('span', {}, FIGHTERS[t].name));
            b.addEventListener('click', () => { this.app.audio.sfx('promote'); done(t); });
            return b;
          }))));
      this.push(node, { onBack: () => done(5) });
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
    const pauseBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Pause menu', title: 'Pause (Esc / P)' }, '❚❚');
    pauseBtn.addEventListener('click', () => app.pause());
    const muteBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Toggle sound', title: 'Sound' }, app.store.settings.muted ? '🔇' : '🔊');
    muteBtn.addEventListener('click', () => { app.store.set({ muted: !app.store.settings.muted }); muteBtn.textContent = app.store.settings.muted ? '🔇' : '🔊'; });
    const left = el('aside', { class: 'hud-panel left' }, lvTitle,
      el('div', { class: 'tide' }, el('div', { class: 'tide-bar' }, el('span', { class: 'sun' }, '☀'), el('div', { class: 'tide-track' }, tideFill), el('span', { class: 'moon' }, '☾')), tideLbl),
      turn, el('div', { class: 'cap-wrap' }, el('small', {}, 'Taken by you'), capW), el('div', { class: 'cap-wrap' }, el('small', {}, 'Lost'), capB));
    const right = el('aside', { class: 'hud-panel right' }, el('div', { class: 'hud-buttons' }, muteBtn, pauseBtn), stats, el('div', { class: 'log-wrap' }, el('small', {}, 'Moves'), log));
    const slot = el('div', { id: 'board-slot' });
    const hud = el('div', { class: 'board-hud' }, left, slot, right);
    app.hudLayer.append(hud);
    const s = app.store.settings;
    const pieceImgs = (list, side) => list.map((pc) => el('img', { alt: PIECE_NAMES[Math.abs(pc)], src: iconURL(Math.abs(pc), pc > 0 ? 1 : -1, pc > 0 ? s.lightColor : s.darkColor, null, 64) }));
    return {
      update: (d) => {
        lvTitle.replaceChildren(el('small', {}, (d.practice ? 'Practice · ' : '') + `Chapter ${d.level.chapter + 1} · ${CHAPTERS[d.level.chapter].short}`),
          el('b', {}, `${d.level.n}. ${d.level.name}`), el('span', { class: 'foe' }, d.level.boss ? '☠ ' + d.level.boss.name : d.level.foe));
        const pct = Math.round((d.tide + 1) * 50);
        tideFill.style.width = pct + '%';
        tideLbl.textContent = d.tide > 0.05 ? `Light rising (${pct}%)` : d.tide < -0.05 ? `Darkness rising (${100 - pct}%)` : 'Tide balanced';
        turn.className = 'hud-turn ' + (d.turn > 0 ? 'you' : 'foe') + (d.check ? ' check' : '');
        turn.textContent = d.check ? (d.turn > 0 ? 'Your king is in check!' : 'Check!') : d.turn > 0 ? 'Your move' : 'The enemy moves…';
        capW.replaceChildren(...pieceImgs(d.captured.w.slice(-15)));
        capB.replaceChildren(...pieceImgs(d.captured.b.slice(-15)));
        if (d.run) {
          stats.replaceChildren(
            el('div', {}, el('small', {}, 'Score'), el('b', {}, fmt(d.run.score))),
            el('div', {}, el('small', {}, 'Lives'), el('b', { class: 'hearts' }, '♥'.repeat(Math.max(0, d.run.lives)))),
            el('div', {}, el('small', {}, 'XP · ' + d.rank), el('b', {}, fmt(d.run.xp))),
            el('div', {}, el('small', {}, 'STR / STA'), el('b', {}, `${d.run.strength} / ${d.run.stamina}`)),
            el('div', {}, el('small', {}, 'Difficulty'), el('b', { style: { color: d.diff.color } }, d.diff.name)),
            el('div', {}, el('small', {}, 'Moves'), el('b', {}, String(d.moves))));
        } else {
          stats.replaceChildren(el('div', {}, el('small', {}, 'Practice'), el('b', { style: { color: d.diff.color } }, d.diff.name)), el('div', {}, el('small', {}, 'Moves'), el('b', {}, String(d.moves))));
        }
        log.replaceChildren(...d.log.slice(-10).map((m, i, a) => el('li', { class: (d.log.length - a.length + i) % 2 ? 'b' : 'w' }, m)));
        log.scrollTop = log.scrollHeight;
      },
      setThinking: (on) => { hud.classList.toggle('thinking', on); },
    };
  }

  // --- results --------------------------------------------------------------------------------

  levelResult(r) {
    return new Promise((resolve) => {
      const done = () => { this.pop(); resolve(); };
      const title = r.outcome === 'win' ? 'Victory' : r.outcome === 'lose' ? 'Defeat' : 'Draw';
      const body = [el('p', { class: 'reason' }, r.reason)];
      if (r.outcome === 'win' && r.score) {
        const rows = r.score.parts.map(([k, v]) => el('div', { class: 'tally-row' }, el('span', {}, k), el('b', { 'data-v': v }, '0')));
        body.push(el('div', { class: 'tally' }, rows,
          el('div', { class: 'tally-row sum' }, el('span', {}, `Level score (cap ${fmt(r.score.raw)}) × ${r.score.mult}`), el('b', { 'data-v': r.score.total }, '0'))));
        const g = r.gain;
        body.push(el('div', { class: 'levelup' },
          el('div', { class: 'lu' }, el('small', {}, 'XP'), el('b', {}, `${fmt(r.before.xp)} → ${fmt(r.run.xp)}`), el('em', {}, '+' + g.xp)),
          el('div', { class: 'lu' }, el('small', {}, 'Strength'), el('b', {}, `${r.before.strength} → ${r.run.strength}`), el('em', {}, '+' + g.strength)),
          el('div', { class: 'lu' }, el('small', {}, 'Stamina'), el('b', {}, `${r.before.stamina} → ${r.run.stamina}`), el('em', {}, '+' + g.stamina)),
          r.bossLife ? el('div', { class: 'lu' }, el('small', {}, 'Boss reward'), el('b', {}, '♥ +1 life'), el('em', {}, '')) : null));
        body.push(el('p', { class: 'total' }, 'Campaign score ', el('b', {}, fmt(r.run.score))));
      }
      if (r.outcome === 'lose' && r.run) {
        body.push(el('p', { class: 'lives' }, r.run.lives > 0 ? `${'♥'.repeat(r.run.lives)} ${r.run.lives} ${r.run.lives === 1 ? 'life' : 'lives'} left. Try again!` : 'No lives left.'));
      }
      if (r.outcome === 'draw') body.push(el('p', {}, 'No life lost. Fight this battle again.'));
      if (r.practice) body.push(el('p', { class: 'note' }, 'Practice battle'));
      const node = this.screen('modal result ' + r.outcome,
        el('div', { class: 'panel' }, el('h2', { class: 'big' }, title), el('small', {}, `Level ${r.level.n} · ${r.level.name}`), body,
          el('div', { class: 'row' }, this.btn('Continue', done, { class: 'primary', autofocus: true }))));
      this.push(node, { onBack: done });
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
      const rows = [];
      if (submit && submit.entries) rows.push(this.scoreTable(submit.entries, submit.rank));
      const node = this.screen('modal runover ' + (won ? 'won' : 'lost'),
        el('div', { class: 'panel wide' },
          el('h2', { class: 'big' }, won ? 'The Eclipse is broken!' : 'Game Over'),
          el('p', {}, won ? 'Light returns to the realm. You are a legend.' : `Your campaign ended on level ${run.level}.`),
          el('div', { class: 'final' },
            el('div', {}, el('small', {}, 'Final score'), el('b', {}, fmt(run.score))),
            el('div', {}, el('small', {}, 'Rank'), el('b', {}, rank)),
            el('div', {}, el('small', {}, 'Difficulty'), el('b', { style: { color: d.color } }, d.name)),
            el('div', {}, el('small', {}, 'Fights won'), el('b', {}, `${run.fightsWon} / ${run.fightsWon + run.fightsLost}`)),
            el('div', {}, el('small', {}, 'Time'), el('b', {}, formatTime(run.seconds)))),
          submit && submit.rank ? el('p', { class: 'newrecord' }, `🏆 You placed #${submit.rank} on the ${d.name} top 10!`) : submit && submit.error ? el('p', { class: 'note' }, 'Score not saved: ' + submit.error) : submit ? el('p', { class: 'note' }, 'Not quite enough for the top 10 this time.') : null,
          rows,
          el('div', { class: 'row' }, this.btn('Top 10', () => { this.pop(); resolve(); this.showScores(run.difficulty); }), this.btn('Main Menu', done, { class: 'primary', autofocus: true }))));
      this.setScreen(node, { onBack: done });
      if (won) this.app.audio.sfx('fanfare');
    });
  }

  scoreTable(entries, highlight = 0) {
    if (!entries.length) return el('p', { class: 'empty' }, 'No scores yet. Be the first!');
    return el('table', { class: 'scores' },
      el('thead', {}, el('tr', {}, el('th', {}, '#'), el('th', {}, 'Name'), el('th', {}, 'Score'), el('th', {}, 'Level'), el('th', { class: 'hide-s' }, 'Difficulty'), el('th', { class: 'hide-s' }, 'Date'))),
      el('tbody', {}, entries.map((e, i) => el('tr', { class: i + 1 === highlight ? 'me' : '' },
        el('td', {}, i < 3 ? ['🥇', '🥈', '🥉'][i] : String(i + 1)), el('td', {}, e.name), el('td', {}, fmt(e.score)),
        el('td', {}, e.won ? '👑 40' : String(e.level)), el('td', { class: 'hide-s' }, difficulty(e.difficulty).name),
        el('td', { class: 'hide-s' }, new Date(e.date).toLocaleDateString())))));
  }

  async showScores(initial = 'all') {
    const app = this.app;
    let cur = initial;
    const body = el('div', { class: 'scores-body' }, el('p', { class: 'empty' }, 'Loading…'));
    const tabs = el('div', { class: 'seg' });
    const load = async () => {
      tabs.replaceChildren(...[{ id: 'all', name: 'All' }, ...DIFFICULTIES].map((d) => {
        const b = el('button', { type: 'button', class: 'seg-btn' + (d.id === cur ? ' on' : '') }, d.name);
        b.addEventListener('click', () => { cur = d.id; app.audio.sfx('select'); load(); });
        return b;
      }));
      try {
        const r = await fetch('api/scores?difficulty=' + encodeURIComponent(cur), { cache: 'no-store' });
        const j = await r.json();
        body.replaceChildren(j.enabled === false ? el('p', { class: 'empty' }, 'The top 10 is disabled on this server.') : this.scoreTable(j.entries || []));
      } catch {
        body.replaceChildren(el('p', { class: 'empty' }, 'The top 10 is not available offline.'));
      }
    };
    const back = () => { if (app.mode === 'menu') this.showTitle(); else this.pop(); };
    const node = this.screen('scores',
      el('div', { class: 'panel wide' }, el('h2', {}, '🏆 Top 10'), tabs, body,
        el('div', { class: 'row' }, this.btn('Back', back, { autofocus: true }))));
    if (app.mode === 'menu') this.setScreen(node, { onBack: back }); else this.push(node, { onBack: back });
    load();
  }

  // --- pause ------------------------------------------------------------------------------------

  showPause() {
    const app = this.app, game = app.game;
    const resume = () => app.resume();
    const items = [
      this.btn('Resume', resume, { class: 'primary', autofocus: true, icon: '▶' }),
      this.btn('Settings', () => this.showSettings(true), { icon: '⚙' }),
      this.btn('How to Play', () => this.showHelp(true), { icon: '?' }),
    ];
    if (game.L && !game.L.over && app.mode === 'board') {
      items.push(this.btn(game.L.practice ? 'Leave practice' : 'Forfeit level', async () => {
        if (game.L.practice) { game.abandonLevel(); app.resume(); this.showPractice(); return; }
        if (await this.confirm('Forfeit this level?', 'You will lose a life.', 'Forfeit')) game.forfeit();
      }, { icon: '⚑' }));
    }
    items.push(this.btn('Save & quit to title', async () => {
      if (app.mode === 'arena' && !(await this.confirm('Leave the fight?', 'The level restarts next time you play it. No life is lost.', 'Quit'))) return;
      game.abandonLevel(); app.leaveArena(); app.resume(); this.showTitle();
    }, { icon: '⌂' }));
    if (app.canExit) items.push(this.btn(app.framed ? 'Exit to Arcade' : 'Exit', () => { game.abandonLevel(); app.exit(); }, { icon: '⏏' }));
    const node = this.screen('modal pause', el('div', { class: 'panel' }, el('h2', {}, 'Paused'), el('nav', { class: 'menu' }, items)));
    return this.push(node, { onBack: resume, pause: true });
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
    const slider = (key, label, min, max, step, fmtv = (v) => Math.round(v * 100) + '%') => {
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
        seg('difficulty', 'Default difficulty', DIFFICULTIES.map((d) => [d.id, d.name])),
        toggle('quickFights', 'Quick fights', 'Resolve captures instantly by the odds instead of an arena fight'),
        toggle('aimAssist', 'Aim assist', 'Attacks snap toward the enemy'),
        toggle('moveHints', 'Move hints', 'Show where the selected piece can go'),
        toggle('showOdds', 'Show fight odds', 'Estimated chance to win each capture'),
        seg('animSpeed', 'Animation speed', [[0.75, 'Slow'], [1, 'Normal'], [1.5, 'Fast'], [2.5, 'Turbo']]),
      ],
      Audio: () => [
        toggle('muted', 'Mute all'),
        slider('music', 'Music', 0, 1, 0.05),
        slider('sfx', 'Sound effects', 0, 1, 0.05),
      ],
      Video: () => [
        el('div', { class: 'setting' }, el('span', { class: 'set-lbl' }, 'Theme'),
          el('div', { class: 'themes' }, Object.entries(THEMES).map(([id, t]) => {
            const b = el('button', { type: 'button', class: 'theme-card' + (s().theme === id ? ' on' : ''), style: { '--a': t.ui.accent, '--b': t.board.light, '--c': t.board.dark, '--bg': t.ui.bg } }, el('i'), el('span', {}, t.name));
            b.addEventListener('click', () => { store.set({ theme: id }); b.parentNode.querySelectorAll('.theme-card').forEach((x) => x.classList.toggle('on', x === b)); app.audio.sfx('select'); });
            return b;
          }))),
        color('lightColor', 'Light army colour', ['#ffd27a', '#ffffff', '#7fe8ff', '#9dff8a', '#ff9ed1']),
        color('darkColor', 'Dark army colour', ['#a66bff', '#ff4b4b', '#3d7dff', '#00d1a0', '#ff8a00']),
        seg('particles', 'Particles', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]),
        seg('resolution', 'Render resolution', [['auto', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['max', 'Max (4K)']]),
        toggle('shake', 'Screen shake'),
        toggle('reducedMotion', 'Reduced motion', 'Fewer camera moves and slow-motion effects'),
        toggle('showFps', 'Show FPS'),
      ],
      Controls: () => {
        const rows = ACTIONS.map(([action, label]) => {
          const slot = (i) => {
            const b = el('button', { type: 'button', class: 'keycap' }, keyLabel(s().keys[action][i]));
            b.addEventListener('click', () => {
              b.textContent = 'Press a key…'; b.classList.add('wait');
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
          return el('div', { class: 'keyrow' }, el('span', {}, label), slot(0), slot(1));
        });
        return [
          el('div', { class: 'keys' }, rows),
          el('p', { class: 'note' }, 'Click a key slot, then press the new key. Right-click a slot to clear it. Mouse: click to select and move; in fights, aim with the mouse, left button attacks, right button uses the special.'),
          el('p', { class: 'note' }, 'Gamepad: stick or D-pad moves, A attacks / selects, B or X special, B back, Start pauses.'),
          this.btn('Reset keys to defaults', () => { store.resetKeys(); rerender(); }),
          seg('touchControls', 'Touch controls in fights', [['auto', 'Auto'], ['on', 'Always'], ['off', 'Off']]),
          toggle('leftHanded', 'Left-handed touch layout'),
        ];
      },
    };
    let current = this.settingsTab || 'Game';
    const body = el('div', { class: 'settings-body' });
    const tabs = el('div', { class: 'tabs', role: 'tablist' });
    const rerender = () => {
      tabs.replaceChildren(...Object.keys(panes).map((k) => {
        const b = el('button', { type: 'button', role: 'tab', class: 'tab' + (k === current ? ' on' : ''), 'aria-selected': String(k === current) }, k);
        b.addEventListener('click', () => { current = this.settingsTab = k; app.audio.sfx('select'); rerender(); tabs.querySelector('.on').focus(); });
        return b;
      }));
      body.replaceChildren(...panes[current]());
    };
    rerender();
    const node = this.screen((modal ? 'modal ' : '') + 'settings',
      el('div', { class: 'panel wide' }, el('h2', {}, 'Settings'), tabs, body,
        el('div', { class: 'row' },
          this.btn('Reset all', async () => { if (await this.confirm('Reset all settings?', 'Keys, colours, audio and video go back to their defaults.', 'Reset')) { store.resetAll(); rerender(); } }),
          this.btn('Done', close, { class: 'primary', autofocus: true }))));
    if (modal) this.push(node, { onBack: close }); else this.setScreen(node, { onBack: close });
  }

  // --- help ----------------------------------------------------------------------------------------------

  showHelp(modal = false) {
    const app = this.app, s = app.store.settings;
    const close = () => { if (modal) this.pop(); else this.showTitle(); };
    const k = (a) => s.keys[a].filter(Boolean).map(keyLabel).join(' / ');
    const fighters = Object.entries(FIGHTERS).map(([t, f]) => el('div', { class: 'fighter' },
      el('img', { alt: '', src: iconURL(Number(t), 1, s.lightColor, null, 96) }),
      el('div', {}, el('b', {}, `${f.name} (${PIECE_NAMES[t]})`), el('span', {}, `${f.hp} HP · ${f.weapon.kind} · special: ${f.special.label}`), el('small', {}, f.blurb))));
    const node = this.screen((modal ? 'modal ' : '') + 'help',
      el('div', { class: 'panel wide scroll' },
        el('h2', {}, 'How to Play'),
        el('h3', {}, 'Chess, with blood in it'),
        el('p', {}, 'You command the light army (white) and move by the normal rules of chess. But a capture is never certain: every capture is decided by a short real-time duel in the arena. Win and you take the square. Lose and your piece is destroyed while the defender stays, wounded.'),
        el('p', {}, 'Wounds stay with a piece after a fight (the bar under it). Checkmate the dark king, or slay him in a duel, to win the level. If a failed attack leaves your own king exposed, the enemy may strike at him directly.'),
        el('h3', {}, 'The tide of light'),
        el('p', {}, 'The squares are not fixed. A tide of light and darkness sweeps across the board every turn. A light fighter on a bright square gets up to +25% health and damage, a dark fighter on a dark square the same. Watch the tide meter and strike where the light is with you. Selecting a piece shows your estimated odds for each capture.'),
        el('h3', {}, 'Fighters'),
        el('div', { class: 'fighters' }, fighters),
        el('h3', {}, 'Controls'),
        el('ul', {},
          el('li', {}, `Board: click/tap a piece then a square, or move the cursor with ${k('up')}, ${k('down')}, ${k('left')}, ${k('right')} and select with ${k('fire')}.`),
          el('li', {}, `Arena: move with ${k('up')} ${k('left')} ${k('down')} ${k('right')} or the left stick, attack with ${k('fire')}, special ability with ${k('special')}. With a mouse, aim at the pointer.`),
          el('li', {}, `Pause with ${k('pause')}. ${app.framed ? 'Hold Esc to return to the arcade.' : 'F toggles full screen.'}`),
          el('li', {}, 'Touch screens get a virtual joystick and buttons in fights.')),
        el('h3', {}, 'Campaign'),
        el('p', {}, `40 levels in four chapters. Every 10th level is guarded by a boss with its own powers on the board and in the arena; the Eclipse King waits on level 40. Each victory raises your XP, Strength (+3% damage) and Stamina (+3% health, faster specials) and banks your level score. Bosses give double stats and an extra life. Lose a level and you lose a life; with no lives left your campaign ends and your score goes to the top 10.`),
        el('div', { class: 'row' }, this.btn('Got it', close, { class: 'primary', autofocus: true }))));
    if (modal) this.push(node, { onBack: close }); else this.setScreen(node, { onBack: close });
  }
}

export { BOSSES, PIECE_GLYPH };
