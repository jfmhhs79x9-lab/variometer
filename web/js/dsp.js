// Pure signal code: no DOM, no browser APIs. Everything here can run in Node for tests.

export const hann = n => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

/** In-place radix-2 FFT. re.length must be a power of two. */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, half = len >> 1;
    for (let k = 0; k < half; k++) {
      const wr = Math.cos(a * k), wi = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const tr = re[j] * wr - im[j] * wi, ti = re[j] * wi + im[j] * wr;
        re[j] = re[i] - tr; im[j] = im[i] - ti;
        re[i] += tr; im[i] += ti;
      }
    }
  }
}

/* ---------- Sound ---------- */

export const BANDS = 64, F_LO = 100, F_HI = 8000;

/** Turns PCM frames into 64 log-spaced dB bands plus the level in the 300–3400 Hz speech range. */
export class SoundAnalyser {
  constructor(rate, size = 2048) {
    this.n = size; this.rate = rate; this.win = hann(size);
    this.re = new Float32Array(size); this.im = new Float32Array(size);
    const bin = rate / size;
    this.edges = Array.from({ length: BANDS + 1 }, (_, i) => (F_LO * (F_HI / F_LO) ** (i / BANDS)) / bin);
    this.s0 = Math.ceil(300 / bin); this.s1 = Math.floor(3400 / bin);
    this.norm = (2 / size) ** 2 * 4; // a full-scale sine reads about 0 dB
  }
  analyse(pcm, offset = 0) {
    const { n, re, im, win } = this;
    for (let i = 0; i < n; i++) { re[i] = (pcm[offset + i] || 0) * win[i]; im[i] = 0; }
    fft(re, im);
    const p = k => (re[k] * re[k] + im[k] * im[k]) * this.norm;
    const bands = new Uint8Array(BANDS), top = n / 2 - 1;
    for (let b = 0; b < BANDS; b++) {
      const a = Math.min(top, Math.floor(this.edges[b])), z = Math.min(top, Math.max(a, Math.floor(this.edges[b + 1])));
      let m = 0;
      for (let k = a; k <= z; k++) m = Math.max(m, p(k));
      bands[b] = Math.max(0, Math.min(255, (10 * Math.log10(m + 1e-14) + 120) * 2.125)); // -120..0 dB
    }
    let s = 0;
    for (let k = this.s0; k <= this.s1; k++) s += p(k);
    return { bands, speech: 10 * Math.log10(s + 1e-14) };
  }
}

/** Flags stretches where speech-range energy rises above the running background level. */
export class SoundFlagger {
  constructor(thresholdDb = 10) { this.th = thresholdDb; this.floor = null; this.ev = null; this.run = 0; this.seen = 0; }
  /** t = start of the frame in seconds, dt = its length. Returns a finished flag or null. */
  push(t, dt, db) {
    if (db < -115) db = -115;
    this.seen += dt;
    if (this.floor === null) this.floor = db;
    if (this.seen < 1.5) { this.floor += (db - this.floor) * 0.2; return null; } // settle first
    const over = db - this.floor;
    // Falls quickly, rises slowly, so a word stands out but a fan being switched on is absorbed.
    this.floor += over < 0 ? over * Math.min(1, dt * 4) : Math.min(over, (over > this.th ? 1 : 4) * dt);
    this.over = over;
    if (over >= this.th) {
      if (!this.ev) this.ev = { kind: 'sound', t, end: t + dt, peak: over };
      this.ev.end = t + dt; this.ev.peak = Math.max(this.ev.peak, over); this.run++;
      if (t - this.ev.t > 10) { this.floor = db; return this.finish(); } // a lasting noise becomes the new background
      return null;
    }
    return this.ev && t - this.ev.end > 0.35 ? this.finish() : null;
  }
  finish() {
    const e = this.ev, ok = e && e.end - e.t >= 0.1;
    this.ev = null; this.run = 0;
    return ok ? e : null;
  }
}

export function floatTo24(pcm) {
  const out = new Uint8Array(pcm.length * 3);
  for (let i = 0, o = 0; i < pcm.length; i++) {
    const v = Math.max(-8388608, Math.min(8388607, Math.round(pcm[i] * 8388608)));
    out[o++] = v & 255; out[o++] = (v >> 8) & 255; out[o++] = (v >> 16) & 255;
  }
  return out;
}

export function from24(bytes) {
  const out = new Float32Array(Math.floor(bytes.length / 3));
  for (let i = 0, o = 0; i < out.length; i++, o += 3) out[i] = ((bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16)) << 8 >> 8) / 8388608;
  return out;
}

