// Persistent client state in localStorage: settings, the current campaign
// run and long-term progress. Server defaults (/api/config) fill in what the
// player has not chosen.

import { N_, t } from './i18n.js';

const KEY_SETTINGS = 'battlechess.settings.v1';
const KEY_RUN = 'battlechess.run.v1';
const KEY_PROGRESS = 'battlechess.progress.v1';

export const ACTIONS = [
  ['up', N_('Up / board cursor')], ['down', N_('Down')], ['left', N_('Left')], ['right', N_('Right')],
  ['fire', N_('Attack / select')], ['special', N_('Special ability')], ['confirm', N_('Confirm')],
  ['back', N_('Back / cancel')], ['pause', N_('Pause menu')],
];

export const DEFAULT_KEYS = {
  up: ['ArrowUp', 'KeyW'], down: ['ArrowDown', 'KeyS'], left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD'],
  fire: ['Space', 'KeyJ'], special: ['ShiftLeft', 'KeyK'], confirm: ['Enter', 'NumpadEnter'],
  back: ['Backspace', 'KeyX'], pause: ['Escape', 'KeyP'],
};

export const THEMES = {
  aurora: { name: N_('Aurora'), ui: { bg: '#060b16', panel: 'rgba(14,22,40,0.78)', line: 'rgba(140,220,255,0.22)', text: '#eaf4ff', dim: '#8ea6c4', accent: '#64f0d8', accent2: '#ffd36b' },
    board: { light: '#e9f3f2', dark: '#16303b', frame: '#0c1a26', glow: '#64f0d8' }, chapterTint: 0.45 },
  royal: { name: N_('Royal'), ui: { bg: '#0d0714', panel: 'rgba(30,16,44,0.8)', line: 'rgba(255,210,120,0.25)', text: '#fff6e6', dim: '#c5a98b', accent: '#ffcf5a', accent2: '#d38bff' },
    board: { light: '#f6e7c8', dark: '#3a1d47', frame: '#1c0d24', glow: '#ffcf5a' }, chapterTint: 0.3 },
  neon: { name: N_('Neon'), ui: { bg: '#030308', panel: 'rgba(10,10,24,0.82)', line: 'rgba(255,60,240,0.3)', text: '#f4f0ff', dim: '#9a8fc0', accent: '#ff3df0', accent2: '#2bf5ff' },
    board: { light: '#c9f9ff', dark: '#120822', frame: '#05030c', glow: '#ff3df0' }, chapterTint: 0.25 },
  ember: { name: N_('Ember'), ui: { bg: '#0e0605', panel: 'rgba(36,14,10,0.8)', line: 'rgba(255,140,80,0.28)', text: '#fff0e6', dim: '#c79a86', accent: '#ff8a3d', accent2: '#ffd36b' },
    board: { light: '#ffe6cf', dark: '#33120c', frame: '#1a0806', glow: '#ff8a3d' }, chapterTint: 0.3 },
  classic: { name: N_('Classic Wood'), ui: { bg: '#120c07', panel: 'rgba(40,26,14,0.85)', line: 'rgba(230,190,130,0.28)', text: '#fff5e8', dim: '#c9b293', accent: '#e8b86a', accent2: '#9be07a' },
    board: { light: '#f0d9b5', dark: '#8a5a33', frame: '#3b2414', glow: '#ffd28a' }, chapterTint: 0.1 },
  contrast: { name: N_('High Contrast'), ui: { bg: '#000000', panel: 'rgba(0,0,0,0.92)', line: 'rgba(255,255,255,0.7)', text: '#ffffff', dim: '#e0e0e0', accent: '#ffff00', accent2: '#00ffff' },
    board: { light: '#ffffff', dark: '#202020', frame: '#000000', glow: '#ffff00' }, chapterTint: 0 },
};

function defaults(server) {
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return {
    name: '',
    difficulty: server.defaultDifficulty || 'normal',
    theme: server.theme || 'aurora',
    lightColor: '#ffd27a',
    darkColor: '#a66bff',
    music: server.musicVolume ?? 0.6,
    sfx: server.sfxVolume ?? 0.8,
    muted: false,
    quickFights: false,
    aimAssist: true,
    moveHints: true,
    showOdds: true,
    animSpeed: 1,
    particles: 'high',
    shake: !reduce,
    reducedMotion: reduce,
    showFps: false,
    resolution: 'auto',
    touchControls: coarse ? 'on' : 'auto',
    leftHanded: false,
    lang: '', // en | sv | '' = as the browser
    keys: structuredClone(DEFAULT_KEYS),
  };
}

function read(key) {
  try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : null; } catch { return null; }
}
function write(key, v) {
  try { if (v == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ }
}

export class Store {
  constructor(server) {
    this.server = server;
    const d = defaults(server);
    const saved = read(KEY_SETTINGS) || {};
    this.settings = { ...d, ...saved, keys: { ...d.keys, ...(saved.keys || {}) } };
    if (!THEMES[this.settings.theme]) this.settings.theme = d.theme in THEMES ? d.theme : 'aurora';
    this.progress = { best: {}, ...(read(KEY_PROGRESS) || {}) };
    this.listeners = new Set();
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  set(patch) {
    Object.assign(this.settings, patch);
    write(KEY_SETTINGS, this.settings);
    for (const fn of this.listeners) fn(this.settings, patch);
  }
  resetKeys() { this.set({ keys: structuredClone(DEFAULT_KEYS) }); }
  resetAll() {
    const { name, lang } = this.settings;
    this.settings = { ...defaults(this.server), name, lang };
    write(KEY_SETTINGS, this.settings);
    for (const fn of this.listeners) fn(this.settings, this.settings);
  }

  get run() { return read(KEY_RUN); }
  saveRun(run) { write(KEY_RUN, run); }
  clearRun() { write(KEY_RUN, null); }

  // Highest level reached per difficulty (unlocks practice).
  reached(diff) { return this.progress.best[diff] || 1; }
  markReached(diff, level) {
    if ((this.progress.best[diff] || 1) < level) {
      this.progress.best[diff] = level;
      write(KEY_PROGRESS, this.progress);
    }
  }
}

export function keyLabel(code) {
  if (!code) return '—';
  const m = /^Key([A-Z])$/.exec(code) || /^Digit(\d)$/.exec(code);
  if (m) return m[1];
  const names = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: t('Space'), Enter: 'Enter', NumpadEnter: 'Num Enter',
    Escape: 'Esc', Backspace: 'Backspace', ShiftLeft: t('L-Shift'), ShiftRight: t('R-Shift'), ControlLeft: t('L-Ctrl'), ControlRight: t('R-Ctrl'),
    AltLeft: t('L-Alt'), AltRight: t('R-Alt'), Tab: 'Tab' };
  return names[code] || code.replace(/^Numpad/, 'Num ');
}
