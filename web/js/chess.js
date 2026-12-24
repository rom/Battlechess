// Chess rules for Battlechess: move generation, legality, check, castling,
// en passant, promotion, Zobrist hashing, FEN, plus the Battlechess twist:
// a capture can fail (the attacker loses the fight), and a king left in
// check by a failed attack can itself be attacked.
//
// Board: Int8Array(64), square = rank * 8 + file, rank 0 = White's first
// rank. Pieces: +1..+6 White pawn..king, -1..-6 Black. Moves are integers:
//   bits 0-5 from, 6-11 to, 12-14 promotion piece, 15+ flags.

import { N_ } from './i18n.js';

export const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
export const WHITE = 1, BLACK = -1;
export const F_CAP = 1, F_EP = 2, F_CASTLE = 4, F_DOUBLE = 8, F_PROMO = 16;

export const mFrom = (m) => m & 63;
export const mTo = (m) => (m >> 6) & 63;
export const mPromo = (m) => (m >> 12) & 7;
export const mFlags = (m) => m >>> 15;
export const encode = (from, to, promo = 0, flags = 0) => from | (to << 6) | (promo << 12) | (flags << 15);

export const fileOf = (sq) => sq & 7;
export const rankOf = (sq) => sq >> 3;
export const sqName = (sq) => 'abcdefgh'[sq & 7] + ((sq >> 3) + 1);
export const parseSq = (s) => 'abcdefgh'.indexOf(s[0]) + (Number(s[1]) - 1) * 8;
export const PIECE_NAMES = ['', N_('Pawn'), N_('Knight'), N_('Bishop'), N_('Rook'), N_('Queen'), N_('King')];
export const PIECE_VALUE = [0, 100, 320, 330, 500, 900, 2000];

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// Precomputed target lists per square.
const knightTargets = [], kingTargets = [], rays = { d: [], o: [] };
for (let sq = 0; sq < 64; sq++) {
  const f = sq & 7, r = sq >> 3;
  const jump = (deltas) => deltas.map(([df, dr]) => [f + df, r + dr]).filter(([x, y]) => x >= 0 && x < 8 && y >= 0 && y < 8).map(([x, y]) => y * 8 + x);
  knightTargets.push(jump(KNIGHT));
  kingTargets.push(jump(KING));
  const ray = (dirs) => dirs.map(([df, dr]) => {
    const out = [];
    for (let x = f + df, y = r + dr; x >= 0 && x < 8 && y >= 0 && y < 8; x += df, y += dr) out.push(y * 8 + x);
    return out;
  });
  rays.d.push(ray(DIAG));
  rays.o.push(ray(ORTHO));
}

// Castling rights: 1 white king side, 2 white queen side, 4 black K, 8 black Q.
const castleMask = new Uint8Array(64).fill(15);
castleMask[4] = 15 & ~3; castleMask[0] = 15 & ~2; castleMask[7] = 15 & ~1;
castleMask[60] = 15 & ~12; castleMask[56] = 15 & ~8; castleMask[63] = 15 & ~4;

// Zobrist keys (two 32-bit halves).
const Z = (() => {
  let s = 0x9e3779b9;
  const next = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return s >>> 0; };
  const mk = (n) => { const a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = next(); return a; };
  return { p1: mk(12 * 64), p2: mk(12 * 64), c1: mk(16), c2: mk(16), e1: mk(8), e2: mk(8), s1: next(), s2: next() };
})();
const pIdx = (pc) => (pc > 0 ? pc - 1 : 5 - pc);

export class Position {
  constructor() {
    this.b = new Int8Array(64);
    this.hp = new Float32Array(64).fill(1); // fighter health fraction per square
    this.turn = WHITE;
    this.castle = 0;
    this.ep = -1;
    this.half = 0;
    this.full = 1;
    this.kings = [-1, -1]; // [white, black]
    this.h1 = 0; this.h2 = 0;
    this.stack = [];
  }

  static fromFEN(fen) {
    const p = new Position();
    const [board, turn, castle, ep, half, full] = fen.trim().split(/\s+/);
    let r = 7, f = 0;
    for (const ch of board) {
      if (ch === '/') { r--; f = 0; continue; }
      if (/\d/.test(ch)) { f += Number(ch); continue; }
      const t = 'pnbrqk'.indexOf(ch.toLowerCase()) + 1;
      if (t <= 0) throw new Error('bad FEN piece ' + ch);
      p.b[r * 8 + f] = ch === ch.toUpperCase() ? t : -t;
      f++;
    }
    p.turn = turn === 'b' ? BLACK : WHITE;
    p.castle = 0;
    if (castle && castle !== '-') for (const c of castle) p.castle |= { K: 1, Q: 2, k: 4, q: 8 }[c] || 0;
    p.ep = ep && ep !== '-' ? parseSq(ep) : -1;
    p.half = Number(half) || 0;
    p.full = Number(full) || 1;
    p.refresh();
    return p;
  }

