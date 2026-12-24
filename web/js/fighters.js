// Arena fighters: one class per chess piece plus the four bosses, and the
// fight-odds model the chess AI and the "quick fight" option use.
//
// The light/dark tide: every square has a luminance 0..1. Light fighters
// grow stronger on bright squares, dark fighters on dark ones (health and
// damage scale between 0.75x and 1.25x).

import { clamp } from './util.js';
import { N_ } from './i18n.js';

// weapon kinds: blade (melee arc), lance (long melee thrust), orb (homing
// projectile), boulder (slow heavy projectile), bolt (fast projectile),
// scepter (medium projectile).
// special kinds: dash, charge, heal, quake, blink, aegis.
export const FIGHTERS = {
  1: { key: 'squire', name: N_('Squire'), hp: 62, speed: 320, radius: 26, power: 1.0,
    weapon: { kind: 'blade', dmg: 13, cd: 0.4, range: 92, arc: 1.7 },
    special: { kind: 'dash', cd: 2.0, label: N_('Dash') },
    blurb: N_('Quick blade. Dash through danger.') },
  2: { key: 'lancer', name: N_('Lancer'), hp: 92, speed: 345, radius: 30, power: 1.45,
    weapon: { kind: 'lance', dmg: 18, cd: 0.65, range: 135, arc: 0.7 },
    special: { kind: 'charge', cd: 3.2, label: N_('Charge'), dmg: 26 },
    blurb: N_('Long thrust. Charges through foes.') },
  3: { key: 'mystic', name: N_('Mystic'), hp: 78, speed: 280, radius: 27, power: 1.38,
    weapon: { kind: 'orb', dmg: 12, cd: 0.48, speed: 520, size: 11, homing: 2.2, life: 2.2 },
    special: { kind: 'heal', cd: 7.5, label: N_('Mend'), amount: 0.28 },
    blurb: N_('Seeking orbs. Mends its wounds.') },
  4: { key: 'golem', name: N_('Golem'), hp: 150, speed: 215, radius: 36, power: 2.1,
    weapon: { kind: 'boulder', dmg: 26, cd: 1.05, speed: 400, size: 20, life: 2.6 },
    special: { kind: 'quake', cd: 5.5, label: N_('Quake'), dmg: 22, radius: 230 },
    blurb: N_('Slow and mighty. Shakes the earth.') },
  5: { key: 'sorceress', name: N_('Sorceress'), hp: 120, speed: 315, radius: 28, power: 3.0,
    weapon: { kind: 'bolt', dmg: 12, cd: 0.26, speed: 840, size: 7, life: 1.4 },
    special: { kind: 'blink', cd: 3.8, label: N_('Blink'), dmg: 14, dist: 300 },
    blurb: N_('Rapid bolts. Blinks and bursts.') },
  6: { key: 'monarch', name: N_('Monarch'), hp: 140, speed: 265, radius: 31, power: 2.7,
    weapon: { kind: 'scepter', dmg: 16, cd: 0.5, speed: 620, size: 10, life: 1.8 },
    special: { kind: 'aegis', cd: 8, label: N_('Aegis'), time: 2.2 },
    blurb: N_('Royal bolts. Raises an unbreakable aegis.') },
};