/** 44-byte header for mono 24-bit PCM. */
export function wavHeader(rate, dataBytes) {
  const v = new DataView(new ArrayBuffer(44)), s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); v.setUint32(4, 36 + dataBytes + (dataBytes & 1), true); s(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 3, true); v.setUint16(32, 3, true); v.setUint16(34, 24, true);
  s(36, 'data'); v.setUint32(40, dataBytes, true);
  return v.buffer;
}

/* ---------- Magnetic field ---------- */

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const sd = (a, m) => Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, a.length - 1));

/**
 * Turning a phone on a flat surface swings the axes but leaves the total field and its vertical part alone.
 * Without a gyroscope that pattern is the only clue. A real sideways field can look the same, so it is a hint, not proof.
 */
export function looksLikeTurn(r, up) {
  const g = up && Math.hypot(...up);
  return !!g && r.change >= 0.6 && Math.abs(r.dTotal) < 0.25 * r.change && Math.abs(r.d.reduce((s, v, i) => s + v * up[i], 0) / g) < 0.25 * r.change;
}

/**
 * Follows the field and picks out changes that stand clear of the sensor's own noise.
 *
 * placed:   compares all three axes with a resting baseline. Any movement of the phone turns the
 *           axes inside Earth's field, so movement ends the baseline and starts a new one.
 * handheld: compares only the total strength, which does not depend on which way the phone points.
 */
export class FieldTracker {
  constructor(opts = {}) {
    this.o = { mode: 'placed', sigma: 6, minUT: 0.3, followDrift: true, zeroSec: 5, ...opts };
    this.zero();
  }
  set(opts) { const m = this.o.mode; Object.assign(this.o, opts); if (opts.mode && opts.mode !== m) this.zero(); }
  zero() { this.state = 'zeroing'; this.buf = []; this.base = null; this.progress = 0; this.ev = null; this.over = 0; this.recent = []; }

  /** t in seconds. Returns {total, d:[dx,dy,dz], dTotal, change, score, state, event}. */
  push(t, x, y, z, moving = false, up = null) {
    const v = [x, y, z], total = Math.hypot(x, y, z), placed = this.o.mode === 'placed';
    let event = null;
    if (this.last !== undefined && t - this.last > 1.5) { event = this.close(this.last); if (this.state === 'zeroing') this.buf = []; }
    this.last = t;

    if (moving && placed) {
      event = this.close(t, true) || event;
      this.state = 'moving'; this.buf = []; this.progress = 0; this.over = 0;
      return this.out(v, total, event);
    }
    if (this.state === 'moving') this.state = 'zeroing';

    if (this.state === 'zeroing') {
      this.buf.push([t, x, y, z, total]);
      const span = t - this.buf[0][0];
      this.progress = Math.min(1, span / this.o.zeroSec);
      if (span >= this.o.zeroSec && this.buf.length >= 20) {
        const col = i => this.buf.map(r => r[i]);
        const m = [1, 2, 3, 4].map(i => mean(col(i)));
        // The browser rounds to 0.01 µT, so a very quiet sensor can look noiseless. Keep a floor.
        this.base = { m: m.slice(0, 3), total: m[3], s: [1, 2, 3].map((i, k) => Math.max(0.04, sd(col(i), m[k]))), sTotal: Math.max(0.04, sd(col(4), m[3])), t };
        this.state = 'ready'; this.buf = [];
      }
      return this.out(v, total, event);
    }

    const r = this.out(v, total, event), hit = r.score >= this.o.sigma && r.change >= this.o.minUT;
    if (hit) {
      this.over++;
      if (!this.ev && this.over >= 2) this.ev = { kind: 'field', t: this.prevT ?? t, end: t, peak: 0, d: r.d, dTotal: 0, score: 0 };
      if (this.ev) {
        this.ev.end = t;
        if (r.change > this.ev.peak) Object.assign(this.ev, { peak: r.change, d: r.d, dTotal: r.dTotal, score: r.score, turn: looksLikeTurn(r, up) });
        if (t - this.ev.t > (placed && this.ev.turn ? 3 : 30)) { // a lasting change, such as a magnet left nearby: log it and start from here
          r.event = this.close(t); if (r.event) r.event.lasting = true;
          this.state = 'zeroing'; this.buf = []; this.progress = 0;
        }
      }
    } else {
      this.over = 0;
      if (this.ev && t - this.ev.end > 0.6) r.event = this.close(this.ev.end) || r.event;
      if (!this.ev && this.o.followDrift && r.score < 3) {
        const k = Math.min(0.1, (t - (this.prevT ?? t)) / 60), b = this.base;
        for (let i = 0; i < 3; i++) b.m[i] += (v[i] - b.m[i]) * k;
        b.total += (total - b.total) * k;
      }
    }
    this.prevT = t;
    return r;
  }
  out(v, total, event) {
    const b = this.base;
    if (!b || this.state !== 'ready') return { total, d: null, dTotal: null, change: null, score: 0, state: this.state, event };
    const d = v.map((q, i) => q - b.m[i]), dTotal = total - b.total;
    const placed = this.o.mode === 'placed';
    return {
      total, d, dTotal, state: this.state, event,
      change: placed ? Math.hypot(...d) : Math.abs(dTotal),
      score: placed ? Math.max(...d.map((q, i) => Math.abs(q) / b.s[i])) : Math.abs(dTotal) / b.sTotal,
    };
  }
  /** Ends an open event. Movement within a second of its start or end marks it as caused by movement. */
  close(t, moved = false) {
    const e = this.ev; this.ev = null; this.over = 0;
    if (!e) return null;
    e.end = Math.max(e.end, Math.min(t, e.end + 0.1)); e.moved = moved;
    return e;
  }
}

