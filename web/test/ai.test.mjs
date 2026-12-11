import test from 'node:test';
import assert from 'node:assert/strict';
import { Position, START_FEN, mTo, mFrom, sqName, moveToSAN } from '../js/chess.js';
import { Searcher } from '../js/ai.js';
import { LEVELS, levelFEN, boardLum } from '../js/levels.js';

const ctx = (lum = new Float32Array(64).fill(0.5)) => ({ lum, mods: { w: { hp: 1, dmg: 1 }, b: { hp: 1, dmg: 1 } }, boss: null });

test('finds mate in one', () => {
  const p = Position.fromFEN('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1');
  const r = new Searcher().think(p, ctx(), { timeMs: 500, maxDepth: 3 });
  assert.equal(sqName(mTo(r.move)), 'a8');
});

test('takes a hanging knight with a rook', () => {
  const p = Position.fromFEN('4k3/8/8/3n4/8/8/3R4/4K3 w - - 0 1');
  const r = new Searcher().think(p, ctx(), { timeMs: 400, maxDepth: 3 });
  assert.equal(sqName(mTo(r.move)), 'd5');
});

test('every level position is legal and the AI answers quickly', () => {
  for (const lv of LEVELS) {
    const p = Position.fromFEN(levelFEN(lv.n));
    assert.equal(p.kings[0] >= 0 && p.kings[1] >= 0, true, 'kings level ' + lv.n);
    assert.ok(p.legal().length >= 16, 'moves level ' + lv.n);
    p.turn = -1; p.refresh();
    const t0 = Date.now();
    const r = new Searcher().think(p, ctx(boardLum(0, 12, lv.tideBias, lv.seed)), { timeMs: 150, maxDepth: 4 });
    assert.ok(r.move, 'move level ' + lv.n);
    assert.ok(Date.now() - t0 < 1500);
  }
});

test('self play does not crash', () => {
  const p = Position.fromFEN(START_FEN);
  const s = new Searcher();
  for (let i = 0; i < 40 && p.legal().length; i++) {
    const r = s.think(p, ctx(), { timeMs: 40, maxDepth: 3, noise: 0.2, seed: i + 1 });
    p.make(r.move);
  }
  assert.ok(p.full > 10);
});
