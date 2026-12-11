// The dark army's mind: iterative deepening alpha-beta (negamax) with a
// transposition table, quiescence search, killer/history move ordering and
// an evaluation that knows Battlechess: captures are fights that can fail,
// fighters carry wounds, and the tide favours one side on each square.
//
// A capture is searched as if it succeeds; its score is corrected by the
// expected loss when the fight is lost: with win probability p, attacker
// value A and defender value D, the mover gives up about (1 - p) * (A + D).

import { P, N, B, R, Q, K, F_CAP, F_PROMO, mFrom, mTo, mFlags, mPromo } from './chess.js';
import { winOdds, sideMod } from './fighters.js';

const VAL = [0, 100, 320, 330, 500, 900, 0];
const MATE = 30000, INF = 1e9;

const T = (rows) => rows; // tables are written a8..h8, a7.., a1..h1
const PST = [null,
  T([0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0]),
  T([-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50]),
  T([-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20]),
  T([0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0]),
  T([-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20]),
  T([-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20]),
];
const KING_END = [-50, -40, -30, -20, -20, -30, -40, -50, -30, -20, -10, 0, 0, -10, -20, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -30, 0, 0, 0, 0, -30, -30, -50, -30, -30, -30, -30, -30, -30, -50];

// Index into the a8-first tables for a piece of `side` on sq.
const pstIdx = (sq, side) => (side > 0 ? (7 - (sq >> 3)) * 8 + (sq & 7) : (sq >> 3) * 8 + (sq & 7));

const TT_BITS = 18, TT_SIZE = 1 << TT_BITS, TT_MASK = TT_SIZE - 1;
const EXACT = 1, LOWER = 2, UPPER = 3;

export class Searcher {
  constructor() {
    this.ttKey = new Int32Array(TT_SIZE);
    this.ttMove = new Int32Array(TT_SIZE);
    this.ttScore = new Int32Array(TT_SIZE);
    this.ttDepth = new Int8Array(TT_SIZE);
    this.ttFlag = new Uint8Array(TT_SIZE);
    this.history = new Int32Array(64 * 64);
    this.killers = [];
  }

  // ctx: { lum, mods, boss } (see fighters.js). opts: { timeMs, maxDepth, noise, noiseCp, seed }
  think(pos, ctx, opts) {
    this.pos = pos; this.ctx = ctx;
    this.deadline = Date.now() + (opts.timeMs || 500);
    this.nodes = 0; this.stopped = false;
    this.history.fill(0);
    this.killers = Array.from({ length: 64 }, () => [0, 0]);
    this.ttFlag.fill(0);
    const root = pos.legal();
    if (!root.length) return { move: 0, score: 0, depth: 0, nodes: 0 };
    if (root.length === 1) return { move: root[0], score: 0, depth: 0, nodes: 0 };

    let best = root[0], bestScore = -INF, depthDone = 0;
    const maxDepth = Math.max(1, opts.maxDepth || 3);
    for (let d = 1; d <= maxDepth; d++) {
      const r = this.root(root, d);
      if (this.stopped && d > 1) break;
      best = r.move; bestScore = r.score; depthDone = d;
      // keep the best move first for the next iteration
      root.splice(root.indexOf(best), 1); root.unshift(best);
      if (Math.abs(bestScore) > MATE - 100) break;
      if (Date.now() > this.deadline) break;
    }

    // Weaker levels: sometimes play a plausible but imperfect move.
    let rand = mulberry(opts.seed || 1);
    if (opts.noise > 0 && rand() < opts.noise) {
      const scored = root.map((m) => {
        pos.make(m);
        const s = -this.quiesce(-INF, INF, 1, 0) + this.captureAdj(m, true);
        pos.unmake();
        return { m, s: s + gauss(rand) * (opts.noiseCp || 100) };
      });
      scored.sort((a, b) => b.s - a.s);
      return { move: scored[0].m, score: bestScore, depth: depthDone, nodes: this.nodes, noisy: true };
    }
    return { move: best, score: bestScore, depth: depthDone, nodes: this.nodes };
  }

