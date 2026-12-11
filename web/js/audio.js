// Procedural audio: a small WebAudio synthesiser that composes a unique
// soundtrack for every level from its seed (chapter mode, tempo, chord
// progression, bass line, arpeggios, a lead melody and drums), plus all
// sound effects. Nothing is downloaded.
//
// Intensity layers: 0 = menu/board (pads, bass, arpeggio, light drums),
// 1 = arena fight (full drums, lead, faster arpeggio), 2 = boss fight.

import { rng, clamp } from './util.js';

const MODES = {
  ionian: [0, 2, 4, 5, 7, 9, 11], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10], aeolian: [0, 2, 3, 5, 7, 8, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11],
};
const PROGRESSIONS = [[0, 5, 3, 4], [0, 3, 4, 0], [0, 6, 5, 4], [0, 4, 5, 3], [5, 3, 0, 4], [0, 2, 5, 4], [0, 5, 1, 4], [3, 4, 0, 0], [0, 6, 3, 4]];
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.musicVol = 0.6; this.sfxVol = 0.8; this.muted = false;
    this.song = null; this.intensity = 0;
    this.timer = 0;
    this.lastSfx = {};
  }

  // Must be called from a user gesture (browser autoplay rules).
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC({ latencyHint: 'interactive' });
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    this.master.connect(comp).connect(ctx.destination);
    this.musicBus = ctx.createGain(); this.musicBus.connect(this.master);
    this.sfxBus = ctx.createGain(); this.sfxBus.connect(this.master);
    // reverb
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.impulse(2.8, 2.6);
    const revOut = ctx.createGain(); revOut.gain.value = 0.55;
    this.reverb.connect(revOut).connect(this.master);
    this.revSend = ctx.createGain(); this.revSend.gain.value = 1; this.revSend.connect(this.reverb);
    // ping-pong delay for the lead
    this.delayIn = ctx.createGain(); this.delayIn.gain.value = 0.3;
    const dl = ctx.createDelay(1), dr = ctx.createDelay(1), fb = ctx.createGain(), merger = ctx.createChannelMerger(2);
    dl.delayTime.value = 0.3; dr.delayTime.value = 0.45; fb.gain.value = 0.32;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    this.delayIn.connect(dl); dl.connect(dr); dr.connect(lp).connect(fb).connect(dl);
    dl.connect(merger, 0, 0); dr.connect(merger, 0, 1);
    merger.connect(this.musicBus);
    this.noiseBuf = this.makeNoise();
    this.layers = {};
    for (const name of ['pad', 'bass', 'arp', 'lead', 'drums', 'drone']) {
      const g = ctx.createGain(); g.gain.value = 0; g.connect(this.musicBus);
      const send = ctx.createGain(); send.gain.value = name === 'bass' || name === 'drums' ? 0.08 : 0.35;
      g.connect(send).connect(this.revSend);
      this.layers[name] = g;
    }
    this.layers.lead.connect(this.delayIn);
    this.applyVolumes();
    if (this.pendingSong) { const p = this.pendingSong; this.pendingSong = null; this.playSong(p.def, p.intensity); }
  }

  get ready() { return !!this.ctx && this.ctx.state === 'running'; }

  setVolumes(music, sfx, muted) {
    this.musicVol = clamp(music, 0, 1); this.sfxVol = clamp(sfx, 0, 1); this.muted = !!muted;
    this.applyVolumes();
  }
  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.musicBus.gain.setTargetAtTime(this.muted ? 0 : this.musicVol * 0.55, t, 0.05);
    this.sfxBus.gain.setTargetAtTime(this.muted ? 0 : this.sfxVol * 0.9, t, 0.02);
  }

  impulse(sec, decay) {
    const ctx = this.ctx, len = Math.floor(ctx.sampleRate * sec), buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }
  makeNoise() {
    const ctx = this.ctx, len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  // --- music ----------------------------------------------------------------

  // def: { seed, root, mode, tempo, wave, lead, boss, mega, menu }
  playSong(def, intensity = 0) {
    if (!this.ctx) { this.pendingSong = { def, intensity }; return; }
    const key = JSON.stringify(def);
    if (this.song && this.song.key === key) { this.setIntensity(intensity); return; }
    this.stopMusic(0.6);
    const song = this.compose(def);
    song.key = key;
    this.song = song;
    this.step = 0;
    this.nextTime = this.ctx.currentTime + 0.12;
    this.setIntensity(intensity, true);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.schedule(), 25);
  }

  stopMusic(fade = 0.4) {
    clearInterval(this.timer); this.timer = 0;
    this.song = null;
    if (!this.ctx) { this.pendingSong = null; return; }
    const t = this.ctx.currentTime;
    for (const g of Object.values(this.layers)) { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0, t, fade / 3); }
  }

  setIntensity(x, instant = false) {
    this.intensity = x;
    if (!this.ctx || !this.song) return;
    const t = this.ctx.currentTime, tc = instant ? 0.05 : 0.6;
    const lv = this.song.mega ? { pad: 0.5, bass: 0.6, arp: 0.35, lead: 0.4, drums: 0.7, drone: 0.4 } : { pad: 0.5, bass: 0.6, arp: 0.32, lead: 0.36, drums: 0.62, drone: 0.25 };
    const want = {
      pad: lv.pad, bass: lv.bass * (x >= 1 ? 1 : 0.8), arp: lv.arp,
      lead: x >= 1 ? lv.lead : this.song.menu ? lv.lead * 0.7 : lv.lead * 0.45,
      drums: x >= 1 ? lv.drums : lv.drums * 0.45,
      drone: this.song.boss || x >= 2 ? lv.drone : 0,
    };
    for (const [k, g] of Object.entries(this.layers)) { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(want[k], t, tc / 3); }
  }

  compose(def) {
    const r = rng(def.seed || 1);
    const scale = MODES[def.boss ? (def.mega ? 'harmonic' : def.mode === 'lydian' ? 'dorian' : def.mode) : def.mode] || MODES.aeolian;
    const progA = r.pick(PROGRESSIONS), progB = r.pick(PROGRESSIONS);
    const chordOf = (deg) => [0, 2, 4, 6].map((i) => {
      const k = deg + i;
      return scale[k % 7] + 12 * Math.floor(k / 7);
    });
    // lead motif: 2 bars of 16 steps, with an answer phrase
    const motif = (len) => {
      const notes = [];
      let deg = r.int(0, 4);
      for (let s = 0; s < len; s++) {
        const onBeat = s % 4 === 0;
        if (r.chance(onBeat ? 0.75 : 0.28)) {
          deg = clamp(deg + r.pick([-2, -1, -1, 0, 1, 1, 2, 3, -3]), -2, 9);
          notes.push({ s, deg, len: r.pick([1, 2, 2, 3, 4]) });
        }
      }
      return notes;
    };
    const m1 = motif(32), m2 = motif(32);
    const arpShape = r.pick([[0, 1, 2, 3, 2, 1, 0, 1], [0, 2, 1, 3, 0, 2, 1, 3], [0, 1, 2, 1, 3, 2, 1, 2], [3, 2, 1, 0, 1, 2, 3, 2]]);
    const bassRhythm = r.pick([[0, 8], [0, 6, 8, 14], [0, 3, 8, 11], [0, 4, 8, 12], [0, 7, 10]]);
    const kick = r.pick([[0, 8], [0, 6, 8], [0, 8, 10], [0, 4, 8, 12]]);
    return {
      def, scale, chordOf, progA, progB, m1, m2, arpShape, bassRhythm, kick,
      root: def.root || 57, tempo: def.tempo || 100, wave: def.wave || 'triangle', leadWave: def.lead || 'square',
      boss: !!def.boss, mega: !!def.mega, menu: !!def.menu,
      swing: r.range(0, 0.08),
    };
  }

  schedule() {
    if (!this.song || !this.ctx) return;
    const ahead = this.ctx.currentTime + 0.15;
    const sd = 60 / this.song.tempo / 4;
    while (this.nextTime < ahead) {
      this.playStep(this.step, this.nextTime, sd);
      this.nextTime += sd * (this.step % 2 ? 1 - this.song.swing : 1 + this.song.swing);
      this.step++;
    }
  }

  playStep(step, t, sd) {
    const s = this.song, x = this.intensity;
    const bar = Math.floor(step / 16), st = step % 16;
    const section = Math.floor(bar / 8) % 2; // A / B
    const prog = section ? s.progB : s.progA;
    const deg = prog[bar % prog.length];
    const chord = s.chordOf(deg);
    const root = s.root;
    const L = this.layers;

    // pad: whole-bar chord
    if (st === 0) {
      for (const n of chord.slice(0, s.boss ? 4 : 3)) {
        this.voice(L.pad, mtof(root + n), t, sd * 16, { type: s.wave === 'sawtooth' ? 'sawtooth' : 'triangle', a: sd * 4, d: sd * 4, s: 0.6, r: sd * 6, vol: 0.06, cutoff: 900 + x * 600, detune: 8, unison: 2 });
      }
    }
    // drone for bosses
    if (s.boss && st === 0 && bar % 2 === 0) this.voice(L.drone, mtof(root - 24 + chord[0]), t, sd * 32, { type: 'sawtooth', a: sd * 6, d: 0, s: 1, r: sd * 8, vol: 0.09, cutoff: 260, detune: 14, unison: 2 });
    // bass
    const br = x >= 1 ? [0, 2, 4, 6, 8, 10, 12, 14] : s.bassRhythm;
    if (br.includes(st)) {
      const n = st === 8 && x >= 1 && bar % 2 ? chord[2] : chord[0];
      this.voice(L.bass, mtof(root - 24 + n), t, sd * (x >= 1 ? 1.6 : 3), { type: 'sawtooth', a: 0.005, d: sd * 1.5, s: 0.5, r: 0.06, vol: 0.13, cutoff: 380 + x * 300, q: 6, env: 900 });
    }
    // arpeggio
    const arpEvery = x >= 1 ? 1 : 2;
    if (st % arpEvery === 0) {
      const i = (st / arpEvery) % s.arpShape.length;
      const n = chord[s.arpShape[i] % chord.length] + (s.arpShape[i] >= 3 ? 12 : 0);
      this.voice(L.arp, mtof(root + 12 + n), t, sd * 0.9, { type: x >= 1 ? 'square' : 'triangle', a: 0.003, d: sd * 0.8, s: 0.15, r: 0.05, vol: 0.04, cutoff: 2400 + 1200 * Math.sin(step / 24), pan: Math.sin(step * 0.7) * 0.5 });
    }
    // lead (sparse on the board: every other phrase)
    const phrase = Math.floor(bar / 2);
    const leadOn = x >= 1 || s.menu || phrase % 2 === 1;
    if (leadOn) {
      const motif = section ? s.m2 : s.m1;
      const ps = (bar % 2) * 16 + st;
      for (const nt of motif) if (nt.s === ps) {
        const k = nt.deg + deg;
        const kk = ((k % 7) + 7) % 7;
        const n = s.scale[kk] + 12 * Math.floor(k / 7);
        this.voice(L.lead, mtof(root + 12 + n), t, sd * nt.len, { type: s.leadWave, a: 0.01, d: sd * 2, s: 0.5, r: 0.12, vol: s.leadWave === 'sine' ? 0.09 : 0.045, cutoff: 3000, vibrato: 5, detune: 4, unison: s.leadWave === 'sine' ? 1 : 2 });
      }
    }
    // drums
    const full = x >= 1;
    if (s.kick.includes(st) || (full && st === 12 && bar % 2)) this.kick(L.drums, t, s.boss ? 1.2 : 1);
    if ((full && (st === 4 || st === 12)) || (!full && st === 12 && bar % 2 === 1)) this.snare(L.drums, t, full ? 1 : 0.6);
    if (st % 2 === 0 || (full && x >= 1)) this.hat(L.drums, t, st % 4 === 2 ? 0.9 : 0.5, st === 14 && bar % 4 === 3);
    if (x >= 2 && (st === 13 || st === 15) && bar % 2) this.tom(L.drums, t, st === 13 ? 110 : 80);
  }

  voice(dest, freq, t, dur, o) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.Q.value = o.q || 0.8;
    const cutoff = o.cutoff || 2000;
    if (o.env) { f.frequency.setValueAtTime(cutoff + o.env, t); f.frequency.exponentialRampToValueAtTime(cutoff, t + (o.d || 0.1) + 0.01); }
    else f.frequency.value = cutoff;
    let out = g;
    if (o.pan) { const p = ctx.createStereoPanner(); p.pan.value = o.pan; g.connect(p); out = p; }
    f.connect(g); out.connect(dest);
    const a = o.a || 0.005, d = o.d || 0.1, s = o.s == null ? 0.5 : o.s, r = o.r || 0.1, vol = o.vol || 0.1;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + a);
    g.gain.setTargetAtTime(vol * s, t + a, d / 3 + 0.001);
    const end = t + Math.max(dur, a + 0.01);
    g.gain.setTargetAtTime(0.0001, end, r / 3 + 0.001);
    const n = o.unison || 1;
    for (let i = 0; i < n; i++) {
      const osc = ctx.createOscillator();
      osc.type = o.type || 'sine';
      osc.frequency.value = freq;
      osc.detune.value = n > 1 ? (i / (n - 1) - 0.5) * 2 * (o.detune || 6) : 0;
      if (o.vibrato) {
        const lfo = ctx.createOscillator(), lg = ctx.createGain();
        lfo.frequency.value = o.vibrato; lg.gain.value = 6;
        lfo.connect(lg).connect(osc.detune);
        lfo.start(t + 0.15); lfo.stop(end + r + 0.05);
      }
      osc.connect(f);
      osc.start(t); osc.stop(end + r + 0.05);
    }
  }

  noiseSrc(t, dur) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    s.start(t, Math.random() * 1.5, dur + 0.05);
    return s;
  }

  kick(dest, t, power = 1) {
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(150 * power, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    g.gain.setValueAtTime(0.55, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
    o.connect(g).connect(dest);
    o.start(t); o.stop(t + 0.35);
  }
  snare(dest, t, vol = 1) {
    const ctx = this.ctx, n = this.noiseSrc(t, 0.2), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
    g.gain.setValueAtTime(0.22 * vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    n.connect(f).connect(g).connect(dest);
    const o = ctx.createOscillator(), og = ctx.createGain();
    o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(140, t + 0.08);
    og.gain.setValueAtTime(0.12 * vol, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(og).connect(dest); o.start(t); o.stop(t + 0.12);
  }
  hat(dest, t, vol = 0.6, open = false) {
    const ctx = this.ctx, d = open ? 0.25 : 0.045, n = this.noiseSrc(t, d), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = 'highpass'; f.frequency.value = 7500;
    g.gain.setValueAtTime(0.07 * vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + d);
    n.connect(f).connect(g).connect(dest);
  }
  tom(dest, t, freq) {
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(freq * 1.6, t); o.frequency.exponentialRampToValueAtTime(freq, t + 0.15);
    g.gain.setValueAtTime(0.3, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g).connect(dest); o.start(t); o.stop(t + 0.32);
  }

  // --- sound effects -----------------------------------------------------------

  sfx(name, opt = {}) {
    if (!this.ctx || this.muted || this.sfxVol <= 0) return;
    const now = this.ctx.currentTime;
    // avoid machine-gun stacking of identical sounds
    if (this.lastSfx[name] && now - this.lastSfx[name] < (opt.gap ?? 0.03)) return;
    this.lastSfx[name] = now;
    const fn = SFX[name];
    if (fn) fn(this, now, opt);
  }

  tone(t, freq, dur, o = {}) {
    const ctx = this.ctx, osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t + (o.slide || dur));
    const vol = o.vol ?? 0.2;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + (o.a || 0.004));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = osc;
    if (o.cutoff) { const f = ctx.createBiquadFilter(); f.type = o.ftype || 'lowpass'; f.frequency.value = o.cutoff; f.Q.value = o.q || 1; node.connect(f); node = f; }
    node.connect(g);
    this.route(g, o);
    osc.start(t); osc.stop(t + dur + 0.02);
  }
  noise(t, dur, o = {}) {
    const ctx = this.ctx, n = this.noiseSrc(t, dur), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = o.ftype || 'bandpass'; f.Q.value = o.q || 1;
    f.frequency.setValueAtTime(o.freq || 1200, t);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    const vol = o.vol ?? 0.2;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + (o.a || 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    n.connect(f).connect(g);
    this.route(g, o);
  }
  route(node, o) {
    let out = node;
    if (o.pan) { const p = this.ctx.createStereoPanner(); p.pan.value = clamp(o.pan, -1, 1); node.connect(p); out = p; }
    out.connect(this.sfxBus);
    if (o.verb) { const s = this.ctx.createGain(); s.gain.value = o.verb; out.connect(s).connect(this.revSend); }
  }
}

const notes = (a, t, list, step, o) => list.forEach((m, i) => a.tone(t + i * step, mtof(m), o.dur || step * 2.5, o));

const SFX = {
  ui: (a, t) => a.tone(t, 880, 0.07, { type: 'triangle', vol: 0.12, to: 1320, slide: 0.03 }),
  hover: (a, t) => a.tone(t, 660, 0.04, { type: 'sine', vol: 0.05 }),
  back: (a, t) => a.tone(t, 660, 0.09, { type: 'triangle', vol: 0.1, to: 440 }),
  select: (a, t) => { a.tone(t, 523, 0.12, { type: 'triangle', vol: 0.14, verb: 0.3 }); a.tone(t + 0.04, 784, 0.14, { type: 'sine', vol: 0.1, verb: 0.3 }); },
  deny: (a, t) => a.tone(t, 180, 0.15, { type: 'square', vol: 0.08, cutoff: 900 }),
  move: (a, t) => { a.noise(t, 0.16, { freq: 900, to: 300, vol: 0.18, q: 0.7 }); a.tone(t + 0.1, 140, 0.12, { type: 'sine', vol: 0.25, to: 90 }); },
  enemyMove: (a, t) => { a.noise(t, 0.16, { freq: 600, to: 200, vol: 0.16, q: 0.7 }); a.tone(t + 0.1, 100, 0.14, { type: 'sine', vol: 0.25, to: 60 }); },
  clash: (a, t) => {
    a.noise(t, 0.6, { freq: 3000, to: 800, vol: 0.3, q: 2, verb: 0.6 });
    [0, 7, 12].forEach((d, i) => a.tone(t + i * 0.02, mtof(62 + d), 0.9, { type: 'sawtooth', vol: 0.06, cutoff: 2500, verb: 0.5 }));
    a.tone(t, 90, 0.5, { type: 'sine', vol: 0.4, to: 40 });
  },
  tide: (a, t) => notes(a, t, [76, 83, 88, 91], 0.07, { type: 'sine', vol: 0.06, verb: 0.8, dur: 0.6 }),
  check: (a, t) => { a.tone(t, 880, 0.12, { type: 'square', vol: 0.07, cutoff: 3000 }); a.tone(t + 0.14, 698, 0.18, { type: 'square', vol: 0.07, cutoff: 3000 }); },
  blade: (a, t, o) => a.noise(t, 0.16, { freq: 1800, to: 5200, vol: 0.18, q: 1.5, pan: o.pan }),
  lance: (a, t, o) => { a.noise(t, 0.2, { freq: 900, to: 3800, vol: 0.18, q: 1.2, pan: o.pan }); a.tone(t + 0.05, 220, 0.12, { type: 'triangle', vol: 0.1, to: 120, pan: o.pan }); },
  orb: (a, t, o) => a.tone(t, 420, 0.22, { type: 'sine', vol: 0.14, to: 900, slide: 0.18, pan: o.pan }),
  boulder: (a, t, o) => { a.tone(t, 120, 0.3, { type: 'sawtooth', vol: 0.14, to: 50, cutoff: 500, pan: o.pan }); a.noise(t, 0.25, { freq: 400, vol: 0.14, pan: o.pan }); },
  bolt: (a, t, o) => a.tone(t, 1700, 0.1, { type: 'square', vol: 0.05, to: 500, cutoff: 4000, pan: o.pan }),
  scepter: (a, t, o) => { a.tone(t, 1046, 0.25, { type: 'sine', vol: 0.09, pan: o.pan, verb: 0.3 }); a.tone(t, 1568, 0.2, { type: 'sine', vol: 0.05, pan: o.pan }); },
  hit: (a, t, o) => { a.noise(t, 0.12, { freq: 1500, to: 400, vol: 0.25 * (o.power || 1), q: 0.8, pan: o.pan }); a.tone(t, 180, 0.12, { type: 'square', vol: 0.08, to: 80, cutoff: 1200, pan: o.pan }); },
  hurt: (a, t, o) => { a.noise(t, 0.15, { freq: 800, to: 200, vol: 0.3, q: 0.8, pan: o.pan }); a.tone(t, 140, 0.2, { type: 'sawtooth', vol: 0.12, to: 60, cutoff: 900, pan: o.pan }); },
  block: (a, t, o) => a.tone(t, 2100, 0.18, { type: 'triangle', vol: 0.12, to: 1800, pan: o.pan, verb: 0.4 }),
  dash: (a, t, o) => a.noise(t, 0.22, { freq: 600, to: 3000, vol: 0.16, q: 0.6, pan: o.pan }),
  charge: (a, t, o) => { a.noise(t, 0.45, { freq: 300, to: 2400, vol: 0.2, q: 0.8, pan: o.pan }); a.tone(t, 110, 0.45, { type: 'sawtooth', vol: 0.08, to: 330, cutoff: 1500 }); },
  heal: (a, t) => notes(a, t, [72, 76, 79, 84, 88], 0.06, { type: 'sine', vol: 0.09, verb: 0.7, dur: 0.4 }),
  quake: (a, t) => { a.tone(t, 70, 0.9, { type: 'sawtooth', vol: 0.25, to: 30, cutoff: 300 }); a.noise(t, 0.9, { freq: 200, to: 60, vol: 0.35, q: 0.5, ftype: 'lowpass' }); },
  blink: (a, t, o) => a.tone(t, 300, 0.25, { type: 'sine', vol: 0.14, to: 2400, slide: 0.2, pan: o.pan, verb: 0.5 }),
  aegis: (a, t) => { notes(a, t, [79, 86, 91], 0.04, { type: 'triangle', vol: 0.08, verb: 0.7, dur: 0.8 }); },
  nova: (a, t) => a.noise(t, 0.4, { freq: 4000, to: 300, vol: 0.2, q: 0.7, verb: 0.5 }),
  ko: (a, t) => {
    a.tone(t, 160, 1.2, { type: 'sawtooth', vol: 0.25, to: 30, cutoff: 900 });
    a.noise(t, 1.2, { freq: 2000, to: 100, vol: 0.4, q: 0.5, verb: 0.8 });
  },
  win: (a, t) => notes(a, t, [67, 71, 74, 79, 83, 86], 0.08, { type: 'triangle', vol: 0.12, verb: 0.6, dur: 0.6 }),
  lose: (a, t) => notes(a, t, [67, 63, 60, 55], 0.16, { type: 'triangle', vol: 0.12, verb: 0.6, dur: 0.7 }),
  levelup: (a, t) => { notes(a, t, [60, 64, 67, 72, 76, 79, 84], 0.06, { type: 'square', vol: 0.06, cutoff: 3500, verb: 0.6, dur: 0.4 }); },
  countdown: (a, t) => a.tone(t, 660, 0.15, { type: 'square', vol: 0.08, cutoff: 2500 }),
  go: (a, t) => { a.tone(t, 990, 0.4, { type: 'square', vol: 0.09, cutoff: 3500, verb: 0.5 }); a.tone(t, 1485, 0.4, { type: 'sine', vol: 0.06 }); },
  roar: (a, t) => { a.tone(t, 70, 1.4, { type: 'sawtooth', vol: 0.3, to: 45, cutoff: 600, q: 4 }); a.noise(t, 1.4, { freq: 300, to: 900, vol: 0.25, q: 2, verb: 0.6 }); },
  promote: (a, t) => notes(a, t, [72, 79, 84, 91], 0.07, { type: 'triangle', vol: 0.1, verb: 0.6, dur: 0.6 }),
  fanfare: (a, t) => {
    notes(a, t, [60, 60, 60, 67, 72], 0.14, { type: 'sawtooth', vol: 0.07, cutoff: 2500, verb: 0.5, dur: 0.35 });
    a.tone(t + 0.7, mtof(76), 1.2, { type: 'sawtooth', vol: 0.07, cutoff: 2500, verb: 0.6 });
    a.tone(t + 0.7, mtof(72), 1.2, { type: 'sawtooth', vol: 0.07, cutoff: 2500, verb: 0.6 });
  },
  gameover: (a, t) => notes(a, t, [64, 62, 59, 55, 52], 0.22, { type: 'sawtooth', vol: 0.07, cutoff: 1200, verb: 0.7, dur: 0.9 }),
};
