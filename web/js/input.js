// Input: rebindable keyboard actions, gamepads (standard mapping), and a
// virtual joystick/buttons for touch screens. Scenes read held actions and
// a movement axis; menus receive action events (with key repeat).

import { clamp } from './util.js';

const NAV = new Set(['up', 'down', 'left', 'right']);
// Standard gamepad: 0 A, 1 B, 2 X, 3 Y, 8 Select, 9 Start, 12-15 D-pad.
const PAD = { 0: ['fire', 'confirm'], 1: ['special', 'back'], 2: ['special'], 3: ['back'], 8: ['back'], 9: ['pause'], 12: ['up'], 13: ['down'], 14: ['left'], 15: ['right'] };

export class Input {
  constructor(store) {
    this.store = store;
    this.held = new Set();      // actions held by keyboard
    this.padHeld = new Set();   // actions held by gamepad
    this.virtual = { x: 0, y: 0, fire: false, special: false };
    this.stick = { x: 0, y: 0 };
    this.listeners = new Set();
    this.capture = null;
    this.lastDevice = 'keyboard';
    this.padPrev = {};
    this.repeat = {};
    this.buildMap();
    store.onChange((s, patch) => { if (patch.keys) this.buildMap(); });
    addEventListener('keydown', (e) => this.onKey(e, true));
    addEventListener('keyup', (e) => this.onKey(e, false));
    addEventListener('blur', () => { this.held.clear(); });
    addEventListener('pointerdown', (e) => { this.lastDevice = e.pointerType === 'touch' ? 'touch' : 'mouse'; }, { capture: true, passive: true });
  }

  buildMap() {
    this.map = new Map();
    for (const [action, codes] of Object.entries(this.store.settings.keys)) {
      for (const c of codes || []) {
        if (!c) continue;
        if (!this.map.has(c)) this.map.set(c, []);
        this.map.get(c).push(action);
      }
    }
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(action, repeat = false) { for (const fn of [...this.listeners]) fn(action, repeat); }

  // Next key press goes to cb(code) instead of the game (key rebinding).
  captureKey(cb) { this.capture = cb; }

  onKey(e, down) {
    const tag = (e.target && e.target.tagName) || '';
    if (this.capture && down) {
      e.preventDefault(); e.stopPropagation();
      const cb = this.capture; this.capture = null;
      cb(e.code);
      return;
    }
    if ((tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && e.code !== 'Escape' && e.code !== 'Enter') return;
    const actions = this.map.get(e.code);
    if (!actions) return;
    this.lastDevice = 'keyboard';
    // let Tab, browser shortcuts and modifiers through
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    for (const a of actions) {
      if (down) {
        if (!this.held.has(a) || e.repeat) this.emit(a, e.repeat);
        this.held.add(a);
      } else this.held.delete(a);
    }
  }

  down(action) {
    if (this.held.has(action) || this.padHeld.has(action)) return true;
    if (action === 'fire') return this.virtual.fire;
    if (action === 'special') return this.virtual.special;
    return false;
  }

  // Movement vector (length <= 1) from keys, gamepad stick/D-pad and touch.
  axis() {
    let x = 0, y = 0;
    if (this.down('left')) x -= 1;
    if (this.down('right')) x += 1;
    if (this.down('up')) y -= 1;
    if (this.down('down')) y += 1;
    x += this.stick.x + this.virtual.x;
    y += this.stick.y + this.virtual.y;
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    return { x, y };
  }

  // Called every frame.
  update(now) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const held = new Set();
    let sx = 0, sy = 0;
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      gp.buttons.forEach((b, i) => {
        if ((b.pressed || b.value > 0.5) && PAD[i]) PAD[i].forEach((a) => held.add(a));
      });
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      if (Math.hypot(ax, ay) > 0.28) { sx = ax; sy = ay; }
    }
    this.stick.x = clamp(sx, -1, 1); this.stick.y = clamp(sy, -1, 1);
    // stick as digital directions for menus/board cursor
    if (sx < -0.6) held.add('stickleft');
    if (sx > 0.6) held.add('stickright');
    if (sy < -0.6) held.add('stickup');
    if (sy > 0.6) held.add('stickdown');
    for (const a of held) {
      const base = a.replace('stick', '');
      if (!this.padPrev[a]) {
        this.lastDevice = 'gamepad';
        this.emit(base, false);
        this.repeat[a] = now + 380;
      } else if (NAV.has(base) && now >= (this.repeat[a] || 0)) {
        this.emit(base, true);
        this.repeat[a] = now + 110;
      }
    }
    this.padPrev = {};
    for (const a of held) this.padPrev[a] = true;
    this.padHeld = new Set([...held].filter((a) => !a.startsWith('stick')));
  }

  get touchActive() {
    const t = this.store.settings.touchControls;
    return t === 'on' || (t === 'auto' && this.lastDevice === 'touch');
  }
}