  root(moves, depth) {
    let alpha = -INF, best = moves[0];
    for (const m of moves) {
      const adj = this.captureAdj(m);
      const kingHit = this.kingTarget(m);
      this.pos.make(m);
      let s;
      if (kingHit) s = this.kingScore(m, 1);
      else s = -this.negamax(depth - 1, -INF, -(alpha + adj), 1) - adj;
      this.pos.unmake();
      if (this.stopped) break;
      if (s > alpha) { alpha = s; best = m; }
    }
    return { move: best, score: alpha };
  }

  kingTarget(m) { return mFlags(m) & F_CAP && Math.abs(this.pos.b[mTo(m)]) === K; }

  // Called after make(): the mover just "captured" the enemy king.
  kingScore(m, ply) {
    const st = this.pos.stack[this.pos.stack.length - 1];
    const p = winOdds(this.pos.b[mTo(m)], st.cap, mFrom(m), mTo(m), st.hpFrom, st.hpCap, this.ctx);
    return Math.round(p * (MATE - ply) - (1 - p) * 1500);
  }

  // Expected loss of a capture (0 for quiet moves).
  captureAdj(m, before = true) {
    if (!(mFlags(m) & F_CAP)) return 0;
    const pos = this.pos, from = mFrom(m), to = mTo(m);
    const att = pos.b[from];
    let capSq = to, def = pos.b[to];
    if (!def) { capSq = to - 8 * pos.turn; def = pos.b[capSq]; } // en passant
    if (!def || !att) return 0;
    const p = winOdds(att, def, from, to, pos.hp[from], pos.hp[capSq], this.ctx);
    const va = Math.abs(att) === K ? 1500 : VAL[Math.abs(att)];
    const vd = Math.abs(def) === K ? 1500 : VAL[Math.abs(def)];
    // the survivor is wounded, so a lost fight costs a bit less than both pieces
    return Math.round((1 - p) * (va + vd) * 0.75);
  }

  negamax(depth, alpha, beta, ply) {
    if ((++this.nodes & 2047) === 0 && Date.now() > this.deadline) this.stopped = true;
    if (this.stopped) return 0;
    const pos = this.pos;
    if (pos.half >= 100) return 0;
    const inCheck = pos.inCheck();
    if (inCheck) depth++;
    if (depth <= 0) return this.quiesce(alpha, beta, ply, 0);

    const idx = pos.h1 & TT_MASK, key = pos.h2 | 0;
    let ttm = 0;
    if (this.ttFlag[idx] && this.ttKey[idx] === key) {
      ttm = this.ttMove[idx];
      if (this.ttDepth[idx] >= depth) {
        const s = this.ttScore[idx], f = this.ttFlag[idx];
        if (f === EXACT) return s;
        if (f === LOWER && s >= beta) return s;
        if (f === UPPER && s <= alpha) return s;
      }
    }

    const moves = pos.gen();
    this.order(moves, ttm, ply);
    const us = pos.turn, ki = us > 0 ? 0 : 1;
    let best = -INF, bestMove = 0, legal = 0;
    const a0 = alpha;
    for (const m of moves) {
      const adj = this.captureAdj(m);
      const kingHit = this.kingTarget(m);
      pos.make(m);
      const k = pos.kings[ki];
      if (k >= 0 && pos.isAttacked(k, -us)) { pos.unmake(); continue; }
      legal++;
      let s;
      if (kingHit) s = this.kingScore(m, ply);
      else s = -this.negamax(depth - 1, -(beta + adj), -(alpha + adj), ply + 1) - adj;
      pos.unmake();
      if (this.stopped) return 0;
      if (s > best) { best = s; bestMove = m; }
      if (s > alpha) alpha = s;
      if (alpha >= beta) {
        if (!(mFlags(m) & F_CAP)) {
          const kl = this.killers[ply] || (this.killers[ply] = [0, 0]);
          if (kl[0] !== m) { kl[1] = kl[0]; kl[0] = m; }
          this.history[(m & 4095)] += depth * depth;
        }
        break;
      }
    }
    if (!legal) return inCheck ? -MATE + ply : 0;
    this.ttKey[idx] = key; this.ttMove[idx] = bestMove; this.ttScore[idx] = best;
    this.ttDepth[idx] = depth; this.ttFlag[idx] = best <= a0 ? UPPER : best >= beta ? LOWER : EXACT;
    return best;
  }