// Bosses replace the dark king on levels 10, 20, 30 and 40. `patterns` are
// the extra attacks of arena.js; `phases` switch at the given health.
export const BOSSES = {
  10: { key: 'thorn', name: N_('The Thorn Warden'), title: N_('Keeper of the Pale Gardens'), hp: 300, speed: 230, radius: 46, power: 5.0,
    color: '#5dff9a', weapon: { kind: 'orb', dmg: 11, cd: 0.7, speed: 430, size: 12, homing: 1.4, life: 2.6 },
    special: { kind: 'quake', cd: 6, label: N_('Bramble'), dmg: 18, radius: 240 },
    phases: [{ at: 1, patterns: ['fan'] }, { at: 0.5, patterns: ['fan', 'ring'] }],
    boardPower: N_('Thorns: the Warden heals 10% each turn.') },
  20: { key: 'pyre', name: N_('Pyre Colossus'), title: N_('Heart of the Ember Bastion'), hp: 380, speed: 205, radius: 52, power: 5.8,
    color: '#ff7a2f', weapon: { kind: 'boulder', dmg: 22, cd: 0.9, speed: 430, size: 22, life: 2.6 },
    special: { kind: 'charge', cd: 4, label: N_('Stampede'), dmg: 30 },
    phases: [{ at: 1, patterns: ['pool', 'fan'] }, { at: 0.5, patterns: ['pool', 'ring', 'fan'] }],
    boardPower: N_('Inferno: the tide burns darker around the Colossus.') },
  30: { key: 'tide', name: N_('The Tide Matriarch'), title: N_('Sovereign of the Drowned Cathedral'), hp: 430, speed: 250, radius: 48, power: 6.6,
    color: '#38d6ff', weapon: { kind: 'bolt', dmg: 11, cd: 0.34, speed: 700, size: 9, life: 1.8 },
    special: { kind: 'blink', cd: 4.2, label: N_('Riptide'), dmg: 18, dist: 320 },
    phases: [{ at: 1, patterns: ['wave', 'pull'] }, { at: 0.55, patterns: ['wave', 'pull', 'ring'] }],
    boardPower: N_('Undertow: the tide turns twice as fast.') },
  40: { key: 'eclipse', name: N_('The Eclipse King'), title: N_('Devourer of Light'), hp: 560, speed: 270, radius: 54, power: 8.0, mega: true,
    color: '#c77dff', weapon: { kind: 'scepter', dmg: 15, cd: 0.42, speed: 650, size: 11, life: 2 },
    special: { kind: 'blink', cd: 3.6, label: N_('Umbra Step'), dmg: 20, dist: 340 },
    phases: [
      { at: 1, patterns: ['spiral'] },
      { at: 0.66, patterns: ['spiral', 'ring', 'homing'] },
      { at: 0.33, patterns: ['spiral', 'ring', 'homing', 'wave', 'pull'] },
    ],
    boardPower: N_('Eclipse: the board is drowned in darkness.') },
};

// Health/damage multiplier from the square's luminance.
export function sideMod(side, lum) {
  const l = side > 0 ? lum : 1 - lum;
  return 0.75 + 0.5 * clamp(l, 0, 1);
}

// Fight context shared by the AI and the game:
//   lum: Float32Array(64) square luminance
//   mods: { w: {hp, dmg}, b: {hp, dmg} } difficulty, XP and level scaling
//   boss: boss data when the dark king is a boss
export function fightPower(piece, sq, hp, ctx) {
  const side = piece > 0 ? 1 : -1, t = Math.abs(piece);
  let base = FIGHTERS[t].power;
  if (t === 6 && side < 0 && ctx.boss) base = ctx.boss.power;
  const m = side > 0 ? ctx.mods.w : ctx.mods.b;
  const sm = sideMod(side, ctx.lum ? ctx.lum[sq] : 0.5);
  return base * (0.2 + 0.8 * clamp(hp, 0, 1)) * Math.sqrt(m.hp * m.dmg) * sm;
}

// Probability that `att` (moving from `from`) wins against `def` on `to`.
// Defenders get a small home advantage.
export function winOdds(att, def, from, to, hpA, hpD, ctx) {
  const a = fightPower(att, to, hpA, ctx);
  const d = fightPower(def, to, hpD, ctx) * 1.04;
  // fights between unequal fighters are decisive (Lanchester-like)
  const a4 = (a * a) * (a * a), d4 = (d * d) * (d * d);
  return clamp(a4 / (a4 + d4), 0.02, 0.98);
}

export function fighterFor(piece, boss) {
  const t = Math.abs(piece);
  if (t === 6 && piece < 0 && boss) return boss;
  return FIGHTERS[t];
}
