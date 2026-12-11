// Node tests for the rules engine: node --test web/test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { Position, START_FEN, perft, status, encode, parseSq, F_CAP, moveToSAN, mTo } from '../js/chess.js';

test('perft start position', () => {
  const p = Position.fromFEN(START_FEN);
  assert.equal(perft(p, 1), 20);
  assert.equal(perft(p, 2), 400);
  assert.equal(perft(p, 3), 8902);
  assert.equal(perft(p, 4), 197281);
});

test('perft kiwipete (castling, en passant, promotion)', () => {
  const p = Position.fromFEN('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  assert.equal(perft(p, 1), 48);
  assert.equal(perft(p, 2), 2039);
  assert.equal(perft(p, 3), 97862);
});

test('perft position 3 and 4', () => {
  assert.equal(perft(Position.fromFEN('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1'), 4), 43238);
  assert.equal(perft(Position.fromFEN('r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1'), 3), 9467);
});

test('make/unmake restores hash and FEN', () => {
  const p = Position.fromFEN('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  const fen = p.toFEN(), h = p.key();
  for (const m of p.legal()) {
    p.make(m);
    const q = Position.fromFEN(p.toFEN());
    assert.equal(p.key(), q.key(), 'incremental hash after ' + moveToSAN(p, m));
    p.unmake();
    assert.equal(p.toFEN(), fen);
    assert.equal(p.key(), h);
  }
});

test('checkmate and stalemate', () => {
  assert.equal(status(Position.fromFEN('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3')), 'checkmate');
  assert.equal(status(Position.fromFEN('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')), 'stalemate');
  assert.equal(status(Position.fromFEN(START_FEN)), 'play');
});

test('failed capture removes the attacker and can expose the king', () => {
  // white rook e2 shields the king on e1 from the rook on e8
  const p = Position.fromFEN('4r2k/8/8/8/8/8/4R3/4K3 w - - 0 1');
  const m = encode(parseSq('e2'), parseSq('e8'), 0, F_CAP);
  assert.ok(p.legal().includes(m));
  p.makeFailedCapture(m);
  assert.equal(p.b[parseSq('e2')], 0);
  assert.equal(p.b[parseSq('e8')], -4);
  assert.equal(p.turn, -1);
  // Black may now attack the exposed king
  assert.ok(p.legal().some((x) => mTo(x) === parseSq('e1')));
  p.unmake();
  assert.equal(p.toFEN(), '4r2k/8/8/8/8/8/4R3/4K3 w - - 0 1');
});

test('hp travels with pieces', () => {
  const p = Position.fromFEN(START_FEN);
  p.hp[parseSq('g1')] = 0.5;
  const m = p.legal().find((x) => (x & 63) === parseSq('g1') && mTo(x) === parseSq('f3'));
  p.make(m);
  assert.equal(p.hp[parseSq('f3')], 0.5);
  p.unmake();
  assert.equal(p.hp[parseSq('g1')], 0.5);
});
