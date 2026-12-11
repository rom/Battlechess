// Campaign data: difficulties, the four chapters, the 40 levels with their
// bosses, and the light/dark tide.

import { clamp, hashString, TAU } from './util.js';
import { BOSSES } from './fighters.js';

// `mult` must match internal/scores (score multipliers).
export const DIFFICULTIES = [
  { id: 'super-easy', name: 'Super Easy', mult: 0.5, color: '#7dffb2',
    ai: { depth: 1, time: 120, noise: 0.9, noiseCp: 260 },
    fight: { skill: 0.05, enemyHp: 0.6, enemyDmg: 0.45, playerHp: 1.45, playerDmg: 1.4 },
    blurb: 'Relaxed. The dark army barely fights back.' },
  { id: 'easy', name: 'Easy', mult: 0.75, color: '#a6f05a',
    ai: { depth: 2, time: 250, noise: 0.6, noiseCp: 160 },
    fight: { skill: 0.25, enemyHp: 0.8, enemyDmg: 0.65, playerHp: 1.2, playerDmg: 1.2 },
    blurb: 'Gentle. Room for mistakes.' },
  { id: 'normal', name: 'Normal', mult: 1, color: '#ffd54a',
    ai: { depth: 3, time: 550, noise: 0.28, noiseCp: 90 },
    fight: { skill: 0.5, enemyHp: 1, enemyDmg: 0.85, playerHp: 1, playerDmg: 1 },
    blurb: 'The intended battle.' },
  { id: 'hard', name: 'Hard', mult: 1.5, color: '#ff9f43',
    ai: { depth: 4, time: 1000, noise: 0.1, noiseCp: 50 },
    fight: { skill: 0.7, enemyHp: 1.1, enemyDmg: 1, playerHp: 1, playerDmg: 1 },
    blurb: 'A sharp mind and a quick blade.' },
  { id: 'super-hard', name: 'Super Hard', mult: 2, color: '#ff5d5d',
    ai: { depth: 5, time: 1600, noise: 0.04, noiseCp: 25 },
    fight: { skill: 0.86, enemyHp: 1.25, enemyDmg: 1.15, playerHp: 0.95, playerDmg: 0.95 },
    blurb: 'Every capture is a duel to the death.' },
  { id: 'insane', name: 'Insane', mult: 3, color: '#ff3df0',
    ai: { depth: 6, time: 2600, noise: 0, noiseCp: 0 },
    fight: { skill: 1, enemyHp: 1.45, enemyDmg: 1.3, playerHp: 0.9, playerDmg: 0.9 },
    blurb: 'For legends only.' },
];
export const difficulty = (id) => DIFFICULTIES.find((d) => d.id === id) || DIFFICULTIES[2];

export const CHAPTERS = [
  { name: 'The Pale Gardens', short: 'Gardens', accent: '#7fffd4', accent2: '#c8ffef', sky: ['#04131c', '#0b3140', '#1b5a5c'],
    floorLight: '#dff6ee', floorDark: '#0f2a2c', mote: '#bfffe9', tideBias: 0.08,
    music: { root: 62, mode: 'lydian', tempo: 90, wave: 'triangle', lead: 'sine' } },
  { name: 'Ember Bastion', short: 'Bastion', accent: '#ff8a3d', accent2: '#ffd2a8', sky: ['#160606', '#3d0f08', '#7a2a0c'],
    floorLight: '#ffe2c4', floorDark: '#2a0d08', mote: '#ffb070', tideBias: 0,
    music: { root: 57, mode: 'dorian', tempo: 104, wave: 'sawtooth', lead: 'square' } },
  { name: 'The Drowned Cathedral', accent: '#3dc9ff', accent2: '#b6ecff', short: 'Cathedral', sky: ['#020a1c', '#062a4d', '#0b4f73'],
    floorLight: '#d8f1ff', floorDark: '#04182b', mote: '#8fe3ff', tideBias: -0.05,
    music: { root: 60, mode: 'aeolian', tempo: 112, wave: 'triangle', lead: 'triangle' } },
  { name: 'The Eclipse Throne', accent: '#c77dff', accent2: '#f3d9ff', short: 'Throne', sky: ['#07030f', '#1d0a33', '#3c1260'],
    floorLight: '#efe2ff', floorDark: '#120720', mote: '#d6a8ff', tideBias: -0.12,
    music: { root: 55, mode: 'phrygian', tempo: 124, wave: 'sawtooth', lead: 'sawtooth' } },
];

const NAMES = [
  'First Light', 'Mossy Steps', 'The Glass Orchard', 'Whispering Hedges', 'Lantern Walk',
  'Silver Fountains', 'Thorned Arbor', 'Moonlit Maze', "The Gardener's Gate", 'The Thorn Warden',
  'Cinder Road', 'Smoldering Wall', 'Forge of Echoes', 'Ashen Barracks', 'The Iron Choir',
  'Magma Moat', 'Burning Banners', 'Furnace Heart', 'The Red Stair', 'Pyre Colossus',
  'Sunken Nave', 'Tidal Pews', 'Coral Reliquary', 'Bells Beneath', 'The Drowned Choir',
  'Kelp Cloisters', 'Abyssal Font', 'Pressure Vault', "The Leviathan's Door", 'The Tide Matriarch',
  'Dimming Steps', 'Umbral Gallery', 'Hall of Mirrors', 'Starless Court', 'The Black Sun',
  'Shattered Crowns', 'Night Unending', 'The Last Vigil', 'Threshold of Dusk', 'The Eclipse King',
];

