// Web Worker running the chess search off the main thread, so animations
// stay smooth while the dark army thinks.
import { Position } from './chess.js';
import { Searcher } from './ai.js';

const searcher = new Searcher();

self.onmessage = (e) => {
  const msg = e.data;
  if (!msg || msg.type !== 'think') return;
  const pos = Position.fromFEN(msg.fen);
  pos.hp.set(msg.hp);
  const ctx = { lum: new Float32Array(msg.ctx.lum), mods: msg.ctx.mods, boss: msg.ctx.boss };
  const t0 = performance.now();
  let res;
  try {
    res = searcher.think(pos, ctx, msg.opts);
  } catch (err) {
    const legal = pos.legal();
    res = { move: legal[0] || 0, score: 0, depth: 0, nodes: 0, error: String(err) };
  }
  self.postMessage({ type: 'move', id: msg.id, ...res, ms: Math.round(performance.now() - t0) });
};