  toFEN() {
    let s = '';
    for (let r = 7; r >= 0; r--) {
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const pc = this.b[r * 8 + f];
        if (!pc) { empty++; continue; }
        if (empty) { s += empty; empty = 0; }
        const ch = ' pnbrqk'[Math.abs(pc)];
        s += pc > 0 ? ch.toUpperCase() : ch;
      }
      if (empty) s += empty;
      if (r) s += '/';
    }
    let c = (this.castle & 1 ? 'K' : '') + (this.castle & 2 ? 'Q' : '') + (this.castle & 4 ? 'k' : '') + (this.castle & 8 ? 'q' : '');
    return `${s} ${this.turn > 0 ? 'w' : 'b'} ${c || '-'} ${this.ep >= 0 ? sqName(this.ep) : '-'} ${this.half} ${this.full}`;
  }

  // Recomputes kings, castling sanity and the hash from the board.
  refresh() {
    this.kings = [this.b.indexOf(K), this.b.indexOf(-K)];
    // drop castling rights that the board cannot support
    const need = [[1, 4, K, 7, R], [2, 4, K, 0, R], [4, 60, -K, 63, -R], [8, 60, -K, 56, -R]];
    for (const [bit, ks, kp, rs, rp] of need) if (this.b[ks] !== kp || this.b[rs] !== rp) this.castle &= ~bit;
    let h1 = 0, h2 = 0;
    for (let sq = 0; sq < 64; sq++) {
      const pc = this.b[sq];
      if (pc) { const i = pIdx(pc) * 64 + sq; h1 ^= Z.p1[i]; h2 ^= Z.p2[i]; }
    }
    h1 ^= Z.c1[this.castle]; h2 ^= Z.c2[this.castle];
    if (this.ep >= 0) { h1 ^= Z.e1[this.ep & 7]; h2 ^= Z.e2[this.ep & 7]; }
    if (this.turn === BLACK) { h1 ^= Z.s1; h2 ^= Z.s2; }
    this.h1 = h1 >>> 0; this.h2 = h2 >>> 0;
  }

  clone() {
    const p = new Position();
    p.b.set(this.b); p.hp.set(this.hp);
    p.turn = this.turn; p.castle = this.castle; p.ep = this.ep; p.half = this.half; p.full = this.full;
    p.kings = this.kings.slice(); p.h1 = this.h1; p.h2 = this.h2;
    return p;
  }

  key() { return this.h1.toString(36) + ':' + this.h2.toString(36); }

  // Is sq attacked by any piece of side `by`?
  isAttacked(sq, by) {
    const b = this.b;
    // pawns: a white pawn attacks upward, so look one rank below sq
    const pr = (sq >> 3) - by, f = sq & 7;
    if (pr >= 0 && pr < 8) {
      if (f > 0 && b[pr * 8 + f - 1] === P * by) return true;
      if (f < 7 && b[pr * 8 + f + 1] === P * by) return true;
    }
    for (const t of knightTargets[sq]) if (b[t] === N * by) return true;
    for (const t of kingTargets[sq]) if (b[t] === K * by) return true;
    for (const ray of rays.d[sq]) for (const t of ray) { const pc = b[t]; if (pc) { if (pc === B * by || pc === Q * by) return true; break; } }
    for (const ray of rays.o[sq]) for (const t of ray) { const pc = b[t]; if (pc) { if (pc === R * by || pc === Q * by) return true; break; } }
    return false;
  }

  inCheck(side = this.turn) {
    const k = this.kings[side > 0 ? 0 : 1];
    return k >= 0 && this.isAttacked(k, -side);
  }

  // Pseudo-legal moves for the side to move (capturesOnly for quiescence).
  gen(out = [], capturesOnly = false) {
    const b = this.b, us = this.turn;
    for (let sq = 0; sq < 64; sq++) {
      const pc = b[sq] * us;
      if (pc <= 0) continue;
      const f = sq & 7, r = sq >> 3;
      if (pc === P) {
        const dir = us * 8, last = us > 0 ? 7 : 0, start = us > 0 ? 1 : 6;
        const one = sq + dir;
        const promo = (one >> 3) === last;
        if (!capturesOnly || promo) {
          if (one >= 0 && one < 64 && !b[one]) {
            if (promo) { for (const pp of [Q, N, R, B]) out.push(encode(sq, one, pp, F_PROMO)); }
            else {
              out.push(encode(sq, one));
              const two = one + dir;
              if (!capturesOnly && r === start && !b[two]) out.push(encode(sq, two, 0, F_DOUBLE));
            }
          }
        }
        for (const df of [-1, 1]) {
          if (f + df < 0 || f + df > 7) continue;
          const t = one + df;
          if (t < 0 || t > 63) continue;
          if (b[t] * us < 0) {
            if (promo) { for (const pp of [Q, N, R, B]) out.push(encode(sq, t, pp, F_PROMO | F_CAP)); }
            else out.push(encode(sq, t, 0, F_CAP));
          } else if (t === this.ep) out.push(encode(sq, t, 0, F_CAP | F_EP));
        }
      } else if (pc === N || pc === K) {
        for (const t of (pc === N ? knightTargets : kingTargets)[sq]) {
          const x = b[t] * us;
          if (x > 0) continue;
          if (x < 0) out.push(encode(sq, t, 0, F_CAP));
          else if (!capturesOnly) out.push(encode(sq, t));
        }
        if (pc === K && !capturesOnly) this.genCastles(sq, out);
      } else {
        const sets = pc === B ? [rays.d] : pc === R ? [rays.o] : [rays.d, rays.o];
        for (const set of sets) for (const ray of set[sq]) for (const t of ray) {
          const x = b[t] * us;
          if (x > 0) break;
          if (x < 0) { out.push(encode(sq, t, 0, F_CAP)); break; }
          if (!capturesOnly) out.push(encode(sq, t));
        }
      }
    }
    return out;
  }

  genCastles(sq, out) {
    const us = this.turn, b = this.b;
    if (us > 0 && sq === 4) {
      if (this.castle & 1 && !b[5] && !b[6] && b[7] === R && !this.isAttacked(4, -1) && !this.isAttacked(5, -1) && !this.isAttacked(6, -1)) out.push(encode(4, 6, 0, F_CASTLE));
      if (this.castle & 2 && !b[3] && !b[2] && !b[1] && b[0] === R && !this.isAttacked(4, -1) && !this.isAttacked(3, -1) && !this.isAttacked(2, -1)) out.push(encode(4, 2, 0, F_CASTLE));
    } else if (us < 0 && sq === 60) {
      if (this.castle & 4 && !b[61] && !b[62] && b[63] === -R && !this.isAttacked(60, 1) && !this.isAttacked(61, 1) && !this.isAttacked(62, 1)) out.push(encode(60, 62, 0, F_CASTLE));
      if (this.castle & 8 && !b[59] && !b[58] && !b[57] && b[56] === -R && !this.isAttacked(60, 1) && !this.isAttacked(59, 1) && !this.isAttacked(58, 1)) out.push(encode(60, 58, 0, F_CASTLE));
    }
  }

  _xp(pc, sq) { const i = pIdx(pc) * 64 + sq; this.h1 ^= Z.p1[i]; this.h2 ^= Z.p2[i]; }

  make(m) {
    const b = this.b, from = m & 63, to = (m >> 6) & 63, promo = (m >> 12) & 7, fl = m >>> 15;
    const pc = b[from], us = this.turn;
    let capSq = to, cap = b[to];
    if (fl & F_EP) { capSq = to - 8 * us; cap = b[capSq]; }
    this.stack.push({ m, cap, capSq, castle: this.castle, ep: this.ep, half: this.half, h1: this.h1, h2: this.h2,
      k0: this.kings[0], k1: this.kings[1], hpFrom: this.hp[from], hpCap: this.hp[capSq], hpTo: this.hp[to] });
    this.h1 ^= Z.c1[this.castle]; this.h2 ^= Z.c2[this.castle];
    if (this.ep >= 0) { this.h1 ^= Z.e1[this.ep & 7]; this.h2 ^= Z.e2[this.ep & 7]; }
    if (cap) { this._xp(cap, capSq); b[capSq] = 0; if (cap === K) this.kings[0] = -1; else if (cap === -K) this.kings[1] = -1; }
    this._xp(pc, from);
    const placed = promo ? promo * us : pc;
    b[from] = 0; b[to] = placed; this._xp(placed, to);
    this.hp[to] = this.hp[from]; this.hp[from] = 1;
    if (capSq !== to) this.hp[capSq] = 1;
    if (pc === K * us) {
      this.kings[us > 0 ? 0 : 1] = to;
      if (fl & F_CASTLE) {
        const rFrom = to > from ? to + 1 : to - 2, rTo = to > from ? to - 1 : to + 1;
        const rook = b[rFrom];
        this._xp(rook, rFrom); b[rFrom] = 0; b[rTo] = rook; this._xp(rook, rTo);
        this.hp[rTo] = this.hp[rFrom]; this.hp[rFrom] = 1;
      }
    }
    this.castle &= castleMask[from] & castleMask[to];
    this.ep = fl & F_DOUBLE ? from + 8 * us : -1;
    this.half = cap || Math.abs(pc) === P ? 0 : this.half + 1;
    if (us < 0) this.full++;
    this.turn = -us;
    this.h1 ^= Z.c1[this.castle] ^ Z.s1; this.h2 ^= Z.c2[this.castle] ^ Z.s2;
    if (this.ep >= 0) { this.h1 ^= Z.e1[this.ep & 7]; this.h2 ^= Z.e2[this.ep & 7]; }
    this.h1 >>>= 0; this.h2 >>>= 0;
  }

  unmake() {
    const u = this.stack.pop();
    if (u.failed) {
      this.turn = -this.turn;
      if (this.turn < 0) this.full--;
      const from = u.failed & 63;
      this.b[from] = u.pc; this.hp[from] = u.hpFrom;
      this.castle = u.castle; this.ep = u.ep; this.half = u.half; this.h1 = u.h1; this.h2 = u.h2;
      this.kings[0] = u.k0; this.kings[1] = u.k1;
      return;
    }
    const b = this.b, m = u.m, from = m & 63, to = (m >> 6) & 63, promo = (m >> 12) & 7, fl = m >>> 15;
    this.turn = -this.turn;
    const us = this.turn;
    if (us < 0) this.full--;
    const moved = b[to];
    b[from] = promo ? P * us : moved;
    b[to] = 0;
    if (fl & F_CASTLE) {
      const rFrom = to > from ? to + 1 : to - 2, rTo = to > from ? to - 1 : to + 1;
      b[rFrom] = b[rTo]; b[rTo] = 0;
      this.hp[rFrom] = this.hp[rTo]; this.hp[rTo] = 1;
    }
    if (u.cap) b[u.capSq] = u.cap;
    this.hp[from] = u.hpFrom; this.hp[to] = u.hpTo; this.hp[u.capSq] = u.hpCap;
    this.castle = u.castle; this.ep = u.ep; this.half = u.half; this.h1 = u.h1; this.h2 = u.h2;
    this.kings[0] = u.k0; this.kings[1] = u.k1;
  }

  // A capture whose attacker lost the fight: the attacker is removed, the
  // defender stays, and the turn passes.
  makeFailedCapture(m) {
    const from = m & 63, us = this.turn, pc = this.b[from];
    this.stack.push({ m: -1, failed: m, pc, castle: this.castle, ep: this.ep, half: this.half, h1: this.h1, h2: this.h2,
      k0: this.kings[0], k1: this.kings[1], hpFrom: this.hp[from] });
    this.b[from] = 0; this.hp[from] = 1;
    if (pc === K * us) this.kings[us > 0 ? 0 : 1] = -1;
    this.castle &= castleMask[from];
    this.ep = -1;
    this.half = 0;
    if (us < 0) this.full++;
    this.turn = -us;
    this.refresh();
  }

  legal() {
    const out = [], us = this.turn, ki = us > 0 ? 0 : 1;
    for (const m of this.gen()) {
      this.make(m);
      const k = this.kings[ki];
      if (k < 0 || !this.isAttacked(k, -us)) out.push(m);
      this.unmake();
    }
    return out;
  }

  // Number of pieces (type t or any when 0) of a side.
  count(side, t = 0) {
    let n = 0;
    for (let i = 0; i < 64; i++) { const pc = this.b[i] * side; if (pc > 0 && (!t || pc === t)) n++; }
    return n;
  }
}

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function perft(pos, depth) {
  if (depth === 0) return 1;
  let n = 0;
  for (const m of pos.legal()) {
    if (depth === 1) { n++; continue; }
    pos.make(m); n += perft(pos, depth - 1); pos.unmake();
  }
  return n;
}

