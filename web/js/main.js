// Battlechess client entry point: loads the server configuration, wires
// input, audio, UI and scenes together and runs the render loop with
// adaptive resolution (phones to 4K TVs).

import { Store, THEMES } from './store.js';
import { Input } from './input.js';
import { AudioEngine } from './audio.js';
import { UI } from './ui.js';
import { BoardScene } from './board.js';
import { ArenaScene } from './arena.js';
import { Game } from './game.js';
import { Position } from './chess.js';
import { LEVELS, levelFEN, boardLum } from './levels.js';
import { clamp } from './util.js';
import { pickLang, setLang } from './i18n.js';
import { mountFlags, showFlags } from './flags.js';

const DEFAULT_SERVER = { defaultDifficulty: 'normal', lives: 3, theme: 'aurora', musicVolume: 0.6, sfxVolume: 0.8, tideTurns: 12, fightTimeLimit: 60, unlockAll: false, exitUrl: '', scores: true, version: 'dev' };

async function loadServerConfig() {
  try {
    const r = await fetch('api/config', { cache: 'no-store' });
    if (r.ok) return { ...DEFAULT_SERVER, ...(await r.json()) };
  } catch { /* offline / static hosting */ }
  return { ...DEFAULT_SERVER, scores: false };
}

class App {
  constructor(server) {
    this.server = server;
    this.canvas = document.getElementById('stage');
    this.g = this.canvas.getContext('2d', { alpha: false });
    this.hudLayer = document.getElementById('hud');
    this.framed = window.parent !== window;
    this.canExit = this.framed || !!server.exitUrl;
    this.store = new Store(server);
    setLang(pickLang(this.store.settings.lang)); // before the first screen
    mountFlags((lang) => this.store.set({ lang }));
    this.input = new Input(this.store);
    this.audio = new AudioEngine();
    this.mode = 'menu';
    this.paused = false;
    this.renderScale = 1;
    this.frameTimes = [];
    // Our action handler must run before the UI's (see onAction).
    this.input.on((a, rep) => this.onAction(a, rep));
    this.ui = new UI(this);
    this.board = new BoardScene(this);
    this.game = new Game(this);
    this.arena = null;
    this.menuPos = Position.fromFEN(levelFEN(6));
    this.board.setPosition(this.menuPos);
    this.fps = document.getElementById('fps');

    this.applySettings();
    this.store.onChange(() => this.applySettings());
    addEventListener('resize', () => this.resize());
    if (window.visualViewport) visualViewport.addEventListener('resize', () => this.resize());
    this.resize();
    this.bindPointer();
    const unlock = () => this.audio.unlock();
    addEventListener('pointerdown', unlock, { capture: true });
    addEventListener('keydown', unlock, { capture: true });
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyF' && !this.input.capture && !/INPUT|TEXTAREA/.test(e.target.tagName) && !this.framed) this.toggleFullscreen();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && (this.mode === 'board' || this.mode === 'arena') && !this.paused) this.pause();
      if (this.audio.ctx) document.hidden ? this.audio.ctx.suspend() : this.audio.ctx.resume();
    });
    addEventListener('contextmenu', (e) => { if (e.target === this.canvas) e.preventDefault(); });
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
    if (this.framed) this.canvas.focus();
  }

  applySettings() {
    const s = this.store.settings, th = THEMES[s.theme] || THEMES.aurora, root = document.documentElement.style;
    for (const [k, v] of Object.entries(th.ui)) root.setProperty('--' + k, v);
    root.setProperty('--light', s.lightColor);
    root.setProperty('--dark', s.darkColor);
    document.documentElement.dataset.theme = s.theme;
    document.documentElement.classList.toggle('reduced-motion', !!s.reducedMotion);
    this.audio.setVolumes(s.music, s.sfx, s.muted);
    if (this.fps) this.fps.hidden = !s.showFps;
    this.targetScale = this.wantedScale();
    if (s.resolution !== 'auto') this.renderScale = this.targetScale;
  }

  wantedScale() {
    const dpr = window.devicePixelRatio || 1;
    switch (this.store.settings.resolution) {
      case 'low': return 0.75;
      case 'medium': return 1;
      case 'high': return Math.min(dpr, 2);
      case 'max': return Math.min(dpr, 3);
      default: {
        // keep 4K screens at a sane pixel count
        const px = innerWidth * innerHeight * dpr * dpr;
        return clamp(Math.min(dpr, 2, Math.sqrt(8.5e6 / px) * dpr), 0.6, 3);
      }
    }
  }

  resize() {
    this.W = innerWidth; this.H = innerHeight;
    this.targetScale = this.wantedScale();
    if (this.store.settings.resolution !== 'auto' || !this.renderScale) this.renderScale = this.targetScale;
    this.renderScale = Math.min(this.renderScale, this.targetScale);
    this.applyCanvasSize();
    if (this.arena) this.arena.resize(this.W, this.H);
  }
  applyCanvasSize() {
    const w = Math.round(this.W * this.renderScale), h = Math.round(this.H * this.renderScale);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  bindPointer() {
    const c = this.canvas;
    const scene = () => (this.ui.modalOpen ? null : this.mode === 'arena' ? this.arena : this.mode === 'board' ? this.board : null);
    c.addEventListener('pointerdown', (e) => { const s = scene(); if (s && s.pointerDown) s.pointerDown(e.clientX, e.clientY, e); });
    c.addEventListener('pointermove', (e) => { const s = scene(); if (s && s.pointerMove) s.pointerMove(e.clientX, e.clientY, e); });
    addEventListener('pointerup', (e) => { const s = scene(); if (s && s.pointerUp) s.pointerUp(e.clientX, e.clientY, e); });
  }

  onAction(a) {
    if (this.ui.modalOpen) return;
    if (a === 'pause' && (this.mode === 'board' || this.mode === 'arena')) { this.pause(); return; }
    if (this.mode === 'board') this.board.action(a);
    else if (this.mode === 'arena' && this.arena) this.arena.action(a);
  }

  setMode(mode) {
    this.mode = mode;
    document.body.dataset.mode = mode;
    if (mode === 'menu') {
      this.hudLayer.replaceChildren();
      this.board.setInteractive(false);
      this.board.setPosition(this.menuPos);
      this.board.boss = null;
      this.board.lastMove = null;
      this.board.cam = { s: 1, x: 0, y: 0 };
    }
  }

  updateInteractive() {
    document.body.classList.toggle('modal', this.ui.modalOpen);
    // The flags show on every screen, but not while a battle is running.
    showFlags(this.ui.modalOpen && !this.ui.top.play);
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.input.held.clear();
    this.ui.showPause();
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    // close the pause menu and anything opened from it
    while (this.ui.top && this.ui.stack.some((s) => s.pause)) this.ui.pop();
  }

  enterArena(opts) {
    this.mode = 'arena';
    document.body.dataset.mode = 'arena';
    this.arena = new ArenaScene(this, opts);
    const p = this.arena.run();
    return p.then((r) => {
      this.leaveArena();
      this.mode = 'board';
      document.body.dataset.mode = 'board';
      return r;
    });
  }
  leaveArena() {
    if (!this.arena) return;
    this.arena.destroy();
    this.arena = null;
  }

  flash() {
    const f = document.getElementById('flash');
    f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
  }

  exit() {
    this.audio.stopMusic(0.2);
    if (this.framed) {
      // The message carries nothing secret; target the parent's origin when
      // the browser tells us (ancestorOrigins, or the referrer).
      let origin = '*';
      try {
        const anc = location.ancestorOrigins;
        if (anc && anc.length && anc[0] !== 'null') origin = anc[0];
        else if (document.referrer) origin = new URL(document.referrer).origin;
      } catch { /* keep * */ }
      // the arcade launcher accepts this from the game's frame (see docs/ARCADE.md)
      window.parent.postMessage({ source: 'arcade-bridge', type: 'exit', game: 'battlechess', reason: 'menu' }, origin);
      return;
    }
    if (this.server.exitUrl) { location.href = this.server.exitUrl; return; }
    this.ui.showTitle();
  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  frame(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.input.update(now);
    this.game.tick(dt);
    // adaptive resolution
    this.frameTimes.push(dt);
    if (this.frameTimes.length >= 45) {
      const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
      this.frameTimes.length = 0;
      if (this.fps) this.fps.textContent = Math.round(1 / avg) + ' fps · ' + this.renderScale.toFixed(2) + 'x';
      if (this.store.settings.resolution === 'auto') {
        if (avg > 1 / 45 && this.renderScale > 0.6) { this.renderScale = Math.max(0.6, this.renderScale - 0.15); this.applyCanvasSize(); }
        else if (avg < 1 / 58 && this.renderScale < this.targetScale) { this.renderScale = Math.min(this.targetScale, this.renderScale + 0.1); this.applyCanvasSize(); }
      }
    }
    const g = this.g;
    g.setTransform(this.renderScale, 0, 0, this.renderScale, 0, 0);
    g.imageSmoothingEnabled = true;
    if (this.mode === 'arena' && this.arena) {
      this.arena.update(dt);
      this.arena.draw(g, this.W, this.H);
    } else {
      if (this.mode === 'menu') {
        const lv = LEVELS[(this.board.chapter || 0) * 10];
        boardLum(now / 1000 * 1.2, 12, lv.tideBias, lv.seed, this.board.lum);
      }
      if (!this.paused) this.board.update(dt);
      this.board.draw(g, this.W, this.H);
    }
    requestAnimationFrame((t) => this.frame(t));
  }
}

loadServerConfig().then((server) => {
  const app = new App(server);
  window.battlechess = app; // handy for debugging from the console
  document.body.classList.add('ready');
  app.ui.showTitle();
});
