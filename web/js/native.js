// Talks to the Android app when there is one. In a browser, `native` is null and nothing here is used.
import { L } from './i18n.js';
export const native = window.Native || null;
export const nativeInfo = native ? JSON.parse(native.info()) : null;
const VN = window.VN = {};
const unpack = b64 => { const s = atob(b64), n = s.length >> 1, out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = ((s.charCodeAt(2 * i) | (s.charCodeAt(2 * i + 1) << 8)) << 16 >> 16) / 32768; return out; };

/** Android stamps readings on its own clock. The smallest gap ever seen between the clocks is the one with least delay. */
let gap = Infinity;
export function listen({ mag, accel, gyro }) {
  VN.push = (now, m, a, g) => {
    gap = Math.min(gap + 1e-6, performance.now() / 1000 - now);
    for (let i = 0; i < a.length; i += 4) accel(a[i] + gap, a[i + 1], a[i + 2], a[i + 3]);
    for (let i = 0; i < g.length; i += 4) gyro(g[i] + gap, g[i + 1], g[i + 2], g[i + 3]);
    for (let i = 0; i < m.length; i += 4) mag(m[i] + gap, m[i + 1], m[i + 2], m[i + 3]);
  };
}

/** Records from Android's unprocessed microphone source, with each clean-up effect switched off by name. */
export class NativeCapture {
  start(onPcm, onLost) {
    return new Promise((ok, no) => {
      const fail = (name, text) => no(Object.assign(new Error(text), { name }));
      VN.pcm = b => onPcm(unpack(b)); VN.audioStarted = info => ok((this.info = info)); VN.audioFailed = fail; VN.audioLost = onLost;
      native.startAudio();
    });
  }
  stop() { return new Promise(r => { VN.audioLost = () => {}; VN.audioEnded = r; native.stopAudio(); setTimeout(r, 1500); }); }
  release() { native.stopAudio(); }
}

const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
/** Writes a file into Downloads/Variometer in pieces, so long recordings never sit in memory whole. Returns its address. */
export async function saveNative(blob, name) {
  const id = native.saveStart(name, blob.type || 'application/octet-stream'); if (!id) throw new Error(L`Android could not create the file`);
  for (let o = 0; o < blob.size; o += 786432) if (!native.saveChunk(id, await b64(blob.slice(o, o + 786432)))) throw new Error(L`the phone may be out of space`);
  return native.saveEnd(id);
}