/** Amplitude spectrum of unevenly timed samples. Returns {hz, ut} or null when there is too little data. */
export function fieldSpectrum(ts, ys, n = 256) {
  if (ts.length < n * 0.9) return null;
  const t1 = ts[ts.length - 1], i0 = Math.max(0, ts.length - n), dt = (t1 - ts[i0]) / (ts.length - 1 - i0);
  if (!(dt > 0)) return null;
  const re = new Float32Array(n), im = new Float32Array(n), w = hann(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = t1 - (n - 1 - i) * dt;
    while (j < ts.length - 2 && ts[j + 1] < t) j++;
    const f = Math.max(0, Math.min(1, (t - ts[j]) / (ts[j + 1] - ts[j] || 1)));
    re[i] = ys[j] + (ys[j + 1] - ys[j]) * f;
  }
  const m = mean([...re]);
  for (let i = 0; i < n; i++) re[i] = (re[i] - m) * w[i];
  fft(re, im);
  const hz = [], ut = [];
  for (let k = 1; k < n / 2; k++) { hz.push(k / (n * dt)); ut.push((Math.hypot(re[k], im[k]) * 4) / n); }
  return { hz, ut };
}

/* ---------- Amplifier ---------- */

export const MAX_DB = 60;
/** The gain that lifts the louder moments of a stretch close to full volume. One stray click does not hold it back. */
export function autoGain(pcm) {
  const step = Math.max(1, Math.floor(pcm.length / 200000)), a = [];
  for (let i = 0; i < pcm.length; i += step) a.push(Math.abs(pcm[i]));
  a.sort((p, q) => p - q); const loud = a[Math.floor(a.length * 0.995)] || 0;
  return loud ? Math.round(Math.max(0, Math.min(MAX_DB, 20 * Math.log10(0.5 / loud)))) : 0;
}
/**
 * Makes a stretch louder and nothing else: no filter, no noise removal. Hiss grows with everything else.
 * Where the result would pass full volume the gain dips for a moment instead of clipping, which also protects ears.
 */
export function amplify(pcm, db, rate) {
  const B = 64, n = Math.ceil(pcm.length / B) + 1, G = 10 ** (db / 20), top = 0.89, room = new Float32Array(n), g = new Float32Array(n);
  for (let b = 0; b < n; b++) { let m = 0; for (let i = b * B, e = Math.min(pcm.length, i + B); i < e; i++) m = Math.max(m, Math.abs(pcm[i])); room[b] = m > 0 ? Math.min(G, Math.max(1, top / m)) : G; } // never quieter than the original
  const ahead = Math.max(1, Math.ceil(rate * 0.005 / B)), back = Math.max(1, rate * 0.08 / B);
  for (let b = 0; b < n; b++) { g[b] = G; for (let k = Math.max(0, b - ahead); k <= Math.min(n - 1, b + ahead); k++) g[b] = Math.min(g[b], room[k]); }
  for (let b = 1; b < n; b++) g[b] = Math.min(g[b], g[b - 1] * G ** (1 / back)); // recover smoothly after a loud moment
  const out = new Float32Array(pcm.length), fade = Math.min(pcm.length / 2, rate * 0.01);
  for (let i = 0; i < pcm.length; i++) {
    const b = i >> 6, f = (i & 63) / B, now = g[b] + (g[b + 1] - g[b]) * f, edge = Math.min(1, i / fade, (pcm.length - 1 - i) / fade);
    out[i] = pcm[i] * (edge < 1 ? Math.min(now, 1) + (now - Math.min(now, 1)) * edge : now); // no click where the stretch begins and ends
  }
  return out;
}