const FOES = [
  'Hedge Sentinels', 'Briar Knights', 'Glass Wardens', 'Moss Legion', 'Lantern Wraiths',
  'Ash Pikemen', 'Cinder Guard', 'Forge Hosts', 'Iron Choir', 'Magma Legion',
  'Drowned Acolytes', 'Coral Templars', 'Bell Ringers', 'Abyssal Choir', 'Pressure Knights',
  'Umbral Court', 'Mirror Shades', 'Starless Host', 'Black Sun Cult', 'Crownbreakers',
];

// Dark army per level: back rank (a8..h8) and pawn rank (a7..h7). Early
// levels are thinned out, later ones gain extra officers.
function enemySetup(level) {
  const full = { back: 'rnbqkbnr', pawns: 'pppppppp' };
  const tutorial = [
    null,
    { back: '....k.n.', pawns: '..pppp..' },
    { back: '..b.k.n.', pawns: '..pppp..' },
    { back: '.nb.k.n.', pawns: '.pppppp.' },
    { back: 'rnb.k.n.', pawns: '.pppppp.' },
    { back: 'rnb.kbn.', pawns: 'pppppppp' },
    { back: 'rnb.kbnr', pawns: 'pppppppp' },
  ];
  if (level <= 6) return tutorial[level];
  if (level === 10) return { back: 'rnbqkbnr', pawns: 'pppppppp' };
  if (level === 20) return { back: 'rnbqkbnr', pawns: 'ppnppnpp' };
  if (level === 30) return { back: 'rnbqkbnr', pawns: 'pbnppnbp' };
  if (level === 40) return { back: 'rnbqkbnr', pawns: 'pnbqqbnp' };
  if (level < 15) return full;
  if (level < 22) return { back: 'rnbqkbnr', pawns: level % 2 ? 'ppnppppp' : 'pppppnpp' };
  if (level < 28) return { back: 'rnbqkbnr', pawns: 'ppnppnpp' };
  if (level < 34) return { back: 'rnbqkbnr', pawns: level % 2 ? 'pbnppnpp' : 'ppnppnbp' };
  return { back: 'rnbqkbnr', pawns: level % 2 ? 'pbnqpnbp' : 'pbnpqnbp' };
}

export function levelFEN(level) {
  const s = enemySetup(level);
  const row = (str) => str.replace(/\.+/g, (m) => String(m.length));
  const k = s.back[4] === 'k';
  const rights = 'KQ' + (k && s.back[7] === 'r' ? 'k' : '') + (k && s.back[0] === 'r' ? 'q' : '');
  return `${row(s.back)}/${row(s.pawns)}/8/8/8/8/PPPPPPPP/RNBQKBNR w ${rights} - 0 1`;
}

export const LEVELS = NAMES.map((name, i) => {
  const n = i + 1, chapter = Math.floor(i / 10), boss = BOSSES[n] || null;
  const inChapter = (i % 10) / 9;
  return {
    n, name, chapter, boss,
    foe: boss ? boss.name : FOES[Math.floor(i / 2)],
    seed: hashString('battlechess-level-' + n),
    // AI and fight scaling grows through the campaign
    aiDepthBonus: Math.floor(n / 14),
    aiNoiseScale: clamp(1.15 - n * 0.022, 0.25, 1.15),
    fightSkill: clamp(0.15 + n * 0.02, 0, 1),
    enemyScale: 1 + n * 0.018 + (boss ? 0.1 : 0),
    obstacles: 2 + Math.min(5, Math.floor(n / 7)) + (boss ? 1 : 0),
    tideSpeed: n === 30 ? 2 : 1 + chapter * 0.1,
    tideBias: CHAPTERS[chapter].tideBias + (n === 40 ? -0.22 : n === 20 ? -0.08 : 0) - inChapter * 0.04,
    music: { ...CHAPTERS[chapter].music, seed: hashString('song' + n), boss: !!boss, mega: n === 40,
      tempo: CHAPTERS[chapter].music.tempo + (i % 10) * 2 + (boss ? 14 : 0) },
  };
});

// Luminance of a square at tide time t (in half-moves): a checker pattern
// overlaid with a wave that sweeps across the board, shifting the balance
// of power between the light and the dark side.
export function squareLum(sq, t, period, bias = 0, seed = 0) {
  const f = sq & 7, r = sq >> 3;
  const checker = (f + r) & 1 ? 1 : -1; // a1 is dark
  const phase = (t / (period * 2)) * TAU + (seed % 628) / 100;
  const wave = Math.sin(phase + f * 0.42 + r * 0.31);
  return clamp(0.5 + 0.2 * checker + 0.3 * wave + bias, 0.03, 0.97);
}

export function boardLum(t, period, bias, seed, out = new Float32Array(64)) {
  for (let i = 0; i < 64; i++) out[i] = squareLum(i, t, period, bias, seed);
  return out;
}

// Average tide in the light side's favour, -1..1.
export function tideBalance(lum) {
  let s = 0;
  for (let i = 0; i < 64; i++) s += lum[i];
  return (s / 64 - 0.5) * 2;
}

// Score cap per cleared level, before the difficulty multiplier. Must match
// internal/scores.MaxScoreFor.
export const levelCap = (n) => 6000 + 1500 * n;
