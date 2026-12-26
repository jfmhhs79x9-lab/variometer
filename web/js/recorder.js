// One session: raw sound and field rows on a single clock, written to storage as they arrive.
import { L, LOC } from './i18n.js';
import { newCapture } from './sensors.js';
import { SoundAnalyser, SoundFlagger, floatTo24 } from './dsp.js';
import * as store from './store.js';

export const CHUNK = 2048 * 47;       // audio frames per stored chunk, about 2 s
export const PEAK = 256;              // audio frames per overview peak
export const ROW = 9;                 // t, x, y, z, total, dx, dy, dz, state
const STATES = ['zeroing', 'moving', 'ready'];

export class Recorder {
  /** hooks: column(t, bands), flag(flag), level({peak, clips}), stopped(reason), problem(text) */
  constructor(hooks) { this.h = hooks; }

  async start({ sound, soundDb, mode }) {
    this.t0 = performance.now() / 1000; this.frames = 0; this.rows = []; this.fast = []; this.pend = []; this.pn = 0; this.n = { audio: 0, field: 0, raw: 0 }; this.writes = Promise.resolve();
    this.s = { id: Date.now(), name: '', start: Date.now(), dur: 0, open: true, mode, audio: null, fieldRows: 0, flags: [], clips: 0, thumb: { a: [], f: [] } };
    if (sound) {
      const cap = newCapture(); let early = [];
      const info = await cap.start(p => (early ? early.push(p) : this.pcm(p)), why => this.h.stopped(why));
      this.cap = cap; this.s.audio = { ...info, frames: 0 };
      this.an = new SoundAnalyser(info.rate); this.fl = new SoundFlagger(soundDb);
      // Line the clocks up on the first block to arrive: its first frame was heard one block ago.
      this.t0 = null; const q = early; early = null; q.forEach(p => this.pcm(p, q.length));
      if (this.t0 === null) await new Promise((ok, no) => { this.first = ok; setTimeout(() => this.t0 === null ? no(Object.assign(new Error(L`No sound arrived from the microphone.`), { name: 'SilentError' })) : ok(), 3000); })
        .catch(async e => { cap.release(); this.cap = null; throw e; });
    }
    this.s.name = new Date(this.s.start).toLocaleString(LOC, { weekday: 'long', hour: '2-digit', minute: '2-digit' });
    this.on = true; await store.putSession(this.s); store.persist();
    this.timer = setInterval(() => this.flushField(), 2000);
    return this.s;
  }
  get time() { return performance.now() / 1000 - this.t0; }

  pcm(p, backlog = 1) {
    const rate = this.s.audio.rate;
    if (this.t0 === null) { this.t0 = performance.now() / 1000 - (backlog * p.length) / rate; this.s.start = Date.now() - (backlog * p.length / rate) * 1000; this.first?.(); }
    const t = this.frames / rate; this.frames += p.length;
    const { bands, speech } = this.an.analyse(p); this.h.column(this.t0 + t, bands);
    const f = this.fl.push(t, p.length / rate, speech); if (f) this.flag(f);
    let peak = 0; for (const v of p) { const a = Math.abs(v); if (a > peak) peak = a; if (a >= 0.999) this.s.clips++; }
    this.h.level({ db: 20 * Math.log10(peak + 1e-7), clips: this.s.clips });
    this.pend.push(p); this.pn += p.length;
    if (this.pn >= CHUNK) this.flushAudio();
  }
  field(t, r, x, y, z) {
    if (!this.on || t < this.t0) return;
    const d = r.d || [NaN, NaN, NaN]; this.rows.push(t - this.t0, x, y, z, r.total, ...d, STATES.indexOf(r.state)); this.s.fieldRows++;
  }
  /** Every single reading, when the Android app supplies them faster than ten a second. */
  raw(t, x, y, z) { if (this.on && t >= this.t0) { this.fast.push(t - this.t0, x, y, z); this.s.rawRows = (this.s.rawRows || 0) + 1; } }
  flag(f) { this.s.flags.push(f); this.h.flag(f); }
  /** Takes a flag timed on the page clock and stores it on the session clock. */
  fieldFlag(f) { if (this.on && f.end >= this.t0) this.s.flags.push({ ...f, t: Math.max(0, f.t - this.t0), end: f.end - this.t0 }); }
  mark(kind) { this.s.flags.push({ kind, t: this.time }); }

  save(kind, data) {
    this.s.dur = this.time; const i = this.n[kind]++, snap = structuredClone(this.s);
    return this.writes = this.writes.then(() => store.putChunk(snap, kind, i, data)).catch(e => { if (!this.failed) { this.failed = true; this.h.stopped(e.name === 'QuotaExceededError' ? L`Storage is full.` : L`The phone could not save data.`); } });
  }
  flushAudio() {
    if (!this.pn) return;
    const all = new Float32Array(this.pn); let o = 0; for (const p of this.pend) { all.set(p, o); o += p.length; }
    this.pend = []; this.pn = 0;
    const pk = new Int16Array(Math.ceil(all.length / PEAK) * 2);
    for (let i = 0; i < pk.length / 2; i++) { let lo = 0, hi = 0; for (let k = i * PEAK; k < Math.min(all.length, (i + 1) * PEAK); k++) { lo = Math.min(lo, all[k]); hi = Math.max(hi, all[k]); } pk[2 * i] = Math.max(-32768, lo * 32767); pk[2 * i + 1] = Math.min(32767, hi * 32767); }
    let top = 0; for (const v of pk) top = Math.max(top, Math.abs(v)); this.s.thumb.a.push(+(top / 32768).toFixed(4));
    this.s.audio.frames += all.length;
    this.n.peaks ??= 0; this.save('peaks', pk);
    this.save('audio', new Blob([floatTo24(all)]));
  }
  flushField() { if (this.fast.length) { const a = new Float32Array(this.fast); this.fast = []; this.save('raw', a); } if (this.rows.length) { const a = new Float32Array(this.rows); this.rows = []; let m = 0; for (let i = 0; i < a.length; i += ROW) if (a[i + 8] === 2) m = Math.max(m, Math.hypot(a[i + 5], a[i + 6], a[i + 7])); this.s.thumb.f.push(+m.toFixed(2)); this.save('field', a); } }

  async stop() {
    if (!this.on) return null; this.on = false; clearInterval(this.timer);
    this.s.dur = this.time;
    if (this.cap) { await this.cap.stop(); const f = this.fl.finish(); if (f) this.s.flags.push(f); this.flushAudio(); this.s.dur = this.s.audio.frames / this.s.audio.rate; this.cap = null; }
    this.flushField(); await this.writes;
    this.s.open = false; this.s.flags.sort((a, b) => a.t - b.t); await store.putSession(this.s);
    return this.s;
  }
}