  quiesce(alpha, beta, ply, qd) {
    if ((++this.nodes & 2047) === 0 && Date.now() > this.deadline) this.stopped = true;
    if (this.stopped) return 0;
    const pos = this.pos;
    const stand = this.evaluate();
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    if (qd > 6) return stand;
    const moves = pos.gen([], true);
    this.order(moves, 0, ply);
    const us = pos.turn, ki = us > 0 ? 0 : 1;
    for (const m of moves) {
      const adj = this.captureAdj(m);
      const kingHit = this.kingTarget(m);
      pos.make(m);
      const k = pos.kings[ki];
      if (k >= 0 && pos.isAttacked(k, -us)) { pos.unmake(); continue; }
      const s = kingHit ? this.kingScore(m, ply) : -this.quiesce(-(beta + adj), -(alpha + adj), ply + 1, qd + 1) - adj;
      pos.unmake();
      if (this.stopped) return 0;
      if (s >= beta) return s;
      if (s > alpha) alpha = s;
    }
    return alpha;
  }

  order(moves, ttm, ply) {
    const b = this.pos.b, kl = this.killers[ply] || [0, 0], h = this.history;
    const score = new Map();
    for (const m of moves) {
      let s;
      if (m === ttm) s = 1e9;
      else if (mFlags(m) & F_CAP) {
        const victim = Math.abs(b[mTo(m)]) || P, attacker = Math.abs(b[mFrom(m)]);
        s = 1e8 + VAL[victim === K ? 5 : victim] * 10 - VAL[attacker === K ? 1 : attacker] - this.captureAdj(m) * 4;
      } else if (mFlags(m) & F_PROMO) s = 9e7 + mPromo(m);
      else if (m === kl[0]) s = 8e7;
      else if (m === kl[1]) s = 7e7;
      else s = h[m & 4095];
      score.set(m, s);
    }
    moves.sort((x, y) => score.get(y) - score.get(x));
  }

  // Static evaluation from the side to move's point of view.
  evaluate() {
    const pos = this.pos, b = pos.b, hp = pos.hp, lum = this.ctx.lum;
    let mat = [0, 0], pst = 0, phase = 0, tide = 0;
    for (let sq = 0; sq < 64; sq++) {
      const pc = b[sq];
      if (!pc) continue;
      const side = pc > 0 ? 1 : -1, t = pc * side;
      if (t === K) continue;
      const v = VAL[t] * (0.55 + 0.45 * hp[sq]);
      mat[side > 0 ? 0 : 1] += v;
      if (t !== P) phase += t === Q ? 4 : t === R ? 2 : 1;
      pst += side * PST[t][pstIdx(sq, side)];
      // fighters standing where the tide favours them are harder to take
      if (lum) tide += side * v * 0.12 * (sideMod(side, lum[sq]) - 1);
    }
    const end = phase <= 6;
    for (let i = 0; i < 2; i++) {
      const k = pos.kings[i];
      if (k < 0) continue;
      const side = i ? -1 : 1;
      pst += side * (end ? KING_END : PST[K])[pstIdx(k, side)];
    }
    let score = mat[0] - mat[1] + pst + tide;
    // mop-up: the stronger side drives the enemy king to the edge
    const diff = mat[0] - mat[1];
    if (Math.abs(diff) > 300 && end && pos.kings[0] >= 0 && pos.kings[1] >= 0) {
      const strong = diff > 0 ? 0 : 1, weak = 1 - strong;
      const wk = pos.kings[weak], sk = pos.kings[strong];
      const cd = Math.max(3 - (wk & 7), (wk & 7) - 4) + Math.max(3 - (wk >> 3), (wk >> 3) - 4);
      const kd = Math.abs((wk & 7) - (sk & 7)) + Math.abs((wk >> 3) - (sk >> 3));
      score += (strong === 0 ? 1 : -1) * (cd * 12 + (14 - kd) * 5);
    }
    return Math.round(score * pos.turn);
  }
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r) { return Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(2 * Math.PI * r()); }
