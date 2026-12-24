// Campaign controller: runs, levels, turns, fights, the tide, scoring, XP
// and the top-10 submission.
//
// Scoring (banked only when a level is won, capped per level by
// levels.levelCap, multiplied by the difficulty): clear bonus, value of the
// captured pieces, fights won, flawless fights, a speed bonus for few moves
// and a boss bonus. internal/scores checks the same cap on the server.

import { Position, status, mFrom, mTo, mFlags, mPromo, F_CAP, F_EP, F_PROMO, K, P, PIECE_VALUE, moveToSAN } from './chess.js';
import { LEVELS, CHAPTERS, difficulty, levelFEN, boardLum, tideBalance, levelCap } from './levels.js';
import { winOdds } from './fighters.js';
import { Searcher } from './ai.js';
import { clamp } from './util.js';
import { N_, t } from './i18n.js';

const CAPTURE_POINTS = [0, 100, 300, 300, 500, 900, 0];

export class Game {
  constructor(app) {
    this.app = app;
    this.L = null;
    this.thinkId = 0;
    this.pending = new Map();
    try {
      this.worker = new Worker(new URL('./ai-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => { const p = this.pending.get(e.data.id); if (p) { this.pending.delete(e.data.id); p(e.data); } };
      this.worker.onerror = () => { this.worker = null; };
    } catch { this.worker = null; }
  }

  get cfg() { return this.app.server; }
  get run() { return this.app.store.run; }

  // --- runs -------------------------------------------------------------------

  newRun(diff, name) {
    const run = {
      v: 1, difficulty: diff, name, level: 1, lives: this.cfg.lives || 3, score: 0, xp: 0, strength: 0, stamina: 0,
      seconds: 0, fightsWon: 0, fightsLost: 0, captures: 0, levelsWon: 0, startedAt: Date.now(), log: [],
    };
    this.app.store.saveRun(run);
    this.app.store.set({ name, difficulty: diff });
    return run;
  }

  saveRun(run) { this.app.store.saveRun(run); }

  rank(xp) {
    // 'Knight ' with a space: the chess piece has another name in Swedish.
    const ranks = [N_('Recruit'), N_('Squire'), N_('Knight-Errant'), N_('Knight '), N_('Banneret'), N_('Captain'), N_('Champion'), N_('Warlord'), N_('Grandmaster'), N_('Legend')];
    return ranks[Math.min(ranks.length - 1, Math.floor(Math.sqrt(xp / 400)))];
  }

  // --- levels --------------------------------------------------------------------

  async startLevel(n, practice = false) {
    const app = this.app, def = LEVELS[n - 1];
    const run = this.run;
    const diffId = practice ? (app.store.settings.difficulty) : run.difficulty;
    const pos = Position.fromFEN(levelFEN(n));
    this.L = {
      n, def, practice, diff: difficulty(diffId), pos, ply: 0, period: this.cfg.tideTurns || 12,
      lum: new Float32Array(64), history: new Map(), playerMoves: 0, fightsWon: 0, fightsLost: 0, flawless: 0,
      captureValue: 0, captured: { w: [], b: [] }, over: false, seconds: 0, moveLog: [],
      stats: practice ? { strength: run ? run.strength : 0, stamina: run ? run.stamina : 0 } : { strength: run.strength, stamina: run.stamina },
    };
    this.computeLum();
    this.noteRepetition();
    const board = app.board;
    board.setChapter(def.chapter, def.seed);
    board.boss = def.boss;
    board.setPosition(pos, this.L.lum);
    board.snapLum();
    board.lastMove = null;
    board.odds = (m) => this.oddsFor(m);
    board.onMove = (ms) => this.onPlayerMove(ms);
    board.cam = { s: 1, x: 0, y: 0 };
    app.setMode('board');
    app.audio.playSong(def.music, 0);
    this.hud = app.ui.boardHud(this);
    this.updateHud();
    await app.ui.levelIntro(def, this.L.diff, practice);
    if (def.boss) app.audio.sfx('roar');
    this.playerTurn();
  }

  computeLum() {
    const L = this.L, d = L.def;
    boardLum(L.ply * d.tideSpeed, L.period, d.tideBias, d.seed, L.lum);
    if (d.boss && d.boss.key === 'pyre') {
      const k = L.pos.kings[1];
      if (k >= 0) for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
        const f = (k & 7) + df, r = (k >> 3) + dr;
        if (f >= 0 && f < 8 && r >= 0 && r < 8) L.lum[r * 8 + f] = Math.max(0.03, L.lum[r * 8 + f] - 0.28);
      }
    }
  }

  mods() {
    const L = this.L, d = L.diff.fight, st = L.stats;
    return {
      w: { hp: d.playerHp * (1 + 0.03 * st.stamina), dmg: d.playerDmg * (1 + 0.03 * st.strength) },
      b: { hp: d.enemyHp * L.def.enemyScale, dmg: d.enemyDmg * L.def.enemyScale },
    };
  }
  ctx() { return { lum: this.L.lum, mods: this.mods(), boss: this.L.def.boss }; }

  oddsFor(m) {
    const pos = this.L.pos, from = mFrom(m), to = mTo(m);
    const capSq = mFlags(m) & F_EP ? to - 8 * pos.turn : to;
    return winOdds(pos.b[from], pos.b[capSq], from, to, pos.hp[from], pos.hp[capSq], this.ctx());
  }

  noteRepetition() {
    const k = this.L.pos.key();
    this.L.history.set(k, (this.L.history.get(k) || 0) + 1);
  }

  tick(dt) {
    if (!this.L || this.L.over || this.app.paused) return;
    this.L.seconds += dt;
  }

  updateHud() {
    if (!this.hud) return;
    const L = this.L, run = this.run;
    this.hud.update({
      level: L.def, practice: L.practice, diff: L.diff,
      tide: tideBalance(L.lum), turn: L.pos.turn, moves: L.playerMoves,
      run: L.practice ? null : run, captured: L.captured,
      check: L.pos.inCheck(L.pos.turn), rank: run ? this.rank(run.xp) : '',
      log: L.moveLog,
    });
  }

  // The board HUD in a new language, below whatever else is on screen.
  relabelHud() {
    const over = [...this.app.hudLayer.querySelectorAll('.arena-hud')];
    this.hud = this.app.ui.boardHud(this);
    this.app.hudLayer.append(...over);
    this.updateHud();
  }

  // --- turns ----------------------------------------------------------------------

  playerTurn() {
    if (this.L.over) return;
    const moves = this.L.pos.legal();
    this.app.board.setInteractive(true, moves);
    this.hud && this.hud.setThinking(false);
    this.updateHud();
  }

  async onPlayerMove(ms) {
    const L = this.L;
    if (L.over || L.pos.turn !== 1 || this.busy) return;
    let m = ms[0];
    if (ms.length > 1 && mFlags(m) & F_PROMO) {
      this.app.board.setInteractive(false);
      const choice = await this.app.ui.pickPromotion(this.app.store.settings.lightColor);
      m = ms.find((x) => mPromo(x) === choice) || ms[0];
    }
    this.app.board.setInteractive(false);
    L.playerMoves++;
    await this.executeMove(m, true);
    if (await this.afterPly()) return;
    this.aiTurn();
  }

  async aiTurn() {
    const L = this.L;
    if (L.over) return;
    this.hud && this.hud.setThinking(true);
    const t0 = performance.now();
    const res = await this.think();
    if (L !== this.L || L.over) return;
    const wait = 420 / (this.app.store.settings.animSpeed || 1) - (performance.now() - t0);
    if (wait > 0) await sleep(wait);
    await this.waitUnpaused();
    this.hud && this.hud.setThinking(false);
    if (!res.move) { await this.afterPly(); return; }
    await this.executeMove(res.move, false);
    if (L.def.boss && L.def.boss.key === 'thorn') {
      const k = L.pos.kings[1];
      if (k >= 0 && L.pos.hp[k] < 1) { L.pos.hp[k] = Math.min(1, L.pos.hp[k] + 0.1); this.app.board.flash(k, '#5dff9a', 0.8); }
    }
    if (await this.afterPly()) return;
    this.playerTurn();
  }

  think() {
    const L = this.L, ai = L.diff.ai, d = L.def;
    const opts = {
      timeMs: Math.round(ai.time * (1 + d.n / 60)),
      maxDepth: Math.min(7, ai.depth + d.aiDepthBonus),
      noise: ai.noise * d.aiNoiseScale, noiseCp: ai.noiseCp,
      seed: (d.seed ^ (L.ply * 2654435761)) >>> 0,
    };
    const ctx = this.ctx();
    if (this.worker) {
      const id = ++this.thinkId;
      return new Promise((resolve) => {
        const timer = setTimeout(() => { this.pending.delete(id); resolve(this.thinkLocal(opts, ctx)); }, opts.timeMs + 6000);
        this.pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
        this.worker.postMessage({ type: 'think', id, fen: L.pos.toFEN(), hp: Array.from(L.pos.hp),
          ctx: { lum: Array.from(ctx.lum), mods: ctx.mods, boss: ctx.boss }, opts });
      });
    }
    return Promise.resolve(this.thinkLocal(opts, ctx));
  }
  thinkLocal(opts, ctx) {
    const p = Position.fromFEN(this.L.pos.toFEN());
    p.hp.set(this.L.pos.hp);
    return (this.local || (this.local = new Searcher())).think(p, ctx, { ...opts, timeMs: Math.min(opts.timeMs, 700) });
  }

  waitUnpaused() {
    return new Promise((resolve) => {
      const check = () => (this.app.paused ? setTimeout(check, 100) : resolve());
      check();
    });
  }

  async executeMove(m, byPlayer) {
    const app = this.app, board = app.board, L = this.L, pos = L.pos;
    const from = mFrom(m), to = mTo(m), fl = mFlags(m);
    const piece = pos.b[from];
    const san = moveToSAN(pos, m);
    this.busy = true;
    if (fl & F_CAP) {
      const capSq = fl & F_EP ? to - 8 * pos.turn : to;
      const defender = pos.b[capSq];
      await board.animateMove(m, piece, { hold: true, stopShort: 0.42 });
      const result = await this.fight(m, piece, defender, from, capSq, to);
      board.clearHolds();
      if (result.attackerWon) {
        pos.make(m);
        pos.hp[to] = result.winnerHp;
        (piece > 0 ? L.captured.w : L.captured.b).push(defender);
        board.shatter(capSq, defender);
        if (byPlayer) { L.captureValue += CAPTURE_POINTS[Math.abs(defender)]; }
        L.moveLog.push(san + (result.quick ? '' : ' ⚔'));
      } else {
        pos.hp[capSq] = result.winnerHp;
        pos.makeFailedCapture(m);
        (piece > 0 ? L.captured.b : L.captured.w).push(piece);
        board.shatter(from, piece);
        if (!byPlayer) L.captureValue += CAPTURE_POINTS[Math.abs(piece)];
        L.moveLog.push(san.replace('x', '✗') + ' ☠');
      }
      if (result.playerWon) { L.fightsWon++; if (result.flawless) L.flawless++; } else L.fightsLost++;
      board.lastMove = { from, to };
      if (fl & F_PROMO && result.attackerWon) app.audio.sfx('promote');
    } else {
      app.audio.sfx(byPlayer ? 'move' : 'enemyMove');
      await board.animateMove(m, piece);
      pos.make(m);
      board.lastMove = { from, to };
      board.landingDust(to, piece > 0 ? app.store.settings.lightColor : app.store.settings.darkColor);
      if (fl & F_PROMO) { app.audio.sfx('promote'); board.flash(to, '#ffffff', 0.8); }
      L.moveLog.push(san);
    }
    this.busy = false;
    if (L.moveLog.length > 200) L.moveLog.shift();
  }

  // The fight for a capture. Resolves with { attackerWon, winnerHp, playerWon, flawless, quick }.
  async fight(m, attacker, defender, from, capSq, to) {
    const app = this.app, board = app.board, L = this.L, pos = L.pos;
    const ctx = this.ctx();
    const p = winOdds(attacker, defender, from, to, pos.hp[from], pos.hp[capSq], ctx);
    const quick = app.store.settings.quickFights;
    app.audio.sfx('clash');
    board.flash(to, '#ffffff', 0.5);
    if (quick) {
      await sleep(250);
      const attackerWon = Math.random() < p;
      const winnerHp = clamp(0.25 + Math.random() * 0.6 * (attackerWon ? p : 1 - p) + 0.15, 0.1, 1);
      const playerWon = attackerWon === (attacker > 0);
      app.ui.toast(playerWon ? t('Fight won!') : t('Fight lost!'), playerWon ? 'good' : 'bad');
      app.audio.sfx(playerWon ? 'win' : 'hurt');
      return { attackerWon, winnerHp, playerWon, flawless: false, quick: true };
    }
    app.flash();
    await board.zoomTo(to, 5.5, 0.5 / (app.store.settings.animSpeed || 1));
    await app.ui.versus({ attacker, defender, hpA: pos.hp[from], hpD: pos.hp[capSq], lum: L.lum[to], odds: p, boss: L.def.boss, ctx });
    const d = L.diff, def = L.def;
    const skill = clamp(d.fight.skill + (def.fightSkill - 0.5) * 0.35, 0, 1);
    app.audio.setIntensity(def.boss && Math.abs(defender) === K || def.boss && Math.abs(attacker) === K && attacker < 0 ? 2 : 1);
    const result = await app.enterArena({
      attacker: { piece: attacker, hp: pos.hp[from] }, defender: { piece: defender, hp: pos.hp[capSq] },
      playerSide: 1, lum: L.lum[to], mods: ctx.mods, boss: def.boss, skill, chapter: def.chapter,
      seed: (def.seed + L.ply * 977 + to) >>> 0, timeLimit: this.cfg.fightTimeLimit || 60,
      obstacles: def.obstacles, playerCdMul: 1 / (1 + 0.015 * L.stats.stamina),
    });
    app.audio.setIntensity(0);
    board.cam = { s: 5.5, x: board.cam.x, y: board.cam.y };
    await board.zoomOut(0.45);
    return result;
  }

  // After every ply: advance the tide and check for the end of the level.
  async afterPly() {
    const L = this.L, pos = L.pos;
    const before = tideBalance(L.lum);
    L.ply++;
    this.computeLum();
    this.app.board.setPosition(pos, L.lum);
    const after = tideBalance(L.lum);
    if (Math.sign(before) !== Math.sign(after)) {
      this.app.audio.sfx('tide');
      this.app.ui.toast(after > 0 ? '☀ ' + t('The tide turns to light') : '☾ ' + t('The tide turns to darkness'), after > 0 ? 'light' : 'dark');
    }
    this.noteRepetition();
    this.updateHud();
    let outcome = null, reason = null; // reason() gives the text
    if (pos.kings[1] < 0) { outcome = 'win'; reason = () => (L.def.boss ? t('{name} has fallen!', { name: t(L.def.boss.name) }) : t('The dark king has fallen in battle!')); }
    else if (pos.kings[0] < 0) { outcome = 'lose'; reason = () => t('Your king has fallen in battle.'); }
    else {
      const st = status(pos);
      if (st === 'checkmate') { outcome = pos.turn < 0 ? 'win' : 'lose'; reason = () => t('Checkmate!'); }
      else if (st === 'stalemate') { outcome = 'draw'; reason = () => t('Stalemate.'); }
      else if (pos.half >= 100) { outcome = 'draw'; reason = () => t('Fifty moves without a fight or pawn move.'); }
      else if ((L.history.get(pos.key()) || 0) >= 3) { outcome = 'draw'; reason = () => t('Threefold repetition.'); }
      else if (pos.inCheck(pos.turn)) this.app.audio.sfx('check');
    }
    if (!outcome) return false;
    L.over = true;
    this.app.board.setInteractive(false);
    await sleep(700);
    if (outcome === 'win') await this.levelWon(reason);
    else if (outcome === 'lose') await this.levelLost(reason);
    else await this.levelDraw(reason);
    return true;
  }

  // --- level end ----------------------------------------------------------------------

  levelScore() {
    const L = this.L, n = L.n;
    const parts = [
      [N_('Level cleared'), 2000 + 1000 * n],
      [N_('Pieces captured'), L.captureValue],
      [N_('Fights won'), L.fightsWon * 150],
      [N_('Flawless fights'), L.flawless * 100],
      [N_('Swift victory'), Math.max(0, 2000 - 40 * L.playerMoves)],
    ];
    if (L.def.boss) parts.push([N_('Boss defeated'), 3000]);
    const raw = Math.min(levelCap(n), parts.reduce((s, p) => s + p[1], 0));
    const total = Math.floor(raw * L.diff.mult);
    return { parts, raw, mult: L.diff.mult, total };
  }

  async levelWon(reason) {
    const app = this.app, L = this.L;
    app.audio.sfx('fanfare');
    app.audio.playSong({ ...L.def.music, seed: L.def.music.seed + 1, menu: true, boss: false, tempo: 96 }, 0);
    if (L.practice) {
      await app.ui.levelResult({ outcome: 'win', reason, practice: true, level: L.def });
      app.ui.showPractice();
      return;
    }
    const run = this.run, sc = this.levelScore();
    const boss = !!L.def.boss;
    const gain = { xp: 100 + 25 * L.n + 20 * L.fightsWon + (boss ? 500 : 0), strength: boss ? 2 : 1, stamina: boss ? 2 : 1 };
    const before = { xp: run.xp, strength: run.strength, stamina: run.stamina, score: run.score };
    run.score += sc.total; run.xp += gain.xp; run.strength += gain.strength; run.stamina += gain.stamina;
    run.fightsWon += L.fightsWon; run.fightsLost += L.fightsLost; run.levelsWon++;
    run.seconds += L.seconds;
    if (boss && run.lives < (this.cfg.lives || 3) + 2) run.lives++;
    run.log.push({ level: L.n, score: sc.total, moves: L.playerMoves });
    const finished = L.n >= LEVELS.length;
    if (!finished) run.level = L.n + 1;
    this.saveRun(run);
    app.store.markReached(run.difficulty, Math.min(LEVELS.length, L.n + 1));
    await app.ui.levelResult({ outcome: 'win', reason, level: L.def, score: sc, gain, before, run, bossLife: boss });
    if (finished) await this.endRun(true);
    else app.ui.showMap();
  }

  async levelLost(reason) {
    const app = this.app, L = this.L;
    app.audio.sfx('lose');
    app.audio.playSong({ ...L.def.music, seed: L.def.music.seed + 2, mode: 'aeolian', tempo: 70, menu: true, boss: false }, 0);
    if (L.practice) {
      await app.ui.levelResult({ outcome: 'lose', reason, practice: true, level: L.def });
      app.ui.showPractice();
      return;
    }
    const run = this.run;
    run.lives--;
    run.seconds += L.seconds;
    run.fightsWon += L.fightsWon; run.fightsLost += L.fightsLost;
    this.saveRun(run);
    await app.ui.levelResult({ outcome: 'lose', reason, level: L.def, run });
    if (run.lives <= 0) await this.endRun(false);
    else app.ui.showMap();
  }

  async levelDraw(reason) {
    const app = this.app, L = this.L;
    app.audio.sfx('lose');
    if (!L.practice) { const run = this.run; run.seconds += L.seconds; this.saveRun(run); }
    await app.ui.levelResult({ outcome: 'draw', reason, level: L.def, practice: L.practice });
    if (L.practice) app.ui.showPractice(); else app.ui.showMap();
  }

  // Forfeit from the pause menu: counts as a lost level.
  async forfeit() {
    if (!this.L || this.L.over) return;
    this.L.over = true;
    this.app.resume();
    await this.levelLost(() => t('You forfeited the battle.'));
  }

  // Leave a level without penalty (the level restarts next time).
  abandonLevel() {
    if (this.L && !this.L.over && !this.L.practice) {
      const run = this.run;
      if (run) { run.seconds += this.L.seconds; this.saveRun(run); }
    }
    if (this.L) this.L.over = true;
    this.L = null;
  }

  async endRun(won) {
    const app = this.app, run = this.run;
    if (!run) return;
    if (!won) app.audio.sfx('gameover');
    app.audio.playSong({ root: 57, mode: won ? 'lydian' : 'aeolian', tempo: won ? 100 : 72, seed: won ? 4040 : 666, wave: 'triangle', lead: 'sine', menu: true }, 0);
    let submit = null;
    if (this.cfg.scores && run.score > 0) {
      submit = await this.submit(run, won).catch((e) => ({ error: e.message }));
    }
    app.store.clearRun();
    await app.ui.runOver({ won, run, submit, rank: this.rank(run.xp) });
  }

  async submit(run, won) {
    const body = {
      name: (run.name || 'Player').slice(0, 16), score: Math.floor(run.score), level: won ? LEVELS.length : run.level,
      difficulty: run.difficulty, won, xp: Math.floor(run.xp), seconds: Math.floor(run.seconds),
    };
    const r = await fetch('api/scores', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export { CHAPTERS, LEVELS, P, PIECE_VALUE };