// Status of the side to move: 'play', 'checkmate', 'stalemate', 'nokings'.
export function status(pos) {
  if (pos.kings[0] < 0 || pos.kings[1] < 0) return 'nokings';
  if (pos.legal().length) return 'play';
  return pos.inCheck() ? 'checkmate' : 'stalemate';
}

export function moveToSAN(pos, m) {
  const from = mFrom(m), to = mTo(m), fl = mFlags(m), pc = Math.abs(pos.b[from]);
  if (fl & F_CASTLE) return to > from ? 'O-O' : 'O-O-O';
  let s = pc === P ? '' : '  NBRQK'[pc];
  if (pc === P && fl & F_CAP) s += 'abcdefgh'[from & 7];
  else if (pc !== P && pc !== K) {
    const others = pos.legal().filter((x) => x !== m && mTo(x) === to && Math.abs(pos.b[mFrom(x)]) === pc);
    if (others.length) {
      const sameFile = others.some((x) => (mFrom(x) & 7) === (from & 7));
      s += sameFile ? (from >> 3) + 1 : 'abcdefgh'[from & 7];
    }
  }
  if (fl & F_CAP) s += 'x';
  s += sqName(to);
  if (fl & F_PROMO) s += '=' + '  NBRQ'[mPromo(m)];
  return s;
}
